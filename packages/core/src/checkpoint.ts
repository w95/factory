import { z } from "zod";

export const CHECKPOINT = {
  minIntervalMs: 5 * 60_000,
  maxIntervalMs: 15 * 60_000,
  timeoutMs: 120_000,
  writesPerCheckpoint: 4,
  hourlyWriteBudget: 250,
  maxBlobUploads: 50,
} as const;

const HOUR_MS = 60 * 60_000;

/** 5 minutes while few jobs run, stretching to 15 so all running jobs together stay inside hourlyWriteBudget. */
export function checkpointIntervalMs(runningJobs: number): number {
  const jobs = Number.isFinite(runningJobs) ? Math.max(0, Math.ceil(runningJobs)) : 0;
  const withinBudget = Math.ceil((jobs * CHECKPOINT.writesPerCheckpoint * HOUR_MS) / CHECKPOINT.hourlyWriteBudget);
  return Math.min(CHECKPOINT.maxIntervalMs, Math.max(CHECKPOINT.minIntervalMs, withinBudget));
}

export const checkpointBranch = (jobKey: string) => `factory/${jobKey}-wip`;

export const CHECKPOINT_WORKTREES_MAX = 50;
/** A worktree's own branch name and its path in the sandbox, as a checkpoint records them. */
export const WORKTREE_NAME_MAX = 250;
export const WORKTREE_PATH_MAX = 300;

export const CheckpointBranchName = z.string().regex(/^factory\/[A-Za-z0-9][A-Za-z0-9._-]{0,180}$/, "expected factory/<key>-wip");

const BRANCH_NAME_MAX = "factory/".length + 181;
const UNSAFE_BRANCH_CHARS = /[^A-Za-z0-9._-]+/g;

function tidyBranchTail(slug: string): string {
  let tidy = slug.replace(/\.{2,}/g, ".");
  while (/(\.lock|\.)$/.test(tidy)) tidy = tidy.replace(/(\.lock|\.)$/, "");
  return tidy;
}

/** factory/<key>-wip-<slug>, clipped so the name stays a valid factory branch. */
export function worktreeCheckpointBranch(jobKey: string, worktreeBranch: string): string {
  const prefix = `${checkpointBranch(jobKey)}-`;
  const slug = tidyBranchTail(worktreeBranch.replace(UNSAFE_BRANCH_CHARS, "-").slice(0, Math.max(0, BRANCH_NAME_MAX - prefix.length)));
  return `${prefix}${slug || "worktree"}`;
}

export const checkpointTitle = (jobKey: string) => `wip: checkpoint of ${jobKey} [skip ci]`;
