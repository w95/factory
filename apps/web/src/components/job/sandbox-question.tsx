"use client";

import { type CardQuestion, largerSandboxPlans, nextSandboxPlan, SANDBOX_OPTION_LABELS, type SandboxChoice, sandboxChoiceOf, sandboxOptionIndex, type SandboxQuestion, sandboxPlanLabel } from "@factory/core";
import { FolderInputIcon, type LucideIcon, PlayIcon, RotateCcwIcon, SquareIcon } from "lucide-react";
import { type FormEvent, type ReactNode, startTransition, useId, useState } from "react";
import { refusalProps } from "@/components/kit/field-refusal";
import { kindError, useFormAction } from "@/components/kit/use-form-action";
import { Button } from "@/components/ui/button";
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select";
import { Spinner } from "@/components/ui/spinner";
import { cn } from "@/lib/utils";
import { type AnswerState, answerQuestion } from "../../jobs/actions";

export const SANDBOX_PLAN_FIELD = "sandboxPlan";

export const LARGEST_SANDBOX_TEXT = "The job already ran on the largest sandbox size, so it cannot start over or migrate the files on a larger one.";
export const UPGRADE_HINT = "This size becomes the repository's sandbox size, and the job restarts as a new attempt from a fresh clone.";
export const BOTH_UPGRADES_HINT = "This size becomes the repository's sandbox size for either upgrade. Start over begins from a fresh clone; migrate brings the saved files along.";

const plural = (n: number, noun: string) => `${n} ${noun}${n === 1 ? "" : "s"}`;

/** What Upgrade and migrate the files would restore, said under the size picker. */
export function migrateHintText({ checkpoint }: SandboxQuestion): string | null {
  if (!checkpoint) return null;
  const worktrees = checkpoint.worktrees > 0 ? ` and ${plural(checkpoint.worktrees, "linked worktree")}` : "";
  return `Migrate restores the last checkpoint: ${plural(checkpoint.files, "changed file")}${worktrees}.`;
}

/** Why Upgrade and migrate the files is missing from the question's options when a larger size exists. On the largest size LARGEST_SANDBOX_TEXT says it. */
export function noMigrateText(sandbox: SandboxQuestion, question: Pick<CardQuestion, "options">): string | null {
  if (sandboxOptionIndex(question, "migrate") !== null || nextSandboxPlan(sandbox.plan) === null) return null;
  return "Upgrade and migrate the files is not offered: the attempt saved no checkpoint of its files yet.";
}

const UPGRADES: ReadonlySet<SandboxChoice> = new Set(["start_over", "migrate"]);

const ICONS: Readonly<Record<SandboxChoice, LucideIcon>> = { start_over: RotateCcwIcon, migrate: FolderInputIcon, continue: PlayIcon, keep_stopped: SquareIcon };

/** The buttons in reading order, the lead last: migrate when offered, else start over, else Continue on this size. */
const BUTTON_ORDER: readonly SandboxChoice[] = ["keep_stopped", "continue", "start_over", "migrate"];

export interface SandboxAnswer {
  state: AnswerState;
  pending: boolean;
  /** Ties the size select to a refusal about it: the host gives its status line this id. */
  statusId: string;
  /** The question's text and the size picker. */
  body: ReactNode;
  /** One button per option the question has: the upgrades it offers when a larger size exists, Continue on this size when the agent asked, and Keep stopped. */
  actions: ReactNode;
}

/**
 * The sandbox question's form, shared by the Inbox card and the job page: a size picker that lists only larger sizes
 * with the next one preselected, shared by both upgrades, and one button per option the question has instead of the
 * free text of an agent's question. Each button's value is its option's index, read by label. Only an upgrade sends a
 * size. `locked`: the host's reasons to take no answer.
 */
export function useSandboxAnswer({ job, question, sandbox, locked, textClass, buttonClass }: { job: string; question: CardQuestion; sandbox: SandboxQuestion; locked: boolean; textClass?: string; buttonClass?: string }): SandboxAnswer {
  const id = useId();
  const statusId = `${id}-status`;
  const selectId = `${id}-plan`;
  const hintId = `${id}-plan-hint`;
  const [requestId] = useState(() => crypto.randomUUID());
  const [picked, setPicked] = useState<number | null>(null);
  const { state, pending, ready, dispatch, form } = useFormAction(answerQuestion, { kind: "idle" }, kindError, { typed: false });
  const larger = largerSandboxPlans(sandbox.plan);
  const next = nextSandboxPlan(sandbox.plan);
  const offered = (choice: SandboxChoice) => sandboxOptionIndex(question, choice);
  const migrates = offered("migrate") !== null;
  const done = state.kind === "recorded" || state.kind === "already_answered" || state.kind === "closed";
  const disabled = locked || pending || done || !ready;
  const onSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const data = new FormData(event.currentTarget, (event.nativeEvent as SubmitEvent).submitter);
    const option = Number(data.get("option"));
    const choice = sandboxChoiceOf(question, option);
    if (choice === null || !UPGRADES.has(choice)) data.delete(SANDBOX_PLAN_FIELD);
    setPicked(option);
    startTransition(() => dispatch(data));
  };
  const spins = (option: number) => (pending || state.kind === "recorded") && picked === option;
  const shown = BUTTON_ORDER.flatMap((choice) => {
    const option = offered(choice);
    if (option === null || (UPGRADES.has(choice) && next === null)) return [];
    return [{ choice, option }];
  });
  const lead = shown.findLast(({ choice }) => choice !== "keep_stopped")?.choice;
  const noMigrate = noMigrateText(sandbox, question);
  return {
    state,
    pending,
    statusId,
    body: (
      <>
        <p className={cn("text-pretty break-words whitespace-pre-wrap", textClass)}>{question.text}</p>
        <form id={id} {...form} onSubmit={onSubmit} aria-label="Sandbox question" className="flex flex-col gap-1.5">
          <input type="hidden" name="job" value={job} />
          <input type="hidden" name="question" value={question.id} />
          <input type="hidden" name="requestId" value={requestId} />
          {next ? (
            <>
              <label htmlFor={selectId} className="text-[13px] font-medium">
                Sandbox size
              </label>
              <NativeSelect id={selectId} name={SANDBOX_PLAN_FIELD} defaultValue={next} disabled={disabled} className="w-full sm:w-56" {...refusalProps(state, SANDBOX_PLAN_FIELD, statusId, hintId)}>
                {larger.map((plan) => (
                  <NativeSelectOption key={plan} value={plan}>
                    {sandboxPlanLabel(plan)}
                  </NativeSelectOption>
                ))}
              </NativeSelect>
              <p id={hintId} className="text-pretty text-xs text-muted-foreground">
                {migrates ? `${BOTH_UPGRADES_HINT} ${migrateHintText(sandbox) ?? ""}`.trim() : UPGRADE_HINT}
              </p>
            </>
          ) : (
            <p className="text-pretty text-xs text-muted-foreground">{LARGEST_SANDBOX_TEXT}</p>
          )}
          {noMigrate ? <p className="text-pretty text-xs text-muted-foreground">{noMigrate}</p> : null}
        </form>
      </>
    ),
    actions: (
      <>
        {shown.map(({ choice, option }) => {
          const Icon = ICONS[choice];
          return (
            <Button key={choice} form={id} type="submit" name="option" value={option} variant={choice === lead ? undefined : "outline"} disabled={disabled} className={cn("press", buttonClass)}>
              {spins(option) ? <Spinner /> : <Icon className={choice === "keep_stopped" ? "fill-current" : undefined} />}
              {SANDBOX_OPTION_LABELS[choice]}
            </Button>
          );
        })}
      </>
    ),
  };
}
