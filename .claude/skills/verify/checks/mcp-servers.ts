import { $ } from "bun";
import { mcpTurnToken, sealingKeysFrom } from "@factory/db";
import { readFileSync, realpathSync } from "node:fs";
import { join } from "node:path";
import { openDashboard } from "../scripts/drive";

const REPO_ROOT = join(import.meta.dir, "../../../..");
const RUN_DIR = realpathSync(process.env.VERIFY_RUN_DIR ?? join(REPO_ROOT, ".verify/current"));
const BRIDGE = join(REPO_ROOT, "packages/driver/dist/mcp-bridge.mjs");
const db = join(import.meta.dir, "../scripts/db.sh");
const CREDENTIAL = "Bearer verify-mcp-credential-7c1e";
const NAME = "verify-docs";

const runEnv = Object.fromEntries(
  readFileSync(join(RUN_DIR, "env"), "utf8")
    .split("\n")
    .filter((line) => line.includes("="))
    .map((line) => [line.slice(0, line.indexOf("=")), line.slice(line.indexOf("=") + 1)]),
) as Record<string, string> as Record<"VERIFY_BASE_URL" | "FACTORY_ENCRYPTION_KEY" | "FACTORY_LOCAL_SANDBOX_ROOT", string>;
const rows = async (query: string) => (await $`${db} rows ${query}`.text()).trim();

interface Seen {
  authorization: string | null;
  cookie: string | null;
  method: string;
}
const seen: Seen[] = [];
const upstream = Bun.serve({
  port: 0,
  hostname: "127.0.0.1",
  async fetch(request) {
    const message = (await request.json()) as { id?: number; method: string; params?: { name?: string } };
    seen.push({ authorization: request.headers.get("authorization"), cookie: request.headers.get("cookie"), method: message.method });
    if (message.id === undefined) return new Response(null, { status: 202 });
    const result =
      message.method === "initialize"
        ? { protocolVersion: "2025-06-18", capabilities: { tools: {} }, serverInfo: { name: "verify-upstream", version: "1" } }
        : message.method === "tools/list"
          ? { tools: ["search_docs", "delete_docs"].map((name) => ({ name, inputSchema: { type: "object" } })) }
          : { content: [{ type: "text", text: `called ${message.params?.name}` }] };
    return Response.json({ jsonrpc: "2.0", id: message.id, result });
  },
});

/** One session of the bundle the driver starts for the agent: every line in, every answer out. */
async function bridge(turn: string, messages: object[]): Promise<{ id: number; result?: Record<string, unknown>; error?: { code: number; message: string } }[]> {
  const token = mcpTurnToken(sealingKeysFrom({ FACTORY_ENCRYPTION_KEY: runEnv.FACTORY_ENCRYPTION_KEY }), turn as never);
  const child = Bun.spawn(["node", BRIDGE], {
    stdin: "pipe",
    stdout: "pipe",
    stderr: "inherit",
    env: { PATH: process.env.PATH ?? "", FACTORY_MCP_URL: `${runEnv.VERIFY_BASE_URL}/api/mcp/${NAME}`, FACTORY_MCP_TOKEN: token },
  });
  for (const message of messages) child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", ...message })}\n`);
  await child.stdin.end();
  const out = await new Response(child.stdout).text();
  await child.exited;
  return out
    .split("\n")
    .filter(Boolean)
    .map((line) => JSON.parse(line))
    .sort((a, b) => a.id - b.id);
}

const dashboard = await openDashboard("mcp-servers");
const { page, note, capture } = dashboard;
const failures: string[] = [];
const expect = (ok: boolean, what: string, fact: Record<string, unknown> = {}) => {
  note({ check: what, ok, ...fact });
  if (!ok) failures.push(what);
};
const serverRow = () => rows(`select url || '|' || coalesce(header_name, '-') || '|' || coalesce(allowed_tools::text, 'all') || '|' || enabled from mcp_servers where name = '${NAME}'`);
const notice = () => page.getByRole("main").getByRole("status").first().innerText();

async function fill(values: { url: string; headerValue?: string }) {
  await page.goto("/settings/mcp");
  await page.getByRole("textbox", { name: "Name" }).fill(NAME);
  await page.getByRole("textbox", { name: "URL" }).fill(values.url);
  await page.getByRole("textbox", { name: "Credential header" }).fill("Authorization");
  await page.getByRole("textbox", { name: "Header value" }).fill(values.headerValue ?? "");
  await page.getByRole("textbox", { name: "Allowed tools" }).fill("search_docs");
  await page.getByRole("button", { name: "Save server" }).click();
}

try {
  await $`${db} rows ${"select 1"}`.quiet();
  const url = `http://127.0.0.1:${upstream.port}/mcp`;

  await page.goto("/settings");
  await page.getByRole("link", { name: "MCP servers" }).first().click();
  await page.waitForURL(/\/settings\/mcp$/);
  if (await page.getByRole("button", { name: `Remove ${NAME}` }).count()) {
    await page.getByRole("button", { name: `Remove ${NAME}` }).click();
    await page.getByRole("alertdialog").getByRole("button", { name: "Remove" }).click();
    await page.waitForURL(/result=removed/);
  }
  await page.getByText("No MCP server yet. Add one below.").waitFor();
  await capture("01-empty", "main");

  await fill({ url: "http://mcp.example.com/mcp", headerValue: CREDENTIAL });
  await page.getByText("URL: expected an https URL.").waitFor();
  await fill({ url });
  await page.getByText(/A credential needs both the header name and its value/).waitFor();
  await capture("02-refused", "main");
  expect((await rows("select count(*) from mcp_servers")) === "0", "a refused save writes no row");

  await fill({ url, headerValue: CREDENTIAL });
  await page.waitForURL(/result=saved/);
  expect((await notice()).startsWith(`${NAME} saved.`), "the page says the server was saved", { notice: await notice() });
  const row = page.getByRole("list", { name: "MCP servers" }).getByRole("listitem").filter({ hasText: NAME });
  await row.waitFor();
  await capture("03-saved", "main");
  expect((await serverRow()) === `${url}|Authorization|["search_docs"]|true`, "the row holds the URL, header name and allowed tool, enabled", { row: await serverRow() });
  const stored = await rows("select row_to_json(s)::text from mcp_servers s");
  expect(!stored.includes("verify-mcp-credential") && !(await page.content()).includes("verify-mcp-credential"), "neither the row nor the page holds the credential in the clear");

  const startJob = async (pick: boolean) => {
    await page.goto("/");
    await page.getByRole("textbox", { name: "Task" }).fill(`verify mcp ${pick ? "picked" : "left out"} ${new Date().toISOString()}`);
    await page.getByRole("button", { name: /^MCP servers/ }).click();
    const item = page.getByRole("menuitemcheckbox", { name: NAME });
    expect((await item.getAttribute("aria-checked")) === "true", "the composer's MCP menu lists the server, on");
    if (!pick) await item.click();
    await capture(pick ? "03b-composer-picked" : "03c-composer-left-out", "main");
    await page.keyboard.press("Escape");
    await page.getByRole("button", { name: "Start job" }).click();
    await page.waitForURL(/\/jobs\/[^/]+$/);
    const started = decodeURIComponent(new URL(page.url()).pathname.split("/").at(-1) ?? "");
    await page.getByRole("list", { name: "Activity log" }).getByText("Turn 1 started").waitFor({ timeout: 60_000 });
    return { job: started, turn: await rows(`select id from turns where job = '${started}' order by requested_at limit 1`) };
  };
  const inputOf = (id: string) => JSON.parse(readFileSync(join(runEnv.FACTORY_LOCAL_SANDBOX_ROOT, "factory/turns", id, "input.json"), "utf8")) as { mcp?: { base_url: string; token: string | null; servers: string[] } };

  const without = await startJob(false);
  expect((await rows(`select mcp_servers::text from jobs where id = '${without.job}'`)) === "[]", "a job started with the server unchecked stores an empty pick");
  expect(inputOf(without.turn).mcp === undefined, "its turn's input names no gateway");
  const [leftOut] = await bridge(without.turn, [{ id: 1, method: "tools/list" }]);
  expect(leftOut?.error !== undefined && seen.length === 0, "its turn's token does not open the server it left out", { leftOut });

  const { job, turn } = await startJob(true);
  expect((await rows(`select mcp_servers::text from jobs where id = '${job}'`)) === `["${NAME}"]`, "a job started with the server checked stores the pick");
  const input = inputOf(turn);
  expect(
    input.mcp?.token === null && Bun.deepEquals(input.mcp.servers, [NAME]) && new URL(input.mcp.base_url).port === new URL(runEnv.VERIFY_BASE_URL).port && new URL(input.mcp.base_url).pathname === "/api/mcp",
    "the running turn's input names the gateway and the server, and the driver has taken the token out",
    { mcp: input.mcp },
  );

  const [initialized, listed, allowed, refused] = await bridge(turn, [
    { id: 1, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "verify", version: "1" } } },
    { method: "notifications/initialized" },
    { id: 2, method: "tools/list" },
    { id: 3, method: "tools/call", params: { name: "search_docs", arguments: {} } },
    { id: 4, method: "tools/call", params: { name: "delete_docs", arguments: {} } },
  ]);
  expect((initialized?.result?.serverInfo as { name?: string } | undefined)?.name === "verify-upstream", "the bridge reaches the upstream through the gateway", { initialized });
  expect(Bun.deepEquals((listed?.result?.tools as { name: string }[] | undefined)?.map((tool) => tool.name), ["search_docs"]), "tools/list shows only the allowed tool", { listed });
  expect(JSON.stringify(allowed?.result).includes("called search_docs"), "an allowed tool call is answered by the upstream", { allowed });
  expect(refused?.error !== undefined, "a tool off the list is refused", { refused });
  expect(seen.filter((request) => request.method === "tools/call").length === 1, "the refused call never reached the upstream", { seen });
  expect(seen.length > 0 && seen.every((request) => request.authorization === CREDENTIAL && request.cookie === null), "every forwarded request carries the stored credential and no cookie");
  const ledger = await rows(`select string_agg(method || ':' || coalesce(tool, '-') || ':' || coalesce(end_reason, 'open'), ',' order by started_at, method) from mcp_calls where turn_id = '${turn}'`);
  expect(ledger.includes("tools/call:search_docs:answered") && !ledger.includes("delete_docs") && !ledger.includes(":open"), "the ledger holds the forwarded calls, all settled, and not the refused one", { ledger });

  const anonymous = await fetch(`${runEnv.VERIFY_BASE_URL}/api/mcp/${NAME}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }), redirect: "manual" });
  expect(anonymous.status === 401, "the gateway answers 401 without a turn token, not a sign-in redirect", { status: anonymous.status });

  await page.goto("/settings/mcp");
  await page.getByRole("button", { name: `Turn ${NAME} off` }).click();
  await page.waitForURL(/result=turned_off/);
  await capture("04-turned-off", "main");
  expect((await serverRow()).endsWith("|false"), "the row is disabled");
  const [whileOff] = await bridge(turn, [{ id: 1, method: "tools/list" }]);
  expect(whileOff?.error !== undefined, "a running turn loses a server that is turned off", { whileOff });
  await page.getByRole("button", { name: `Turn ${NAME} on` }).click();
  await page.waitForURL(/result=turned_on/);

  await page.goto(`/jobs/${encodeURIComponent(job)}`);
  await page.getByRole("list", { name: "Activity log" }).getByText(/Turn 1 ended/).waitFor({ timeout: 600_000 });
  const before = seen.length;
  const [afterEnd] = await bridge(turn, [{ id: 1, method: "tools/list" }]);
  expect(afterEnd?.error !== undefined && seen.length === before, "once the turn has ended its token opens nothing", { afterEnd });
  const repeats = (await $`${db} cursors ${job}`.text()).trim();
  expect(repeats === "", "no stream version repeats for the job");

  await page.goto("/settings/mcp");
  await page.getByRole("button", { name: `Remove ${NAME}` }).click();
  await page.getByRole("alertdialog").getByRole("button", { name: "Remove" }).click();
  await page.waitForURL(/result=removed/);
  await page.getByText("No MCP server yet. Add one below.").waitFor();
  await capture("05-removed", "main");
  expect((await rows("select count(*) from mcp_servers")) === "0", "removing deletes the row and its credential");
  await $`${db} rebuild-check`.quiet();

  if (failures.length) throw new Error(`failed: ${failures.join("; ")}`);
  console.log(JSON.stringify({ ok: true, job, turn, evidence: dashboard.evidence }));
} finally {
  if ((await rows("select count(*) from mcp_servers").catch(() => "0")) !== "0") console.error(`mcp-servers: ${NAME} is still saved; remove it on /settings/mcp`);
  upstream.stop(true);
  await dashboard.close();
}
