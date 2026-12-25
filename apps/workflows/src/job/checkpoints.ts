import type { JobId, RepoFullName } from "@factory/core";
import { type CheckpointRemoval, type Db, recordCheckpointsRemoved } from "@factory/db";
import type { Checkpoints } from "@factory/github";
import { isCrash } from "./crash";
import { readFailureOf } from "./read-failure";

export type CheckpointRemover = Pick<Checkpoints, "remove">;

/** Null when no GitHub App is set up. */
export type CheckpointRemoverOf = () => Promise<CheckpointRemover | null>;

export interface RemovalTarget {
  job: JobId;
  repo: RepoFullName;
  key: string;
  cause: CheckpointRemoval["cause"];
  through: number;
  branches: readonly string[];
  giveUpAt: Date;
}

export type RemovalOutcome = { kind: "recorded"; recorded: "recorded" | "already"; removal: CheckpointRemoval } | { kind: "failed"; error: string };

const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error));

/**
 * Removes the job's -wip branches and records it. A failure is tried again later until `giveUpAt`; a refusal, or a
 * failure past it, records every branch kept with GitHub's reason, so the removal never keeps a job awake or unpruned.
 */
export async function removeCheckpoints(db: Db, remover: CheckpointRemoverOf | undefined, target: RemovalTarget, now: Date): Promise<RemovalOutcome> {
  let removal: CheckpointRemoval;
  try {
    const checkpoints = remover ? await remover() : null;
    if (!checkpoints) throw new Error("no GitHub App is set up");
    removal = { cause: target.cause, ...(await checkpoints.remove(target.repo, target.key)) };
  } catch (error) {
    if (isCrash(error)) throw error;
    const reason = messageOf(error);
    if (readFailureOf(error) !== "refused" && now < target.giveUpAt) return { kind: "failed", error: reason };
    removal = { cause: target.cause, deleted: [], kept: target.branches.map((branch) => ({ branch, reason: `The factory gave up removing it: ${reason}` })) };
  }
  return { kind: "recorded", recorded: await recordCheckpointsRemoved(db, target.job, target.through, removal), removal };
}
