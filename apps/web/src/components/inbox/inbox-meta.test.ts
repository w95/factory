import { type BoardCard, type InboxItem, ItemKey } from "@factory/core";
import { describe, expect, test } from "bun:test";
import { reasonOf, shortcutsOf, toneOf } from "./inbox-meta";

const failedItem = (card: Partial<BoardCard>): InboxItem => ({ key: ItemKey.parse("failed:x"), kind: "failed", since: new Date(0), card: { attention: null, stageCause: null, ...card } as BoardCard });

describe("the row's reason chip", () => {
  test("a failed setup names the setup, a stop whose last turn was interrupted reads Stopped, a bare failed turn reads Turn failed", () => {
    expect(reasonOf(failedItem({ stageCause: "turn_failed", attention: { kind: "failed", outcome: "failed_setup", setup: { step: "bun install", exitCode: 1 } } }))).toBe("Setup failed");
    expect(reasonOf(failedItem({ stageCause: "stop", attention: { kind: "failed", outcome: "interrupted", setup: null } }))).toBe("Stopped");
    expect(reasonOf(failedItem({ stageCause: null, attention: { kind: "failed", outcome: "failed_agent", setup: null } }))).toBe("Turn failed");
  });
});

describe("the memory note's chip", () => {
  test("says the builds want more memory, in a neutral tone", () => {
    const item: InboxItem = { key: ItemKey.parse("memory_limit:x"), kind: "memory_limit", since: new Date(0), card: { attention: null, stageCause: null } as BoardCard };
    expect(reasonOf(item)).toBe("Builds want more memory");
    expect(toneOf(item)).toBe("neutral");
  });
});

describe("the card's Y and N", () => {
  const item = (kind: InboxItem["kind"]): InboxItem => ({ key: ItemKey.parse(`${kind}:x`), kind, since: new Date(0), card: { attention: null, stageCause: null, acts: { retryOpen: false } } as BoardCard });
  const dismissible = { dismiss: ItemKey.parse("x"), merge: { no: "not_offered" }, retryJob: { no: "not_offered" }, retryRevert: { no: "not_offered" } } as unknown as Parameters<typeof shortcutsOf>[1];
  test("every kind that offers Dismiss marks it N, and a question has no keys", () => {
    for (const kind of ["review", "idle", "held_idle", "failed", "revert_failed", "stuck", "memory_limit"] as const) expect(shortcutsOf(item(kind), dismissible).N, kind).toBe("dismiss");
    expect(shortcutsOf(item("question"), dismissible)).toEqual({});
    expect(shortcutsOf(item("review"), { ...dismissible, dismiss: { no: "not_offered" } } as unknown as Parameters<typeof shortcutsOf>[1]).N).toBeUndefined();
  });
});
