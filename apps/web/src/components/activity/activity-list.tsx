"use client";

import type { ActivitySubject } from "@factory/db";
import type { Activity, ActivityAction } from "@factory/events";
import {
  CircleStopIcon,
  EyeOffIcon,
  FilePlusIcon,
  FolderPlusIcon,
  GitMergeIcon,
  HandIcon,
  KeyRoundIcon,
  LinkIcon,
  type LucideIcon,
  MessageCircleReplyIcon,
  MessageSquareIcon,
  PauseIcon,
  PowerIcon,
  PowerOffIcon,
  RotateCcwIcon,
  SlidersHorizontalIcon,
  TerminalIcon,
  UnlinkIcon,
  UserCheckIcon,
  UserMinusIcon,
  UserPlusIcon,
  UserXIcon,
  Undo2Icon,
} from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { type MouseEvent, useEffect } from "react";
import { type ListItemProps, useListKeys } from "@/components/kit/use-list-keys";
import { LocalTime } from "@/components/local-time";
import { can, INBOX_KINDS, type InboxKind, itemKey, type JobId, jobPath, type Role, settleMoveId } from "@factory/core";
import { useMe } from "@/components/me";
import { ownerOnlyArea } from "@/components/not-found-copy";
import { cn } from "@/lib/utils";
import { Who } from "./actor-names";

const ACTION: Record<ActivityAction, { verb: string; icon: LucideIcon }> = {
  filed: { verb: "filed", icon: FilePlusIcon },
  answered: { verb: "answered", icon: MessageCircleReplyIcon },
  steered: { verb: "sent a message to", icon: MessageSquareIcon },
  interrupted: { verb: "interrupted", icon: PauseIcon },
  stopped: { verb: "stopped", icon: CircleStopIcon },
  took_over: { verb: "took over", icon: HandIcon },
  handed_back: { verb: "handed back", icon: Undo2Icon },
  forced_hand_back: { verb: "forced a hand back of", icon: Undo2Icon },
  approved_merge: { verb: "pressed Merge on", icon: GitMergeIcon },
  retried_job: { verb: "retried", icon: RotateCcwIcon },
  retried_pr: { verb: "retried the PR of", icon: RotateCcwIcon },
  retried_revert: { verb: "retried the revert of", icon: RotateCcwIcon },
  dismissed: { verb: "dismissed an Inbox item of", icon: EyeOffIcon },
  ran_command: { verb: "ran a command in", icon: TerminalIcon },
  invited: { verb: "invited", icon: UserPlusIcon },
  revoked_invite: { verb: "revoked the invite of", icon: UserXIcon },
  joined: { verb: "joined the team", icon: UserCheckIcon },
  removed: { verb: "removed", icon: UserMinusIcon },
  changed_settings: { verb: "changed the", icon: SlidersHorizontalIcon },
  confirmed_key_backup: { verb: "confirmed the encryption key is backed up", icon: KeyRoundIcon },
  changed_repo_policy: { verb: "changed the policy of", icon: SlidersHorizontalIcon },
  added_repo: { verb: "added", icon: FolderPlusIcon },
  enabled_repo: { verb: "enabled", icon: PowerIcon },
  disabled_repo: { verb: "disabled", icon: PowerOffIcon },
  saved_secret: { verb: "saved a secret of", icon: KeyRoundIcon },
  removed_secret: { verb: "removed a secret of", icon: KeyRoundIcon },
  exposed_secret_to_checks: { verb: "let recipe checks read a secret of", icon: KeyRoundIcon },
  withheld_secret_from_checks: { verb: "kept from recipe checks a secret of", icon: KeyRoundIcon },
  linked_account: { verb: "linked an account", icon: LinkIcon },
  unlinked_account: { verb: "disconnected an account", icon: UnlinkIcon },
  saved_source: { verb: "saved the connection to", icon: KeyRoundIcon },
};

const SOURCE_LABEL = { linear: "Linear", slack: "Slack" } as const;

/** A job page's own activity has no subject: every row is about that job. */
export type ActivityEntry = Activity & { subject?: ActivitySubject };

function Subject({ entry }: { entry: ActivityEntry }) {
  const { subject } = entry;
  if (subject === undefined) return "this job";
  if (subject.kind === "member") return entry.action === "joined" ? null : <span className="font-medium text-foreground">{subject.login}</span>;
  if (subject.kind === "settings") return <span className="font-medium text-foreground">settings</span>;
  if (subject.kind === "repo") return <span className="font-mono font-medium text-foreground">{subject.repo}</span>;
  if (subject.kind === "account") return null;
  if (subject.kind === "source") return <span className="font-medium text-foreground">{SOURCE_LABEL[subject.source]}</span>;
  return (
    <Link href={jobPath(subject.job)} className="font-medium text-foreground underline-offset-4 hover:underline">
      {subject.title ?? subject.job}
    </Link>
  );
}

/** What a dismissed Inbox item was, read from its item key (`<kind>:<job>#<attempt>:<instance>`), which the row never shows. */
const DISMISSED: Readonly<Record<InboxKind, string>> = {
  question: "dismissed the question of",
  review: "dismissed the review of",
  failed: "dismissed the failure of",
  revert_failed: "dismissed the failed revert of",
  idle: "dismissed the interrupted turn of",
  held_idle: "dismissed the idle hold of",
  stuck: "dismissed the factory failure of",
  memory_limit: "dismissed the memory note of",
};

/**
 * A stop fails the job with the move `settleMoveId("stop", job, attempt)`, which is a failed item's instance, so a stop's
 * key reads `failed:<job>#<attempt>:stop:<job>#<attempt>`. Rebuilding it from its first half tells a stop from a failure
 * for any job id, as the Inbox card's `Stopped` does.
 */
function isStopKey(key: string): boolean {
  const head = "failed:";
  const at = key.slice(head.length, head.length + (key.length - head.length - ":stop:".length) / 2);
  const hash = at.lastIndexOf("#");
  const job = at.slice(0, hash) as JobId;
  const attempt = Number(at.slice(hash + 1));
  return hash > 0 && Number.isSafeInteger(attempt) && key === itemKey("failed", job, attempt, settleMoveId("stop", job, attempt));
}

export function verbOf(entry: Pick<ActivityEntry, "action" | "detail">): string {
  if (entry.action !== "dismissed") return ACTION[entry.action].verb;
  const key = entry.detail ?? "";
  const kind = INBOX_KINDS.find((k) => key.startsWith(`${k}:`));
  if (!kind) return ACTION.dismissed.verb;
  return kind === "failed" && isStopKey(key) ? "dismissed the stopped job" : DISMISSED[kind];
}

/** `noTarget` marks a keyed row with nowhere for this viewer to go, so the page's `Enter open` hint hides while it is active. */
function Row({ entry, item, noTarget = false }: { entry: ActivityEntry; item?: ListItemProps; noTarget?: boolean }) {
  const { icon: Icon } = ACTION[entry.action];
  const verb = verbOf(entry);
  const subject = <Subject entry={entry} />;
  const detail = (entry.action === "filed" && entry.subject !== undefined) || entry.action === "dismissed" ? "" : entry.detail;
  return (
    <li {...item} className={cn("flex gap-3 py-2.5 outline-none", item && "-mx-2 scroll-mt-12 scroll-mb-12 rounded-md px-2 data-active:bg-accent/60")} data-key={entry.key} data-no-target={noTarget || undefined}>
      <span aria-hidden className="mt-0.5 flex size-6 shrink-0 items-center justify-center rounded-md bg-muted text-muted-foreground">
        <Icon className="size-3.5" />
      </span>
      <div className="flex min-w-0 flex-1 flex-col gap-1">
        <p className="min-w-0 text-sm text-muted-foreground [overflow-wrap:anywhere]">
          <Who actor={entry.actor} /> {verb} {subject}
          {entry.attempt !== null && entry.attempt > 1 ? <span> (attempt {entry.attempt})</span> : null}
        </p>
        {detail ? <p className="line-clamp-2 text-xs whitespace-pre-wrap text-muted-foreground [overflow-wrap:anywhere]">{detail}</p> : null}
      </div>
      <LocalTime iso={entry.at} className="shrink-0 whitespace-nowrap pt-0.5 text-xs text-muted-foreground tabular-nums" />
    </li>
  );
}

/** Where Enter takes an entry: its job, or the page that holds what it changed when the viewer's role can open it. */
export function targetOf(entry: ActivityEntry, role: Role): string | null {
  const target = pageOf(entry);
  return target !== null && ownerOnlyArea(target) !== null && !can(role, "change_settings") ? null : target;
}

function pageOf(entry: ActivityEntry): string | null {
  const { subject } = entry;
  switch (subject?.kind) {
    case undefined:
      return null;
    case "job":
      return jobPath(subject.job);
    case "repo":
      return "/repos";
    case "member":
      return "/settings/members";
    case "settings":
      return "/settings";
    case "account":
      return "/settings/account";
    case "source":
      return `/setup/${subject.source}`;
  }
}

const ROW_STATE = "activityRow";

/**
 * Marks the current history entry with the row that opened a job, so Back to this entry lands on it, as the Inbox's
 * `?item=` does. A fresh visit is a new entry without the mark, so it starts at the top. Next keeps its own keys in
 * `history.state`; this keeps them.
 */
export function rememberRow(key: string) {
  window.history.replaceState({ ...(window.history.state as object | null), [ROW_STATE]: key }, "");
}

/** The row this history entry was left from, if any. */
export function rememberedRow(): string | null {
  const row = (window.history.state as Record<string, unknown> | null)?.[ROW_STATE];
  return typeof row === "string" ? row : null;
}

/** The feed with J/K and the arrows moving through it, and Enter opening the job a row is about. */
function KeyedActivity({ entries, label }: { entries: readonly ActivityEntry[]; label: string }) {
  const { role } = useMe();
  const router = useRouter();
  const { getItemProps, setActiveId } = useListKeys({
    ids: entries.map((entry) => entry.key),
    onOpen: (key) => {
      const entry = entries.find((e) => e.key === key);
      const target = entry ? targetOf(entry, role) : null;
      if (!target) return;
      rememberRow(key);
      router.push(target);
    },
  });
  // Read after mount, since the server render cannot see the history entry.
  useEffect(() => {
    const row = rememberedRow();
    if (row !== null) setActiveId(row);
  }, [setActiveId]);
  // A click on a row's job link leaves from that row as well.
  const onClickCapture = (event: MouseEvent<HTMLOListElement>) => {
    const target = event.target as Element;
    const row = target.closest("a") ? target.closest<HTMLElement>("li[data-key]")?.dataset.key : undefined;
    if (row) rememberRow(row);
  };
  return (
    <ol aria-label={label} className="flex flex-col divide-y" onClickCapture={onClickCapture}>
      {entries.map((entry) => (
        <Row key={entry.key} entry={entry} item={getItemProps(entry.key)} noTarget={targetOf(entry, role) === null} />
      ))}
    </ol>
  );
}

/** `keys` turns on J/K and Enter, for the Activity page; a job page's own feed sits among other keys and leaves them off. */
export function ActivityList({ entries, label, keys = false }: { entries: readonly ActivityEntry[]; label: string; keys?: boolean }) {
  if (keys) return <KeyedActivity entries={entries} label={label} />;
  return (
    <ol aria-label={label} className="flex flex-col divide-y">
      {entries.map((entry) => (
        <Row key={entry.key} entry={entry} />
      ))}
    </ol>
  );
}
