import { CHECKPOINT_REMOVAL, checkpointBranch, checkpointTitle, factoryEventId, JOB_LIMITS, RepoFullName, SandboxId, sandboxAskMoveId, sandboxKeptStoppedMoveId, sandboxQuestionId, SnapshotId, type Stage } from "@factory/core";
import { type Claimed, claimJob, createDatabase, type Database, loadJobProgress, loadTurnProgress, readStream, recordCheckpoint, recordTurnFact, seedRepo, type TurnFact } from "@factory/db";
import { migrate } from "@factory/db/migrate";
import { moveStageNow } from "@factory/db/testing";
import { checkpoints, type Checkpoints, gitHubApp, GitHubError } from "@factory/github";
import { describeDb, FakeGitHub, freshDatabase, NO_LIMIT, started, type Started, type TestDatabase } from "@factory/testing";
import { afterAll, beforeAll, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { NO_LINKS } from "../sources/links";
import { advanceJob } from "./advance-job";
import type { CheckpointRemover } from "./checkpoints";
import { noJobCrash } from "./crash";
import type { JobDeps } from "./deps";

const repo = RepoFullName.parse("acme/wip");
const MINUTE = 60_000;
const b64 = (text: string) => Buffer.from(text).toString("base64");

describeDb("the reactor removes a job's -wip branches", () => {
  let database: TestDatabase;
  let pg: Database;
  beforeAll(async () => {
    database = await freshDatabase({ setup: migrate });
    pg = createDatabase(database.url, 8);
    await seedRepo(pg.db, repo);
  });
  afterAll(async () => {
    await pg?.end();
    await database?.drop();
  });

  let now = new Date();
  const deps = (remover: CheckpointRemover | null, runId = `trn-advance-${randomUUID()}`): JobDeps => ({
    db: pg.db,
    runId,
    tasks: { start: async () => ({ runId: "trn-x" }), status: async () => "succeeded", cancel: async () => "canceled" },
    maxRunning: NO_LIMIT,
    keptSandboxMs: JOB_LIMITS.keptSandboxMs,
    llmSettleMs: 0,
    sandboxes: { terminate: async () => {} },
    deliverControl: async () => {},
    stopCommand: async () => {},
    followTurn: async () => {},
    publicUrl: async () => null,
    prReader: async () => null,
    checkpoints: async () => remover,
    links: NO_LINKS,
    crash: noJobCrash,
    clock: () => now,
    sleep: async () => {},
    log: () => {},
  });

  async function endedJob(): Promise<Started<Claimed> & { key: string }> {
    const c = await claimJob(pg.db, { source: "dashboard", externalId: randomUUID(), task: "Create hello.txt", repo, claimedBy: "owner" }, NO_LIMIT).then(started);
    const sandboxId = SandboxId.parse(`sbx-${randomUUID().slice(0, 8)}`);
    const facts: TurnFact[] = [
      { kind: "sandbox_reserved", name: "fx-wip", recipeHash: null },
      { kind: "sandbox_attached", name: "fx-wip", sandboxId, snapshotId: SnapshotId.parse("snp-wip1"), credential: "proxy" },
      { kind: "workspace_prepared", path: "/workspace/wip", baseSha: "e".repeat(40), mode: "clone" },
      { kind: "turn_started", runId: "trn-turn", sandboxId, deadline: new Date(Date.now() + 3_600_000), credential: "proxy" },
      { kind: "turn_ended", outcome: "done", lastSeq: 0, costUsd: null },
    ];
    for (const fact of facts) expect(await recordTurnFact(pg.db, await loadTurnProgress(pg.db, c.turn), fact)).toBe("recorded");
    return { ...c, key: (await loadJobProgress(pg.db, c.job, NO_LIMIT)).job.key };
  }

  const saverOf = (github: FakeGitHub) => checkpoints(gitHubApp({ appId: github.appId, privateKey: github.privateKey }, { fetch: github.fetch }), github.fetch);

  /** Pushes one checkpoint of `text` to the job's -wip branch and records it, as takeCheckpoint does. */
  async function checkpoint(github: FakeGitHub, saver: Checkpoints, c: Started<Claimed> & { key: string }, baseSha: string, text: string) {
    const changes = { baseSha, files: [{ path: "hello.txt", mode: "100644" as const, contentBase64: b64(text) }], truncated: false, markers: [] };
    const pushed = await saver.push({ repo, jobKey: c.key, baseSha, branch: checkpointBranch(c.key), title: checkpointTitle(c.key), changes });
    if (pushed.kind !== "pushed") throw new Error(`expected a push, got ${JSON.stringify(pushed)}`);
    expect(await recordCheckpoint(pg.db, { job: c.job, attempt: c.attempt, turn: c.turn, branch: checkpointBranch(c.key), main: { sha: pushed.sha, treeSha: pushed.treeSha, files: 1 }, worktrees: [] })).toBe("recorded");
    expect(github.refs.has(`${repo}#${checkpointBranch(c.key)}`)).toBe(true);
  }

  const move = (c: Started<Claimed>, stage: Stage, eventId: string) => pg.db.transaction((tx) => moveStageNow(tx, c.job, { stage, eventId }));
  const removals = async (c: Started<Claimed>) => (await readStream(pg.db, `job:${c.job}`)).filter((e) => e.type === "checkpoints.removed").map((e) => e.payload);
  const deletes = (github: FakeGitHub) => github.writes().filter((w) => w.method === "DELETE" && w.path.includes("/git/refs/")).length;

  async function setUp(stage: "merged" | "stopped" | "failed" | "kept_stopped") {
    const github = new FakeGitHub();
    const baseSha = github.seedRepo(repo, { "README.md": "hi\n" });
    const saver = saverOf(github);
    const c = await endedJob();
    await checkpoint(github, saver, c, baseSha, "half done\n");
    if (stage === "merged") await move(c, "merged", factoryEventId("merged", `${c.job}#1:pr1`));
    if (stage === "stopped") await move(c, "failed", factoryEventId("stop", `${c.job}#1`));
    if (stage === "failed") await move(c, "failed", factoryEventId("turn_failed", c.turn));
    if (stage === "kept_stopped") {
      await move(c, "waiting", sandboxAskMoveId(c.turn));
      await move(c, "failed", sandboxKeptStoppedMoveId(sandboxQuestionId(c.turn)));
    }
    const settled = { merged: ["merged", "merged"], stopped: ["failed", "stop"], failed: ["failed", "turn_failed"], kept_stopped: ["failed", "sandbox"] } as const;
    const [to, cause] = settled[stage];
    expect((await loadJobProgress(pg.db, c.job, NO_LIMIT)).job, stage).toMatchObject({ stage: to, stageCause: cause });
    now = new Date(Date.now() + MINUTE);
    return { github, baseSha, saver, c };
  }

  test("a merged job removes them once: a second run deletes and records nothing", async () => {
    const { github, saver, c } = await setUp("merged");
    expect(await advanceJob(deps(saver), { job: c.job })).toMatchObject({ waiting: "settled" });
    expect(github.refs.has(`${repo}#${checkpointBranch(c.key)}`)).toBe(false);
    expect(await removals(c)).toEqual([{ cause: "merged", deleted: [checkpointBranch(c.key)], kept: [] }]);
    const deleted = deletes(github);
    expect(await advanceJob(deps(saver), { job: c.job })).toMatchObject({ waiting: "settled" });
    expect(deletes(github), "covered, so no second DELETE").toBe(deleted);
    expect(await removals(c)).toHaveLength(1);
  });

  test("a stopped job removes them", async () => {
    const { github, saver, c } = await setUp("stopped");
    await advanceJob(deps(saver), { job: c.job });
    expect(github.refs.has(`${repo}#${checkpointBranch(c.key)}`)).toBe(false);
    expect(await removals(c)).toEqual([{ cause: "stopped", deleted: [checkpointBranch(c.key)], kept: [] }]);
  });

  test("a failed job keeps them, and so does Keep stopped on the sandbox question", async () => {
    for (const stage of ["failed", "kept_stopped"] as const) {
      const { github, saver, c } = await setUp(stage);
      await advanceJob(deps(saver), { job: c.job });
      expect(github.refs.has(`${repo}#${checkpointBranch(c.key)}`), stage).toBe(true);
      expect(await removals(c), stage).toEqual([]);
    }
  });

  test("a push after a removal is removed again", async () => {
    const { github, baseSha, saver, c } = await setUp("merged");
    await advanceJob(deps(saver), { job: c.job });
    await checkpoint(github, saver, c, baseSha, "done after all\n");
    await advanceJob(deps(saver), { job: c.job });
    expect(github.refs.has(`${repo}#${checkpointBranch(c.key)}`)).toBe(false);
    expect(await removals(c)).toEqual([
      { cause: "merged", deleted: [checkpointBranch(c.key)], kept: [] },
      { cause: "merged", deleted: [checkpointBranch(c.key)], kept: [] },
    ]);
  });

  test("a GitHub outage is tried again on later runs, then given up with the branches kept, and the job settles", async () => {
    const { github, c } = await setUp("stopped");
    let calls = 0;
    const down: CheckpointRemover = {
      remove: async () => {
        calls++;
        throw new GitHubError(502, "GET", `/repos/${repo}/git/matching-refs/heads/factory/x-wip`, "Bad Gateway");
      },
    };
    const first = await advanceJob(deps(down), { job: c.job });
    expect(first, "the failure waits for a later run instead of failing this one").toMatchObject({ waiting: "effect" });
    expect(calls, "one try per run").toBe(1);
    now = new Date(now.getTime() + CHECKPOINT_REMOVAL.retryMs);
    await advanceJob(deps(down), { job: c.job });
    expect(calls).toBe(2);
    expect(await removals(c)).toEqual([]);
    expect((await loadJobProgress(pg.db, c.job, NO_LIMIT)).job.stage, "the job stays settled throughout").toBe("failed");

    now = new Date(now.getTime() + CHECKPOINT_REMOVAL.giveUpMs);
    expect(await advanceJob(deps(down), { job: c.job })).toMatchObject({ waiting: "kept_sandbox" });
    expect(calls).toBe(3);
    const [gaveUp] = await removals(c);
    expect(gaveUp).toMatchObject({ cause: "stopped", deleted: [], kept: [{ branch: checkpointBranch(c.key) }] });
    expect((gaveUp as { kept: { reason: string }[] }).kept[0]!.reason).toContain("gave up");
    await advanceJob(deps(down), { job: c.job });
    expect(calls, "a give-up is final").toBe(3);
    expect(github.refs.has(`${repo}#${checkpointBranch(c.key)}`), "the branch is still there").toBe(true);
  });

  test("a refusal is given up at once, and no GitHub App counts as an outage", async () => {
    const refused = await setUp("merged");
    const forbidden: CheckpointRemover = { remove: async () => Promise.reject(new GitHubError(403, "GET", `/repos/${repo}/git/matching-refs/heads/factory/x-wip`, "Resource not accessible by integration")) };
    await advanceJob(deps(forbidden), { job: refused.c.job });
    expect(await removals(refused.c)).toMatchObject([{ cause: "merged", deleted: [], kept: [{ branch: checkpointBranch(refused.c.key) }] }]);

    const noApp = await setUp("merged");
    expect(await advanceJob(deps(null), { job: noApp.c.job })).toMatchObject({ waiting: "effect" });
    expect(await removals(noApp.c)).toEqual([]);
  });
});
