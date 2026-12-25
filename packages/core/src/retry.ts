import { z } from "zod";
import { attemptBranch } from "./branch";
import { CheckpointBranchName, CHECKPOINT_WORKTREES_MAX, WORKTREE_NAME_MAX, WORKTREE_PATH_MAX } from "./checkpoint";
import { AttemptNumber } from "./ids";
import type { JobProgress } from "./job-steps";
import { checkpointAgeText, SANDBOX_REASON_MAX, SandboxQuestionCause } from "./questions";
import { RENDER_DEFAULT_SANDBOX_PLAN, SANDBOX_PLAN_SIZE, SandboxPlan, sandboxPlanLabel } from "./sandbox-plan";
import { TurnOutcome } from "./turns";

export const NOTE_MAX = 4_000;
export const MAX_ATTEMPTS = 5;

export const FAILURE_CAUSES = ["turn_failed", "stop", "closed", "report", "watchdog", "reclaim", "sandbox"] as const;
export type FailureCause = (typeof FAILURE_CAUSES)[number];

/**
 * An upgrade a person picked on the sandbox question. `from` null: the attempt ran on Render's default size. `cause` and
 * `reason` are the question's; a record written before slice 5 has neither, and its cause was `frozen`.
 */
export const SandboxUpgrade = z.strictObject({
  from: SandboxPlan.nullable(),
  to: SandboxPlan,
  cause: SandboxQuestionCause.optional(),
  reason: z.string().min(1).max(SANDBOX_REASON_MAX).optional(),
});
export type SandboxUpgrade = z.infer<typeof SandboxUpgrade>;

const sha = z.string().regex(/^[0-9a-f]{40}$/, "expected a 40-character commit sha");

/** A linked worktree a checkpoint saved: its -wip branch and commit, and the branch `name` and `path` it had in the sandbox. */
export const MigratedWorktree = z.strictObject({
  branch: CheckpointBranchName,
  sha,
  name: z.string().min(1).max(WORKTREE_NAME_MAX),
  path: z.string().min(1).max(WORKTREE_PATH_MAX),
});
export type MigratedWorktree = z.infer<typeof MigratedWorktree>;

/**
 * The checkpoint "Upgrade and migrate the files" restores in the new attempt: the old attempt's newest checkpoint.pushed.
 * `at`: when it was pushed. `base_sha`: the commit every saved commit sits on. `main` null: the main checkout had no changes.
 */
export const SandboxMigrate = z.strictObject({
  at: z.iso.datetime({ offset: true }),
  base_sha: sha,
  main: z.strictObject({ branch: CheckpointBranchName, sha }).nullable(),
  worktrees: z.array(MigratedWorktree).max(CHECKPOINT_WORKTREES_MAX),
});
export type SandboxMigrate = z.infer<typeof SandboxMigrate>;

export const WORKTREE_SKIPS = ["outside_workspace", "failed"] as const;

/**
 * What prepare_workspace restored of a migrate. `main`: `restored` (the checkout is at base_sha with the saved files as
 * uncommitted changes), `nothing_saved` (the checkpoint saved no main changes), or `failed` (a fresh clone instead).
 * Each saved worktree is listed, restored or skipped with why.
 */
export const WorkspaceRestore = z.strictObject({
  main: z.enum(["restored", "nothing_saved", "failed"]),
  worktrees: z
    .array(
      z.discriminatedUnion("restored", [
        z.strictObject({ name: MigratedWorktree.shape.name, path: MigratedWorktree.shape.path, restored: z.literal(true) }),
        z.strictObject({ name: MigratedWorktree.shape.name, path: MigratedWorktree.shape.path, restored: z.literal(false), why: z.enum(WORKTREE_SKIPS) }),
      ]),
    )
    .max(CHECKPOINT_WORKTREES_MAX),
});
export type WorkspaceRestore = z.infer<typeof WorkspaceRestore>;

/** A person's upgrade, with or without migrate, opens one attempt past MAX_ATTEMPTS: the attempt did not fail at the task, its sandbox was too small. */
export const mayOpenAttempt = (attempt: number, { upgrade }: { upgrade: boolean }): boolean => upgrade || attempt < MAX_ATTEMPTS;

export const RetryRecord = z.strictObject({
  of: AttemptNumber,
  by: z.string().min(1).max(100),
  request_id: z.uuid(),
  note: z.string().max(NOTE_MAX).nullable(),
  failure: z.strictObject({ cause: z.enum(FAILURE_CAUSES), outcome: TurnOutcome.nullable(), at: z.iso.datetime() }),
  pr: z.strictObject({ number: z.number().int().positive(), url: z.string().max(300), closedBy: z.enum(["factory", "human"]) }).nullable(),
  spendUsd: z.number().nonnegative(),
  keepSandboxUntil: z.iso.datetime(),
  upgrade: SandboxUpgrade.optional(),
  /** Only with `upgrade`: the person picked Upgrade and migrate the files. */
  migrate: SandboxMigrate.optional(),
})
  .refine((r) => r.migrate === undefined || r.upgrade !== undefined, "a migrate is an upgrade's");
export type RetryRecord = z.infer<typeof RetryRecord>;

export interface RetryRequest {
  requestId: string;
  from: AttemptNumber;
  note: string | null;
  by: string;
  at: Date;
  upgrade?: SandboxUpgrade;
  migrate?: SandboxMigrate;
}

export interface RetryRow {
  requestId: string;
  from: number;
  note: string | null;
  by: string;
  /** Set when the retry is a person's upgrade on the sandbox question, which opens it from waiting. */
  upgrade?: SandboxUpgrade;
  /** Set with `upgrade` when the person picked Upgrade and migrate the files. */
  migrate?: SandboxMigrate;
}

export interface RetryBrief {
  n: AttemptNumber;
  of: AttemptNumber;
  note: string | null;
  failure: string;
  previousPr: { number: number; url: string; closedBy: "factory" | "human" } | null;
  previousBranch: string;
  upgrade?: SandboxUpgrade | null;
  migrate?: SandboxMigrate | null;
}

const OUTCOME_TEXT: Readonly<Record<TurnOutcome, string>> = {
  done: "the turn finished",
  cancelled: "the turn was cancelled",
  interrupted: "the turn was interrupted",
  failed_agent: "the agent failed",
  failed_lost: "the turn's run was lost",
  failed_start: "the agent did not start",
  failed_protocol: "the agent broke the factory's protocol",
  failed_sandbox: "the sandbox failed",
  stopped_deadline: "the turn ran past its deadline",
  failed_no_github_app: "no GitHub App was set up",
  failed_github_not_installed: "the GitHub App was not installed on the repository",
  failed_not_connected: "the job's harness was not connected",
  failed_setup: "the repository's setup failed",
};

export function failureText(failure: Pick<RetryRecord["failure"], "cause" | "outcome">): string {
  switch (failure.cause) {
    case "stop":
      return "the owner stopped it";
    case "closed":
      return "its pull request was closed on GitHub";
    case "report":
      return "the agent reported that it could not do the task";
    case "watchdog":
    case "reclaim":
      return "an earlier version of the factory gave up on it";
    case "sandbox":
      return failure.outcome === "done" ? "its agent asked for a larger sandbox" : "its sandbox stopped answering";
    case "turn_failed":
      return failure.outcome ? `a turn failed: ${OUTCOME_TEXT[failure.outcome]}` : "a turn failed";
  }
}

export const isFailureCause = (cause: string | null): cause is FailureCause => FAILURE_CAUSES.includes(cause as FailureCause);

export function retryRecordOf(p: JobProgress, closed: { number: number; url: string; by: "factory" | "human" } | null): RetryRecord {
  const request = p.retry;
  const cause = p.job.stageCause;
  if (!request || !isFailureCause(cause)) throw new Error(`${p.job.id} has no open retry of a failed attempt`);
  return {
    of: p.attempt.n,
    by: request.by,
    request_id: request.requestId,
    note: request.note,
    failure: { cause, outcome: p.attempt.turns.at(-1)?.outcome ?? null, at: p.job.stageAt.toISOString() },
    pr: closed && { number: closed.number, url: closed.url, closedBy: closed.by },
    spendUsd: p.spend.usd,
    keepSandboxUntil: new Date(p.job.stageAt.getTime() + p.policy.keptSandboxMs).toISOString(),
    ...(request.upgrade && { upgrade: request.upgrade }),
    ...(request.upgrade && request.migrate && { migrate: request.migrate }),
  };
}

export function briefOf(record: RetryRecord, n: AttemptNumber, key: string): RetryBrief {
  return {
    n,
    of: record.of,
    note: record.note,
    failure: failureText(record.failure),
    previousPr: record.pr,
    previousBranch: attemptBranch(key, record.of),
    upgrade: record.upgrade ?? null,
    migrate: record.migrate ?? null,
  };
}

/** The handoff the new attempt's start prompt carries after an upgrade: why it moved, and the new CPUs and memory. */
export function upgradeNote({ from, to, cause, reason }: SandboxUpgrade): string {
  const { cpus, memoryGb } = SANDBOX_PLAN_SIZE[to];
  const old = sandboxPlanLabel(from ?? RENDER_DEFAULT_SANDBOX_PLAN);
  const why =
    cause === "agent_request"
      ? `The agent of the previous run asked for a larger sandbox than its ${old}.${reason ? ` Its reason: "${reason}".` : ""}`
      : `Its sandbox (${old}) stopped answering, which a build that needs more memory than the sandbox has often causes.`;
  return `${why} A person moved this job to a larger sandbox: ${cpus} CPU and ${memoryGb} GB of memory.`;
}

const worktreeList = (worktrees: readonly { name: string; path: string }[]) => worktrees.map((w) => `${w.name} at ${w.path}`).join(", ");

export interface RestoreHandoff {
  migrate: SandboxMigrate;
  /** When the old attempt stopped: its RetryRecord's failure.at. */
  stoppedAt: Date;
  restore: WorkspaceRestore;
}

/** What the new attempt's first turn is told about the files a migrate restored, or could not. */
export function restoreNote({ migrate, stoppedAt, restore }: RestoreHandoff): string {
  const age = checkpointAgeText(migrate.at, stoppedAt);
  const restored = restore.worktrees.filter((w) => w.restored);
  const skipped = restore.worktrees.filter((w) => !w.restored);
  const lines =
    restore.main === "failed"
      ? [`The files of the previous run could not be restored, so the checkout is a fresh clone. They are saved on the branch ${migrate.main?.branch ?? "of the job's last checkpoint"}.`]
      : [
          restore.main === "restored"
            ? `The files in the checkout are unfinished, uncommitted work from the previous run, saved ${age} before it stopped. Read git status and git diff before you go on: nothing of it is committed, and work after that save is lost.`
            : `The previous run's last checkpoint, saved ${age} before it stopped, had no changes in the checkout.`,
        ];
  if (restored.length > 0) lines.push(`These worktrees were restored at their old paths, each on a branch of its old name, with their saved files uncommitted: ${worktreeList(restored)}.`);
  if (skipped.length > 0) lines.push(`These worktrees could not be restored: ${worktreeList(skipped)}. Their saved files are on the factory's -wip branches.`);
  return lines.join("\n\n");
}

/** The whole handoff after Upgrade and migrate the files: the upgrade's note, then what was restored. */
export const migrateNote = (upgrade: SandboxUpgrade, handoff: RestoreHandoff): string => `${upgradeNote(upgrade)}\n\n${restoreNote(handoff)}`;
