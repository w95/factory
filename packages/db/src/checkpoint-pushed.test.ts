import { checkpointBranch, RepoFullName, worktreeCheckpointBranch } from "@factory/core";
import { checkpointPushed } from "@factory/events";
import { describeDb, freshDatabase, NO_LIMIT, started, type TestDatabase } from "@factory/testing";
import { afterAll, beforeAll, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { type CheckpointFact, checkpointKey, recordCheckpoint } from "./checkpoint-pushed";
import { claimJob } from "./jobs";
import { migrate } from "./migrate";
import { createDatabase, type Database } from "./pool";
import { checkRebuild } from "./projections";
import { readStream } from "./read";
import { seedRepo } from "./repos";
import { append } from "./store";
import { attemptStream } from "./streams";

const web = RepoFullName.parse("acme/web");

describeDb("recordCheckpoint on Postgres", () => {
  let database: TestDatabase;
  let pg: Database;

  beforeAll(async () => {
    database = await freshDatabase({ setup: migrate });
    pg = createDatabase(database.url, 4);
    await seedRepo(pg.db, web);
  });
  afterAll(async () => {
    await pg?.end();
    await database?.drop();
  });

  async function fact(over: Partial<CheckpointFact> = {}): Promise<CheckpointFact> {
    const c = started(await claimJob(pg.db, { source: "dashboard", externalId: randomUUID(), task: "Restyle the header", repo: web, claimedBy: "owner" }, NO_LIMIT));
    return { job: c.job, attempt: c.attempt, turn: c.turn, branch: checkpointBranch("FAC-1"), main: { sha: "a".repeat(40), treeSha: "b".repeat(40), files: 3 }, worktrees: [], ...over };
  }

  const checkpoints = async (f: CheckpointFact) => (await readStream(pg.db, attemptStream(f.job, f.attempt))).filter((e) => e.type === checkpointPushed.type);

  test("a checkpoint is recorded once on the attempt stream, however often the same trees are recorded", async () => {
    const f = await fact();
    expect(await recordCheckpoint(pg.db, f)).toBe("recorded");
    expect(await recordCheckpoint(pg.db, f)).toBe("already");
    const rows = await checkpoints(f);
    expect(rows.map((r) => r.payload)).toEqual([{ turn_id: f.turn, branch: "factory/FAC-1-wip", sha: "a".repeat(40), tree_sha: "b".repeat(40), files: 3, worktrees: [] }]);
    expect(rows[0]?.idempotencyKey).toBe(`checkpoint:${f.turn}:${"b".repeat(40)}`);
    const differing = (await checkRebuild(pg.db)).tables.filter((t) => Object.keys(t.differing).length > 0);
    expect(differing, "a replay with the checkpoint matches the live tables").toEqual([]);
  });

  test("a new tree on the same turn is a new checkpoint", async () => {
    const f = await fact();
    await recordCheckpoint(pg.db, f);
    expect(await recordCheckpoint(pg.db, { ...f, main: { sha: "c".repeat(40), treeSha: "d".repeat(40), files: 4 } })).toBe("recorded");
    expect(await checkpoints(f)).toHaveLength(2);
  });

  test("the worktrees' trees are folded into the key, and a worktree-only checkpoint records no main sha", async () => {
    const worktree = { branch: worktreeCheckpointBranch("FAC-1", "feature/login"), sha: "e".repeat(40), treeSha: "f".repeat(40), files: 1 };
    const f = await fact({ worktrees: [worktree] });
    const moved = { ...worktree, treeSha: "9".repeat(40) };
    expect(checkpointKey(f)).not.toBe(checkpointKey({ ...f, worktrees: [] }));
    expect(checkpointKey(f)).not.toBe(checkpointKey({ ...f, worktrees: [moved] }));
    expect(checkpointKey({ ...f, worktrees: [worktree, moved] })).toBe(checkpointKey({ ...f, worktrees: [moved, worktree] }));

    const only = { ...f, main: null };
    expect(await recordCheckpoint(pg.db, only)).toBe("recorded");
    expect((await checkpoints(only)).map((r) => r.payload)).toEqual([
      { turn_id: f.turn, branch: "factory/FAC-1-wip", sha: null, tree_sha: null, files: 0, worktrees: [{ branch: "factory/FAC-1-wip-feature-login", sha: "e".repeat(40), files: 1 }] },
    ]);
  });

  test("the base and each worktree's own branch and path are recorded, so a migrate can restore them; a path past the limit is left out", async () => {
    const at = { branch: worktreeCheckpointBranch("FAC-1", "feature/login"), sha: "e".repeat(40), treeSha: "f".repeat(40), files: 1, name: "feature/login", path: "/workspace/FAC-1-login" };
    const long = { ...at, branch: worktreeCheckpointBranch("FAC-1", "long"), treeSha: "8".repeat(40), name: "long", path: `/workspace/${"x".repeat(400)}` };
    const f = await fact({ baseSha: "c".repeat(40), worktrees: [at, long] });
    expect(await recordCheckpoint(pg.db, f)).toBe("recorded");
    expect((await checkpoints(f)).map((r) => r.payload)).toEqual([
      {
        turn_id: f.turn,
        branch: "factory/FAC-1-wip",
        sha: "a".repeat(40),
        tree_sha: "b".repeat(40),
        files: 3,
        base_sha: "c".repeat(40),
        worktrees: [
          { branch: "factory/FAC-1-wip-feature-login", sha: "e".repeat(40), files: 1, name: "feature/login", path: "/workspace/FAC-1-login" },
          { branch: "factory/FAC-1-wip-long", sha: "e".repeat(40), files: 1 },
        ],
      },
    ]);
  });

  test("nothing pushed is nothing to record", async () => {
    const f = await fact({ main: null });
    await expect(recordCheckpoint(pg.db, f)).rejects.toThrow("pushed nothing");
  });

  test("append refuses checkpoint.pushed, which only recordCheckpoint writes", async () => {
    const f = await fact();
    const payload = { turn_id: f.turn, branch: "factory/FAC-1-wip", sha: "a".repeat(40), tree_sha: "b".repeat(40), files: 1, worktrees: [] };
    await expect(pg.db.transaction((tx) => append(tx, attemptStream(f.job, f.attempt), [{ type: checkpointPushed, source: "test", payload }]))).rejects.toThrow("recordCheckpoint");
  });
});
