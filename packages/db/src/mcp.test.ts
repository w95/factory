import { actorOf, McpServerName, RepoFullName, SandboxId, SnapshotId, type TurnId } from "@factory/core";
import { describeDb, freshDatabase, NO_LIMIT, started, type TestDatabase } from "@factory/testing";
import { afterAll, beforeAll, beforeEach, expect, test } from "bun:test";
import { eq, sql } from "drizzle-orm";
import { randomUUID } from "node:crypto";
import { claimJob } from "./jobs";
import { llmTurnToken, turnOfLlmToken } from "./llm";
import { admitMcpCall, deleteMcpServer, enabledMcpServerNames, listMcpServers, mcpServersOfTurn, mcpTurnToken, openMcpUpstream, resealMcpServers, saveMcpServer, setMcpServerEnabled, settleMcpCall, turnOfMcpToken } from "./mcp";
import { migrate } from "./migrate";
import { createDatabase, type Database } from "./pool";
import { seedRepo } from "./repos";
import { mcpCalls, mcpServers } from "./schema";
import { sealingKeysFrom } from "./sealed";
import { loadTurnProgress, recordTurnFact, type TurnFact } from "./turns";

const keys = sealingKeysFrom({ FACTORY_ENCRYPTION_KEY: "a".repeat(32) });
const VALUE = "Bearer lin_api_3f9a1c77e2b04d5e";
const owner = actorOf("owner1");
const linear = McpServerName.parse("linear");
const draft = { name: linear, url: "https://mcp.linear.test/mcp", header: { name: "Authorization", value: VALUE }, allowedTools: ["search_issues"] };
const LIMITS = { callsPerTurn: 3, openCallsPerTurn: 2, openCallStaleMs: 60_000 };

describeDb("MCP servers on Postgres", () => {
  let database: TestDatabase;
  let pg: Database;
  beforeAll(async () => {
    database = await freshDatabase({ setup: migrate });
    pg = createDatabase(database.url, 4);
    await seedRepo(pg.db, RepoFullName.parse("acme/web"));
  });
  afterAll(async () => {
    await pg?.end();
    await database?.drop();
  });
  beforeEach(async () => {
    await pg.db.delete(mcpServers);
  });

  async function runningTurn(mcpServers?: McpServerName[]): Promise<TurnId> {
    const sandboxId = SandboxId.parse("sbx-mcpdb");
    const { turn } = await claimJob(pg.db, { source: "dashboard", externalId: randomUUID(), task: "t", repo: RepoFullName.parse("acme/web"), claimedBy: "owner", mcpServers }, NO_LIMIT).then(started);
    for (const fact of [
      { kind: "sandbox_reserved", name: "fx-mcpdb", recipeHash: null },
      { kind: "sandbox_attached", name: "fx-mcpdb", sandboxId, snapshotId: SnapshotId.parse("snp-mcpdb"), credential: "api_key" },
      { kind: "workspace_prepared", path: "/workspace/mcp", baseSha: "d".repeat(40), mode: "scratch" },
      { kind: "turn_started", runId: "trn-mcpdb", sandboxId, deadline: new Date(Date.now() + 3_600_000), credential: "api_key" },
    ] satisfies TurnFact[])
      await recordTurnFact(pg.db, await loadTurnProgress(pg.db, turn), fact);
    return turn;
  }

  test("a saved server is listed without its credential, which is sealed at rest and opens only for the gateway", async () => {
    expect(await saveMcpServer(pg.db, keys, draft, owner)).toMatchObject({ kind: "saved", server: { name: linear, headerName: "Authorization", enabled: true } });
    const listed = await listMcpServers(pg.db);
    expect(listed).toEqual([{ name: linear, url: draft.url, headerName: "Authorization", allowedTools: ["search_issues"], enabled: true, updatedAt: expect.any(Date) }]);
    const dump = await pg.db.execute(sql`select row_to_json(s)::text as row from mcp_servers s`);
    expect(JSON.stringify([listed, dump.rows])).not.toContain("lin_api_3f9a1c77e2b04d5e");
    expect(await openMcpUpstream(pg.db, keys, linear)).toEqual({ url: draft.url, header: draft.header, allowedTools: ["search_issues"] });
  });

  test("saving a name again replaces the server whole, and a sealed value moved to another name does not open", async () => {
    await saveMcpServer(pg.db, keys, draft, owner);
    await saveMcpServer(pg.db, keys, { name: linear, url: "https://other.test/mcp", header: null, allowedTools: null }, owner);
    expect(await openMcpUpstream(pg.db, keys, linear)).toEqual({ url: "https://other.test/mcp", header: null, allowedTools: null });
    await saveMcpServer(pg.db, keys, draft, owner);
    const [row] = await pg.db.select({ sealed: mcpServers.sealed }).from(mcpServers);
    const docs = McpServerName.parse("docs");
    await pg.db.insert(mcpServers).values({ name: docs, url: "https://docs.test", headerName: "Authorization", sealed: row!.sealed, updatedBy: owner });
    expect(openMcpUpstream(pg.db, keys, docs)).rejects.toThrow();
  });

  test("a server turned off is handed to no turn and opens for no call; a removed one is gone", async () => {
    await saveMcpServer(pg.db, keys, draft, owner);
    await saveMcpServer(pg.db, keys, { ...draft, name: McpServerName.parse("docs") }, owner);
    expect(await setMcpServerEnabled(pg.db, linear, false, owner)).toBe(true);
    expect(await enabledMcpServerNames(pg.db)).toEqual([McpServerName.parse("docs")]);
    expect(await openMcpUpstream(pg.db, keys, linear)).toBeNull();
    expect(await deleteMcpServer(pg.db, linear)).toBe(true);
    expect(await deleteMcpServer(pg.db, linear)).toBe(false);
    expect(await setMcpServerEnabled(pg.db, linear, true, owner)).toBe(false);
  });

  test("the factory keeps at most ten servers, and a save over an existing name still goes through", async () => {
    for (let i = 0; i < 10; i++) expect((await saveMcpServer(pg.db, keys, { ...draft, name: McpServerName.parse(`s${i}`) }, owner)).kind).toBe("saved");
    expect(await saveMcpServer(pg.db, keys, { ...draft, name: McpServerName.parse("one-more") }, owner)).toEqual({ kind: "too_many" });
    expect((await saveMcpServer(pg.db, keys, { ...draft, name: McpServerName.parse("s3"), url: "https://new.test" }, owner)).kind).toBe("saved");
  });

  test("a value sealed under the previous key is re-sealed under the current one", async () => {
    await saveMcpServer(pg.db, sealingKeysFrom({ FACTORY_ENCRYPTION_KEY: "b".repeat(32) }), draft, owner);
    const rotated = sealingKeysFrom({ FACTORY_ENCRYPTION_KEY: "a".repeat(32), FACTORY_ENCRYPTION_KEY_PREVIOUS: "b".repeat(32) });
    expect(await resealMcpServers(pg.db, rotated)).toEqual({ resealed: 1, current: 0 });
    expect(await resealMcpServers(pg.db, rotated)).toEqual({ resealed: 0, current: 1 });
    expect((await openMcpUpstream(pg.db, keys, linear))?.header?.value).toBe(VALUE);
  });

  test("an MCP token and a model token never open each other's route", async () => {
    const turn = await runningTurn();
    expect(turnOfMcpToken(keys, mcpTurnToken(keys, turn))).toBe(turn);
    expect(turnOfMcpToken(keys, llmTurnToken(keys, turn))).toBeNull();
    expect(turnOfLlmToken(keys, mcpTurnToken(keys, turn))).toBeNull();
    expect(turnOfMcpToken(keys, mcpTurnToken(keys, turn).replace(/^smt1/, "sft1"))).toBeNull();
    expect(turnOfMcpToken(sealingKeysFrom({ FACTORY_ENCRYPTION_KEY: "c".repeat(32) }), mcpTurnToken(keys, turn))).toBeNull();
  });

  test("a job's pick narrows the servers its turns are handed and the ones the gateway admits", async () => {
    const docs = McpServerName.parse("docs");
    await saveMcpServer(pg.db, keys, draft, owner);
    await saveMcpServer(pg.db, keys, { ...draft, name: docs }, owner);
    const [every, picked, none] = [await runningTurn(), await runningTurn([docs, McpServerName.parse("gone")]), await runningTurn([])];
    expect([await mcpServersOfTurn(pg.db, every), await mcpServersOfTurn(pg.db, picked), await mcpServersOfTurn(pg.db, none)]).toEqual([[docs, linear], [docs], []]);
    const call = (turn: TurnId, server: McpServerName) => admitMcpCall(pg.db, { id: randomUUID(), turn, server, method: "ping", tool: null, now: new Date() }, LIMITS);
    expect(await call(every, linear)).toEqual({ kind: "admitted" });
    expect(await call(picked, docs)).toEqual({ kind: "admitted" });
    expect(await call(picked, linear), "the turn's token does not open a server its job left out").toEqual({ kind: "refused", reason: "not_picked" });
    expect(await call(none, docs)).toEqual({ kind: "refused", reason: "not_picked" });
    await setMcpServerEnabled(pg.db, docs, false, owner);
    expect(await mcpServersOfTurn(pg.db, picked), "a picked server that is off is not handed out").toEqual([]);
  });

  test("admission holds a turn to its open calls and its total, and frees a slot when a call settles or goes stale", async () => {
    const turn = await runningTurn();
    const now = new Date();
    const call = (id: string, at = now) => admitMcpCall(pg.db, { id, turn, server: linear, method: "tools/call", tool: "search_issues", now: at }, LIMITS);
    expect(await call("a")).toEqual({ kind: "admitted" });
    expect(await call("b")).toEqual({ kind: "admitted" });
    expect(await call("c")).toEqual({ kind: "refused", reason: "too_many_open_calls" });
    expect(await settleMcpCall(pg.db, "a", { end: "answered", upstreamStatus: 200, now })).toBe(true);
    expect(await settleMcpCall(pg.db, "a", { end: "timeout", upstreamStatus: null, now })).toBe(false);
    expect(await call("c")).toEqual({ kind: "admitted" });
    expect(await call("d")).toEqual({ kind: "refused", reason: "too_many_calls" });
    expect((await pg.db.select().from(mcpCalls).where(eq(mcpCalls.id, "a")))[0]).toMatchObject({ end: "answered", upstreamStatus: 200 });

    const other = await runningTurn();
    const old = new Date(now.getTime() - 5 * 60_000);
    const stale = (id: string, at: Date) => admitMcpCall(pg.db, { id, turn: other, server: linear, method: "ping", tool: null, now: at }, LIMITS);
    expect(await stale("e", old)).toEqual({ kind: "admitted" });
    expect(await stale("f", old)).toEqual({ kind: "admitted" });
    expect(await stale("g", now), "two calls left open by a dead process no longer hold the slots").toEqual({ kind: "admitted" });
    expect(await admitMcpCall(pg.db, { id: "h", turn: "turn_unknown" as TurnId, server: linear, method: "ping", tool: null, now }, LIMITS)).toEqual({ kind: "refused", reason: "unknown_turn" });
  });
});
