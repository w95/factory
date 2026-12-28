import { type ActorId, type ItemKey, type JobId, SLACK_SYNC, type SlackKind, type TelegramMessageRow } from "@factory/core";
import { and, desc, eq, gt, gte, inArray, isNotNull, lt, ne, or, sql } from "drizzle-orm";
import type { Queryable } from "./pool";
import { type SourceConnectionState, telegramConnection, telegramMessages } from "./schema";
import { needsReseal, type SealingKeys, seal, unseal } from "./sealed";

const SEAL_PURPOSE = "telegram_connection.bot_token";
const c = telegramConnection;
const t = telegramMessages;

export interface TelegramConnectionInfo {
  chatId: string;
  state: SourceConnectionState;
  detail: string | null;
  notifyFrom: Date;
  updatedAt: Date;
}

/** A save keeps `notify_from`, so changing the token or chat never posts the backlog again. */
export async function saveTelegramConnection(db: Queryable, keys: SealingKeys, input: { chatId: string; botToken: string }, by: ActorId, now: Date): Promise<void> {
  const row = { chatId: input.chatId, botToken: seal(keys, SEAL_PURPOSE, input.botToken), state: "connecting" as const, detail: null, updatedAt: now, updatedBy: by };
  await db
    .insert(c)
    .values({ ...row, notifyFrom: now })
    .onConflictDoUpdate({ target: c.id, set: row });
  await db.update(t).set({ failures: 0 }).where(gt(t.failures, 0));
}

export async function telegramConnectionInfo(db: Queryable): Promise<TelegramConnectionInfo | null> {
  const [row] = await db.select({ chatId: c.chatId, state: c.state, detail: c.detail, notifyFrom: c.notifyFrom, updatedAt: c.updatedAt }).from(c);
  return row ?? null;
}

export interface TelegramCredentials {
  botToken: string;
  chatId: string;
  /** The sealed token as stored: a settle applies only while the token it checked is still the saved one. */
  version: string;
}

/** What writes to Telegram. Only Workflow tasks read it; lint bans it from apps/web. */
export async function telegramCredentials(db: Queryable, keys: SealingKeys): Promise<TelegramCredentials | null> {
  const [row] = await db.select({ botToken: c.botToken, chatId: c.chatId }).from(c);
  return row ? { botToken: unseal(keys, SEAL_PURPOSE, row.botToken), chatId: row.chatId, version: row.botToken } : null;
}

export async function settleTelegramConnection(db: Queryable, version: string, state: SourceConnectionState, detail: string | null, now: Date): Promise<boolean> {
  const settled = await db.update(c).set({ state, detail, updatedAt: now }).where(eq(c.botToken, version)).returning({ id: c.id });
  return settled.length > 0;
}

export async function resealTelegramConnection(db: Queryable, keys: SealingKeys): Promise<"resealed" | "current" | "none"> {
  const [row] = await db.select({ botToken: c.botToken }).from(c);
  if (!row) return "none";
  if (!needsReseal(keys, row.botToken)) return "current";
  const updated = await db.update(c).set({ botToken: seal(keys, SEAL_PURPOSE, unseal(keys, SEAL_PURPOSE, row.botToken)) }).where(eq(c.botToken, row.botToken)).returning({ id: c.id });
  if (updated.length !== 1) throw new Error("the telegram connection changed while it was being re-sealed; run reseal again");
  return "resealed";
}

/** True while notifications can go out: connected, or saved and not yet checked. */
export async function telegramNotifies(db: Queryable): Promise<boolean> {
  const [row] = await db.select({ id: c.id }).from(c).where(ne(c.state, "failed"));
  return row !== undefined;
}

const ROW = {
  id: t.id,
  itemKey: t.itemKey,
  kind: t.kind,
  job: t.job,
  channel: t.chatId,
  ts: t.messageId,
  state: t.state,
  fingerprint: t.fingerprint,
  firstClaimedAt: t.firstClaimedAt,
  claimedAt: t.claimedAt,
  failures: t.failures,
};

const asRow = <R extends Omit<TelegramMessageRow, "pendingAt">>(row: R): R & { pendingAt: null } => ({ ...row, pendingAt: null });

export async function telegramMessageRows(db: Queryable, keys: readonly ItemKey[]): Promise<TelegramMessageRow[]> {
  const rows = await db
    .select(ROW)
    .from(t)
    .where(keys.length > 0 ? or(ne(t.state, "resolved"), inArray(t.itemKey, [...keys])) : ne(t.state, "resolved"));
  return rows.map(asRow);
}

export async function telegramMessageById(db: Queryable, id: string): Promise<(TelegramMessageRow & { resolution: string | null }) | null> {
  const [row] = await db
    .select({ ...ROW, resolution: t.resolution })
    .from(t)
    .where(eq(t.id, id));
  return row ? asRow(row) : null;
}

export interface TelegramClaimRequest {
  id: string;
  itemKey: ItemKey;
  kind: SlackKind;
  job: JobId;
  chatId: string;
  fingerprint: string;
}

export type TelegramClaim = { kind: "fresh"; chatId: string } | { kind: "reclaimed"; chatId: string; messageId: string | null } | { kind: "held" };

export async function claimTelegramMessage(db: Queryable, request: TelegramClaimRequest, by: string, now: Date, leaseMs: number): Promise<TelegramClaim> {
  const inserted = await db
    .insert(t)
    .values({ ...request, state: "posting", firstClaimedAt: now, claimedAt: now, claimedBy: by, updatedAt: now })
    .onConflictDoNothing()
    .returning({ chatId: t.chatId });
  if (inserted[0]) return { kind: "fresh", chatId: inserted[0].chatId };
  const [row] = await db
    .update(t)
    .set({ claimedAt: now, claimedBy: by, updatedAt: now })
    .where(and(eq(t.itemKey, request.itemKey), eq(t.state, "posting"), lt(t.claimedAt, new Date(now.getTime() - leaseMs))))
    .returning({ chatId: t.chatId, messageId: t.messageId });
  return row ? { kind: "reclaimed", ...row } : { kind: "held" };
}

export async function reopenTelegramMessage(db: Queryable, id: string, by: string, now: Date): Promise<boolean> {
  const reopened = await db
    .update(t)
    .set({ state: "posting", resolution: null, claimedAt: now, claimedBy: by, updatedAt: now })
    .where(and(eq(t.id, id), eq(t.state, "resolved")))
    .returning({ id: t.id });
  return reopened.length > 0;
}

export async function openTelegramMessage(db: Queryable, id: string, by: string, messageId: string, fingerprint: string, now: Date): Promise<boolean> {
  const opened = await db
    .update(t)
    .set({ messageId, fingerprint, state: "open", failures: 0, lastError: null, updatedAt: now })
    .where(and(eq(t.id, id), eq(t.state, "posting"), eq(t.claimedBy, by)))
    .returning({ id: t.id });
  return opened.length > 0;
}

export async function editTelegramMessage(db: Queryable, id: string, expected: { messageId: string; fingerprint: string }, shown: { messageId: string; fingerprint: string }, now: Date): Promise<boolean> {
  const edited = await db
    .update(t)
    .set({ ...shown, failures: 0, lastError: null, updatedAt: now })
    .where(and(eq(t.id, id), eq(t.state, "open"), eq(t.messageId, expected.messageId), eq(t.fingerprint, expected.fingerprint)))
    .returning({ id: t.id });
  return edited.length > 0;
}

export async function resolveTelegramMessage(db: Queryable, expected: Pick<TelegramMessageRow, "id" | "state" | "fingerprint">, resolution: string, now: Date): Promise<boolean> {
  const resolved = await db
    .update(t)
    .set({ state: "resolved", resolution, failures: 0, lastError: null, updatedAt: now })
    .where(and(eq(t.id, expected.id), ne(t.state, "resolved"), eq(t.state, expected.state), eq(t.fingerprint, expected.fingerprint)))
    .returning({ id: t.id });
  return resolved.length > 0;
}

export async function failTelegramMessage(db: Queryable, id: string, error: string, now: Date): Promise<void> {
  await db
    .update(t)
    .set({ failures: sql`${t.failures} + 1`, lastError: error, updatedAt: now })
    .where(eq(t.id, id));
}

export interface TelegramDeliveryHealth {
  stuck: number;
  lastError: { error: string; at: Date } | null;
}

export async function telegramDeliveryHealth(db: Queryable): Promise<TelegramDeliveryHealth> {
  const [[stuck], [last]] = await Promise.all([
    db
      .select({ n: sql<number>`count(*)::int` })
      .from(t)
      .where(and(ne(t.state, "resolved"), gte(t.failures, SLACK_SYNC.maxFailures))),
    db
      .select({ error: t.lastError, at: t.updatedAt })
      .from(t)
      .where(and(isNotNull(t.lastError), gt(t.failures, 0)))
      .orderBy(desc(t.updatedAt))
      .limit(1),
  ]);
  return { stuck: stuck?.n ?? 0, lastError: last?.error ? { error: last.error, at: last.at } : null };
}
