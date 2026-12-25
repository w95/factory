import { FREEZE_NEXT_FOLLOW_FILE } from "@factory/testing";
import { $ } from "bun";
import { mkdirSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { openDashboard } from "../scripts/drive";

const FREEZE_BUDGET_MS = 180_000;
const REACTOR_BUDGET_MS = 120_000;
const REPO_ROOT = join(import.meta.dir, "../../../..");
const RUN_DIR = realpathSync(process.env.VERIFY_RUN_DIR ?? join(REPO_ROOT, ".verify/current"));
const db = join(import.meta.dir, "../scripts/db.sh");
const rows = async (query: string) => (await $`${db} rows ${query}`.text()).trim();

function assert(ok: unknown, message: string): asserts ok {
  if (!ok) throw new Error(message);
}

async function until(read: () => Promise<string>, want: (value: string) => boolean, what: string): Promise<string> {
  const deadline = Date.now() + REACTOR_BUDGET_MS;
  for (;;) {
    const value = await read();
    if (want(value)) return value;
    if (Date.now() > deadline) throw new Error(`${what}: still ${JSON.stringify(value)} after ${REACTOR_BUDGET_MS} ms`);
    await Bun.sleep(500);
  }
}

if (!process.env.FACTORY_LOCAL_PROBE_INTERVAL_MS && !(await Bun.file(join(RUN_DIR, "env")).text()).includes("FACTORY_LOCAL_PROBE_INTERVAL_MS=")) {
  throw new Error("start the run with FACTORY_LOCAL_PROBE_INTERVAL_MS=2000 FACTORY_LOCAL_AGENT_DELAY_MS=3000 up.sh, or a freeze takes minutes to detect");
}

const dashboard = await openDashboard("sandbox-question");
const { page, note, capture } = dashboard;

async function frozenJob(label: string): Promise<{ job: string; task: string }> {
  mkdirSync(join(RUN_DIR, "sandbox"), { recursive: true });
  writeFileSync(join(RUN_DIR, "sandbox", FREEZE_NEXT_FOLLOW_FILE), "");
  await page.goto("/");
  const task = `verify sandbox-question ${label} ${new Date().toISOString()}`;
  await page.getByRole("textbox", { name: "Task" }).fill(task);
  await page.getByRole("button", { name: "Start job" }).click();
  await page.waitForURL(/\/jobs\/[^/]+$/);
  const job = decodeURIComponent(new URL(page.url()).pathname.split("/").at(-1) ?? "");
  await page.getByRole("list", { name: "Activity log" }).getByText("Turn 1 ended: the sandbox stopped answering").waitFor({ timeout: FREEZE_BUDGET_MS });
  const ended = await rows(`select payload->>'outcome' || '|' || coalesce(payload->>'reason', '-') from events where job = '${job}' and type = 'turn.ended'`);
  assert(ended === "failed_sandbox|frozen", `one turn.ended says the sandbox froze: ${ended}`);
  const waiting = await until(() => rows(`select stage || '|' || coalesce(question->'sandbox'->>'cause', '-') || '|' || coalesce(question->'sandbox'->>'plan', '-') from jobs where id = '${job}'`), (v) => v.startsWith("waiting|frozen|"), "the job waits on the sandbox question");
  note({ step: `${label}: frozen`, job, ended, waiting });
  return { job, task };
}

try {
  const { job: upgraded, task } = await frozenJob("upgrade");
  const ranOn = await rows(`select payload->>'plan' from events where job = '${upgraded}' and type = 'sandbox.reserved' order by seq limit 1`);
  const repo = await rows(`select repo from jobs where id = '${upgraded}'`);
  const size = page.getByRole("combobox", { name: "Sandbox size" });
  await size.waitFor();
  const offered = (await Promise.all((await size.locator("option").all()).map((option) => option.getAttribute("value")))).filter((value): value is string => value !== null);
  assert(!offered.includes(ranOn) && !offered.includes("1c-2g"), `the picker offers only sizes larger than ${ranOn}: ${offered.join(", ")}`);
  assert((await size.inputValue()) === offered[0], `the next size up is preselected: ${await size.inputValue()}`);
  assert((await page.getByRole("button", { name: "Send answer" }).count()) === 0, "the sandbox question has no free-text answer");
  await capture("01-question-on-job-page", "main");

  await page.goto("/inbox");
  const inbox = page.getByRole("region", { name: "Inbox items" });
  await inbox.getByRole("listitem").filter({ hasText: task }).getByRole("button", { name: "Details for" }).click();
  const item = inbox.getByRole("article", { name: task });
  await item.getByRole("combobox", { name: "Sandbox size" }).waitFor();
  await inbox.getByRole("button", { name: "Keep stopped" }).waitFor();
  await capture("02-question-in-inbox", "main");

  const picked = offered[1] ?? offered[0]!;
  await item.getByRole("combobox", { name: "Sandbox size" }).selectOption(picked);
  await inbox.getByRole("button", { name: "Upgrade and start over" }).click();
  const answer = await until(() => rows(`select (payload->>'option') || '|' || coalesce(payload->>'sandbox_plan', '-') from events where job = '${upgraded}' and type = 'answer.recorded'`), (v) => v !== "", "the answer is recorded");
  assert(answer === `0|${picked}`, `the answer names the upgrade and the picked size: ${answer}`);
  await until(() => rows(`select coalesce(sandbox_plan, '-') from repos where full_name = '${repo}'`), (v) => v === picked, "the repository keeps the picked size");
  await until(() => rows(`select attempt::text from jobs where id = '${upgraded}'`), (v) => v === "2", "the job starts a second attempt");
  const reservedAgain = await until(() => rows(`select coalesce(payload->>'plan', '-') from events where stream = 'attempt:${upgraded}#2' and type = 'sandbox.reserved'`), (v) => v !== "", "the second attempt reserves a sandbox");
  assert(reservedAgain === picked, `the second attempt runs on the picked size: ${reservedAgain}`);
  const started = await rows(`select payload->'retry'->'upgrade' from events where job = '${upgraded}' and type = 'attempt.started' order by seq desc limit 1`);
  assert(Bun.deepEquals(JSON.parse(started), { from: ranOn, to: picked, cause: "frozen" }), `attempt.started carries the size change and its cause: ${started}`);
  const policyFact = await rows(`select payload->'changes' from events where stream = 'repo:${repo}' and type = 'repo.policy_changed' order by seq desc limit 1`);
  assert(policyFact.includes(picked), `repo.policy_changed names the new size: ${policyFact}`);
  await page.goto(`/jobs/${encodeURIComponent(upgraded)}`);
  await page.getByText(/moved the job to a larger sandbox/).first().waitFor({ timeout: 30_000 });
  await capture("03-upgraded-attempt-2", "main");
  note({ step: "upgrade", ranOn, offered, picked, answer, reservedAgain, started, policyFact });

  const { job: kept } = await frozenJob("keep");
  await page.getByRole("button", { name: "Keep stopped" }).click();
  const failed = await until(() => rows(`select stage from jobs where id = '${kept}'`), (v) => v === "failed", "a job kept stopped fails");
  const keptAnswer = await rows(`select (payload->>'option') || '|' || coalesce(payload->>'sandbox_plan', '-') from events where job = '${kept}' and type = 'answer.recorded'`);
  assert(keptAnswer === "1|-", `Keep stopped sends option 1 and no size: ${keptAnswer}`);
  assert((await rows(`select attempt::text from jobs where id = '${kept}'`)) === "1", "a job kept stopped opens no attempt");
  await page.getByText(/kept stopped after the sandbox stopped answering/).first().waitFor({ timeout: 30_000 });
  await capture("04-kept-stopped", "main");
  note({ step: "keep stopped", kept, failed, keptAnswer });

  for (const job of [upgraded, kept]) {
    const repeats = (await $`${db} cursors ${job}`.text()).trim();
    assert(repeats === "", `stream versions repeat for ${job}:\n${repeats}`);
  }
  await $`${db} rebuild-check`.quiet();
  note({ step: "projections match a replay" });
  console.log(JSON.stringify({ ok: true, upgraded, kept, repoNowOn: picked, evidence: dashboard.evidence }));
} finally {
  await dashboard.close();
}
