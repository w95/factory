import { z } from "zod";
import type { BoardCard } from "./board";
import { mergeIdOf } from "./effects";
import type { JobId } from "./ids";
import { DRIVER_IDLE_MS } from "./takeover";

export const INBOX_KINDS = ["question", "review", "failed", "revert_failed", "idle", "held_idle", "stuck", "memory_limit"] as const;
export type InboxKind = (typeof INBOX_KINDS)[number];
export const INBOX_FAILED_MAX_AGE_MS = 7 * 24 * 3_600_000;
export const INBOX_RANK: Readonly<Record<InboxKind, number>> = { question: 0, revert_failed: 0, stuck: 0, review: 1, idle: 1, held_idle: 1, failed: 2, memory_limit: 3 };
/** Kinds that tell the owner something and ask nothing: they never hold a job back from archive or prune. */
export const INBOX_NOTE_KINDS = ["memory_limit"] as const satisfies readonly InboxKind[];
export const isInboxNote = (kind: InboxKind): boolean => (INBOX_NOTE_KINDS as readonly InboxKind[]).includes(kind);

/** `<kind>:<job>#<attempt>:<instance>`. The instance is the fact that made the item, so an item that comes back after a dismiss has a new key. */
export const ItemKey = z.string().min(1).max(1000).brand<"ItemKey">();
export type ItemKey = z.infer<typeof ItemKey>;

export type InboxAction = "answer" | "approve_merge" | "request_changes" | "retry_job" | "retry_revert" | "steer" | "stop" | "hand_back" | "dismiss";
export const INBOX_ACTIONS: Readonly<Record<InboxKind, readonly InboxAction[]>> = {
  question: ["answer"],
  review: ["approve_merge", "request_changes", "dismiss"],
  failed: ["retry_job", "dismiss"],
  revert_failed: ["retry_revert", "dismiss"],
  idle: ["steer", "stop", "dismiss"],
  held_idle: ["hand_back", "dismiss"],
  stuck: ["dismiss"],
  memory_limit: ["dismiss"],
};

export interface InboxItem {
  key: ItemKey;
  kind: InboxKind;
  since: Date;
  card: BoardCard;
}

type ItemSource = Omit<BoardCard, "acts">;

interface Subject {
  kind: InboxKind;
  instance: string;
  since?: Date;
}

const isFresh = (at: Date, now: Date) => now.getTime() - at.getTime() <= INBOX_FAILED_MAX_AGE_MS;

/** The lowest subject: a card shows its memory note only when nothing else about it waits on a person. */
const subjectOf = (card: ItemSource, now: Date): Subject | null => askingSubjectOf(card, now) ?? memoryLimitSubjectOf(card, now);

function memoryLimitSubjectOf(card: ItemSource, now: Date): Subject | null {
  const note = card.memoryLimitNote;
  return note && isFresh(note.at, now) ? { kind: "memory_limit", instance: note.turn, since: note.at } : null;
}

function askingSubjectOf(card: ItemSource, now: Date): Subject | null {
  if (card.attention?.kind === "stuck") return { kind: "stuck", instance: card.attention.since.toISOString() };
  if (card.stage === "failed") return card.stageEventId === null || !isFresh(card.stageAt, now) ? null : { kind: "failed", instance: card.stageEventId };
  const attention = card.attention;
  if (attention === null) return null;
  switch (attention.kind) {
    case "question":
      return { kind: "question", instance: attention.id };
    case "pr_failed":
      return { kind: "question", instance: attention.turn };
    case "would_merge":
    case "handover":
      return { kind: "review", instance: attention.headSha };
    case "revert_failed":
      return { kind: "revert_failed", instance: `${mergeIdOf(card.id, card.attempt)}${attention.retried ? ":retry" : ""}` };
    case "interrupted":
      return { kind: "idle", instance: attention.turn };
    case "taken_over":
      return now.getTime() - attention.activeAt.getTime() >= DRIVER_IDLE_MS ? { kind: "held_idle", instance: attention.since.toISOString() } : null;
    case "stopping":
    case "failed":
    case "closed":
    case "slot":
    case "merging":
    case "watching":
    case "reverting":
    case "reverted":
    case "red_preexisting":
      return null;
  }
}

/** A key past ItemKey's cap makes no item, so one over-long fact costs its card the inbox, not the whole board read. */
function itemOf(card: ItemSource, now: Date): { key: ItemKey; kind: InboxKind; since: Date } | null {
  const subject = subjectOf(card, now);
  if (!subject) return null;
  const key = ItemKey.safeParse(`${subject.kind}:${card.id}#${card.attempt}:${subject.instance}`).data;
  return key === undefined || key === card.dismissedItem ? null : { key, kind: subject.kind, since: subject.since ?? card.stageAt };
}

export const itemKey = (kind: InboxKind, job: JobId, attempt: number, instance: string): ItemKey => ItemKey.parse(`${kind}:${job}#${attempt}:${instance}`);

export function itemKeyParts(key: ItemKey, job: JobId): { kind: InboxKind; attempt: number; instance: string } | null {
  const kind = INBOX_KINDS.find((k) => key.startsWith(`${k}:${job}#`));
  if (!kind) return null;
  const match = /^(\d+):([\s\S]*)$/.exec(key.slice(`${kind}:${job}#`.length));
  return match ? { kind, attempt: Number(match[1]), instance: match[2] ?? "" } : null;
}

export function dismissibleItemOf(card: ItemSource, now: Date): ItemKey | null {
  const item = itemOf(card, now);
  return item && INBOX_ACTIONS[item.kind].includes("dismiss") ? item.key : null;
}

export function inboxItemOf(card: BoardCard, now: Date): InboxItem | null {
  const item = itemOf(card, now);
  return item && { ...item, card };
}

export const inboxOf = (cards: readonly BoardCard[], now: Date): InboxItem[] =>
  cards
    .flatMap((card) => inboxItemOf(card, now) ?? [])
    .sort((a, b) => INBOX_RANK[a.kind] - INBOX_RANK[b.kind] || a.since.getTime() - b.since.getTime() || a.key.localeCompare(b.key));
