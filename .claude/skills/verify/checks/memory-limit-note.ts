import { $ } from "bun";
import { realpathSync } from "node:fs";
import { join } from "node:path";
import { openDashboard } from "../scripts/drive";

const BUDGET_MS = 180_000;
const REPO_ROOT = join(import.meta.dir, "../../../..");
const RUN_DIR = realpathSync(process.env.VERIFY_RUN_DIR ?? join(REPO_ROOT, ".verify/current"));
const FIXTURE = "raised-memory-limit.acp.jsonl";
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

if (!(await Bun.file(join(RUN_DIR, "env")).text()).includes(FIXTURE)) {
  throw new Error(`start the run with FACTORY_LOCAL_FIXTURE=$PWD/.claude/skills/verify/fixtures/${FIXTURE} FACTORY_LOCAL_AGENT_DELAY_MS=1000 up.sh: its recorded agent runs a command that raises Node's memory limit`);
}

const dashboard = await openDashboard("memory-limit-note");
const { page, note, capture } = dashboard;

try {
  await page.goto("/");
  const task = `verify memory-limit-note ${new Date().toISOString()}`;
  await page.getByRole("textbox", { name: "Task" }).fill(task);
  await page.getByRole("button", { name: "Start job" }).click();
  await page.waitForURL(/\/jobs\/[^/]+$/);
  const job = decodeURIComponent(new URL(page.url()).pathname.split("/").at(-1) ?? "");

  await until(() => rows(`select count(*)::text from events where job = '${job}' and type = 'turn.ended'`), (v) => v === "1", "turn 1 ends");
  const fact = await rows(`select (payload->>'plan') || '|' || (payload->'raised'->0->>'runtime') || '|' || (payload->'raised'->0->>'asked_mb') || '|' || (payload->'raised'->0->>'limit_mb') from events where job = '${job}' and type = 'memory_limit.raised'`);
  assert(fact === "2c-4g|node|8192|3328", `one memory_limit.raised names the plan, the runtime, the ask and the limit: ${fact}`);
  const order = await rows(`select string_agg(type, ',' order by seq) from events where job = '${job}' and type in ('memory_limit.raised', 'turn.ended')`);
  assert(order === "memory_limit.raised,turn.ended", `the note is recorded before the turn's end: ${order}`);
  const outcome = await rows(`select payload->>'outcome' from events where job = '${job}' and type = 'turn.ended'`);
  assert(outcome === "done", `the turn still ends done: ${outcome}`);
  const projected = await rows(`select memory_limit_note->>'plan' from jobs where id = '${job}'`);
  assert(projected === "2c-4g", `the job's projection carries the note: ${projected}`);
  await page.getByRole("list", { name: "Activity log" }).getByText("A command set Node's memory limit to 8 GB, above the sandbox's 3.2 GB.").waitFor({ timeout: 30_000 });
  await capture("01-notice-on-timeline", "main");
  note({ step: "turn 1 raised a limit", job, fact, outcome });

  await until(() => rows(`select stage from jobs where id = '${job}'`), (v) => v === "waiting", "the job asks its question");
  await page.goto("/inbox");
  const inbox = page.getByRole("region", { name: "Inbox items" });
  const row = inbox.getByRole("listitem").filter({ hasText: task });
  await row.getByRole("button", { name: "Details for" }).click();
  const item = inbox.getByRole("article", { name: task });
  assert((await item.getByText("Builds want more memory").count()) === 0, "a job with a question shows the question, not the note");
  await item.getByRole("textbox", { name: "Your answer" }).fill("Continue as before.");
  await inbox.getByRole("button", { name: "Send answer" }).click();
  await until(() => rows(`select stage from jobs where id = '${job}'`), (v) => v !== "waiting", "the answer starts turn 2");

  await page.goto("/inbox");
  await row.getByText("Builds want more memory").waitFor({ timeout: 30_000 });
  await row.getByRole("button", { name: "Details for" }).click();
  await item.getByText("A command set Node's memory limit to 8 GB. This repo's sandbox (2 CPU, 4 GB) gives its builds 3.2 GB.").waitFor();
  const link = inbox.getByRole("link", { name: "Change the sandbox size" });
  const href = await link.getAttribute("href");
  assert(href?.startsWith("/repos?open="), `the note links to the repo's settings: ${href}`);
  await capture("02-note-in-inbox", "main");
  await inbox.getByRole("button", { name: "Dismiss" }).click();
  await until(() => rows(`select count(*)::text from events where job = '${job}' and type = 'attention.dismissed'`), (v) => v === "1", "the dismissal is recorded");
  await row.waitFor({ state: "detached", timeout: 30_000 });
  await capture("03-note-dismissed", "main");
  note({ step: "note shown once nothing else asks, then dismissed", href });

  await until(() => rows(`select count(*)::text from events where job = '${job}' and type = 'turn.ended'`), (v) => v === "2", "turn 2 ends");
  const repeats = (await $`${db} cursors ${job}`.text()).trim();
  assert(repeats === "", `stream versions repeat for ${job}:\n${repeats}`);
  await $`${db} rebuild-check`.quiet();
  note({ step: "projections match a replay" });
  console.log(JSON.stringify({ ok: true, job, fact, evidence: dashboard.evidence }));
} finally {
  await dashboard.close();
}
