"use client";

import { type CardQuestion, largerSandboxPlans, nextSandboxPlan, SANDBOX_OPTION, SANDBOX_QUESTION_OPTIONS, type SandboxQuestion, sandboxPlanLabel } from "@factory/core";
import { RotateCcwIcon, SquareIcon } from "lucide-react";
import { type FormEvent, type ReactNode, startTransition, useId, useState } from "react";
import { refusalProps } from "@/components/kit/field-refusal";
import { kindError, useFormAction } from "@/components/kit/use-form-action";
import { Button } from "@/components/ui/button";
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select";
import { Spinner } from "@/components/ui/spinner";
import { cn } from "@/lib/utils";
import { type AnswerState, answerQuestion } from "../../jobs/actions";

export const SANDBOX_PLAN_FIELD = "sandboxPlan";

export const LARGEST_SANDBOX_TEXT = "The job already ran on the largest sandbox size, so it cannot start over on a larger one.";
export const UPGRADE_HINT = "This size becomes the repository's sandbox size, and the job restarts as a new attempt from a fresh clone.";

export interface SandboxAnswer {
  state: AnswerState;
  pending: boolean;
  /** Ties the size select to a refusal about it: the host gives its status line this id. */
  statusId: string;
  /** The question's text and the size picker. */
  body: ReactNode;
  /** Upgrade and start over, when a larger size exists, then Keep stopped. */
  actions: ReactNode;
}

/**
 * The sandbox question's form, shared by the Inbox card and the job page: a size picker that lists only larger sizes
 * with the next one preselected, and two choices instead of the options and free text of an agent's question. Keep
 * stopped sends no size, so the answer names one only when it upgrades. `locked`: the host's reasons to take no answer.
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
  const done = state.kind === "recorded" || state.kind === "already_answered" || state.kind === "closed";
  const disabled = locked || pending || done || !ready;
  const onSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const data = new FormData(event.currentTarget, (event.nativeEvent as SubmitEvent).submitter);
    if (data.get("option") !== String(SANDBOX_OPTION.upgrade)) data.delete(SANDBOX_PLAN_FIELD);
    setPicked(Number(data.get("option")));
    startTransition(() => dispatch(data));
  };
  const spins = (option: number) => (pending || state.kind === "recorded") && picked === option;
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
                {UPGRADE_HINT}
              </p>
            </>
          ) : (
            <p className="text-pretty text-xs text-muted-foreground">{LARGEST_SANDBOX_TEXT}</p>
          )}
        </form>
      </>
    ),
    actions: (
      <>
        <Button form={id} type="submit" name="option" value={SANDBOX_OPTION.keepStopped} variant="outline" disabled={disabled} className={cn("press", buttonClass)}>
          {spins(SANDBOX_OPTION.keepStopped) ? <Spinner /> : <SquareIcon className="fill-current" />}
          {SANDBOX_QUESTION_OPTIONS[SANDBOX_OPTION.keepStopped]}
        </Button>
        {next ? (
          <Button form={id} type="submit" name="option" value={SANDBOX_OPTION.upgrade} disabled={disabled} className={cn("press", buttonClass)}>
            {spins(SANDBOX_OPTION.upgrade) ? <Spinner /> : <RotateCcwIcon />}
            {SANDBOX_QUESTION_OPTIONS[SANDBOX_OPTION.upgrade]}
          </Button>
        ) : null}
      </>
    ),
  };
}
