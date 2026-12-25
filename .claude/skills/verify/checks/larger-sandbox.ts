import { $ } from "bun";
import { realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { openDashboard } from "../scripts/drive";

const BUDGET_MS = 240_000;
const REPO_ROOT = join(import.meta.dir, "../../../..");
const RUN_DIR = realpathSync(process.env.VERIFY_RUN_DIR ?? join(REPO_ROOT, ".verify/current"));
const FIXTURE = "claude-0.110.1-larger-sandbox.acp.jsonl";
const REASON = "bun test was killed by the kernel: out of memory at 4 GB while building the site.";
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
if (!runEnv.includes(FIXTURE) || !runEnv.includes("FACTORY_LOCAL_CHECKPOINT_INTERVAL_MS=")) {
  throw new Error(`start the run with FACTORY_LOCAL_FIXTURE=$PWD/packages/testing/fixtures/acp/${FIXTURE} FACTORY_LOCAL_CHECKPOINT_INTERVAL_MS=2000 FACTORY_LOCAL_AGENT_DELAY_MS=1000 up.sh: its recorded agent asks for a larger sandbox`);
}

const dashboard = await openDashboard("larger-sandbox");
const { page, note, capture } = dashboard;

async function askingJob(label: string): Promise<{ job: string; task: string }> {
  await page.goto("/");
  const task = `verify larger-sandbox ${label} ${new Date().toISOString()}`;
  await page.getByRole("textbox", { name: "Task" }).fill(task);
  await page.getByRole("button", { name: "Start job" }).click();
  await page.waitForURL(/\/jobs\/[^/]+$/);
  const job = decodeURIComponent(new URL(page.url()).pathname.split("/").at(-1) ?? "");
  const inSandbox = await until(() => rows(`select coalesce(workspace_path, '') from attempts where job = '${job}'`), (v) => v !== "", "the attempt's workspace");
  await until(() => rows(`select count(*)::text from events where job = '${job}' and type = 'turn.started'`), (v) => v === "1", "turn 1 starts");
  writeFileSync(join(inSandbox.replace(/^\/workspace/, join(RUN_DIR, "sandbox/workspace")), `unfinished-${label}.txt`), "work the agent has not finished\n");
  await until(() => rows(`select count(*)::text from events where job = '${job}' and type = 'turn.ended'`), (v) => v === "1", "turn 1 ends");
  const ended = await rows(`select (payload->>'outcome') || '|' || coalesce(payload->>'reason', '-') from events where job = '${job}' and type = 'turn.ended'`);
  assert(ended === "done|agent_request", `the turn ends done on the agent's request: ${ended}`);
  const requested = await rows(`select payload->>'reason' from events where job = '${job}' and type = 'larger_sandbox.requested'`);
  assert(requested === REASON, `the agent's request is on the turn stream: ${requested}`);
  const saved = await rows(`select count(*)::text from events where job = '${job}' and type = 'checkpoint.pushed' and payload->>'base_sha' is not null`);
  assert(Number(saved) >= 1, "the files were checkpointed before the turn's end");
  assert((await rows(`select count(*)::text from events where job = '${job}' and type in ('pr.dispatched', 'pr.requested')`)) === "0", "a turn that asks for a larger sandbox opens no PR");
  const asked = await until(() => rows(`select stage || '|' || coalesce(question->'sandbox'->>'cause', '-') || '|' || coalesce(question->'sandbox'->>'reason', '-') || '|' || (question->'options')::text from jobs where id = '${job}'`), (v) => v.startsWith("waiting|"), "the job waits on the sandbox question");
  assert(asked === `waiting|agent_request|${REASON}|["Upgrade and start over", "Upgrade and migrate the files", "Continue on this size", "Keep stopped"]`, `the question names the agent's reason and offers the four choices: ${asked}`);
  note({ step: `${label}: asked`, job, ended, asked });
  return { job, task };
}

try {
  const { job: migrated, task } = await askingJob("migrate");
  await page.getByRole("list", { name: "Activity log" }).getByText("Turn 1 ended: the agent asked for a larger sandbox").waitFor({ timeout: 30_000 });
  const ranOn = await rows(`select payload->>'plan' from events where job = '${migrated}' and type = 'sandbox.reserved' order by seq limit 1`);
  await capture("01-question-on-job-page", "main");

  await page.goto("/inbox");
  const inbox = page.getByRole("region", { name: "Inbox items" });
  await inbox.getByRole("listitem").filter({ hasText: task }).getByRole("button", { name: "Details for" }).click();
  const item = inbox.getByRole("article", { name: task });
  const size = item.getByRole("combobox", { name: "Sandbox size" });
  await size.waitFor();
  const picked = await size.inputValue();
  for (const name of ["Keep stopped", "Continue on this size", "Upgrade and start over", "Upgrade and migrate the files"]) await inbox.getByRole("button", { name }).waitFor();
  await capture("02-question-in-inbox", "main");
  await inbox.getByRole("button", { name: "Upgrade and migrate the files" }).click();

  const answer = await until(() => rows(`select (payload->>'option') || '|' || coalesce(payload->>'sandbox_plan', '-') from events where job = '${migrated}' and type = 'answer.recorded'`), (v) => v !== "", "the answer is recorded");
  assert(answer === `1|${picked}`, `the answer picks migrate and the size: ${answer}`);
  await until(() => rows(`select attempt::text from jobs where id = '${migrated}'`), (v) => v === "2", "the job starts a second attempt");
  const retry = JSON.parse(await rows(`select payload->'retry' from events where job = '${migrated}' and type = 'attempt.started' order by seq desc limit 1`)) as { upgrade?: { from: string; to: string; cause: string; reason?: string }; migrate?: { base_sha: string; main: { branch: string } | null } };
  assert(retry.upgrade?.from === ranOn && retry.upgrade.to === picked && retry.upgrade.cause === "agent_request" && retry.upgrade.reason === REASON, `attempt.started carries the upgrade and its cause: ${JSON.stringify(retry.upgrade)}`);
  assert(retry.migrate?.main?.branch.endsWith("-wip") && /^[0-9a-f]{40}$/.test(retry.migrate.base_sha), `attempt.started names the checkpoint to restore: ${JSON.stringify(retry.migrate)}`);
  const reserved = await until(() => rows(`select coalesce(payload->>'plan', '-') from events where stream = 'attempt:${migrated}#2' and type = 'sandbox.reserved'`), (v) => v !== "", "the second attempt reserves a sandbox");
  assert(reserved === picked, `the second attempt runs on the picked size: ${reserved}`);
  const restore = await until(() => rows(`select coalesce((payload->'restore')::text, '-') from events where stream = 'attempt:${migrated}#2' and type = 'workspace.prepared'`), (v) => v !== "", "the second attempt prepares its workspace");
  assert(restore !== "-", `workspace.prepared records the restore's outcome: ${restore}`);
  const prompt = await until(() => rows(`select coalesce(max(e.payload->>'text'), '') from events e join turns t on e.stream = 'turn:' || t.id where t.job = '${migrated}' and t.attempt = 2 and e.type = 'prompt.sent'`), (v) => v !== "", "the second attempt's first prompt");
  assert(prompt.includes(REASON), "the new attempt's prompt carries the agent's reason");
  note({ step: "migrate", ranOn, picked, answer, retry, restore, notVerified: "the files are not restored from GitHub here: the local workspace is a scratch repo with no remote, so the restore records itself as failed" });
  await page.goto(`/jobs/${encodeURIComponent(migrated)}`);
  await capture("03-migrated-attempt-2", "main");

  const { job: continued } = await askingJob("continue");
  const sandboxBefore = await rows(`select coalesce(sandbox_id, '-') from attempts where job = '${continued}'`);
  await page.getByRole("button", { name: "Continue on this size" }).click();
  await until(() => rows(`select count(*)::text from turns where job = '${continued}'`), (v) => v === "2", "Continue starts a second turn");
  const second = await rows(`select kind || '|' || attempt::text from turns where job = '${continued}' order by n desc limit 1`);
  assert(second === "answer|1", `Continue is an answer turn in the same attempt: ${second}`);
  const declined = await until(() => rows(`select coalesce(max(e.payload->>'text'), '') from events e join turns t on e.stream = 'turn:' || t.id where t.job = '${continued}' and t.kind = 'answer' and e.type = 'prompt.sent'`), (v) => v !== "", "the second turn's prompt");
  assert(/declined/i.test(declined), `the agent is told the request was declined: ${declined.slice(0, 200)}`);
  assert((await rows(`select coalesce(sandbox_id, '-') from attempts where job = '${continued}'`)) === sandboxBefore, "Continue keeps the same sandbox");
  assert((await rows(`select coalesce(sandbox_plan, '-') from repos where full_name = (select repo from jobs where id = '${continued}')`)) === picked, "Continue changes no size");
  await capture("04-continued", "main");
  note({ step: "continue", continued, second });

  for (const job of [migrated, continued]) {
    const repeats = (await $`${db} cursors ${job}`.text()).trim();
    assert(repeats === "", `stream versions repeat for ${job}:\n${repeats}`);
  }
  await $`${db} rebuild-check`.quiet();
  note({ step: "projections match a replay" });
  console.log(JSON.stringify({ ok: true, migrated, continued, evidence: dashboard.evidence }));
} finally {
  await dashboard.close();
}
