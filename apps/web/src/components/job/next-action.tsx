"use client";

import { type JobActions, jobActions } from "@factory/core";
import { type RefObject, useLayoutEffect, useRef } from "react";
import { JobControls, type QuestionPage, MergePanel, PrControls, QuestionCard, SandboxQuestionCard } from "@/app/(dashboard)/jobs/[id]/controls";
import { useMe } from "@/components/me";
import { actsOf, canInterrupt, driverOfView, isStopping, type JobView, latestTurn, messageRoute, openQuestion } from "../../live/timeline";
import { DriverBar } from "./driver-bar";
import { ReactorFailureLine, shownFailures } from "./reactor-failure-line";
import { RetryPanel } from "./retry-form";

/** The one thing the job page leads with, most urgent first. */
export type Focus = "question" | "merge" | "pr_failed" | "retry" | "controls";

const steerable = (offer: JobActions["steer"]) => offer === true || offer.no === "held_by";

/** Whether the message box or Interrupt has anything to offer this person, a disabled box with the holder's name included. */
export const controlsApply = (view: JobView, can: JobActions): boolean =>
  isStopping(view) || (messageRoute(view) !== null && steerable(can.steer)) || (canInterrupt(view) && steerable(can.interrupt));

export function focusOf(view: JobView, can: JobActions): Focus | null {
  if (isStopping(view)) return "controls";
  if (openQuestion(view)) return "question";
  if ((view.stage === "merged" && view.merge.watch) || (view.stage === "pr" && view.merge.prState === "open" && view.merge.decision)) return "merge";
  if (view.stage !== "failed" && latestTurn(view)?.pr?.result?.kind === "failed") return "pr_failed";
  if (view.stage === "failed") return "retry";
  if (controlsApply(view, can)) return "controls";
  return null;
}

/** The factory's failure line when it keeps failing on the job, the hold strip when someone drives it, then the panel of its focus. */
export function NextAction({ job, view }: { job: string; view: JobView }) {
  const can = jobActions(actsOf(view), useMe());
  const focus = focusOf(view, can);
  // Kept after the render that closes a question and before the leaving card's cleanup reads it.
  const page = useRef<QuestionPage>({ open: null, answers: {} });
  const questionId = openQuestion(view)?.id ?? null;
  useLayoutEffect(() => {
    page.current = { open: questionId, answers: view.answers };
  }, [questionId, view.answers]);
  const held = driverOfView(view) !== null;
  const failures = shownFailures(view.reactorFailure);
  if (!held && focus === null && failures.length === 0) return null;
  return (
    <div className="flex flex-col gap-2">
      {failures.map((failure) => (
        <ReactorFailureLine key={failure.retryAt ? "running" : "gave-up"} failure={failure} />
      ))}
      {held ? <DriverBar job={job} view={view} /> : null}
      <FocusPanel job={job} view={view} focus={focus} can={can} page={page} />
    </div>
  );
}

function FocusPanel({ job, view, focus, can, page }: { job: string; view: JobView; focus: Focus | null; can: JobActions; page: RefObject<QuestionPage> }) {
  switch (focus) {
    case "question": {
      const question = openQuestion(view)!;
      const blocked = can.answer !== true && can.answer.no === "held_by" ? can.answer : null;
      if (question.sandbox) return <SandboxQuestionCard key={question.id} job={job} question={question} sandbox={question.sandbox} answered={view.answers[question.id]} blocked={blocked} />;
      return <QuestionCard key={question.id} job={job} question={question} answered={view.answers[question.id]} blocked={blocked} page={page} />;
    }
    case "merge":
      return <MergePanel job={job} view={view} />;
    case "pr_failed":
      return <PrControls view={view} />;
    case "retry":
      return <RetryPanel job={job} view={view} />;
    case "controls":
      return <JobControls job={job} view={view} />;
    case null:
      return null;
  }
}
