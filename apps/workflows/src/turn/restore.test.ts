import { AttemptNumber, checkpointBranch, JobId, RepoFullName, type RestoreHandoff, SandboxGroupId, type SandboxId, type SandboxMigrate, TurnId, type TurnProgress, worktreeCheckpointBranch } from "@factory/core";
import { type SandboxApi, SandboxClient } from "@factory/sandbox";
import { GitHttpRepo, LocalSandboxApi } from "@factory/testing";
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { tmpdir } from "node:os";
import type { CloneCredential, RepoAccess, TurnDeps } from "./deps";
import { prepareWorkspace } from "./ensure-sandbox";
import { worktreePlace } from "./restore";
import { withRestoreNote } from "./run-turn";

const gitOut = (cwd: string, ...args: string[]) => {
  const run = Bun.spawnSync(["git", "-c", "user.name=t", "-c", "user.email=t@t", ...args], { cwd, stderr: "pipe", env: { ...process.env } });
  if (run.exitCode !== 0) throw new Error(`git ${args.join(" ")}: ${run.stderr.toString()}`);
  return run.stdout.toString();
};
const git = (cwd: string, ...args: string[]) => gitOut(cwd, ...args).trim();
const TIMEOUT = 60_000;

describe("worktreePlace", () => {
  const place = (path: string, name = "feature") => worktreePlace("/workspace", "FAC-1", { name, path });

  test("a path under the workspace root is restored, one that normalises outside it is not", () => {
    expect(place("/workspace/FAC-1-feature")).toBe("inside");
    expect(place("/workspace/FAC-1/.claude/worktrees/fix/")).toBe("inside");
    expect(place("/workspace/../etc/cron.d")).toBe("outside_workspace");
    expect(place("/workspace/FAC-1/../../root")).toBe("outside_workspace");
    expect(place("/workspacex/evil")).toBe("outside_workspace");
    expect(place("relative/path")).toBe("outside_workspace");
    expect(place("/workspace")).toBe("outside_workspace");
  });

  test("the checkout itself, its git dir, a control character or an option-like name is refused", () => {
    expect(place("/workspace/FAC-1")).toBe("failed");
    expect(place("/workspace/FAC-1/./.git/hooks")).toBe("failed");
    expect(place("/workspace/FAC-1-x\nrm -rf /")).toBe("failed");
    expect(place("/workspace/FAC-1-x", "--force")).toBe("failed");
  });
});

describe("withRestoreNote", () => {
  test("the start prompt after a migrate carries what was restored, and any other prompt is unchanged", () => {
    const handoff: RestoreHandoff = {
      migrate: { at: "2026-12-26T10:00:00.000Z", base_sha: "a".repeat(40), main: { branch: checkpointBranch("FAC-1"), sha: "b".repeat(40) }, worktrees: [] },
      stoppedAt: new Date("2026-12-26T10:12:00.000Z"),
      restore: { main: "restored", worktrees: [{ name: "feature", path: "/workspace/FAC-1-feature", restored: false, why: "outside_workspace" }] },
    };
    const prompt = withRestoreNote("Fix the header", handoff);
    expect(prompt.startsWith("Fix the header\n\n")).toBe(true);
    expect(prompt).toContain("saved 12 minutes before it stopped");
    expect(prompt).toContain("These worktrees could not be restored: feature at /workspace/FAC-1-feature.");
    expect(withRestoreNote("Fix the header", null)).toBe("Fix the header");
  });
});

describe("prepareWorkspace with a migrate", () => {
  let api: LocalSandboxApi;
  let origin: GitHttpRepo;
  let sandboxes: SandboxClient;
  let sandboxId: SandboxId;
  let root: string;
  let base: string;
  let n = 0;
  const minted: string[] = [];
  const scratch = mkdtempSync(`${tmpdir()}/restore-work-`);

  beforeAll(async () => {
    api = new LocalSandboxApi();
    root = `${api.root}/workspace`;
    mkdirSync(root);
    origin = new GitHttpRepo("restore", { "README.md": "hello\n", "src/app.ts": "export {};\n" });
    base = origin.head;
    git(scratch, "clone", "-q", `${origin.dir}/restore.git`, "work");
    sandboxes = new SandboxClient(api as unknown as SandboxApi, { pollMs: 10 });
    sandboxId = (await sandboxes.create({ name: "restore", groupId: SandboxGroupId.parse("sbg-local000000000000000"), source: { kind: "base-image" }, networkPolicy: { type: "allow-all" } })).id;
    origin.commit({ "later.txt": "main moved on\n" }, "a commit after the checkpoint");
  });
  afterAll(() => {
    api?.dispose();
    origin?.dispose();
    rmSync(scratch, { recursive: true, force: true });
  });

  /** A checkpoint commit as takeCheckpoint pushes it: the base's tree with the changes, on `branch` of the origin. */
  function pushCheckpoint(branch: string, changes: Record<string, string | null>): string {
    const work = `${scratch}/work`;
    git(work, "checkout", "-q", "--detach", base);
    for (const [path, content] of Object.entries(changes)) {
      if (content === null) rmSync(`${work}/${path}`);
      else {
        mkdirSync(dirname(`${work}/${path}`), { recursive: true });
        writeFileSync(`${work}/${path}`, content);
      }
    }
    git(work, "add", "-A");
    git(work, "commit", "-q", "-m", "factory checkpoint");
    git(work, "push", "-q", "-f", `${origin.dir}/restore.git`, `HEAD:refs/heads/${branch}`);
    return git(work, "rev-parse", "HEAD");
  }

  const progress = (key: string): TurnProgress => ({
    job: { id: JobId.parse(`dashboard:${key}`), key, repo: RepoFullName.parse("acme/restore"), harness: "claude", model: null },
    attempt: AttemptNumber.parse(2),
    attemptVersion: 0,
    sandbox: { state: "attached", name: key, sandboxId, credential: null },
    workspace: null,
    setup: { state: "none" },
    turn: {
      id: TurnId.parse(`turn_${key}`),
      n: 1,
      kind: "start",
      prompt: "x",
      model: null,
      resume: null,
      life: { phase: "pending" },
      credential: null,
      ingestedSeq: 0,
      finished: null,
      prRequestSeq: null,
      prSettled: false,
      lastReport: null,
      baseRefresh: null,
      sandboxRequest: null,
      endReason: null,
    },
  });

  const mint = async (): Promise<CloneCredential> => {
    minted.push(origin.token);
    const url = new URL(origin.cloneUrl);
    url.username = "";
    url.password = "";
    return { cloneUrl: url.toString(), token: origin.token, revoke: async () => {} };
  };
  const deps = () =>
    ({ sandboxes, workspace: { rootInSandbox: root, user: null }, driver: { root: `${api.root}/factory` }, source: { mode: "clone", access: async (): Promise<RepoAccess> => ({ kind: "granted" }), mint }, log: () => {} }) as unknown as TurnDeps;

  const status = (dir: string) => gitOut(dir, "status", "--porcelain=v1", "-uall").split("\n").filter(Boolean).sort();
  const filesUnder = (dir: string) => [...new Bun.Glob("**/*").scanSync({ cwd: dir, dot: true, onlyFiles: true })].map((path) => `${dir}/${path}`);

  function migrateOf(key: string, worktrees: SandboxMigrate["worktrees"] = []): SandboxMigrate {
    const sha = pushCheckpoint(checkpointBranch(key), { "README.md": "edited\n", "src/app.ts": null, "notes.txt": "new\n" });
    return { at: "2026-12-26T10:00:00.000Z", base_sha: base, main: { branch: checkpointBranch(key), sha }, worktrees };
  }

  test("the checkout is at the checkpoint's base, with its files as uncommitted changes and a deleted file still deleted", async () => {
    const key = `migrate-${n++}`;
    const prepared = await prepareWorkspace(deps(), progress(key), sandboxId, migrateOf(key));
    expect(prepared).toEqual({ kind: "prepared", path: `/workspace/${key}`, baseSha: base, mode: "clone", restore: { main: "restored", worktrees: [] } });
    const dir = `${root}/${key}`;
    expect(git(dir, "rev-parse", "HEAD")).toBe(base);
    expect(status(dir)).toEqual([" D src/app.ts", " M README.md", "?? notes.txt"]);
    expect(readFileSync(`${dir}/README.md`, "utf8")).toBe("edited\n");
    expect(existsSync(`${dir}/later.txt`), "main's later commit is not in the restored checkout").toBe(false);
    expect(git(dir, "for-each-ref", "refs/factory"), "no restore refs are left in the checkout").toBe("");
    expect(filesUnder(root).filter((path) => readFileSync(path).includes(origin.token)), "files holding the token").toEqual([]);
    expect(filesUnder(`${api.root}/factory`).filter((path) => readFileSync(path).includes(origin.token)), "factory files holding the token").toEqual([]);
    expect(api.execs.filter((command) => command.includes(origin.token)), "commands holding the token").toEqual([]);
  }, TIMEOUT);

  test("a saved worktree is recreated at its path on a branch of its name, and one outside the root is skipped", async () => {
    const key = `migrate-${n++}`;
    const beside = `${root}/${key}-feature`;
    const nested = `${root}/${key}/.claude/worktrees/fix`;
    const outside = `${api.root}/elsewhere-${key}`;
    const escaping = `${root}/../escape-${key}`;
    const feature = pushCheckpoint(worktreeCheckpointBranch(key, "feature/login"), { "login.ts": "export const login = 1;\n" });
    const fix = pushCheckpoint(worktreeCheckpointBranch(key, "fix"), { "README.md": null });
    const migrate = migrateOf(key, [
      { branch: worktreeCheckpointBranch(key, "feature/login"), sha: feature, name: "feature/login", path: beside },
      { branch: worktreeCheckpointBranch(key, "fix"), sha: fix, name: "fix", path: nested },
      { branch: worktreeCheckpointBranch(key, "out"), sha: fix, name: "out", path: outside },
      { branch: worktreeCheckpointBranch(key, "esc"), sha: fix, name: "esc", path: escaping },
    ]);
    const prepared = await prepareWorkspace(deps(), progress(key), sandboxId, migrate);
    expect(prepared.kind === "prepared" && prepared.restore).toEqual({
      main: "restored",
      worktrees: [
        { name: "feature/login", path: beside, restored: true },
        { name: "fix", path: nested, restored: true },
        { name: "out", path: outside, restored: false, why: "outside_workspace" },
        { name: "esc", path: escaping, restored: false, why: "outside_workspace" },
      ],
    });
    expect(git(beside, "rev-parse", "--abbrev-ref", "HEAD")).toBe("feature/login");
    expect(git(beside, "rev-parse", "HEAD")).toBe(base);
    expect(status(beside)).toEqual(["?? login.ts"]);
    expect(git(nested, "rev-parse", "--abbrev-ref", "HEAD")).toBe("fix");
    expect(status(nested)).toEqual([" D README.md"]);
    expect(existsSync(outside)).toBe(false);
    expect(existsSync(`${api.root}/escape-${key}`)).toBe(false);
    expect(api.execs.some((command) => command.includes(outside)), "a refused path never reaches the shell").toBe(false);
  }, TIMEOUT);

  test("a checkpoint commit the origin no longer has leaves a fresh clone, and the restore says so", async () => {
    const key = `migrate-${n++}`;
    const gone: SandboxMigrate = { at: "2026-12-26T10:00:00.000Z", base_sha: base, main: { branch: checkpointBranch(key), sha: "0".repeat(40) }, worktrees: [{ branch: worktreeCheckpointBranch(key, "x"), sha: "1".repeat(40), name: "x", path: `${root}/${key}-x` }] };
    const prepared = await prepareWorkspace(deps(), progress(key), sandboxId, gone);
    expect(prepared).toEqual({ kind: "prepared", path: `/workspace/${key}`, baseSha: origin.head, mode: "clone", restore: { main: "failed", worktrees: [{ name: "x", path: `${root}/${key}-x`, restored: false, why: "failed" }] } });
    expect(status(`${root}/${key}`)).toEqual([]);
    expect(existsSync(`${root}/${key}-x`)).toBe(false);
  }, TIMEOUT);

  test("a checkpoint with no main changes puts the checkout at its base, clean", async () => {
    const key = `migrate-${n++}`;
    const prepared = await prepareWorkspace(deps(), progress(key), sandboxId, { at: "2026-12-26T10:00:00.000Z", base_sha: base, main: null, worktrees: [] });
    expect(prepared).toMatchObject({ baseSha: base, restore: { main: "nothing_saved", worktrees: [] } });
    expect(status(`${root}/${key}`)).toEqual([]);
  }, TIMEOUT);

  test("a retried prepare does nothing twice: it mints no token and keeps the checkout, and after a crash before the marker it only finishes the worktrees", async () => {
    const key = `migrate-${n++}`;
    const path = `${root}/${key}-feature`;
    const feature = pushCheckpoint(worktreeCheckpointBranch(key, "feature"), { "f.txt": "f\n" });
    const migrate = migrateOf(key, [{ branch: worktreeCheckpointBranch(key, "feature"), sha: feature, name: "feature", path }]);
    const first = await prepareWorkspace(deps(), progress(key), sandboxId, migrate);
    writeFileSync(`${root}/${key}/README.md`, "edited again before the fact was recorded\n");
    const mints = minted.length;
    expect(await prepareWorkspace(deps(), progress(key), sandboxId, migrate)).toEqual(first);
    expect(minted.length - mints, "a prepared checkout mints nothing").toBe(0);
    expect(readFileSync(`${root}/${key}/README.md`, "utf8")).toBe("edited again before the fact was recorded\n");

    rmSync(`${api.root}/factory/git/${key}.restore`);
    expect(await prepareWorkspace(deps(), progress(key), sandboxId, migrate)).toEqual(first);
    expect(readFileSync(`${root}/${key}/README.md`, "utf8"), "the checkout was not cloned again").toBe("edited again before the fact was recorded\n");
    expect(status(path)).toEqual(["?? f.txt"]);
  }, TIMEOUT);
});
