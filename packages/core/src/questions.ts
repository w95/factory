import { z } from "zod";
import type { TurnId } from "./ids";
import { clipText } from "./pr-view";
import { isLargerSandboxPlan, largerSandboxPlans, nextSandboxPlan, RENDER_DEFAULT_SANDBOX_PLAN, SANDBOX_PLANS, type SandboxPlan, sandboxPlanLabel } from "./sandbox-plan";

export const QuestionId = z
  .string()
  .regex(/^q:[A-Za-z0-9][A-Za-z0-9_.-]{0,199}:(?:\d+|pr|sandbox)$/, "expected q:<turn>:<seq>, q:<turn>:pr or q:<turn>:sandbox")
  .brand<"QuestionId">();
export type QuestionId = z.infer<typeof QuestionId>;

export const agentQuestionId = (turn: TurnId, seq: number): QuestionId => QuestionId.parse(`q:${turn}:${seq}`);
export const factoryQuestionId = (turn: TurnId): QuestionId => QuestionId.parse(`q:${turn}:pr`);
export const sandboxQuestionId = (turn: TurnId): QuestionId => QuestionId.parse(`q:${turn}:sandbox`);
export const isSandboxQuestionId = (id: string): boolean => id.endsWith(":sandbox");
export const turnOfQuestion = (id: QuestionId): TurnId => id.slice(2, id.lastIndexOf(":")) as TurnId;

/** Why the factory asks about the sandbox. Slice 5 adds the agent's own request. */
export const SANDBOX_QUESTION_CAUSES = ["frozen"] as const;
export type SandboxQuestionCause = (typeof SANDBOX_QUESTION_CAUSES)[number];

/** `plan` is the size the attempt ran on. Null: it was reserved before plans, so it ran on Render's default. */
export interface SandboxQuestion {
  cause: SandboxQuestionCause;
  plan: SandboxPlan | null;
}

export interface Question {
  id: QuestionId;
  source: "agent" | "factory";
  text: string;
  options: readonly string[];
  turn: TurnId;
  askedAt: Date;
  /** Set only on the factory's sandbox question. */
  sandbox?: SandboxQuestion;
}

export const ANSWER_TEXT_MAX = 4_000;

export interface Answer {
  questionId: QuestionId;
  /** 0-based index into the question's options, or null for a free-text answer. */
  option: number | null;
  text: string;
  by: string;
  /** The size picked for "Upgrade and start over" on a sandbox question. */
  sandboxPlan?: SandboxPlan;
}

export function answerText(question: Pick<Question, "options">, answer: Pick<Answer, "option" | "text">): string {
  const label = answer.option === null ? null : (question.options[answer.option] ?? `option ${answer.option + 1}`);
  return [label, answer.text.trim()].filter(Boolean).join(": ");
}

const clipAnswer = (text: string) => clipText(text.trim(), ANSWER_TEXT_MAX);

const OPTION_NUMBER = /^(\d{1,2})[.):]?(?:\s+(.*))?$/;

/**
 * Reads a reply written as text, such as an issue comment. Quoted lines (`>`) are dropped first. A first line of
 * `2`, `2.` or `2) with a note` picks option 2, and a first line equal to an option's label picks that option, ignoring
 * case. Anything else is a free-text answer.
 */
export function parseAnswer(question: Pick<Question, "options">, body: string): Pick<Answer, "option" | "text"> {
  const lines = body.split(/\r?\n/).filter((line) => !line.trimStart().startsWith(">"));
  const first = lines.findIndex((line) => line.trim() !== "");
  if (first === -1) return { option: null, text: "" };
  const head = lines[first]!.trim();
  const rest = (...extra: string[]) => clipAnswer([...extra, ...lines.slice(first + 1)].join("\n"));
  const numbered = OPTION_NUMBER.exec(head);
  const n = numbered ? Number(numbered[1]) : 0;
  if (numbered && n >= 1 && n <= question.options.length) return { option: n - 1, text: rest(numbered[2] ?? "") };
  const labeled = question.options.findIndex((option) => option.trim().toLowerCase() === head.toLowerCase());
  if (labeled !== -1) return { option: labeled, text: rest() };
  return { option: null, text: clipAnswer(lines.slice(first).join("\n")) };
}

export const SANDBOX_QUESTION_OPTIONS = ["Upgrade and start over", "Keep stopped"] as const;
export const SANDBOX_OPTION = { upgrade: 0, keepStopped: 1 } as const;

const ranOn = (plan: SandboxPlan | null) => (plan === null ? `${sandboxPlanLabel(RENDER_DEFAULT_SANDBOX_PLAN)}, Render's default size` : sandboxPlanLabel(plan));

export function sandboxQuestionText({ plan }: SandboxQuestion): string {
  const next = nextSandboxPlan(plan);
  const upgrade = next
    ? `${SANDBOX_QUESTION_OPTIONS[SANDBOX_OPTION.upgrade]}: pick a larger size (${sandboxPlanLabel(next)} is the next one up). The repo keeps that size for its later jobs, and the job starts a new attempt on it from a fresh clone of main. Work the sandbox had not pushed is lost.`
    : `${SANDBOX_QUESTION_OPTIONS[SANDBOX_OPTION.upgrade]} is not offered: the sandbox already ran on the largest size.`;
  return [
    `The sandbox stopped answering, so the factory ended the turn. It ran on ${ranOn(plan)}. A build that needs more memory than the sandbox has often does this.`,
    upgrade,
    `${SANDBOX_QUESTION_OPTIONS[SANDBOX_OPTION.keepStopped]}: the job fails, and its sandbox is gone.`,
  ].join("\n\n");
}

export const sandboxQuestion = (turn: TurnId, sandbox: SandboxQuestion, askedAt: Date): Question => ({
  id: sandboxQuestionId(turn),
  source: "factory",
  text: sandboxQuestionText(sandbox),
  options: SANDBOX_QUESTION_OPTIONS,
  turn,
  askedAt,
  sandbox,
});

export type SandboxRefusal = "not_larger" | "largest";

/** What an answer to the sandbox question asks for. `unclear`: free text, which decides nothing. */
export type SandboxDecision =
  | { kind: "upgrade"; plan: SandboxPlan }
  | { kind: "keep_stopped" }
  | { kind: "refused"; reason: SandboxRefusal; plan: SandboxPlan | null }
  | { kind: "unclear" };

/** The upgrade a picked size asks for. No size picked is the next size up. */
export function sandboxUpgradeOf(current: SandboxPlan | null, picked: SandboxPlan | null): SandboxDecision {
  const next = nextSandboxPlan(current);
  if (next === null) return { kind: "refused", reason: "largest", plan: picked };
  if (picked === null) return { kind: "upgrade", plan: next };
  return isLargerSandboxPlan(current, picked) ? { kind: "upgrade", plan: picked } : { kind: "refused", reason: "not_larger", plan: picked };
}

const PLAN_IN_TEXT = new RegExp(`(?<![\\w-])(${SANDBOX_PLANS.join("|")})(?![\\w-])`, "i");

export const sandboxPlanInText = (text: string): SandboxPlan | null => (PLAN_IN_TEXT.exec(text)?.[1]?.toLowerCase() as SandboxPlan | undefined) ?? null;

export function sandboxDecisionOf(sandbox: SandboxQuestion, answer: Pick<Answer, "option" | "text" | "sandboxPlan">): SandboxDecision {
  if (answer.option === SANDBOX_OPTION.keepStopped) return { kind: "keep_stopped" };
  if (answer.option !== SANDBOX_OPTION.upgrade) return { kind: "unclear" };
  return sandboxUpgradeOf(sandbox.plan, answer.sandboxPlan ?? sandboxPlanInText(answer.text));
}

const UPGRADE_WORD = /^upgrade\b/i;

/**
 * Reads a text reply to the sandbox question, such as an issue comment. `1`, the option's label or a first line that starts
 * with `upgrade` picks the upgrade: to the size the reply names, or the next size up when it names none.
 */
export function parseSandboxAnswer(sandbox: SandboxQuestion, body: string): Pick<Answer, "option" | "text"> & { decision: SandboxDecision } {
  const parsed = parseAnswer({ options: SANDBOX_QUESTION_OPTIONS }, body);
  const answer = parsed.option === null && UPGRADE_WORD.test(parsed.text) ? { option: SANDBOX_OPTION.upgrade, text: parsed.text } : parsed;
  return { ...answer, decision: sandboxDecisionOf(sandbox, answer) };
}

export function sandboxRefusalText(reason: SandboxRefusal, current: SandboxPlan | null, picked: SandboxPlan | null): string {
  if (reason === "largest") return `The sandbox already ran on the largest size, ${ranOn(current)}. There is no larger one to upgrade to.`;
  return `${picked ?? "That size"} is not larger than the sandbox's ${ranOn(current)}. Pick one of ${largerSandboxPlans(current).join(", ")}.`;
}

/** The reply to a text answer of the sandbox question that picks neither option. */
export const SANDBOX_UNCLEAR_TEXT = "That does not answer the sandbox question. Reply `1` or `upgrade` to start over on the next size up, `upgrade 8c-16g` to name a larger size, or `2` to keep the job stopped.";
