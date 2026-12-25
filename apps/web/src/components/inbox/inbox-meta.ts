import type { InboxItem, InboxKind, JobActions } from "@factory/core";
import { asksAboutSandbox, failedReasonOf, sandboxCauseOf } from "../jobs/job-status";
import { CircleAlertIcon, GitPullRequestIcon, HandIcon, type LucideIcon, MemoryStickIcon, MessageCircleQuestionIcon, OctagonAlertIcon, PauseIcon, TriangleAlertIcon } from "lucide-react";

export type Tone = "neutral" | "primary" | "info" | "warning" | "destructive";

/** What each kind is called on the card, and the tone its age pill and reason badge take. */
export const KIND: Readonly<Record<InboxKind, { label: string; icon: LucideIcon; tone: Tone }>> = {
  question: { label: "Question", icon: MessageCircleQuestionIcon, tone: "primary" },
  revert_failed: { label: "Revert failed", icon: TriangleAlertIcon, tone: "destructive" },
  review: { label: "Review", icon: GitPullRequestIcon, tone: "info" },
  idle: { label: "Interrupted", icon: PauseIcon, tone: "primary" },
  held_idle: { label: "Idle hold", icon: HandIcon, tone: "warning" },
  failed: { label: "Failed", icon: CircleAlertIcon, tone: "destructive" },
  stuck: { label: "Factory failing", icon: OctagonAlertIcon, tone: "destructive" },
  memory_limit: { label: "Memory", icon: MemoryStickIcon, tone: "neutral" },
};

/** The kind's tone, except that a stop a person asked for is neutral: it is a decision, not an error. */
export const toneOf = (item: InboxItem): Tone => (item.kind === "failed" && item.card.stageCause === "stop" ? "neutral" : KIND[item.kind].tone);

/** devl's risk tint, carried by the age pill: how urgent the kind is, at a glance. */
export const TONE_TINT: Readonly<Record<Tone, string>> = {
  neutral: "bg-muted text-muted-foreground",
  primary: "bg-primary/8 text-primary-text dark:bg-primary/16",
  info: "bg-info/12 text-info-foreground",
  warning: "bg-warning/14 text-warning-foreground",
  destructive: "bg-destructive/12 text-destructive-foreground",
};

/** The row's chip: a few words on why the item is here. The full sentence waits in the expanded row. */
export function reasonOf(item: InboxItem): string {
  const attention = item.card.attention;
  switch (item.kind) {
    case "question":
      if (asksAboutSandbox(item.card)) return sandboxCauseOf(item.card) === "agent_request" ? "Wants a larger sandbox" : "Sandbox froze";
      return attention?.kind === "pr_failed" ? "No PR" : "Question";
    case "review":
      return attention?.kind === "would_merge" ? "Would merge" : "Handed over";
    case "revert_failed":
      return attention?.kind === "revert_failed" && attention.retried ? "Retry failed" : "Main is red";
    case "idle":
      return "Interrupted";
    case "held_idle":
      return "Hold idle";
    case "failed":
      return failedReasonOf(item.card);
    case "stuck":
      return attention?.kind === "stuck" && attention.gaveUp ? "Gave up" : "Keeps failing";
    case "memory_limit":
      return "Builds want more memory";
  }
}

export interface Shortcuts {
  Y?: string;
  N?: string;
}

/** What Y and N press on the item's card, as the footer hint words it. Only offered actions get a key, and every offered Dismiss gets N. */
export function shortcutsOf(item: InboxItem, can: Pick<JobActions, "dismiss" | "merge" | "retryJob" | "retryRevert">): Shortcuts {
  const dismiss = typeof can.dismiss === "string" ? "dismiss" : undefined;
  switch (item.kind) {
    case "failed":
      return { Y: can.retryJob === true && !item.card.acts.retryOpen ? "retry" : undefined, N: dismiss };
    case "revert_failed":
      return { Y: can.retryRevert === true ? "retry revert" : undefined, N: dismiss };
    case "review":
      return { Y: "no" in can.merge ? undefined : "merge", N: dismiss };
    case "held_idle":
    case "idle":
    case "stuck":
    case "memory_limit":
      return { N: dismiss };
    case "question":
      return {};
  }
}
