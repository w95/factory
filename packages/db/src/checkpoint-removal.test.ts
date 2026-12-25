import { checkpointBranch, RepoFullName, TurnId, worktreeCheckpointBranch } from "@factory/core";
import { describeDb, freshDatabase, NO_LIMIT, started, type TestDatabase } from "@factory/testing";
import { checkpointsRemoved, TITLE_MAX } from "@factory/events";
import { afterAll, beforeAll, expect, test } from "bun:test";
import { eq } from "drizzle-orm";
import { randomUUID } from "node:crypto";
import { recordCheckpoint } from "./checkpoint-pushed";
import { pendingRemovalOf, recordCheckpointsRemoved, unremovedCheckpoints } from "./checkpoint-removal";
import { claimJob } from "./jobs";
import { migrate } from "./migrate";
import { createDatabase, type Database } from "./pool";
import { checkRebuild } from "./projections";
import { readStream } from "./read";
import { seedRepo } from "./repos";
import { jobs } from "./schema";
import { append } from "./store";
import { jobStream } from "./streams";

const repo = RepoFullName.parse("acme/wip-db");
const sha = (c: string) => c.repeat(40);

describeDb("checkpoints.removed", () => {
  let database: TestDatabase;
  let pg: Database;
  beforeAll(async () => {
    database = await freshDatabase({ setup: migrate });
    pg = createDatabase(database.url, 4);
    await seedRepo(pg.db, repo);
  });
  afterAll(async () => {
    await pg?.end();
    await database?.drop();
  });

  const claim = async () => started(await claimJob(pg.db, { source: "dashboard", externalId: randomUUID(), task: "t", repo, claimedBy: "owner" }, NO_LIMIT));

  test("covers every push before it, converges on one fact for the same push, and a later push is unremoved again", async () => {
    const c = await claim();
    expect(await unremovedCheckpoints(pg.db, c.job), "never pushed").toBeNull();
    const [{ key }] = (await pg.db.select({ key: jobs.key }).from(jobs).where(eq(jobs.id, c.job))) as [{ key: string }];
    const main = checkpointBranch(key);
    const tree = worktreeCheckpointBranch(key, "feature/x");
    await recordCheckpoint(pg.db, { job: c.job, attempt: c.attempt, turn: c.turn, branch: main, main: { sha: sha("a"), treeSha: sha("b"), files: 1 }, worktrees: [] });
    await recordCheckpoint(pg.db, { job: c.job, attempt: c.attempt, turn: c.turn, branch: main, main: null, worktrees: [{ branch: tree, sha: sha("c"), treeSha: sha("d"), files: 2 }] });
    const unremoved = await unremovedCheckpoints(pg.db, c.job);
    expect(unremoved).toMatchObject({ branches: [main, tree].sort() });
    expect(await pendingRemovalOf(pg.db, c.job)).toEqual({ repo, key: key, unremoved: unremoved! });

    const removal = { cause: "merged", deleted: [main, tree], kept: [] } as const;
    expect(await recordCheckpointsRemoved(pg.db, c.job, unremoved!.through, removal)).toBe("recorded");
    expect(await recordCheckpointsRemoved(pg.db, c.job, unremoved!.through, { ...removal, cause: "pruned" }), "a retry of the same removal").toBe("already");
    expect((await readStream(pg.db, jobStream(c.job))).filter((e) => e.type === "checkpoints.removed")).toHaveLength(1);
    expect(await unremovedCheckpoints(pg.db, c.job)).toBeNull();
    expect(await pendingRemovalOf(pg.db, c.job)).toBeNull();

    const turn2 = TurnId.parse(`turn_${"z".repeat(24)}`);
    await recordCheckpoint(pg.db, { job: c.job, attempt: c.attempt, turn: turn2, branch: main, main: { sha: sha("e"), treeSha: sha("f"), files: 3 }, worktrees: [] });
    const again = await unremovedCheckpoints(pg.db, c.job);
    expect(again).toMatchObject({ branches: [main] });
    expect(again!.through).toBeGreaterThan(unremoved!.through);
    expect((await checkRebuild(pg.db)).tables.flatMap((t) => Object.keys(t.differing))).toEqual([]);
  });

  test("a long kept reason is clipped, and only recordCheckpointsRemoved may write the type", async () => {
    const c = await claim();
    expect(await recordCheckpointsRemoved(pg.db, c.job, 1, { cause: "stopped", deleted: [], kept: [{ branch: "factory/x-wip", reason: "r".repeat(5_000) }] })).toBe("recorded");
    const [stored] = (await readStream(pg.db, jobStream(c.job))).filter((e) => e.type === "checkpoints.removed");
    expect(checkpointsRemoved.payload.parse(stored?.payload).kept[0]?.reason.length).toBe(TITLE_MAX);
    await expect(pg.db.transaction((tx) => append(tx, jobStream(c.job), [{ type: checkpointsRemoved, source: "workflows", payload: { cause: "stopped", deleted: [], kept: [] } }]))).rejects.toThrow("written only by recordCheckpointsRemoved");
  });
});
