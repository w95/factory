import { CHECKPOINT_REMOVAL, type RetentionPolicy } from "@factory/core";
import { type Db, loadRetentionCursor, pendingRemovalOf, pruneDeliveries, retainJob, retentionCandidates, type RetentionCursor, type RetentionOutcome, saveRetentionCursor } from "@factory/db";
import { z } from "zod";
import { type CheckpointRemoverOf, removeCheckpoints } from "../job/checkpoints";

export const RetentionInput = z.strictObject({ at: z.iso.datetime({ offset: true }) });
export type RetentionInput = z.infer<typeof RetentionInput>;

export const RETENTION_BATCH = { acted: 50, examined: 500, deliveries: 5_000 } as const;

export interface RetentionDeps {
  db: Db;
  policy: RetentionPolicy;
  /** Removes a pruned job's -wip branches first; absent, a job with checkpoints is pruned once its grace runs out. */
  checkpoints?: CheckpointRemoverOf;
  log: (msg: string, fields?: Record<string, unknown>) => void;
}

export interface RetentionRun {
  jobs: Partial<Record<RetentionOutcome, number>>;
  failed: number;
  deliveries: number;
}

export async function retention(deps: RetentionDeps, input: RetentionInput): Promise<RetentionRun> {
  const now = new Date(input.at);
  const run: RetentionRun = { jobs: {}, failed: 0, deliveries: 0 };
  let acted = 0;
  let examined = 0;
  const room = () => acted < RETENTION_BATCH.acted && examined < RETENTION_BATCH.examined;
  let after = await loadRetentionCursor(deps.db);
  for (;;) {
    const page = await retentionCandidates(deps.db, now, deps.policy, RETENTION_BATCH.acted, after);
    let next = 0;
    for (; next < page.length && room(); next++) {
      const candidate = page[next]!;
      examined++;
      try {
        let outcome = await retainJob(deps.db, candidate.job, now, deps.policy);
        if (outcome === "checkpoints") outcome = await pruneCheckpoints(deps, candidate, now);
        run.jobs[outcome] = (run.jobs[outcome] ?? 0) + 1;
        if (outcome === "archived" || outcome === "pruned") acted++;
      } catch (error) {
        run.failed++;
        deps.log("retention failed for a job", { job: candidate.job, error: error instanceof Error ? error.message : String(error) });
      }
      after = candidate;
    }
    if (next === page.length && page.length < RETENTION_BATCH.acted) {
      after = null;
      break;
    }
    if (!room()) break;
  }
  await saveRetentionCursor(deps.db, after);
  run.deliveries = await pruneDeliveries(deps.db, new Date(now.getTime() - deps.policy.pruneAfterMs), RETENTION_BATCH.deliveries);
  deps.log("retention ran", { ...run });
  if (run.failed > 0) throw new Error(`retention failed for ${run.failed} of ${examined} jobs; a later run tries them again`);
  return run;
}

/**
 * The -wip branches go before the job's events do, cause `pruned`. A removal that fails counts the job failed, so the next
 * hourly run tries again, until `pruneGraceMs` past its prune time; then the branches are recorded kept and the job is pruned.
 */
async function pruneCheckpoints(deps: RetentionDeps, candidate: RetentionCursor, now: Date): Promise<RetentionOutcome> {
  const pending = await pendingRemovalOf(deps.db, candidate.job);
  if (pending) {
    const { repo, key, unremoved } = pending;
    const giveUpAt = new Date(candidate.at.getTime() + deps.policy.pruneAfterMs + CHECKPOINT_REMOVAL.pruneGraceMs);
    const outcome = await removeCheckpoints(deps.db, deps.checkpoints, { job: candidate.job, repo, key, cause: "pruned", through: unremoved.through, branches: unremoved.branches, giveUpAt }, now);
    if (outcome.kind === "failed") throw new Error(`the checkpoint branches could not be removed: ${outcome.error}`);
    deps.log("retention removed a job's checkpoint branches", { job: candidate.job, through: unremoved.through, recorded: outcome.recorded, deleted: outcome.removal.deleted, kept: outcome.removal.kept });
  }
  return retainJob(deps.db, candidate.job, now, deps.policy);
}
