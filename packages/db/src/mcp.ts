import { type ActorId, HARD_DEADLINE_GRACE_MS, type McpAllowedTools, type McpAuthHeader, type McpServerName, MCP_LIMITS, type TurnId } from "@factory/core";
import { and, asc, eq, gt, isNull, sql } from "drizzle-orm";
import type { Db, Queryable, Tx } from "./pool";
import { jobs, type McpCallEnd, mcpCalls, mcpServers, turns } from "./schema";
import { needsReseal, type SealingKeys, seal, unseal } from "./sealed";
import { turnTokens } from "./turn-token";

export type { McpCallEnd } from "./schema";

const tokens = turnTokens("smt1", "factory/mcp-turn-token/v1");

/**
 * The turn's credential for the MCP gateway. Its key is derived apart from the model token's, so it never opens the
 * model proxy: a turn on a stored provider key holds this token and still cannot spend the server's Anthropic key.
 */
export const mcpTurnToken = (keys: SealingKeys, turn: TurnId): string => tokens.mint(keys, turn);
export const turnOfMcpToken = (keys: SealingKeys, presented: string): TurnId | null => tokens.turnOf(keys, presented);

/** The associated data binds a sealed header value to its server, so a ciphertext copied to another row fails to open. */
const purposeOf = (name: McpServerName) => `mcp-server:${name}`;

/** What anyone but the gateway may know of a server: never the header's value, sealed or not. */
export interface McpServerInfo {
  name: McpServerName;
  url: string;
  headerName: string | null;
  allowedTools: McpAllowedTools;
  enabled: boolean;
  updatedAt: Date;
}

export interface McpServerDraft {
  name: McpServerName;
  url: string;
  header: McpAuthHeader | null;
  allowedTools: McpAllowedTools;
}

const info = { name: mcpServers.name, url: mcpServers.url, headerName: mcpServers.headerName, allowedTools: mcpServers.allowedTools, enabled: mcpServers.enabled, updatedAt: mcpServers.updatedAt };

export type SaveMcpServerResult = { kind: "saved"; server: McpServerInfo } | { kind: "too_many" };

/** Adds a server, or replaces the one of that name whole, credential included. Saving the same draft again converges on the same row. */
export async function saveMcpServer(db: Db, keys: SealingKeys, draft: McpServerDraft, by: ActorId): Promise<SaveMcpServerResult> {
  return db.transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended('mcp_servers', 0))`);
    const names = await tx.select({ name: mcpServers.name }).from(mcpServers);
    if (names.length >= MCP_LIMITS.servers && !names.some((row) => row.name === draft.name)) return { kind: "too_many" } as const;
    const row = {
      url: draft.url,
      headerName: draft.header?.name ?? null,
      sealed: draft.header ? seal(keys, purposeOf(draft.name), draft.header.value) : null,
      allowedTools: draft.allowedTools,
      updatedBy: by,
      updatedAt: new Date(),
    };
    const [server] = await tx
      .insert(mcpServers)
      .values({ name: draft.name, ...row })
      .onConflictDoUpdate({ target: mcpServers.name, set: row })
      .returning(info);
    if (!server) throw new Error(`the MCP server ${draft.name} was not written`);
    return { kind: "saved", server } as const;
  });
}

export async function setMcpServerEnabled(db: Queryable, name: McpServerName, enabled: boolean, by: ActorId): Promise<boolean> {
  const updated = await db.update(mcpServers).set({ enabled, updatedBy: by, updatedAt: new Date() }).where(eq(mcpServers.name, name)).returning({ name: mcpServers.name });
  return updated.length === 1;
}

export async function deleteMcpServer(db: Queryable, name: McpServerName): Promise<boolean> {
  const deleted = await db.delete(mcpServers).where(eq(mcpServers.name, name)).returning({ name: mcpServers.name });
  return deleted.length === 1;
}

export const listMcpServers = (db: Queryable): Promise<McpServerInfo[]> => db.select(info).from(mcpServers).orderBy(asc(mcpServers.name));

export async function enabledMcpServerNames(db: Queryable): Promise<McpServerName[]> {
  const rows = await db.select({ name: mcpServers.name }).from(mcpServers).where(eq(mcpServers.enabled, true)).orderBy(asc(mcpServers.name));
  return rows.map((row) => row.name);
}

/** The pick of the turn's job: null is every server that is on. */
async function pickedMcpServers(db: Queryable, turn: TurnId): Promise<McpServerName[] | null> {
  const [row] = await db.select({ picked: jobs.mcpServers }).from(turns).innerJoin(jobs, eq(jobs.id, turns.job)).where(eq(turns.id, turn));
  return row?.picked ?? null;
}

/** The servers a turn that starts now is handed: the ones that are on, narrowed to its job's pick. */
export async function mcpServersOfTurn(db: Queryable, turn: TurnId): Promise<McpServerName[]> {
  const [enabled, picked] = await Promise.all([enabledMcpServerNames(db), pickedMcpServers(db, turn)]);
  return picked ? enabled.filter((name) => picked.includes(name)) : enabled;
}

export interface McpUpstream {
  url: string;
  header: McpAuthHeader | null;
  allowedTools: McpAllowedTools;
}

/** For the gateway route only; lint keeps the rest of apps/web from importing it. Null for a server that is unknown or turned off. */
export async function openMcpUpstream(db: Queryable, keys: SealingKeys, name: McpServerName): Promise<McpUpstream | null> {
  const [row] = await db
    .select({ url: mcpServers.url, headerName: mcpServers.headerName, sealed: mcpServers.sealed, allowedTools: mcpServers.allowedTools })
    .from(mcpServers)
    .where(and(eq(mcpServers.name, name), eq(mcpServers.enabled, true)));
  if (!row) return null;
  const header = row.headerName !== null && row.sealed !== null ? { name: row.headerName, value: unseal(keys, purposeOf(name), row.sealed) } : null;
  return { url: row.url, header, allowedTools: row.allowedTools };
}

export async function resealMcpServers(db: Queryable, keys: SealingKeys): Promise<{ resealed: number; current: number }> {
  const rows = await db.select({ name: mcpServers.name, sealed: mcpServers.sealed }).from(mcpServers);
  let resealed = 0;
  for (const row of rows) {
    if (row.sealed === null || !needsReseal(keys, row.sealed)) continue;
    const purpose = purposeOf(row.name);
    const updated = await db
      .update(mcpServers)
      .set({ sealed: seal(keys, purpose, unseal(keys, purpose, row.sealed)) })
      .where(and(eq(mcpServers.name, row.name), eq(mcpServers.sealed, row.sealed)))
      .returning({ name: mcpServers.name });
    if (updated.length !== 1) throw new Error(`the MCP server ${row.name} changed while it was being re-sealed; run reseal again`);
    resealed++;
  }
  return { resealed, current: rows.length - resealed };
}

export type McpRefusal = "unknown_turn" | "not_running" | "expired" | "not_picked" | "too_many_calls" | "too_many_open_calls";
export type McpAdmission = { kind: "admitted" } | { kind: "refused"; reason: McpRefusal };

export interface McpCallRequest {
  id: string;
  turn: TurnId;
  server: McpServerName;
  method: string;
  tool: string | null;
  now: Date;
}

export interface McpCallLimits {
  callsPerTurn: number;
  openCallsPerTurn: number;
  /** A call still open after this long belongs to a process that died, and no longer holds a slot. */
  openCallStaleMs: number;
}

const lockTurnMcp = (tx: Tx, turn: TurnId) => tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`mcp:${turn}`}, 0))`);

/**
 * Admits a message while its turn runs and is under its limits, and opens its ledger row. Admissions of one turn are
 * serialized, so two calls racing for the last slot cannot both take it.
 */
export async function admitMcpCall(db: Db, call: McpCallRequest, limits: McpCallLimits): Promise<McpAdmission> {
  return db.transaction(async (tx) => {
    await lockTurnMcp(tx, call.turn);
    const [turn] = await tx.select({ state: turns.state, deadline: turns.deadline }).from(turns).where(eq(turns.id, call.turn));
    if (!turn) return refused("unknown_turn");
    if (turn.state !== "running") return refused("not_running");
    if (!turn.deadline || call.now.getTime() >= turn.deadline.getTime() + HARD_DEADLINE_GRACE_MS) return refused("expired");
    const picked = await pickedMcpServers(tx, call.turn);
    if (picked && !picked.includes(call.server)) return refused("not_picked");
    const [count] = await tx
      .select({
        all: sql<number>`count(*)::int`,
        open: sql<number>`count(*) filter (where ${and(isNull(mcpCalls.endedAt), gt(mcpCalls.startedAt, new Date(call.now.getTime() - limits.openCallStaleMs)))})::int`,
      })
      .from(mcpCalls)
      .where(eq(mcpCalls.turnId, call.turn));
    if ((count?.all ?? 0) >= limits.callsPerTurn) return refused("too_many_calls");
    if ((count?.open ?? 0) >= limits.openCallsPerTurn) return refused("too_many_open_calls");
    await tx.insert(mcpCalls).values({ id: call.id, turnId: call.turn, server: call.server, method: call.method, tool: call.tool, startedAt: call.now });
    return { kind: "admitted" } as const;
  });
}

const refused = (reason: McpRefusal) => ({ kind: "refused", reason }) as const;

/** Only the first settle of a call changes it; a repeat returns false. */
export async function settleMcpCall(db: Queryable, id: string, result: { end: McpCallEnd; upstreamStatus: number | null; now: Date }): Promise<boolean> {
  const rows = await db
    .update(mcpCalls)
    .set({ end: result.end, upstreamStatus: result.upstreamStatus, endedAt: result.now })
    .where(and(eq(mcpCalls.id, id), isNull(mcpCalls.endedAt)))
    .returning({ id: mcpCalls.id });
  return rows.length > 0;
}
