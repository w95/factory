import { SCREENSHOT_LIMITS, ScreenshotReadout, TurnId } from "@factory/core";
import { parseLine } from "@factory/events";
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { removeTestContainer, runTestContainer, SKIP_DB_TESTS } from "@factory/testing";
import { spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { chmodSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { setTimeout as sleep } from "node:timers/promises";
import { BUILD_SCRIPT } from "../../scripts/build";
import { DRIVER_PROTOCOL, type TurnInput, turnPaths } from "../protocol";

const IMAGE = "node:24-bookworm-slim";
const ROOT = "/srv/factory";
const BUNDLE = `${ROOT}/driver/test`;
const RUNNER_UID = 4245;
const SECRET = "ROOT-ONLY-SECRET";
const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

let container = "";
let dist = "";

function docker(args: string[], input?: string) {
  return spawnSync("docker", args, { encoding: "utf8", input, maxBuffer: 64 * 1024 * 1024 });
}

function ok(args: string[], input?: string): string {
  const result = docker(args, input);
  if (result.error || result.status !== 0) throw new Error(`docker ${args.slice(0, 3).join(" ")}: ${result.error?.message ?? result.stderr.trim()}`);
  return result.stdout;
}

const asRoot = (script: string, input?: string) => ok(["exec", "-i", container, "bash", "-c", script], input);
const asRunner = (script: string, input?: string) => ok(["exec", "-i", "-u", "runner", container, "bash", "-c", script], input);

beforeAll(() => {
  if (SKIP_DB_TESTS) return;
  dist = mkdtempSync(`${tmpdir()}/driver-screenshots-`);
  chmodSync(dist, 0o755);
  const build = spawnSync("bun", [BUILD_SCRIPT, dist], { stdio: ["ignore", "ignore", "pipe"] });
  if (build.status !== 0) throw new Error(`building the driver failed: ${build.stderr.toString()}`);
  container = runTestContainer(["--init", "-v", `${dist}:${BUNDLE}:ro`, IMAGE, "sleep", "infinity"]);
  asRoot(
    `useradd --uid ${RUNNER_UID} --create-home --user-group runner && install -d -m 0755 ${ROOT}/turns && install -d -o runner -g runner /workspace /workspace/demo` +
      ` && printf '${SECRET}' > /opt/secret.png && chmod 600 /opt/secret.png && install -d -m 0700 /opt/secret-dir && printf '${SECRET}' > /opt/secret-dir/home.png`,
  );
}, 120_000);

afterAll(() => {
  if (container) removeTestContainer(container);
  if (dist) rmSync(dist, { recursive: true, force: true });
});

let n = 0;
function newTurn() {
  const turn = TurnId.parse(`turn_shots_${n++}`);
  const paths = turnPaths(ROOT, turn);
  const input: TurnInput = { protocol: DRIVER_PROTOCOL, turn_id: turn, input_id: turn, prompt: "p", resume: null, cwd: "/workspace/demo", model: null, harness: "claude", auth: { kind: "proxy", base_url: "https://factory.test/api/llm", token: `sft1.dHVybg.${"A".repeat(43)}` } };
  asRoot(`install -d -m 0755 ${paths.dir} ${paths.control} && cat > ${paths.input}`, JSON.stringify(input));
  const dir = `/workspace/.screenshots/${turn}`;
  return { turn, paths, dir };
}

const png = (bytes: number) => Buffer.concat([PNG_SIGNATURE, randomBytes(bytes - PNG_SIGNATURE.length)]);
const saveAsRunner = (path: string, bytes: Buffer) => asRunner(`base64 -d > ${path}`, bytes.toString("base64"));

type Readout = { accepted: { file: string; base64: string }[]; rejected: { file: string; reason: string }[] };

function readOut(turn: TurnId, names: string[]): { status: number | null; readout: Readout | null; raw: string } {
  const run = docker(["exec", container, "node", `${BUNDLE}/driver.mjs`, "screenshots", turn, ...names]);
  if (run.status !== 0) return { status: run.status, readout: null, raw: "" };
  const raw = asRoot(`cat ${turnPaths(ROOT, turn).screenshots}`);
  const readout = ScreenshotReadout.parse(JSON.parse(raw));
  return { status: run.status, readout, raw };
}

const leaksSecret = (raw: string) => raw.includes(SECRET) || raw.includes(Buffer.from(SECRET).toString("base64").slice(0, 16));

describe.skipIf(SKIP_DB_TESTS)("driver.mjs screenshots as root, reading as the agent uid in a Debian container", () => {
  test("a claimed PNG comes back byte for byte, in a readout only root can read", () => {
    const { turn, paths, dir } = newTurn();
    asRunner(`mkdir -p ${dir}`);
    const home = png(200_000);
    saveAsRunner(`${dir}/home.png`, home);
    const { readout } = readOut(turn, ["home.png", "gone.png"]);
    expect(readout).toEqual({ accepted: [{ file: "home.png", base64: home.toString("base64") }], rejected: [{ file: "gone.png", reason: "missing" }] });
    expect(asRoot(`stat -c '%U %a' ${paths.screenshots}`).trim()).toBe("root 600");
  }, 30_000);

  test("a symlink, a FIFO and a directory are not_regular, and a link to a root-only file hands over none of its bytes", () => {
    const { turn, dir } = newTurn();
    asRunner(`mkdir -p ${dir}/dir.png && ln -s /opt/secret.png ${dir}/link.png && mkfifo ${dir}/pipe.png`);
    const { readout, raw } = readOut(turn, ["link.png", "pipe.png", "dir.png"]);
    expect(readout).toEqual({
      accepted: [],
      rejected: [
        { file: "link.png", reason: "not_regular" },
        { file: "pipe.png", reason: "not_regular" },
        { file: "dir.png", reason: "not_regular" },
      ],
    });
    expect(leaksSecret(raw)).toBe(false);
  }, 30_000);

  test("a hard link to a root-only file is unreadable, because root never reads a file the agent could not", () => {
    const { turn, dir } = newTurn();
    asRunner(`mkdir -p ${dir}`);
    asRoot(`ln /opt/secret.png ${dir}/hard.png`);
    const { readout, raw } = readOut(turn, ["hard.png"]);
    expect(readout).toEqual({ accepted: [], rejected: [{ file: "hard.png", reason: "unreadable" }] });
    expect(leaksSecret(raw)).toBe(false);
  }, 30_000);

  test("a file over the per-file cap is too_large, and files past the total cap are over_total", () => {
    const { turn, dir } = newTurn();
    asRunner(`mkdir -p ${dir} && cd ${dir} && truncate -s ${SCREENSHOT_LIMITS.fileBytes + 1} big.png && for i in 1 2 3 4 5; do truncate -s ${SCREENSHOT_LIMITS.fileBytes} full$i.png; done`);
    const { readout } = readOut(turn, ["big.png", "full1.png", "full2.png", "full3.png", "full4.png", "full5.png"]);
    expect(readout?.accepted.map((shot) => shot.file)).toEqual(["full1.png", "full2.png", "full3.png", "full4.png"]);
    expect(readout?.rejected).toEqual([
      { file: "big.png", reason: "too_large" },
      { file: "full5.png", reason: "over_total" },
    ]);
  }, 60_000);

  test("a screenshot directory replaced by a link reads nothing, even when the link leads to the agent's own files", () => {
    const { turn, dir } = newTurn();
    asRunner(`mkdir -p /workspace/.screenshots && ln -s /opt/secret-dir ${dir}`);
    const intoRoot = readOut(turn, ["home.png"]);
    expect(intoRoot.readout).toEqual({ accepted: [], rejected: [{ file: "home.png", reason: "not_regular" }] });
    expect(leaksSecret(intoRoot.raw)).toBe(false);

    asRunner(`mkdir -p /workspace/elsewhere && rm ${dir} && ln -s /workspace/elsewhere ${dir}`);
    saveAsRunner("/workspace/elsewhere/home.png", png(1_000));
    expect(readOut(turn, ["home.png"]).readout).toEqual({ accepted: [], rejected: [{ file: "home.png", reason: "not_regular" }] });
  }, 30_000);

  test("a bad name refuses the whole command and writes no readout", () => {
    const { turn, paths, dir } = newTurn();
    asRunner(`mkdir -p ${dir}`);
    saveAsRunner(`${dir}/home.png`, png(1_000));
    for (const names of [["home.png", "../secret.png"], ["home.png", ".hidden.png"], ["home.png", "home.png"]]) {
      expect(readOut(turn, names).status).not.toBe(0);
    }
    expect(asRoot(`test -e ${paths.screenshots} && echo there || echo absent`).trim()).toBe("absent");
  }, 30_000);
});

async function runTurn(turn: TurnId): Promise<void> {
  const log = turnPaths(ROOT, turn).log;
  const command = JSON.stringify(["node", "-e", ""]);
  expect(JSON.parse(ok(["exec", "-e", `FACTORY_AGENT_COMMAND=${command}`, container, "node", `${BUNDLE}/driver.mjs`, "start", turn]))).toMatchObject({ kind: "started" });
  const end = Date.now() + 30_000;
  for (;;) {
    const last = asRoot(`cat ${log} 2>/dev/null || true`).split("\n").filter(Boolean).map((line) => parseLine(line)).at(-1);
    if (last?.kind === "event" && last.event.type === "driver.finished") return;
    if (Date.now() > end) throw new Error(`no driver.finished for ${turn}`);
    await sleep(200);
  }
}

describe.skipIf(SKIP_DB_TESTS)("the turn's screenshot directory", () => {
  test("a turn starts with its own empty directory, 0700 and the agent's", async () => {
    const { turn, dir } = newTurn();
    asRunner(`mkdir -p ${dir} && touch ${dir}/stale.png`);
    await runTurn(turn);
    expect(asRoot(`stat -c '%U %a' ${dir} && ls -A ${dir}`).trim()).toBe("runner 700");
  }, 60_000);

  test("a link the agent planted at .screenshots or at the turn's directory makes root create, chmod or chown nothing through it", async () => {
    const victims = "stat -c '%U %G %a' /opt/secret-dir /opt/secret-dir/home.png && ls -A /opt/secret-dir";
    const before = asRoot(victims);

    asRunner("rm -rf /workspace/.screenshots && ln -s /opt/secret-dir /workspace/.screenshots");
    await runTurn(newTurn().turn);
    expect(asRoot(victims)).toBe(before);

    asRunner("rm /workspace/.screenshots && mkdir /workspace/.screenshots");
    const { turn, dir } = newTurn();
    asRunner(`ln -s /opt/secret-dir ${dir}`);
    await runTurn(turn);
    expect(asRoot(victims)).toBe(before);
    expect(before).toContain("root root 700");
  }, 60_000);

  test("a turn directory linked to the agent's own folder is not offered, and nothing behind the link is touched", async () => {
    const { turn, dir } = newTurn();
    asRunner(`mkdir -p /workspace/own && touch /workspace/own/keep.txt && chmod 0755 /workspace/own && ln -s /workspace/own ${dir}`);
    await runTurn(turn);
    expect(asRoot(`cat ${turnPaths(ROOT, turn).err}`)).toContain("is reached through a link");
    expect(asRoot("stat -c '%a' /workspace/own && ls -A /workspace/own").trim(), "nothing behind the link is emptied or chmodded").toBe("755\nkeep.txt");
  }, 60_000);
});
