import { CHECKPOINT_REMOVAL, checkpointBranch, factoryEventId, type JobId, RepoFullName, retentionPolicy } from "@factory/core";
import { claimJob, createDatabase, type Database, loadJobProgress, recordCheckpoint, schema, seedRepo } from "@factory/db";
import { migrate } from "@factory/db/migrate";
import { moveStageNow } from "@factory/db/testing";
import { GitHubError } from "@factory/github";
import { describeDb, freshDatabase, NO_LIMIT, started, type TestDatabase } from "@factory/testing";
import { afterAll, beforeAll, expect, test } from "bun:test";
import { eq } from "drizzle-orm";
import type { CheckpointRemover } from "../job/checkpoints";
import { retention, type RetentionDeps } from "./retention";

const DAY = 24 * 3_600_000;
const repo = RepoFullName.parse("acme/wip-prune");
const at = (days: number) => ({ at: new Date(Date.now() + days * DAY).toISOString() });

describeDb("retention removes a job's -wip branches before it prunes the job", () => {
  let database: TestDatabase;
  let pg: Database;
  const policy = retentionPolicy({});
  beforeAll(async () => {
    database = await freshDatabase({ setup: migrate });
    pg = createDatabase(database.url, 4);
    await seedRepo(pg.db, repo);
  });
  afterAll(async () => {
    await pg?.end();
    await database?.drop();
  });

  let issue = 1;
  /** A failed job, which keeps its checkpoint until it is pruned, archived and asleep. */
  async function failedWithCheckpoint(): Promise<{ job: JobId; key: string }> {
    const c = started(await claimJob(pg.db, { source: "github", externalId: `${repo}#${issue++}`, task: "Fix the header", repo, claimedBy: "test" }, NO_LIMIT));
    const key = (await loadJobProgress(pg.db, c.job, NO_LIMIT)).job.key;
    await recordCheckpoint(pg.db, { job: c.job, attempt: c.attempt, turn: c.turn, branch: checkpointBranch(key), main: { sha: "a".repeat(40), treeSha: "b".repeat(40), files: 2 }, worktrees: [] });
    await pg.db.transaction((tx) => moveStageNow(tx, c.job, { stage: "failed", eventId: factoryEventId("stop", `${c.job}#1`) }));
    await pg.db.update(schema.jobWakes).set({ wakeAt: null }).where(eq(schema.jobWakes.job, c.job));
    return { job: c.job, key };
  }

  const exists = async (job: JobId) => (await pg.db.select({ id: schema.jobs.id }).from(schema.jobs).where(eq(schema.jobs.id, job))).length === 1;
  const prunedRow = async (job: JobId) => (await pg.db.select({ id: schema.prunedJobs.id }).from(schema.prunedJobs).where(eq(schema.prunedJobs.id, job))).length === 1;

  test("prune removes the branches first, while the job is still there, and archiving leaves them", async () => {
    const { job, key } = await failedWithCheckpoint();
    const calls: { repo: string; key: string; jobThere: boolean }[] = [];
    const remover: CheckpointRemover = {
      remove: async (r, k) => {
        calls.push({ repo: r, key: k, jobThere: await exists(job) });
        return { deleted: [checkpointBranch(k)], kept: [] };
      },
    };
    const deps: RetentionDeps = { db: pg.db, policy, checkpoints: async () => remover, log: () => {} };
    expect((await retention(deps, at(8))).jobs).toMatchObject({ archived: 1 });
    expect(calls, "an archive keeps the branches").toEqual([]);
    expect((await retention(deps, at(100))).jobs).toEqual({ pruned: 1 });
    expect(calls).toEqual([{ repo, key, jobThere: true }]);
    expect(await prunedRow(job)).toBe(true);
  });

  test("a removal that fails holds the prune and fails the run, until its grace runs out; then the job is pruned anyway", async () => {
    const { job } = await failedWithCheckpoint();
    let calls = 0;
    const down: CheckpointRemover = {
      remove: async () => {
        calls++;
        throw new GitHubError(502, "GET", `/repos/${repo}/git/matching-refs/heads/factory`, "Bad Gateway");
      },
    };
    const deps: RetentionDeps = { db: pg.db, policy, checkpoints: async () => down, log: () => {} };
    await retention(deps, at(8));
    const [row] = await pg.db.select({ archivedAt: schema.jobs.archivedAt }).from(schema.jobs).where(eq(schema.jobs.id, job));
    const due = row!.archivedAt!.getTime() + policy.pruneAfterMs;
    const hours = (n: number) => ({ at: new Date(due + n * 3_600_000).toISOString() });
    await expect(retention(deps, hours(1))).rejects.toThrow("retention failed for 1 of");
    expect(await exists(job), "kept for the next hourly run").toBe(true);
    await expect(retention(deps, hours(2))).rejects.toThrow("retention failed for 1 of");
    expect(calls).toBe(2);

    expect((await retention(deps, hours(CHECKPOINT_REMOVAL.pruneGraceMs / 3_600_000 + 1))).jobs).toEqual({ pruned: 1 });
    expect(calls).toBe(3);
    expect(await prunedRow(job)).toBe(true);
  });
});
