import { z } from "zod";
import type { TurnId } from "./ids";
import { clipText } from "./pr-view";
import { isLargerSandboxPlan, largerSandboxPlans, nextSandboxPlan, RENDER_DEFAULT_SANDBOX_PLAN, SANDBOX_PLANS, SandboxPlan, sandboxPlanLabel } from "./sandbox-plan";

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

/** Why the factory asks about the sandbox. `frozen`: it stopped answering. `agent_request`: the agent called request_larger_sandbox. */
export const SANDBOX_QUESTION_CAUSES = ["frozen", "agent_request"] as const;
export const SandboxQuestionCause = z.enum(SANDBOX_QUESTION_CAUSES);
export type SandboxQuestionCause = z.infer<typeof SandboxQuestionCause>;

/** The longest agent's reason the question keeps. The agent may send more; sandboxQuestion clips it. */
export const SANDBOX_REASON_MAX = 1_000;

/**
 * The attempt's newest restorable checkpoint when the question was asked: when it was pushed, the files it saved in the
 * main checkout, and how many linked worktrees it saved.
 */
export const SandboxCheckpoint = z.strictObject({
  at: z.iso.datetime({ offset: true }),
  files: z.number().int().nonnegative(),
  worktrees: z.number().int().nonnegative(),
});
export type SandboxCheckpoint = z.infer<typeof SandboxCheckpoint>;

/**
 * `plan` is the size the attempt ran on. Null: it was reserved before plans, so it ran on Render's default. `reason`: the
 * agent's own words, only for `agent_request`. `checkpoint` absent: nothing can be migrated. Questions stored before
 * slice 5 have neither.
 */
export const SandboxQuestion = z.strictObject({
  cause: SandboxQuestionCause,
  plan: SandboxPlan.nullable(),
  reason: z.string().min(1).max(SANDBOX_REASON_MAX).optional(),
  checkpoint: SandboxCheckpoint.optional(),
});
export type SandboxQuestion = z.infer<typeof SandboxQuestion>;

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
  /** The size picked for either upgrade on a sandbox question. */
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

/** What a person can pick on the sandbox question, in the order the options are listed. */
export const SANDBOX_CHOICES = ["start_over", "migrate", "continue", "keep_stopped"] as const;
export type SandboxChoice = (typeof SANDBOX_CHOICES)[number];

/** Each choice's option label. An answer's option index means the label at that index of the question's own options. */
export const SANDBOX_OPTION_LABELS = {
  start_over: "Upgrade and start over",
  migrate: "Upgrade and migrate the files",
  continue: "Continue on this size",
  keep_stopped: "Keep stopped",
} as const satisfies Record<SandboxChoice, string>;

/** Migrating needs a checkpoint to restore and a larger size to restore it on. */
export const offersMigrate = (sandbox: SandboxQuestion): boolean => sandbox.checkpoint !== undefined && nextSandboxPlan(sandbox.plan) !== null;

/** Only a sandbox that still answers can go on: a frozen one is terminated at once. */
export const offersContinue = (sandbox: SandboxQuestion): boolean => sandbox.cause === "agent_request";

const offers = (sandbox: SandboxQuestion, choice: SandboxChoice): boolean => (choice === "migrate" ? offersMigrate(sandbox) : choice === "continue" ? offersContinue(sandbox) : true);

/** The choices this question offers. Upgrade and start over stays listed on the largest size, which refuses it with a reason. */
export const sandboxChoices = (sandbox: SandboxQuestion): SandboxChoice[] => SANDBOX_CHOICES.filter((choice) => offers(sandbox, choice));

export const sandboxQuestionOptions = (sandbox: SandboxQuestion): string[] => sandboxChoices(sandbox).map((choice) => SANDBOX_OPTION_LABELS[choice]);

/** The part of an open sandbox question that reading an answer needs. */
export type SandboxAsked = Pick<Question, "options"> & { sandbox: SandboxQuestion };

/** The choice an option index picks, read from the label at that index. Null: free text, or a label that is no choice. */
export function sandboxChoiceOf(question: Pick<Question, "options">, option: number | null): SandboxChoice | null {
  const label = option === null ? undefined : question.options[option];
  return SANDBOX_CHOICES.find((choice) => SANDBOX_OPTION_LABELS[choice] === label) ?? null;
}

/** The option index of a choice on this question, or null when the question does not offer it. */
export function sandboxOptionIndex(question: Pick<Question, "options">, choice: SandboxChoice): number | null {
  const index = question.options.indexOf(SANDBOX_OPTION_LABELS[choice]);
  return index === -1 ? null : index;
}

const ranOn = (plan: SandboxPlan | null) => (plan === null ? `${sandboxPlanLabel(RENDER_DEFAULT_SANDBOX_PLAN)}, Render's default size` : sandboxPlanLabel(plan));

const plural = (n: number, noun: string) => `${n} ${noun}${n === 1 ? "" : "s"}`;

/** How long before `at` the checkpoint was pushed, in whole minutes up to 90 and in hours past that. */
export function checkpointAgeText(checkpointAt: string, at: Date): string {
  const minutes = Math.max(0, Math.round((at.getTime() - Date.parse(checkpointAt)) / 60_000));
  if (minutes < 1) return "less than a minute";
  return minutes < 90 ? plural(minutes, "minute") : plural(Math.round(minutes / 60), "hour");
}

const savedText = ({ files, worktrees }: SandboxCheckpoint) => (worktrees > 0 ? `${plural(files, "changed file")} and ${plural(worktrees, "linked worktree")}` : plural(files, "changed file"));

function causeText({ cause, plan, reason }: SandboxQuestion): string[] {
  if (cause === "frozen") return [`The sandbox stopped answering, so the factory ended the turn. It ran on ${ranOn(plan)}. A build that needs more memory than the sandbox has often does this.`];
  return [`The agent asked for a larger sandbox, so the factory ended its turn. It ran on ${ranOn(plan)}.`, ...(reason ? [`The agent's reason: ${reason}`] : [])];
}

/** The question's text at `askedAt`: the cause, the size it ran on, and what each choice does or why it is not offered. */
export function sandboxQuestionText(sandbox: SandboxQuestion, askedAt: Date): string {
  const label = SANDBOX_OPTION_LABELS;
  const next = nextSandboxPlan(sandbox.plan);
  const upgrades = next
    ? [
        `${label.start_over}: pick a larger size (${sandboxPlanLabel(next)} is the next one up). The repo keeps that size for its later jobs, and the job starts a new attempt on it from a fresh clone of main. Work the sandbox had not pushed is lost.`,
        sandbox.checkpoint
          ? `${label.migrate}: the same choice of size, and the new attempt starts with the files of the last checkpoint, saved ${checkpointAgeText(sandbox.checkpoint.at, askedAt)} before this question: ${savedText(sandbox.checkpoint)}. Work after that checkpoint is lost.`
          : `${label.migrate} is not offered: the attempt saved no checkpoint of its files.`,
      ]
    : [`${label.start_over} is not offered, and neither is ${label.migrate}: the sandbox already ran on the largest size.`];
  const carryOn = offersContinue(sandbox) ? [`${label.continue}: the agent goes on in the same sandbox and session, and is told that the request was declined.`] : [];
  const stop = sandbox.cause === "frozen" ? `${label.keep_stopped}: the job fails, and its sandbox is gone.` : `${label.keep_stopped}: the job fails.`;
  return [...causeText(sandbox), ...upgrades, ...carryOn, stop].join("\n\n");
}

/** The factory's sandbox question. The agent's reason is trimmed and clipped to SANDBOX_REASON_MAX; an empty one is dropped. */
export function sandboxQuestion(turn: TurnId, sandbox: SandboxQuestion, askedAt: Date): Question & { sandbox: SandboxQuestion } {
  const reason = sandbox.reason === undefined ? "" : clipText(sandbox.reason.trim(), SANDBOX_REASON_MAX);
  const asked: SandboxQuestion = { cause: sandbox.cause, plan: sandbox.plan, ...(reason && { reason }), ...(sandbox.checkpoint && { checkpoint: sandbox.checkpoint }) };
  return { id: sandboxQuestionId(turn), source: "factory", text: sandboxQuestionText(asked, askedAt), options: sandboxQuestionOptions(asked), turn, askedAt, sandbox: asked };
}

export type SandboxRefusal = "not_larger" | "largest" | "no_checkpoint" | "continue_not_offered";

/** What an answer to the sandbox question asks for. `upgrade` with `migrate`: Upgrade and migrate the files. `unclear`: free text, which decides nothing. */
export type SandboxDecision =
  | { kind: "upgrade"; plan: SandboxPlan; migrate: boolean }
  | { kind: "continue" }
  | { kind: "keep_stopped" }
  | { kind: "refused"; reason: SandboxRefusal; plan: SandboxPlan | null }
  | { kind: "unclear" };

/** The upgrade a picked size asks for. No size picked is the next size up. */
export function sandboxUpgradeOf(current: SandboxPlan | null, picked: SandboxPlan | null, migrate: boolean): SandboxDecision {
  const next = nextSandboxPlan(current);
  if (next === null) return { kind: "refused", reason: "largest", plan: picked };
  if (picked === null) return { kind: "upgrade", plan: next, migrate };
  return isLargerSandboxPlan(current, picked) ? { kind: "upgrade", plan: picked, migrate } : { kind: "refused", reason: "not_larger", plan: picked };
}

const PLAN_IN_TEXT = new RegExp(`(?<![\\w-])(${SANDBOX_PLANS.join("|")})(?![\\w-])`, "i");

export const sandboxPlanInText = (text: string): SandboxPlan | null => (PLAN_IN_TEXT.exec(text)?.[1]?.toLowerCase() as SandboxPlan | undefined) ?? null;

/**
 * What a choice asks for on this question, whether or not the question lists it: a text reply can name a choice that is
 * not offered. Refusals, first match wins: `largest` (either upgrade), `no_checkpoint` (migrate), `not_larger` (either
 * upgrade), `continue_not_offered`.
 */
export function sandboxChoiceDecision(sandbox: SandboxQuestion, choice: SandboxChoice | null, picked: SandboxPlan | null): SandboxDecision {
  switch (choice) {
    case null:
      return { kind: "unclear" };
    case "keep_stopped":
      return { kind: "keep_stopped" };
    case "continue":
      return offersContinue(sandbox) ? { kind: "continue" } : { kind: "refused", reason: "continue_not_offered", plan: null };
    case "start_over":
      return sandboxUpgradeOf(sandbox.plan, picked, false);
    case "migrate":
      if (nextSandboxPlan(sandbox.plan) !== null && !sandbox.checkpoint) return { kind: "refused", reason: "no_checkpoint", plan: picked };
      return sandboxUpgradeOf(sandbox.plan, picked, true);
  }
}

/** An answer's choice comes from the label at its option index. Either upgrade takes the picked size, else a size its text names. */
export function sandboxDecisionOf(question: SandboxAsked, answer: Pick<Answer, "option" | "text" | "sandboxPlan">): SandboxDecision {
  const choice = sandboxChoiceOf(question, answer.option);
  const upgrades = choice === "start_over" || choice === "migrate";
  return sandboxChoiceDecision(question.sandbox, choice, upgrades ? (answer.sandboxPlan ?? sandboxPlanInText(answer.text)) : null);
}

const CHOICE_WORDS: readonly (readonly [RegExp, SandboxChoice])[] = [
  [/^(?:upgrade\s+and\s+)?migrate\b/i, "migrate"],
  [/^upgrade\b/i, "start_over"],
  [/^continue\b/i, "continue"],
];

/**
 * Reads a text reply to the sandbox question, such as an issue comment. An option's number or label picks it. Otherwise a
 * first line that starts with `migrate` or `upgrade and migrate` picks migrate, `upgrade` picks start over, and `continue`
 * picks continue; an upgrade goes to the size the reply names, or the next size up. A word for a choice the question does
 * not offer gives `option: null` and a refusal.
 */
export function parseSandboxAnswer(question: SandboxAsked, body: string): Pick<Answer, "option" | "text"> & { decision: SandboxDecision } {
  const parsed = parseAnswer(question, body);
  if (parsed.option !== null) return { ...parsed, decision: sandboxDecisionOf(question, parsed) };
  const worded = CHOICE_WORDS.find(([word]) => word.test(parsed.text))?.[1] ?? null;
  if (worded === null) return { ...parsed, decision: { kind: "unclear" } };
  const decision = sandboxChoiceDecision(question.sandbox, worded, worded === "continue" ? null : sandboxPlanInText(parsed.text));
  return { option: sandboxOptionIndex(question, worded), text: parsed.text, decision };
}

export function sandboxRefusalText(reason: SandboxRefusal, current: SandboxPlan | null, picked: SandboxPlan | null): string {
  switch (reason) {
    case "largest":
      return `The sandbox already ran on the largest size, ${ranOn(current)}. There is no larger one to upgrade to.`;
    case "not_larger":
      return `${picked ?? "That size"} is not larger than the sandbox's ${ranOn(current)}. Pick one of ${largerSandboxPlans(current).join(", ")}.`;
    case "no_checkpoint":
      return "There are no files to migrate: the attempt saved no checkpoint. Reply `upgrade` to start over on a larger size instead.";
    case "continue_not_offered":
      return "The sandbox stopped answering, so the job cannot continue on it. Reply `upgrade` to start over on a larger size, or keep the job stopped.";
  }
}

const UNCLEAR_PARTS: Readonly<Record<SandboxChoice, (n: number) => string>> = {
  start_over: (n) => `\`${n}\` or \`upgrade\` to start over on the next size up, \`upgrade 8c-16g\` to name a larger size`,
  migrate: (n) => `\`${n}\` or \`migrate\` to move the files to the next size up`,
  continue: (n) => `\`${n}\` or \`continue\` to go on on this size`,
  keep_stopped: (n) => `\`${n}\` to keep the job stopped`,
};

/** The reply to a text answer of the sandbox question that picks no choice, listing the question's own options. */
export function sandboxUnclearText(question: Pick<Question, "options">): string {
  const parts = SANDBOX_CHOICES.flatMap((choice) => {
    const index = sandboxOptionIndex(question, choice);
    return index === null ? [] : [UNCLEAR_PARTS[choice](index + 1)];
  });
  const listed = parts.length > 1 ? `${parts.slice(0, -1).join(", ")}, or ${parts.at(-1)}` : (parts[0] ?? "with one of the options");
  return `That does not answer the sandbox question. Reply ${listed}.`;
}
