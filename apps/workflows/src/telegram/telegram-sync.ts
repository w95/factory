import { type BoardCard, boardCard, inboxOf, itemKeyParts, planTelegram, SLACK_SYNC, type TelegramMessageRow, type TelegramNotice, type TelegramOp } from "@factory/core";
import {
  claimTelegramMessage,
  type Db,
  editTelegramMessage,
  failTelegramMessage,
  listBoard,
  loadBoardRow,
  openTelegramMessage,
  questionAnswered,
  reopenTelegramMessage,
  resolveTelegramMessage,
  type SealingKeys,
  settleTelegramConnection,
  telegramConnectionInfo,
  telegramCredentials,
  telegramMessageById,
  telegramMessageRows,
} from "@factory/db";
import { type NoticeFacts, renderTelegramNotice, renderTelegramResolved, resolutionOf, type TelegramMessage, telegramNoticeOf, telegramRowId } from "@factory/sources";
import { isChatRefused, isMessageGone, isTokenRefused, type TelegramApi, TelegramApiError, type TelegramFetch, TelegramRateLimited, telegramApi } from "@factory/sources/telegram-api";
import { z } from "zod";

export const TelegramSyncInput = z.strictObject({ at: z.iso.datetime({ offset: true }) });
export type TelegramSyncInput = z.infer<typeof TelegramSyncInput>;

export interface TelegramSyncDeps {
  db: Db;
  keys: SealingKeys;
  baseUrl: string;
  clock: () => Date;
  runId: string;
  fetch?: TelegramFetch;
  log: (msg: string, fields?: Record<string, unknown>) => void;
}

export interface TelegramPlan {
  ops: TelegramOp[];
  /** A saved connection whose token no run has checked yet. */
  checking: boolean;
}

/** What reconcile reads to decide whether to start a sync: nothing is planned until the connection is saved and not failed. */
export async function telegramPlan(db: Db, now: Date): Promise<TelegramPlan> {
  const connection = await telegramConnectionInfo(db);
  if (!connection || connection.state === "failed") return { ops: [], checking: false };
  const items = inboxOf((await listBoard(db, undefined, now)).map((row) => boardCard(row, now)), now);
  const notices = items.flatMap((item) => telegramNoticeOf(item) ?? []);
  const rows = await telegramMessageRows(db, notices.map((notice) => notice.key));
  return { ops: planTelegram(notices, rows, now, connection.notifyFrom), checking: connection.state === "connecting" };
}

export type TelegramStop = "rate_limited" | "token" | "chat";
export type TelegramSyncResult =
  | { kind: "not_connected" }
  | { kind: "failed"; why: string }
  | { kind: "synced"; done: number; skipped: number; failed: number; stopped: TelegramStop | null };

const TOKEN_REFUSED = "Telegram refused the bot token. Paste the token @BotFather gave you, then save again.";
const chatRefused = (chatId: string) => `The bot cannot post in chat ${chatId}. Add the bot to the chat (and send it a message first, for a private chat), or fix the chat id, then save again.`;

export async function telegramSync(deps: TelegramSyncDeps, _input: TelegramSyncInput): Promise<TelegramSyncResult> {
  const creds = await telegramCredentials(deps.db, deps.keys);
  const connection = await telegramConnectionInfo(deps.db);
  if (!creds || !connection) return { kind: "not_connected" };
  if (connection.state === "failed") return { kind: "failed", why: connection.detail ?? "Telegram refused the credentials." };
  const api = telegramApi({ token: creds.botToken, ...(deps.fetch ? { fetch: deps.fetch } : {}) });
  const result = { kind: "synced" as const, done: 0, skipped: 0, failed: 0, stopped: null as TelegramStop | null };
  const settle = (state: "connected" | "failed", detail: string | null) => settleTelegramConnection(deps.db, creds.version, state, detail, deps.clock());
  const stopFor = async (error: unknown, chatId: string): Promise<TelegramStop | null> => {
    if (error instanceof TelegramRateLimited) {
      deps.log("telegram is rate limiting; the next run continues", { until: new Date(error.until).toISOString() });
      return "rate_limited";
    }
    if (isTokenRefused(error)) {
      await settle("failed", TOKEN_REFUSED);
      return "token";
    }
    if (isChatRefused(error) && chatId === creds.chatId) {
      await settle("failed", chatRefused(chatId));
      return "chat";
    }
    return null;
  };
  if (connection.state === "connecting") {
    try {
      await api.getMe();
    } catch (error) {
      result.stopped = await stopFor(error, creds.chatId);
      if (!result.stopped) {
        deps.log("telegram could not check the token", { error: String(error) });
        result.failed++;
      }
      return result;
    }
    await settle("connected", null);
  }
  const sync = telegramRun(deps, api);
  const { ops } = await telegramPlan(deps.db, deps.clock());
  for (const op of ops.slice(0, SLACK_SYNC.opsPerRun)) {
    try {
      if (await sync.run(op, creds.chatId)) result.done++;
      else result.skipped++;
    } catch (error) {
      const chatId = op.op === "post" ? creds.chatId : op.row.channel;
      result.stopped = await stopFor(error, chatId);
      if (result.stopped) break;
      result.failed++;
      const message = error instanceof TelegramApiError || error instanceof Error ? error.message : String(error);
      deps.log("a telegram message did not sync", { op: op.op, error: message });
      await failTelegramMessage(deps.db, op.op === "post" ? telegramRowId(op.notice.key) : op.row.id, message, deps.clock());
    }
  }
  return result;
}

function telegramRun(deps: TelegramSyncDeps, api: TelegramApi) {
  const facts: NoticeFacts = { baseUrl: deps.baseUrl };

  /** Edits the message, or sends a new one when Telegram says it is gone. Returns the message id now showing it. */
  async function deliver(chatId: string, messageId: string, message: TelegramMessage): Promise<string> {
    try {
      await api.edit(chatId, messageId, message);
      return messageId;
    } catch (error) {
      if (!isMessageGone(error)) throw error;
      return api.send(chatId, message);
    }
  }

  async function openOrDeleteDuplicate(rowId: string, chatId: string, messageId: string, fingerprint: string, sentNow: boolean): Promise<boolean> {
    if (await openTelegramMessage(deps.db, rowId, deps.runId, messageId, fingerprint, deps.clock())) return true;
    const row = await telegramMessageById(deps.db, rowId);
    const duplicate = sentNow && row?.state !== "posting" && row?.ts !== messageId;
    deps.log("another run claimed the telegram message first", { row: rowId, deleted: duplicate });
    if (duplicate) await api.delete(chatId, messageId);
    return false;
  }

  async function post(notice: TelegramNotice, chatId: string): Promise<boolean> {
    const id = telegramRowId(notice.key);
    const claim = await claimTelegramMessage(deps.db, { id, itemKey: notice.key, kind: notice.kind, job: notice.item.card.id, chatId, fingerprint: notice.fingerprint }, deps.runId, deps.clock(), SLACK_SYNC.leaseMs);
    if (claim.kind === "held") return false;
    const message = renderTelegramNotice(notice.item, facts);
    const known = claim.kind === "reclaimed" ? claim.messageId : null;
    const messageId = known ? await deliver(claim.chatId, known, message) : await api.send(claim.chatId, message);
    return openOrDeleteDuplicate(id, claim.chatId, messageId, notice.fingerprint, messageId !== known);
  }

  async function edit(row: TelegramMessageRow & { ts: string }, notice: TelegramNotice): Promise<boolean> {
    const now = await telegramMessageById(deps.db, row.id);
    if (now?.state !== "open" || now.ts !== row.ts || now.fingerprint !== row.fingerprint) return false;
    const messageId = await deliver(row.channel, row.ts, renderTelegramNotice(notice.item, facts));
    const stored = await editTelegramMessage(deps.db, row.id, { messageId: row.ts, fingerprint: row.fingerprint }, { messageId, fingerprint: notice.fingerprint }, deps.clock());
    if (!stored && messageId !== row.ts) await api.delete(row.channel, messageId);
    return stored;
  }

  async function reopen(row: TelegramMessageRow, notice: TelegramNotice): Promise<boolean> {
    if (!(await reopenTelegramMessage(deps.db, row.id, deps.runId, deps.clock()))) return false;
    const message = renderTelegramNotice(notice.item, facts);
    const messageId = row.ts ? await deliver(row.channel, row.ts, message) : await api.send(row.channel, message);
    return openOrDeleteDuplicate(row.id, row.channel, messageId, notice.fingerprint, messageId !== row.ts);
  }

  async function resolve(row: TelegramMessageRow): Promise<boolean> {
    const now = deps.clock();
    const found = await loadBoardRow(deps.db, row.job);
    const card: BoardCard | null = found && boardCard(found, now);
    const question = row.kind === "question" ? itemKeyParts(row.itemKey, row.job)?.instance : undefined;
    const answered = question !== undefined && (await questionAnswered(deps.db, row.job, question));
    const resolution = resolutionOf(row.kind, row.itemKey, { card, questionAnswered: answered });
    if (row.ts) {
      try {
        await api.edit(row.channel, row.ts, renderTelegramResolved(row, card, resolution));
      } catch (error) {
        if (!isMessageGone(error)) throw error;
      }
    }
    return resolveTelegramMessage(deps.db, row, resolution, now);
  }

  return {
    run(op: TelegramOp, chatId: string): Promise<boolean> {
      switch (op.op) {
        case "post":
          return post(op.notice, chatId);
        case "edit":
          return edit(op.row, op.notice);
        case "reopen":
          return reopen(op.row, op.notice);
        case "resolve":
          return resolve(op.row);
      }
    },
  };
}
