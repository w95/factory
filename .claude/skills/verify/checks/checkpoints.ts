import { $ } from "bun";
import { realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { openDashboard } from "../scripts/drive";

const BUDGET_MS = 120_000;
const REPO_ROOT = join(import.meta.dir, "../../../..");
const RUN_DIR = realpathSync(process.env.VERIFY_RUN_DIR ?? join(REPO_ROOT, ".verify/current"));
const db = join(import.meta.dir, "../scripts/db.sh");
const rows = async (query: string) => (await $`${db} rows ${query}`.text()).trim();

function assert(ok: unknown, message: string): asserts ok {
  if (!ok) throw new Error(message);
}

async function until(read: () => Promise<string>, want: (value: string) => boolean, what: string): Promise<string> {
  const deadline = Date.now() + BUDGET_MS;
  for (;;) {
    const value = await read();
    if (want(value)) return value;
    if (Date.now() > deadline) throw new Error(`${what}: still ${JSON.stringify(value)} after ${BUDGET_MS} ms`);
    await Bun.sleep(500);
  }
}

const runEnv = await Bun.file(join(RUN_DIR, "env")).text();
const intervalMs = Number(process.env.FACTORY_LOCAL_CHECKPOINT_INTERVAL_MS ?? /FACTORY_LOCAL_CHECKPOINT_INTERVAL_MS=(\d+)/.exec(runEnv)?.[1]);
if (!intervalMs) throw new Error("start the run with FACTORY_LOCAL_CHECKPOINT_INTERVAL_MS=2000 FACTORY_LOCAL_AGENT_DELAY_MS=3000 up.sh, or the local factory takes no checkpoints");

const dashboard = await openDashboard("checkpoints");
const { page, note, capture } = dashboard;
const pushedOf = (job: string) => rows(`select count(*)::text from events where job = '${job}' and type = 'checkpoint.pushed'`);

try {
  await page.goto("/");
  await page.getByRole("textbox", { name: "Task" }).fill(`verify checkpoints ${new Date().toISOString()}`);
  await page.getByRole("button", { name: "Start job" }).click();
  await page.waitForURL(/\/jobs\/[^/]+$/);
  const job = decodeURIComponent(new URL(page.url()).pathname.split("/").at(-1) ?? "");
  const key = await rows(`select key from jobs where id = '${job}'`);

  const inSandbox = await until(() => rows(`select coalesce(workspace_path, '') from attempts where job = '${job}'`), (v) => v !== "", "the attempt's workspace");
  await until(() => rows(`select count(*)::text from events where job = '${job}' and type = 'turn.started'`), (v) => v === "1", "the turn starts");
  const workspace = inSandbox.replace(/^\/workspace/, join(RUN_DIR, "sandbox/workspace"));
  await Bun.sleep(intervalMs * 2);
  assert((await pushedOf(job)) === "0", "a workspace equal to its base pushes no checkpoint");

  writeFileSync(join(workspace, "checkpointed.txt"), "work the agent has not finished\n");
  await until(() => pushedOf(job), (v) => v === "1", "the edit is checkpointed");
  const first = await rows(`select (payload->>'branch') || '|' || (payload->>'files') || '|' || (payload->>'turn_id') from events where job = '${job}' and type = 'checkpoint.pushed'`);
  const turn = await rows(`select id from turns where job = '${job}'`);
  assert(first === `factory/${key}-wip|1|${turn}`, `checkpoint.pushed names the -wip branch, one file and the turn: ${first}`);
  await page.getByRole("list", { name: "Activity log" }).getByText("Checkpoint saved · 1 file").waitFor({ timeout: 30_000 });
  await capture("01-checkpoint-on-timeline", "main");

  await Bun.sleep(intervalMs * 3);
  assert((await pushedOf(job)) === "1", "an unchanged workspace pushes no second checkpoint");
  writeFileSync(join(workspace, "second.txt"), "more work\n");
  await until(() => pushedOf(job), (v) => v === "2", "a further edit is checkpointed");
  const second = await rows(`select payload->>'files' from events where job = '${job}' and type = 'checkpoint.pushed' order by seq desc limit 1`);
  assert(second === "2", `the second checkpoint holds both files: ${second}`);
  note({ step: "checkpoints while the turn runs", job, first, second });

  await page.getByRole("button", { name: "Stop job" }).click();
  await page.getByRole("alertdialog", { name: "Stop this job?" }).getByRole("button", { name: "Stop job" }).click();
  await until(() => rows(`select stage from jobs where id = '${job}'`), (v) => v === "failed", "the stopped job fails");
  const removed = await until(() => rows(`select (payload->>'cause') || '|' || (payload->'deleted')::text || '|' || (payload->'kept')::text from events where job = '${job}' and type = 'checkpoints.removed'`), (v) => v !== "", "the stopped job's -wip branch is removed");
  assert(removed === `stopped|["factory/${key}-wip"]|[]`, `checkpoints.removed names the branch it deleted: ${removed}`);
  const outcome = await rows(`select payload->>'outcome' from events where job = '${job}' and type = 'turn.ended'`);
  assert(outcome !== "" && !outcome.includes("\n"), `the turn ended once: ${outcome}`);
  await page.reload();
  await capture("02-stopped-branch-removed", "main");
  note({ step: "stop removes the branch", removed, outcome });

  const repeats = (await $`${db} cursors ${job}`.text()).trim();
  assert(repeats === "", `stream versions repeat for ${job}:\n${repeats}`);
  await $`${db} rebuild-check`.quiet();
  note({ step: "projections match a replay" });
  console.log(JSON.stringify({ ok: true, job, checkpoints: 2, removed, evidence: dashboard.evidence }));
} finally {
  await dashboard.close();
}
