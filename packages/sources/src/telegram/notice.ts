import { type BoardCard, cleanText, HARNESSES, type InboxItem, isSlackKind, type ItemKey, jobPath, type SlackKind, type TelegramNotice } from "@factory/core";
import { clip } from "@factory/events";
import { createHash } from "node:crypto";
import { EMOJI, labelOf, LABELS, type NoticeFacts, reasonOf } from "../slack/notice";

export interface TelegramButton {
  text: string;
  url: string;
}

/** An HTML-mode message: every dynamic part is escaped, so a title cannot add markup or a link. */
export interface TelegramMessage {
  html: string;
  buttons: TelegramButton[];
}

const BODY_MAX = 3_500;

export const escapeHtml = (text: string) => text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");

const oneLine = (text: string) => cleanText(text).replace(/\s+/g, " ").trim();

export function renderTelegramNotice(item: InboxItem, facts: NoticeFacts): TelegramMessage {
  const { card } = item;
  const kind = item.kind as SlackKind;
  const html = [
    `${EMOJI[kind]} <b>${escapeHtml(clip(oneLine(card.title), 200))}</b>`,
    `<b>${escapeHtml(labelOf(item))}:</b> ${escapeHtml(clip(cleanText(reasonOf(card)).trim(), BODY_MAX))}`,
    escapeHtml(`${card.repo} · ${HARNESSES[card.harness].label} · ${card.key}`),
  ].join("\n\n");
  return {
    html,
    buttons: [{ text: "Open in dashboard", url: new URL(jobPath(card.id), facts.baseUrl).href }, ...(card.pr ? [{ text: "Pull request", url: card.pr.url }] : [])],
  };
}

export function renderTelegramResolved(row: { kind: SlackKind }, card: BoardCard | null, resolution: string): TelegramMessage {
  const title = card ? `\n${escapeHtml(clip(oneLine(card.title), 200))}` : "";
  return { html: `<b>${escapeHtml(resolution)}</b> · ${LABELS[row.kind]}${title}`, buttons: [] };
}

const FINGERPRINT_FACTS: NoticeFacts = { baseUrl: "https://factory.invalid" };

export function telegramNoticeOf(item: InboxItem): TelegramNotice | null {
  if (!isSlackKind(item.kind)) return null;
  const fingerprint = createHash("sha256").update(JSON.stringify(renderTelegramNotice(item, FINGERPRINT_FACTS))).digest("hex").slice(0, 32);
  return { key: item.key, kind: item.kind, item, fingerprint };
}

export const telegramRowId = (key: ItemKey) => createHash("sha256").update(`telegram:${key}`).digest("hex").slice(0, 16);
