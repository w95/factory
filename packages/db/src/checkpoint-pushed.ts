import type { AttemptNumber, JobId, TurnId } from "@factory/core";
import { CHECKPOINT_WORKTREES_MAX, checkpointPushed } from "@factory/events";
import { createHash } from "node:crypto";
import type { Db } from "./pool";
import { insertEvents, type NewEvent, VersionConflict } from "./store";
import { attemptStream } from "./streams";

export interface PushedCheckpoint {
  branch: string;
  sha: string;
  treeSha: string;
  files: number;
}

export interface CheckpointFact {
  job: JobId;
  attempt: AttemptNumber;
  turn: TurnId;
  branch: string;
  /** Null when only linked worktrees changed. */
  main: Omit<PushedCheckpoint, "branch"> | null;
  worktrees: readonly PushedCheckpoint[];
}

/** The same trees on the same turn are the same checkpoint, however often a retried timer pushes them. */
export function checkpointKey(fact: Pick<CheckpointFact, "turn" | "main" | "worktrees">): string {
  const main = `checkpoint:${fact.turn}:${fact.main?.treeSha ?? "none"}`;
  if (fact.worktrees.length === 0) return main;
  const trees = fact.worktrees.map((w) => `${w.branch}=${w.treeSha}`).sort();
  return `${main}:${createHash("sha256").update(trees.join("\n")).digest("hex")}`;
}

const VERSION_RACE_TRIES = 3;

export async function recordCheckpoint(db: Db, fact: CheckpointFact): Promise<"recorded" | "already"> {
  if (!fact.main && fact.worktrees.length === 0) throw new Error(`turn ${fact.turn}'s checkpoint pushed nothing to record`);
  const event: NewEvent = {
    type: checkpointPushed,
    source: "workflows",
    payload: {
      turn_id: fact.turn,
      branch: fact.branch,
      sha: fact.main?.sha ?? null,
      tree_sha: fact.main?.treeSha ?? null,
      files: fact.main?.files ?? 0,
      worktrees: fact.worktrees.slice(0, CHECKPOINT_WORKTREES_MAX).map((w) => ({ branch: w.branch, sha: w.sha, files: w.files })),
    },
    idempotencyKey: checkpointKey(fact),
  };
  for (let tries = 1; ; tries++) {
    try {
      const [row] = await db.transaction((tx) => insertEvents(tx, attemptStream(fact.job, fact.attempt), [event]));
      return row?.inserted ? "recorded" : "already";
    } catch (error) {
      if (!(error instanceof VersionConflict) || tries >= VERSION_RACE_TRIES) throw error;
    }
  }
}
