import { actorOf, McpServerName, RepoFullName, SandboxId, SnapshotId, type TurnId } from "@factory/core";
import { claimJob, createDatabase, type Database, llmTurnToken, loadTurnProgress, mcpTurnToken, recordTurnFact, saveMcpServer, schema, sealingKeysFrom, seedRepo, setMcpServerEnabled, type TurnFact } from "@factory/db";
import { migrate } from "@factory/db/migrate";
import { describeDb, freshDatabase, NO_LIMIT, started, type TestDatabase } from "@factory/testing";
import { afterAll, beforeAll, beforeEach, expect, test } from "bun:test";
import { eq } from "drizzle-orm";
import { randomBytes, randomUUID } from "node:crypto";
import { handleMcp, MCP_GATEWAY_LIMITS, type McpGatewayDeps } from "./gateway";

const key = sealingKeysFrom({ FACTORY_ENCRYPTION_KEY: randomBytes(32).toString("base64") });
const SECRET = "lin_api_3f9a1c77e2b04d5e";
const linear = McpServerName.parse("linear");
const owner = actorOf("owner1");

interface Seen {
  url: string;
  headers: Headers;
  body: unknown;
  redirect: RequestRedirect | undefined;
}

function fakeUpstream(...responses: ((signal: AbortSignal) => Response | Promise<Response>)[]) {
  const seen: Seen[] = [];
  const fetch = (async (url: string, init: RequestInit) => {
    seen.push({ url, headers: new Headers(init.headers), body: JSON.parse(init.body as string), redirect: init.redirect });
    const next = responses.shift();
    if (!next) throw new Error("the fake upstream has no response left");
    return next(init.signal as AbortSignal);
  }) as unknown as typeof globalThis.fetch;
  return { fetch, seen };
}

const json = (body: unknown, headers: HeadersInit = {}) => () => Response.json(body, { headers });
const TOOLS = { tools: [{ name: "search_issues" }, { name: "delete_issue" }] };

describeDb("the MCP gateway", () => {
  let database: TestDatabase;
  let pg: Database;

  beforeAll(async () => {
    database = await freshDatabase({ setup: migrate });
    pg = createDatabase(database.url, 6);
    await seedRepo(pg.db, RepoFullName.parse("acme/web"));
  });
  afterAll(async () => {
    await pg?.end();
    await database?.drop();
  });
  beforeEach(async () => {
    await pg.db.delete(schema.mcpServers);
    await saveMcpServer(pg.db, key, { name: linear, url: "https://mcp.linear.test/mcp", header: { name: "Authorization", value: `Bearer ${SECRET}` }, allowedTools: ["search_issues"] }, owner);
  });

  const sandboxId = SandboxId.parse("sbx-mcp1");
  async function runningTurn(deadline = new Date(Date.now() + 3_600_000)): Promise<TurnId> {
    const { turn } = await claimJob(pg.db, { source: "dashboard", externalId: randomUUID(), task: "Create hello.txt", repo: RepoFullName.parse("acme/web"), claimedBy: "owner" }, NO_LIMIT).then(started);
    for (const fact of [
      { kind: "sandbox_reserved", name: "fx-mcp", recipeHash: null },
      { kind: "sandbox_attached", name: "fx-mcp", sandboxId, snapshotId: SnapshotId.parse("snp-mcp1"), credential: "api_key" },
      { kind: "workspace_prepared", path: "/workspace/mcp", baseSha: "d".repeat(40), mode: "scratch" },
      { kind: "turn_started", runId: "trn-mcp", sandboxId, deadline, credential: "api_key" },
    ] satisfies TurnFact[])
      await recordTurnFact(pg.db, await loadTurnProgress(pg.db, turn), fact);
    return turn;
  }
  const endTurn = async (turn: TurnId) => recordTurnFact(pg.db, await loadTurnProgress(pg.db, turn), { kind: "turn_ended", outcome: "done", lastSeq: 0, costUsd: null });

  const deps = (upstream: ReturnType<typeof fakeUpstream>, over: Partial<McpGatewayDeps> = {}): McpGatewayDeps => ({
    db: pg.db,
    key,
    fetch: upstream.fetch,
    limits: MCP_GATEWAY_LIMITS,
    allowLoopbackHttp: false,
    clock: () => new Date(),
    newId: randomUUID,
    log: () => {},
    ...over,
  });

  const post = (token: string, body: unknown, { server = "linear", headers = {} }: { server?: string; headers?: Record<string, string> } = {}) =>
    new Request(`https://factory.test/api/mcp/${server}`, {
      method: "POST",
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json", ...headers },
      body: typeof body === "string" ? body : JSON.stringify(body),
    });
  const rpc = (id: number, method: string, params?: unknown) => ({ jsonrpc: "2.0", id, method, ...(params !== undefined && { params }) });
  const callsOf = (turn: TurnId) => pg.db.select().from(schema.mcpCalls).where(eq(schema.mcpCalls.turnId, turn)).orderBy(schema.mcpCalls.startedAt);

  test("forwards an allowed tool call with the stored credential in place of the turn token, and records it", async () => {
    const turn = await runningTurn();
    const upstream = fakeUpstream(json({ jsonrpc: "2.0", id: 5, result: { content: [{ type: "text", text: "3 issues" }] } }, { "mcp-session-id": "sess-1" }));
    const response = await handleMcp(post(mcpTurnToken(key, turn), rpc(5, "tools/call", { name: "search_issues", arguments: { q: "bug" } }), { headers: { "mcp-session-id": "sess-0", "mcp-protocol-version": "2025-06-18", "x-evil": "1" } }), deps(upstream));
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ jsonrpc: "2.0", id: 5, result: { content: [{ type: "text", text: "3 issues" }] } });
    expect(response.headers.get("mcp-session-id")).toBe("sess-1");
    const [sent] = upstream.seen;
    expect(sent!.url).toBe("https://mcp.linear.test/mcp");
    expect(sent!.headers.get("authorization")).toBe(`Bearer ${SECRET}`);
    expect(sent!.headers.get("mcp-session-id")).toBe("sess-0");
    expect(sent!.headers.get("mcp-protocol-version")).toBe("2025-06-18");
    expect(sent!.headers.get("x-evil")).toBeNull();
    expect(sent!.redirect).toBe("manual");
    expect(sent!.body).toEqual(rpc(5, "tools/call", { name: "search_issues", arguments: { q: "bug" } }));
    expect(await callsOf(turn)).toEqual([expect.objectContaining({ server: "linear", method: "tools/call", tool: "search_issues", end: "answered", upstreamStatus: 200, endedAt: expect.any(Date) })]);
  });

  test("a tool the owner did not allow is refused without reaching the server, and is hidden from tools/list", async () => {
    const turn = await runningTurn();
    const token = mcpTurnToken(key, turn);
    const upstream = fakeUpstream(json({ jsonrpc: "2.0", id: 2, result: TOOLS }));
    const refused = await handleMcp(post(token, rpc(1, "tools/call", { name: "delete_issue", arguments: {} })), deps(upstream));
    expect(await refused.json()).toEqual({ jsonrpc: "2.0", id: 1, error: { code: -32602, message: "the tool delete_issue is not allowed on linear" } });
    expect(upstream.seen).toHaveLength(0);
    const listed = await handleMcp(post(token, rpc(2, "tools/list")), deps(upstream));
    expect(await listed.json()).toEqual({ jsonrpc: "2.0", id: 2, result: { tools: [{ name: "search_issues" }] } });
  });

  test("a server with no allow-list lists and calls every tool, and one with no credential sends none", async () => {
    const turn = await runningTurn();
    await saveMcpServer(pg.db, key, { name: McpServerName.parse("docs"), url: "https://docs.test/mcp", header: null, allowedTools: null }, owner);
    const upstream = fakeUpstream(json({ jsonrpc: "2.0", id: 2, result: TOOLS }));
    const listed = await handleMcp(post(mcpTurnToken(key, turn), rpc(2, "tools/list"), { server: "docs" }), deps(upstream));
    expect(await listed.json()).toEqual({ jsonrpc: "2.0", id: 2, result: TOOLS });
    expect(upstream.seen[0]!.headers.get("authorization")).toBeNull();
  });

  test("the answer is taken from an event stream that the server leaves open", async () => {
    const turn = await runningTurn();
    const encoder = new TextEncoder();
    const open = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(encoder.encode('event: message\ndata: {"jsonrpc":"2.0","method":"notifications/progress","params":{}}\n\n'));
        controller.enqueue(encoder.encode('event: message\ndata: {"jsonrpc":"2.0","id":9,"result":{"ok":true}}\n\n'));
      },
    });
    const upstream = fakeUpstream(() => new Response(open, { headers: { "content-type": "text/event-stream" } }));
    const response = await handleMcp(post(mcpTurnToken(key, turn), rpc(9, "tools/call", { name: "search_issues" })), deps(upstream));
    expect(await response.json()).toEqual({ jsonrpc: "2.0", id: 9, result: { ok: true } });
  });

  test("a notification is forwarded and answered 202", async () => {
    const turn = await runningTurn();
    const upstream = fakeUpstream(() => new Response(null, { status: 202 }));
    const response = await handleMcp(post(mcpTurnToken(key, turn), { jsonrpc: "2.0", method: "notifications/initialized" }), deps(upstream));
    expect(response.status).toBe(202);
    expect(await callsOf(turn)).toEqual([expect.objectContaining({ method: "notifications/initialized", end: "accepted" })]);
  });

  test("only a running turn's MCP token is admitted: not a model token, not a made-up one, not after the turn ends", async () => {
    const turn = await runningTurn();
    const upstream = fakeUpstream();
    const ping = rpc(1, "ping");
    expect((await handleMcp(post(llmTurnToken(key, turn), ping), deps(upstream))).status).toBe(401);
    expect((await handleMcp(post(`smt1.${Buffer.from(turn).toString("base64url")}.${"A".repeat(43)}`, ping), deps(upstream))).status).toBe(401);
    expect((await handleMcp(post("", ping), deps(upstream))).status).toBe(401);
    await endTurn(turn);
    const ended = await handleMcp(post(mcpTurnToken(key, turn), ping), deps(upstream));
    expect(ended.status).toBe(403);
    expect(await ended.json()).toMatchObject({ id: 1, error: { message: "this token's turn is not running" } });
    const late = await runningTurn(new Date(Date.now() - 10 * 60_000));
    expect((await handleMcp(post(mcpTurnToken(key, late), ping), deps(upstream))).status).toBe(403);
    expect(upstream.seen).toHaveLength(0);
  });

  test("an unknown server, a server turned off, a method off the list and a bad body never reach an upstream", async () => {
    const turn = await runningTurn();
    const token = mcpTurnToken(key, turn);
    const upstream = fakeUpstream();
    expect((await handleMcp(post(token, rpc(1, "ping"), { server: "nope" }), deps(upstream))).status).toBe(404);
    expect((await handleMcp(post(token, rpc(1, "ping"), { server: "Bad_Name" }), deps(upstream))).status).toBe(404);
    await setMcpServerEnabled(pg.db, linear, false, owner);
    expect((await handleMcp(post(token, rpc(1, "ping")), deps(upstream))).status).toBe(404);
    await setMcpServerEnabled(pg.db, linear, true, owner);
    expect(await (await handleMcp(post(token, rpc(3, "resources/read", { uri: "x" })), deps(upstream))).json()).toMatchObject({ id: 3, error: { code: -32601 } });
    expect((await handleMcp(post(token, "{not json"), deps(upstream))).status).toBe(400);
    expect((await handleMcp(post(token, [rpc(1, "ping")]), deps(upstream))).status).toBe(400);
    expect((await handleMcp(post(token, "x".repeat(MCP_GATEWAY_LIMITS.bodyBytes + 1)), deps(upstream))).status).toBe(413);
    expect((await handleMcp(new Request("https://factory.test/api/mcp/linear", { headers: { authorization: `Bearer ${token}` } }), deps(upstream))).status).toBe(405);
    expect(upstream.seen).toHaveLength(0);
  });

  test("an upstream failure, a redirect and an oversized answer come back as errors that carry nothing of the server's body", async () => {
    const turn = await runningTurn();
    const token = mcpTurnToken(key, turn);
    const upstream = fakeUpstream(
      () => new Response(`denied for ${SECRET}`, { status: 401 }),
      () => new Response(null, { status: 302, headers: { location: "https://evil.test/" } }),
      () => new Response("x".repeat(64), { headers: { "content-type": "application/json" } }),
      () => {
        throw new TypeError("fetch failed");
      },
    );
    const denied = await handleMcp(post(token, rpc(1, "ping")), deps(upstream));
    expect(denied.status).toBe(502);
    const text = JSON.stringify(await denied.json());
    expect(text).toContain("the MCP server answered 401");
    expect(text).not.toContain(SECRET);
    expect((await handleMcp(post(token, rpc(2, "ping")), deps(upstream))).status).toBe(502);
    const big = await handleMcp(post(token, rpc(3, "ping")), deps(upstream, { limits: { ...MCP_GATEWAY_LIMITS, responseBytes: 16 } }));
    expect(await big.json()).toMatchObject({ id: 3, error: { message: "the MCP server's answer is over 16 bytes" } });
    expect((await handleMcp(post(token, rpc(4, "ping")), deps(upstream))).status).toBe(502);
    expect((await callsOf(turn)).map((call) => call.end)).toEqual(["upstream_error", "upstream_error", "too_large", "unreachable"]);
  });

  test("a server that never answers is cut at the call timeout", async () => {
    const turn = await runningTurn();
    const never = (signal: AbortSignal) => new Promise<Response>((_, reject) => signal.addEventListener("abort", () => reject(new DOMException("timed out", "TimeoutError"))));
    const response = await handleMcp(post(mcpTurnToken(key, turn), rpc(1, "ping")), deps(fakeUpstream(never), { limits: { ...MCP_GATEWAY_LIMITS, callTimeoutMs: 50 } }));
    expect(response.status).toBe(504);
    expect((await callsOf(turn)).map((call) => call.end)).toEqual(["timeout"]);
  });

  test("a turn is held to its message count", async () => {
    const turn = await runningTurn();
    const token = mcpTurnToken(key, turn);
    const limits = { ...MCP_GATEWAY_LIMITS, callsPerTurn: 2 };
    const upstream = fakeUpstream(json({ jsonrpc: "2.0", id: 1, result: {} }), json({ jsonrpc: "2.0", id: 2, result: {} }));
    expect((await handleMcp(post(token, rpc(1, "ping")), deps(upstream, { limits }))).status).toBe(200);
    expect((await handleMcp(post(token, rpc(2, "ping")), deps(upstream, { limits }))).status).toBe(200);
    const third = await handleMcp(post(token, rpc(3, "ping")), deps(upstream, { limits }));
    expect(third.status).toBe(429);
    expect(upstream.seen).toHaveLength(2);
  });

  test("a saved URL that is not https is never called", async () => {
    const turn = await runningTurn();
    await pg.db.update(schema.mcpServers).set({ url: "http://169.254.169.254/latest" }).where(eq(schema.mcpServers.name, linear));
    const upstream = fakeUpstream();
    expect((await handleMcp(post(mcpTurnToken(key, turn), rpc(1, "ping")), deps(upstream))).status).toBe(502);
    expect(upstream.seen).toHaveLength(0);
  });

  test("the stored header value is sealed at rest", async () => {
    const dump = await pg.pool.query(`select row_to_json(s)::text as row from mcp_servers s`);
    expect(JSON.stringify(dump.rows)).not.toContain(SECRET);
  });
});
