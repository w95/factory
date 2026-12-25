"use client";

import { type BoardCard as Card, computeUse, harnessLine, jobPath } from "@factory/core";
import { GitPullRequestIcon, ListChecksIcon } from "lucide-react";
import { motion } from "motion/react";
import Link from "next/link";
import type { Ref } from "react";
import { Who } from "@/components/activity/actor-names";
import type { StatusTone } from "@/components/jobs/job-status";
import { statusOf } from "@/components/jobs/job-status";
import { type JobsNav, openOnPlainClick } from "@/components/jobs/jobs-nav";
import { StatusMark, toneDot } from "@/components/jobs/status-pill";
import { useMe } from "@/components/me";
import { cn } from "@/lib/utils";
import { formatAge } from "../../live/format";
import { Spend } from "../spend";

/** How long a card that just changed stage stays highlighted. */
const ARRIVAL_MS = 2_400;

const CARD_MOVE = { type: "spring", stiffness: 500, damping: 40 } as const;

const STATUS_TEXT: Readonly<Record<StatusTone, string>> = {
  primary: "text-primary-text",
  warning: "text-warning-foreground",
  info: "text-info-foreground",
  error: "text-destructive-foreground",
  success: "text-success-foreground",
  secondary: "text-muted-foreground",
};

function TakenOver({ by }: { by: string }) {
  const mine = useMe().actor === by;
  return (
    <span className="inline-flex h-5 min-w-0 max-w-[65%] shrink-0 items-center gap-1.5 rounded-full border px-2 text-[11px]">
      <span aria-hidden className={cn("size-1.5 shrink-0 rounded-full", toneDot("info"))} />
      <span className="truncate">Taken over by {mine ? "you" : <Who actor={by} className="" />}</span>
    </span>
  );
}

/** The card's one status, in the same hairline pill as the list row's. The recipe's checks have their own mark beside it, so the line leaves them out. */
function Status({ card }: { card: Card }) {
  if (card.attention?.kind === "taken_over") return <TakenOver by={card.attention.by} />;
  const status = statusOf({ attention: card.attention, ci: card.ci, live: card.live, evidence: null, stage: card.stage, stageCause: card.stageCause });
  if (!status) return null;
  return (
    <span data-status={status.tone} aria-live={status.busy ? "polite" : undefined} className="flex min-w-0 shrink-0 basis-auto max-w-[65%]">
      <StatusMark pill label={status.line} dot={toneDot(status.tone)} busy={status.busy} title={status.line} className="shrink" />
    </span>
  );
}

const EVIDENCE_TEXT: Readonly<Record<NonNullable<Card["evidence"]>["tone"], string>> = { success: STATUS_TEXT.success, destructive: STATUS_TEXT.error, warning: STATUS_TEXT.warning, muted: STATUS_TEXT.secondary };

/** The recipe's checks as a mark beside the status, so a question never hides them. */
function Evidence({ line }: { line: NonNullable<Card["evidence"]> }) {
  const count = /\d+\/\d+/.exec(line.text)?.[0];
  return (
    <span title={line.text} aria-label={line.text} data-evidence={line.tone} className={cn("inline-flex shrink-0 items-center gap-0.5 tabular-nums", EVIDENCE_TEXT[line.tone])}>
      <ListChecksIcon aria-hidden className="size-3" />
      {count}
    </span>
  );
}

function mergeRefs<T>(...refs: (Ref<T> | undefined)[]) {
  return (element: T | null) => {
    for (const ref of refs) {
      if (typeof ref === "function") ref(element);
      else if (ref) ref.current = element;
    }
  };
}

// AnimatePresence in popLayout mode measures an exiting card through the ref it passes to each child.
export function BoardCard({ ref, card, now, movedAt, nav }: { ref?: Ref<HTMLLIElement>; card: Card; now: number; movedAt: number | undefined; nav?: JobsNav }) {
  const arriving = movedAt !== undefined && now - movedAt < ARRIVAL_MS;
  const selected = nav?.selected === card.id;
  const { ref: itemRef, ...item } = nav?.itemProps(card.id) ?? { ref: undefined };
  return (
    <motion.li
      ref={mergeRefs(ref, itemRef)}
      {...item}
      layout
      layoutId={card.id}
      initial={{ opacity: 0, scale: 0.97 }}
      animate={{ opacity: 1, scale: 1 }}
      exit={{ opacity: 0, scale: 0.97, transition: { duration: 0.15 } }}
      transition={{ layout: CARD_MOVE, default: { duration: 0.2, ease: [0.23, 1, 0.32, 1] } }}
      data-job={card.id}
      data-stage={card.stage}
      data-selected={selected || undefined}
      className={cn(
        "group relative flex min-w-0 shrink-0 scroll-my-2 cursor-pointer flex-col gap-2 overflow-hidden rounded-lg border bg-card p-2.5 text-left outline-none transition-[background-color,border-color,scale] duration-150 ease-out hover:bg-accent/40 focus-visible:ring-2 focus-visible:ring-ring active:scale-[0.98] data-active:border-input data-active:bg-accent/40",
        selected && "border-primary bg-accent/40 ring-1 ring-primary hover:border-primary data-active:border-primary",
      )}
    >
      {arriving ? (
        <motion.span
          key={movedAt}
          aria-hidden
          initial={{ opacity: 1 }}
          animate={{ opacity: 0 }}
          transition={{ duration: ARRIVAL_MS / 1000, ease: "easeOut" }}
          className="pointer-events-none absolute -inset-px rounded-lg ring-2 ring-foreground/20"
        />
      ) : null}
      <Link
        href={jobPath(card.id)}
        aria-label={`Open ${card.title}`}
        onClick={nav ? (event) => openOnPlainClick(event, () => nav.open(card.id)) : undefined}
        className="absolute inset-0 rounded-lg outline-none focus-visible:ring-2 focus-visible:ring-ring"
      />
      <span className="flex min-w-0 items-center gap-2 text-muted-foreground text-xs">
        <span className="shrink-0 font-mono">{card.key}</span>
        {card.attempt > 1 ? <span className="shrink-0 tabular-nums">Attempt {card.attempt}</span> : null}
        <span className="ms-auto truncate">{harnessLine({ harness: card.harness, model: card.model ?? null })}</span>
      </span>
      <span className="line-clamp-2 break-words leading-snug">{card.title}</span>
      {/* One line at every width: the spend gives way first, so the age never wraps onto a line of its own. */}
      <span data-meta className="flex min-w-0 items-center gap-2 text-muted-foreground text-xs">
        <Status card={card} />
        {card.evidence ? <Evidence line={card.evidence} /> : null}
        {card.pr ? (
          <a href={card.pr.url} target="_blank" rel="noreferrer" className="relative z-10 inline-flex shrink-0 items-center gap-0.5 rounded-sm text-foreground underline-offset-2 hover:underline">
            <GitPullRequestIcon className="size-3" aria-hidden />#{card.pr.number}
          </a>
        ) : null}
        <span className="ms-auto min-w-0 truncate font-mono text-[11px] text-faint-foreground">
          <Spend model={card.spend.model} compute={computeUse(card.spend.awake, now)} suffix={card.attempt > 1 && card.spend.model.usd !== null ? " total" : undefined} />
        </span>
        <span className="shrink-0 tabular-nums" title="Time in this stage">
          {formatAge(now - card.stageAt.getTime())}
        </span>
      </span>
    </motion.li>
  );
}
