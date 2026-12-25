import { type BoardCard, type InboxItem, ItemKey } from "@factory/core";
import { describe, expect, test } from "bun:test";
import { statusOf } from "../jobs/job-status";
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

describe("a job whose sandbox stopped answering", () => {
  const question = { kind: "question", id: "q:turn_frozen:sandbox", text: "The sandbox stopped answering.", options: ["Upgrade and start over", "Keep stopped"], sandbox: { cause: "frozen", plan: null } } as const;
  const waiting = { stage: "waiting", stageCause: "sandbox", attention: question, ci: null, evidence: null, live: null } as unknown as BoardCard;

  test("reads Sandbox froze in the Inbox chip, the list pill and the board card while it waits on the question", () => {
    expect(reasonOf({ key: ItemKey.parse("question:x"), kind: "question", since: new Date(0), card: waiting })).toBe("Sandbox froze");
    expect(statusOf(waiting)).toEqual({ label: "Sandbox froze", line: "Sandbox froze · Upgrade or keep stopped", tone: "primary", busy: false });
    expect(statusOf({ ...waiting, stageCause: "report" }), "an agent's question stays a Question").toMatchObject({ label: "Question" });
  });

  test("reads Sandbox froze once Keep stopped failed it", () => {
    expect(reasonOf(failedItem({ stage: "failed", stageCause: "sandbox", attention: { kind: "failed", outcome: "failed_sandbox", setup: null } }))).toBe("Sandbox froze");
  });
});

describe("a job whose agent asked for a larger sandbox", () => {
  const options = ["Upgrade and start over", "Continue on this size", "Keep stopped"];
  const question = { kind: "question", id: "q:turn_asked:sandbox", text: "The agent asked for a larger sandbox.", options, sandbox: { cause: "agent_request", plan: "2c-4g", reason: "The build runs out of memory." } } as const;
  const waiting = { stage: "waiting", stageCause: "sandbox", attention: question, ci: null, evidence: null, live: null } as unknown as BoardCard;

  test("reads Wants a larger sandbox while it waits, and names Continue among the choices", () => {
    expect(reasonOf({ key: ItemKey.parse("question:x"), kind: "question", since: new Date(0), card: waiting })).toBe("Wants a larger sandbox");
    expect(statusOf(waiting)).toEqual({ label: "Wants a larger sandbox", line: "Wants a larger sandbox · Upgrade, continue or keep stopped", tone: "primary", busy: false });
  });

  test("reads Kept stopped once Keep stopped failed it, since its turn ended done and left no failed turn", () => {
    expect(reasonOf(failedItem({ stage: "failed", stageCause: "sandbox", attention: null }))).toBe("Kept stopped");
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
