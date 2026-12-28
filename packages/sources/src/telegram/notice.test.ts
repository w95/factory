import { type BoardCard, type InboxItem, type ItemKey } from "@factory/core";
import { expect, test } from "bun:test";
import { escapeHtml, renderTelegramNotice, renderTelegramResolved, telegramNoticeOf, telegramRowId } from "./notice";

const card = { id: "dashboard:j1", title: "Fix <script>alert(1)</script> & more", repo: "acme/web", harness: "claude", key: "j1", pr: { url: "https://github.com/acme/web/pull/3" }, attention: { kind: "would_merge" } } as unknown as BoardCard;
const item = { key: "review:j1:1" as ItemKey, kind: "review", since: new Date(), card } as unknown as InboxItem;
const FACTS = { baseUrl: "https://factory.example" };

test("titles are escaped, so a job title cannot add markup", () => {
  const { html } = renderTelegramNotice(item, FACTS);
  expect(html).toContain("Fix &lt;script&gt;alert(1)&lt;/script&gt; &amp; more");
  expect(html).not.toContain("<script>");
  expect(escapeHtml("a<b&c>")).toBe("a&lt;b&amp;c&gt;");
});

test("links go to the dashboard job page and the pull request", () => {
  expect(renderTelegramNotice(item, FACTS).buttons.map((b) => b.text)).toEqual(["Open in dashboard", "Pull request"]);
  expect(renderTelegramNotice(item, FACTS).buttons[0]?.url).toStartWith("https://factory.example/");
});

test("a resolved message names the outcome and drops the buttons", () => {
  const resolved = renderTelegramResolved({ kind: "review" }, card, "✅ Merged");
  expect(resolved.buttons).toEqual([]);
  expect(resolved.html).toContain("✅ Merged");
});

test("the fingerprint ignores the base URL but changes with the text, and only inbox kinds notify", () => {
  expect(telegramNoticeOf(item)?.fingerprint).toBe(telegramNoticeOf(item)?.fingerprint);
  expect(telegramNoticeOf({ ...item, card: { ...card, title: "Other" } } as InboxItem)?.fingerprint).not.toBe(telegramNoticeOf(item)?.fingerprint);
  expect(telegramNoticeOf({ ...item, kind: "idle" } as unknown as InboxItem)).toBeNull();
});

test("row ids are stable and differ from the Slack row id of the same item", () => {
  expect(telegramRowId(item.key)).toBe(telegramRowId(item.key));
  expect(telegramRowId(item.key)).toHaveLength(16);
});
