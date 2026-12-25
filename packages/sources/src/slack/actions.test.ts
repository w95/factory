import { type BoardCard, ItemKey, sandboxQuestion, sandboxUnclearText, TurnId } from "@factory/core";
import { describe, expect, test } from "bun:test";
import { slackIntent } from "./actions";

const turn = TurnId.parse("turn_1");
const asked = sandboxQuestion(turn, { cause: "frozen", plan: "2c-4g" }, new Date("2026-12-01T10:00:00Z"));
const card = { attempt: 1, attention: { kind: "question", id: asked.id, text: asked.text, options: asked.options, sandbox: asked.sandbox } } as unknown as BoardCard;
const itemKey = ItemKey.parse(`question:${asked.id}`);
const pressOn = (question: typeof asked) => {
  const on = { attempt: 1, attention: { kind: "question", id: question.id, text: question.text, options: question.options, sandbox: question.sandbox } } as unknown as BoardCard;
  return (option: number | null, text: string | null = null) => slackIntent({ action: "answer", option, text }, on, ItemKey.parse(`question:${question.id}`), "33333333-3333-4333-8333-333333333333");
};
const press = (option: number | null, text: string | null = null) => slackIntent({ action: "answer", option, text }, card, itemKey, "33333333-3333-4333-8333-333333333333");

describe("a Slack answer to the sandbox question", () => {
  test("the Upgrade button and an upgrade typed in the box answer it; recordAnswer resolves the size", () => {
    expect(press(0)).toMatchObject({ kind: "intent", intent: { kind: "answer", questionId: asked.id, option: 0, text: "" } });
    expect(press(null, "upgrade to 8c-16g")).toMatchObject({ kind: "intent", intent: { option: 0, text: "upgrade to 8c-16g" } });
    expect(press(1)).toMatchObject({ kind: "intent", intent: { option: 1 } });
  });

  test("a size no larger, or a text that picks nothing, is answered in Slack and records nothing", () => {
    expect(press(null, "upgrade 1c-2g")).toEqual({ kind: "refused", message: expect.stringContaining("1c-2g is not larger than the sandbox's 2 CPU, 4 GB.") });
    expect(press(null, "hmm")).toEqual({ kind: "refused", message: sandboxUnclearText({ options: ["Upgrade and start over", "Keep stopped"] }) });
  });

  test("migrate and continue typed in the box pick their option on a question that offers them", () => {
    const agent = sandboxQuestion(turn, { cause: "agent_request", plan: "2c-4g", reason: "out of memory", checkpoint: { at: "2026-12-01T09:50:00Z", files: 2, worktrees: 0 } }, new Date("2026-12-01T10:00:00Z"));
    const on = pressOn(agent);
    expect(on(null, "Upgrade and migrate to 8c-16g")).toMatchObject({ kind: "intent", intent: { option: 1, text: "Upgrade and migrate to 8c-16g" } });
    expect(on(null, "migrate")).toMatchObject({ kind: "intent", intent: { option: 1 } });
    expect(on(null, "continue, but run the tests one by one")).toMatchObject({ kind: "intent", intent: { option: 2, text: "continue, but run the tests one by one" } });
    expect(on(3)).toMatchObject({ kind: "intent", intent: { option: 3 } });
  });

  test("migrate with no checkpoint, and continue on a frozen sandbox, are refused in Slack and record nothing", () => {
    expect(press(null, "migrate")).toEqual({ kind: "refused", message: expect.stringContaining("There are no files to migrate: the attempt saved no checkpoint.") });
    expect(press(null, "continue")).toEqual({ kind: "refused", message: expect.stringContaining("The sandbox stopped answering, so the job cannot continue on it.") });
  });
});
