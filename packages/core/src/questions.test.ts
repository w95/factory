import { describe, expect, test } from "bun:test";
import { TurnId } from "./ids";
import {
  ANSWER_TEXT_MAX,
  agentQuestionId,
  factoryQuestionId,
  isSandboxQuestionId,
  parseAnswer,
  parseSandboxAnswer,
  QuestionId,
  checkpointAgeText,
  SANDBOX_OPTION_LABELS,
  SANDBOX_REASON_MAX,
  sandboxChoiceOf,
  sandboxDecisionOf,
  sandboxOptionIndex,
  sandboxQuestionOptions,
  sandboxPlanInText,
  sandboxQuestion,
  sandboxQuestionId,
  sandboxQuestionText,
  sandboxRefusalText,
  sandboxUnclearText,
  sandboxUpgradeOf,
  turnOfQuestion,
} from "./questions";

const question = { options: ["max_items", "limit", "cap"] };

test.each([
  ["2", { option: 1, text: "" }],
  ["2.", { option: 1, text: "" }],
  ["3) because it is short", { option: 2, text: "because it is short" }],
  ["2 is close, but call it size", { option: 1, text: "is close, but call it size" }],
  ["1: keep it\nand document it", { option: 0, text: "keep it\nand document it" }],
  ["LIMIT", { option: 1, text: "" }],
  ["  limit  \nwith a default of 10", { option: 1, text: "with a default of 10" }],
  ["> 1. max_items\n> 2. limit\n\n2", { option: 1, text: "" }],
])("%j picks an option", (body, answer) => {
  expect(parseAnswer(question, body)).toEqual(answer);
});

test.each(["4", "0", "Use size instead.", "limit it to 10"])("%j is free text", (body) => {
  expect(parseAnswer(question, body)).toEqual({ option: null, text: body });
});

test("a question with no options takes every reply as free text, without its quoted lines", () => {
  expect(parseAnswer({ options: [] }, "> Which name?\n1")).toEqual({ option: null, text: "1" });
});

test("free text is trimmed and clipped to the answer limit; a reply of only quotes is empty", () => {
  expect(parseAnswer(question, `  ${"x".repeat(ANSWER_TEXT_MAX + 10)}`).text.length).toBe(ANSWER_TEXT_MAX);
  expect(parseAnswer(question, "> quoted\n\n")).toEqual({ option: null, text: "" });
});

describe("the sandbox question", () => {
  const turn = TurnId.parse("trn_7");
  const at = new Date("2026-12-26T10:00:00Z");
  const onSmall = { cause: "frozen", plan: "2c-4g" } as const;
  const checkpoint = { at: "2026-12-26T09:48:00Z", files: 12, worktrees: 1 };
  const asked = (sandbox: Parameters<typeof sandboxQuestion>[1]) => sandboxQuestion(turn, sandbox, at);
  const frozen = asked(onSmall);
  const frozenSaved = asked({ ...onSmall, checkpoint });
  const requested = asked({ cause: "agent_request", plan: "2c-4g", reason: "the webpack build runs out of memory", checkpoint });

  test("its id is the turn's, apart from the agent's questions and the PR question", () => {
    const id = sandboxQuestionId(turn);
    expect(id).toBe(QuestionId.parse("q:trn_7:sandbox"));
    expect(turnOfQuestion(id)).toBe(turn);
    expect(isSandboxQuestionId(id)).toBe(true);
    expect([agentQuestionId(turn, 3), factoryQuestionId(turn)].map(isSandboxQuestionId)).toEqual([false, false]);
  });

  test("options are built per question in one order: migrate needs a checkpoint and a larger size, continue an agent's request", () => {
    const { start_over, migrate, continue: carryOn, keep_stopped } = SANDBOX_OPTION_LABELS;
    expect(frozen.options, "slice 3's frozen question keeps its two options").toEqual([start_over, keep_stopped]);
    expect(frozenSaved.options).toEqual([start_over, migrate, keep_stopped]);
    expect(requested.options).toEqual([start_over, migrate, carryOn, keep_stopped]);
    expect(sandboxQuestionOptions({ cause: "agent_request", plan: "2c-4g" })).toEqual([start_over, carryOn, keep_stopped]);
    expect(sandboxQuestionOptions({ cause: "frozen", plan: "32c-128g", checkpoint }), "no larger size: no migrate").toEqual([start_over, keep_stopped]);
  });

  test("an option's meaning is read from its label, never from a fixed index", () => {
    expect([0, 1, 2, 3, null].map((i) => sandboxChoiceOf(requested, i))).toEqual(["start_over", "migrate", "continue", "keep_stopped", null]);
    expect([0, 1, 2].map((i) => sandboxChoiceOf(frozenSaved, i))).toEqual(["start_over", "migrate", "keep_stopped"]);
    expect(sandboxChoiceOf({ options: ["max_items", "limit"] }, 0)).toBeNull();
    expect(sandboxOptionIndex(frozen, "keep_stopped")).toBe(1);
    expect(sandboxOptionIndex(frozen, "migrate")).toBeNull();
  });

  test("the question is the factory's, carries its sandbox, and names the cause, the size and the next one", () => {
    expect(frozen).toEqual({ id: sandboxQuestionId(turn), source: "factory", text: sandboxQuestionText(onSmall, at), options: ["Upgrade and start over", "Keep stopped"], turn, askedAt: at, sandbox: onSmall });
    expect(frozen.text).toContain("stopped answering");
    expect(frozen.text).toContain("It ran on 2 CPU, 4 GB.");
    expect(frozen.text).toContain("4 CPU, 8 GB is the next one up");
    expect(frozen.text).toContain("Upgrade and migrate the files is not offered: the attempt saved no checkpoint");
    expect(frozen.text).toContain("Keep stopped: the job fails, and its sandbox is gone.");
  });

  test("the text says what migrate restores and how old it is, and an agent's question gives its reason and offers continue", () => {
    expect(frozenSaved.text).toContain("saved 12 minutes before this question: 12 changed files and 1 linked worktree");
    expect(requested.text).toContain("The agent asked for a larger sandbox");
    expect(requested.text).toContain("The agent's reason: the webpack build runs out of memory");
    expect(requested.text).toContain("Continue on this size: the agent goes on in the same sandbox and session");
    expect(requested.text).not.toContain("stopped answering");
  });

  test("the agent's reason is trimmed and clipped, and a blank one is dropped", () => {
    expect(asked({ cause: "agent_request", plan: null, reason: `  ${"x".repeat(SANDBOX_REASON_MAX + 5)} ` }).sandbox?.reason).toHaveLength(SANDBOX_REASON_MAX);
    expect(asked({ cause: "agent_request", plan: null, reason: "   " }).sandbox).toEqual({ cause: "agent_request", plan: null });
  });

  test("a checkpoint's age reads in minutes, then hours", () => {
    expect(checkpointAgeText("2026-12-26T09:59:45Z", at)).toBe("less than a minute");
    expect(checkpointAgeText("2026-12-26T09:59:00Z", at)).toBe("1 minute");
    expect(checkpointAgeText("2026-12-26T07:00:00Z", at)).toBe("3 hours");
  });

  test("an attempt reserved before plans ran on Render's default, and the largest size offers neither upgrade", () => {
    expect(sandboxQuestionText({ cause: "frozen", plan: null }, at)).toContain("1 CPU, 2 GB, Render's default size");
    expect(sandboxQuestionText({ cause: "frozen", plan: null }, at)).toContain("2 CPU, 4 GB is the next one up");
    expect(sandboxQuestionText({ cause: "frozen", plan: "32c-128g", checkpoint }, at)).toContain("Upgrade and start over is not offered, and neither is Upgrade and migrate the files");
  });

  test("a picked size must be larger; no size is the next one up", () => {
    expect(sandboxUpgradeOf("2c-4g", null, false)).toEqual({ kind: "upgrade", plan: "4c-8g", migrate: false });
    expect(sandboxUpgradeOf("2c-4g", "16c-32g", true)).toEqual({ kind: "upgrade", plan: "16c-32g", migrate: true });
    expect(sandboxUpgradeOf("2c-4g", "2c-4g", false)).toEqual({ kind: "refused", reason: "not_larger", plan: "2c-4g" });
    expect(sandboxUpgradeOf("4c-8g", "1c-2g", false)).toEqual({ kind: "refused", reason: "not_larger", plan: "1c-2g" });
    expect(sandboxUpgradeOf(null, null, false)).toEqual({ kind: "upgrade", plan: "2c-4g", migrate: false });
    expect(sandboxUpgradeOf("32c-128g", null, true)).toEqual({ kind: "refused", reason: "largest", plan: null });
  });

  test("a dashboard answer's picked size wins over a size named in its text, for either upgrade", () => {
    expect(sandboxDecisionOf(frozen, { option: 0, text: "8c-16g", sandboxPlan: "4c-8g" })).toEqual({ kind: "upgrade", plan: "4c-8g", migrate: false });
    expect(sandboxDecisionOf(requested, { option: 1, text: "", sandboxPlan: "8c-16g" })).toEqual({ kind: "upgrade", plan: "8c-16g", migrate: true });
    expect(sandboxDecisionOf(requested, { option: 2, text: "" })).toEqual({ kind: "continue" });
    expect(sandboxDecisionOf(frozen, { option: 1, text: "", sandboxPlan: "4c-8g" })).toEqual({ kind: "keep_stopped" });
    expect(sandboxDecisionOf(requested, { option: 3, text: "" })).toEqual({ kind: "keep_stopped" });
    expect(sandboxDecisionOf(frozen, { option: null, text: "hm" })).toEqual({ kind: "unclear" });
  });

  test("a question stored with options the sandbox no longer offers refuses them by reason", () => {
    const stale = { options: requested.options, sandbox: onSmall };
    expect(sandboxDecisionOf(stale, { option: 1, text: "" })).toEqual({ kind: "refused", reason: "no_checkpoint", plan: null });
    expect(sandboxDecisionOf(stale, { option: 2, text: "" })).toEqual({ kind: "refused", reason: "continue_not_offered", plan: null });
  });

  test.each([
    ["1", { option: 0, decision: { kind: "upgrade", plan: "4c-8g", migrate: false } }],
    ["1. 16c-32g please", { option: 0, decision: { kind: "upgrade", plan: "16c-32g", migrate: false } }],
    ["Upgrade and start over", { option: 0, decision: { kind: "upgrade", plan: "4c-8g", migrate: false } }],
    ["upgrade", { option: 0, decision: { kind: "upgrade", plan: "4c-8g", migrate: false } }],
    ["Upgrade to 8C-16G", { option: 0, decision: { kind: "upgrade", plan: "8c-16g", migrate: false } }],
    ["1 2c-4g", { option: 0, decision: { kind: "refused", reason: "not_larger", plan: "2c-4g" } }],
    ["1 1c-2g", { option: 0, decision: { kind: "refused", reason: "not_larger", plan: "1c-2g" } }],
    ["2", { option: 1, decision: { kind: "keep_stopped" } }],
    ["keep stopped", { option: 1, decision: { kind: "keep_stopped" } }],
    ["migrate", { option: null, decision: { kind: "refused", reason: "no_checkpoint", plan: null } }],
    ["continue", { option: null, decision: { kind: "refused", reason: "continue_not_offered", plan: null } }],
    ["why did it stop?", { option: null, decision: { kind: "unclear" } }],
    ["upgrades are expensive", { option: null, decision: { kind: "unclear" } }],
  ])("the reply %j to a frozen sandbox with no checkpoint", (body, expected) => {
    expect(parseSandboxAnswer(frozen, body)).toMatchObject(expected);
  });

  test.each([
    ["migrate", { option: 1, decision: { kind: "upgrade", plan: "4c-8g", migrate: true } }],
    ["Upgrade and migrate 8c-16g", { option: 1, decision: { kind: "upgrade", plan: "8c-16g", migrate: true } }],
    ["upgrade and migrate the files", { option: 1, decision: { kind: "upgrade", plan: "4c-8g", migrate: true } }],
    ["2 16c-32g", { option: 1, decision: { kind: "upgrade", plan: "16c-32g", migrate: true } }],
    ["upgrade 8c-16g", { option: 0, decision: { kind: "upgrade", plan: "8c-16g", migrate: false } }],
    ["continue", { option: 2, decision: { kind: "continue" } }],
    ["Continue, and use less memory", { option: 2, decision: { kind: "continue" } }],
    ["3", { option: 2, decision: { kind: "continue" } }],
    ["4", { option: 3, decision: { kind: "keep_stopped" } }],
    ["migration is risky", { option: null, decision: { kind: "unclear" } }],
  ])("the reply %j to an agent's request with a checkpoint", (body, expected) => {
    expect(parseSandboxAnswer(requested, body)).toMatchObject(expected);
  });

  test("a reply on the largest size cannot upgrade either way", () => {
    const largest = asked({ cause: "frozen", plan: "32c-128g", checkpoint });
    expect(parseSandboxAnswer(largest, "1").decision).toEqual({ kind: "refused", reason: "largest", plan: null });
    expect(parseSandboxAnswer(largest, "migrate").decision).toEqual({ kind: "refused", reason: "largest", plan: null });
  });

  test("a size is read only as a whole plan name", () => {
    expect(sandboxPlanInText("go 32c-128g")).toBe("32c-128g");
    expect(sandboxPlanInText("32c-64g")).toBe("32c-64g");
    expect(sandboxPlanInText("x4c-8g or 4c-8gb")).toBeNull();
    expect(sandboxPlanInText("bigger")).toBeNull();
  });

  test("a refusal says why and what to do instead", () => {
    expect(sandboxRefusalText("not_larger", "8c-16g", "2c-4g")).toBe("2c-4g is not larger than the sandbox's 8 CPU, 16 GB. Pick one of 16c-32g, 32c-64g, 32c-128g.");
    expect(sandboxRefusalText("largest", "32c-128g", null)).toContain("no larger one");
    expect(sandboxRefusalText("no_checkpoint", "2c-4g", null)).toContain("no checkpoint");
    expect(sandboxRefusalText("continue_not_offered", "2c-4g", null)).toContain("cannot continue");
  });

  test("the reply to an unclear answer lists the question's own options by number", () => {
    expect(sandboxUnclearText(frozen)).toBe("That does not answer the sandbox question. Reply `1` or `upgrade` to start over on the next size up, `upgrade 8c-16g` to name a larger size, or `2` to keep the job stopped.");
    expect(sandboxUnclearText(requested)).toBe(
      "That does not answer the sandbox question. Reply `1` or `upgrade` to start over on the next size up, `upgrade 8c-16g` to name a larger size, `2` or `migrate` to move the files to the next size up, `3` or `continue` to go on on this size, or `4` to keep the job stopped.",
    );
  });
});
