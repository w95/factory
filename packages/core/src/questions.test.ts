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
  SANDBOX_OPTION,
  SANDBOX_QUESTION_OPTIONS,
  sandboxDecisionOf,
  sandboxPlanInText,
  sandboxQuestion,
  sandboxQuestionId,
  sandboxQuestionText,
  sandboxRefusalText,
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
  const onSmall = { cause: "frozen", plan: "2c-4g" } as const;

  test("its id is the turn's, apart from the agent's questions and the PR question", () => {
    const id = sandboxQuestionId(turn);
    expect(id).toBe(QuestionId.parse("q:trn_7:sandbox"));
    expect(turnOfQuestion(id)).toBe(turn);
    expect(isSandboxQuestionId(id)).toBe(true);
    expect([agentQuestionId(turn, 3), factoryQuestionId(turn)].map(isSandboxQuestionId)).toEqual([false, false]);
  });

  test("the options keep their indexes: upgrade first, keep stopped second", () => {
    expect(SANDBOX_QUESTION_OPTIONS[SANDBOX_OPTION.upgrade]).toBe("Upgrade and start over");
    expect(SANDBOX_QUESTION_OPTIONS[SANDBOX_OPTION.keepStopped]).toBe("Keep stopped");
  });

  test("the question is the factory's, carries its sandbox, and names the size and the next one", () => {
    const at = new Date(1_000);
    const q = sandboxQuestion(turn, onSmall, at);
    expect(q).toEqual({ id: sandboxQuestionId(turn), source: "factory", text: sandboxQuestionText(onSmall), options: SANDBOX_QUESTION_OPTIONS, turn, askedAt: at, sandbox: onSmall });
    expect(q.text).toContain("stopped answering");
    expect(q.text).toContain("It ran on 2 CPU, 4 GB.");
    expect(q.text).toContain("4 CPU, 8 GB is the next one up");
    expect(q.text).toContain("Keep stopped: the job fails");
  });

  test("an attempt reserved before plans ran on Render's default, and the largest size offers no upgrade", () => {
    expect(sandboxQuestionText({ cause: "frozen", plan: null })).toContain("1 CPU, 2 GB, Render's default size");
    expect(sandboxQuestionText({ cause: "frozen", plan: null })).toContain("2 CPU, 4 GB is the next one up");
    expect(sandboxQuestionText({ cause: "frozen", plan: "32c-128g" })).toContain("Upgrade and start over is not offered");
  });

  test("a picked size must be larger; no size is the next one up", () => {
    expect(sandboxUpgradeOf("2c-4g", null)).toEqual({ kind: "upgrade", plan: "4c-8g" });
    expect(sandboxUpgradeOf("2c-4g", "16c-32g")).toEqual({ kind: "upgrade", plan: "16c-32g" });
    expect(sandboxUpgradeOf("2c-4g", "2c-4g")).toEqual({ kind: "refused", reason: "not_larger", plan: "2c-4g" });
    expect(sandboxUpgradeOf("4c-8g", "1c-2g")).toEqual({ kind: "refused", reason: "not_larger", plan: "1c-2g" });
    expect(sandboxUpgradeOf(null, null)).toEqual({ kind: "upgrade", plan: "2c-4g" });
    expect(sandboxUpgradeOf("32c-128g", null)).toEqual({ kind: "refused", reason: "largest", plan: null });
  });

  test("a dashboard answer's picked size wins over a size named in its text", () => {
    expect(sandboxDecisionOf(onSmall, { option: 0, text: "8c-16g", sandboxPlan: "4c-8g" })).toEqual({ kind: "upgrade", plan: "4c-8g" });
    expect(sandboxDecisionOf(onSmall, { option: 1, text: "", sandboxPlan: "4c-8g" })).toEqual({ kind: "keep_stopped" });
    expect(sandboxDecisionOf(onSmall, { option: null, text: "hm" })).toEqual({ kind: "unclear" });
  });

  test.each([
    ["1", { option: 0, decision: { kind: "upgrade", plan: "4c-8g" } }],
    ["1. 16c-32g please", { option: 0, decision: { kind: "upgrade", plan: "16c-32g" } }],
    ["Upgrade and start over", { option: 0, decision: { kind: "upgrade", plan: "4c-8g" } }],
    ["upgrade", { option: 0, decision: { kind: "upgrade", plan: "4c-8g" } }],
    ["Upgrade to 8C-16G", { option: 0, decision: { kind: "upgrade", plan: "8c-16g" } }],
    ["1 2c-4g", { option: 0, decision: { kind: "refused", reason: "not_larger", plan: "2c-4g" } }],
    ["1 1c-2g", { option: 0, decision: { kind: "refused", reason: "not_larger", plan: "1c-2g" } }],
    ["2", { option: 1, decision: { kind: "keep_stopped" } }],
    ["keep stopped", { option: 1, decision: { kind: "keep_stopped" } }],
    ["why did it stop?", { option: null, decision: { kind: "unclear" } }],
    ["upgrades are expensive", { option: null, decision: { kind: "unclear" } }],
  ])("the reply %j", (body, expected) => {
    expect(parseSandboxAnswer(onSmall, body)).toMatchObject(expected);
  });

  test("a reply on the largest size cannot upgrade", () => {
    expect(parseSandboxAnswer({ cause: "frozen", plan: "32c-128g" }, "1").decision).toEqual({ kind: "refused", reason: "largest", plan: null });
  });

  test("a size is read only as a whole plan name", () => {
    expect(sandboxPlanInText("go 32c-128g")).toBe("32c-128g");
    expect(sandboxPlanInText("32c-64g")).toBe("32c-64g");
    expect(sandboxPlanInText("x4c-8g or 4c-8gb")).toBeNull();
    expect(sandboxPlanInText("bigger")).toBeNull();
  });

  test("a refusal says why and which sizes are larger", () => {
    expect(sandboxRefusalText("not_larger", "8c-16g", "2c-4g")).toBe("2c-4g is not larger than the sandbox's 8 CPU, 16 GB. Pick one of 16c-32g, 32c-64g, 32c-128g.");
    expect(sandboxRefusalText("largest", "32c-128g", null)).toContain("no larger one");
  });
});
