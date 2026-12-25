import { type BoardCard, ItemKey, SANDBOX_UNCLEAR_TEXT, sandboxQuestion, TurnId } from "@factory/core";
import { describe, expect, test } from "bun:test";
import { slackIntent } from "./actions";

const turn = TurnId.parse("turn_1");
const asked = sandboxQuestion(turn, { cause: "frozen", plan: "2c-4g" }, new Date("2026-12-01T10:00:00Z"));
const card = { attempt: 1, attention: { kind: "question", id: asked.id, text: asked.text, options: asked.options, sandbox: asked.sandbox } } as unknown as BoardCard;
const itemKey = ItemKey.parse(`question:${asked.id}`);
const press = (option: number | null, text: string | null = null) => slackIntent({ action: "answer", option, text }, card, itemKey, "33333333-3333-4333-8333-333333333333");

describe("a Slack answer to the sandbox question", () => {
  test("the Upgrade button and an upgrade typed in the box answer it; recordAnswer resolves the size", () => {
    expect(press(0)).toMatchObject({ kind: "intent", intent: { kind: "answer", questionId: asked.id, option: 0, text: "" } });
    expect(press(null, "upgrade to 8c-16g")).toMatchObject({ kind: "intent", intent: { option: 0, text: "upgrade to 8c-16g" } });
    expect(press(1)).toMatchObject({ kind: "intent", intent: { option: 1 } });
  });

  test("a size no larger, or a text that picks nothing, is answered in Slack and records nothing", () => {
    expect(press(null, "upgrade 1c-2g")).toEqual({ kind: "refused", message: expect.stringContaining("1c-2g is not larger than the sandbox's 2 CPU, 4 GB.") });
    expect(press(null, "hmm")).toEqual({ kind: "refused", message: SANDBOX_UNCLEAR_TEXT });
  });
});
