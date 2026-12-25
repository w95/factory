import { type JobId, RepoFullName, type UnremovedCheckpoints } from "@factory/core";
import { checkpointPushed, checkpointsRemoved, CHECKPOINTS_REMOVED_MAX, clip, TITLE_MAX } from "@factory/events";
import { eq, sql } from "drizzle-orm";
import type { Db, Queryable } from "./pool";
import { jobs } from "./schema";
import { insertEvents } from "./store";
import { jobStream } from "./streams";

export async function unremovedCheckpoints(db: Queryable, job: JobId): Promise<UnremovedCheckpoints | null> {
  const { rows } = await db.execute<{ through: number | string | null; at: Date | string | null; branches: string[] | null }>(sql`
    with removed as (select coalesce(max(seq), 0) as seq from events where job = ${job} and type = ${checkpointsRemoved.type}),
    pushed as (select e.seq, e.created_at, e.payload from events e, removed r where e.job = ${job} and e.type = ${checkpointPushed.type} and e.seq > r.seq)
    select (select max(seq) from pushed) as through, (select max(created_at) from pushed) as at,
      (select array_agg(distinct b.branch order by b.branch) from pushed p
         cross join lateral (select p.payload->>'branch' as branch union all select w->>'branch' from jsonb_array_elements(p.payload->'worktrees') w) b
         where b.branch is not null) as branches`);
  const [row] = rows;
  if (!row || row.through === null || row.at === null) return null;
  return { through: Number(row.through), at: new Date(row.at), branches: row.branches ?? [] };
}

export interface PendingRemoval {
  repo: RepoFullName;
  key: string;
  unremoved: UnremovedCheckpoints;
}

/** What retention needs to remove a job's -wip branches before it prunes it; null when the job is gone or has none left. */
export async function pendingRemovalOf(db: Queryable, job: JobId): Promise<PendingRemoval | null> {
  const [row] = await db.select({ repo: jobs.repo, key: jobs.key }).from(jobs).where(eq(jobs.id, job));
  const unremoved = row ? await unremovedCheckpoints(db, job) : null;
  return row && unremoved ? { repo: RepoFullName.parse(row.repo), key: row.key, unremoved } : null;
}

export interface CheckpointRemoval {
  cause: "merged" | "stopped" | "pruned";
  deleted: readonly string[];
  kept: readonly { branch: string; reason: string }[];
}

const BRANCH_MAX = 250;

/**
 * The only writer of checkpoints.removed. Keyed by the newest push it covers, so a retried removal converges on one fact and
 * a push after it is removed again. It wakes nothing: the reactor reloads after its step, and retention prunes only a job
 * with no wake.
 */
export function recordCheckpointsRemoved(db: Db, job: JobId, through: number, removal: CheckpointRemoval): Promise<"recorded" | "already"> {
  const payload = {
    cause: removal.cause,
    deleted: removal.deleted.slice(0, CHECKPOINTS_REMOVED_MAX).map((branch) => clip(branch, BRANCH_MAX)),
    kept: removal.kept.slice(0, CHECKPOINTS_REMOVED_MAX).map(({ branch, reason }) => ({ branch: clip(branch, BRANCH_MAX), reason: clip(reason, TITLE_MAX) })),
  };
  return db.transaction(async (tx) => {
    const [row] = await insertEvents(tx, jobStream(job), [{ type: checkpointsRemoved, source: "workflows", payload, idempotencyKey: `checkpoints-removed:${job}:${through}` }]);
    return row?.inserted ? "recorded" : "already";
  });
}
