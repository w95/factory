import { actorOf, attemptBranch, AttemptNumber, factoryEventId, JOB_LIMITS, type JobId, RepoFullName, SandboxId, sandboxAskMoveId, sandboxKeptStoppedMoveId, sandboxQuestionId, SnapshotId, type TurnId } from "@factory/core";
import { appendTurnLines, type Claimed, claimJob, createDatabase, type Database, insertEvents, loadPrHandoff, loadTurnProgress, moveStage, type NewEvent, readStream, recordIntent, recordPrHead, recordPrResult, recordTurnFact, repoStream, schema, type TurnFact } from "@factory/db";
import { checkpointPushed, turnEnded } from "@factory/events";
import { migrate } from "@factory/db/migrate";
import { prReader, supersededMarker } from "@factory/github";
import { describeDb, FakeGitHub, freshDatabase, NO_LIMIT, started, type Started, type TestDatabase } from "@factory/testing";
import { afterAll, beforeAll, expect, test } from "bun:test";
import { eq } from "drizzle-orm";
import { randomUUID } from "node:crypto";
import { advanceJob } from "./advance-job";
import { noJobCrash } from "./crash";
import type { JobDeps } from "./deps";
import { sourceLinks } from "../sources/links";

const OWNER = { actor: actorOf("owner"), role: "owner" } as const;
const HEAD = "d".repeat(40);
const sandboxId = SandboxId.parse("sbx-retry1");
const repo = RepoFullName.parse("acme/web");

class Crashed extends Error {}

describeDb("Retry job through the reactor", () => {
  let database: TestDatabase;
  let pg: Database;
  beforeAll(async () => {
    database = await freshDatabase({ setup: migrate });
    pg = createDatabase(database.url, 8);
    await pg.db.insert(schema.repos).values({ fullName: repo, autonomy: "trial" });
  });
  afterAll(async () => {
    await pg?.end();
    await database?.drop();
  });

  const attached: TurnFact[] = [
    { kind: "sandbox_reserved", name: "fx-retry", recipeHash: null },
    { kind: "sandbox_attached", name: "fx-retry", sandboxId, snapshotId: SnapshotId.parse("snp-retry1"), credential: "proxy" },
    { kind: "workspace_prepared", path: "/workspace/retry", baseSha: "e".repeat(40), mode: "clone" },
    { kind: "turn_started", runId: "trn-turn", sandboxId, deadline: new Date(Date.now() + 3_600_000), credential: "proxy" },
    { kind: "turn_ended", outcome: "done", lastSeq: 0, costUsd: 1.5 },
    { kind: "pr_dispatched", requestSeq: null, runId: "trn-pr-1", generation: 1 },
  ];

  async function stoppedWithPr(pr: "recorded" | "opened_unrecorded" | "never_opened" = "recorded") {
    const unrecorded = pr !== "recorded";
    const c: Started<Claimed> = await claimJob(pg.db, { source: "dashboard", externalId: randomUUID(), task: "Create hello.txt", repo, claimedBy: "owner" }, NO_LIMIT).then(started);
    for (const fact of attached) expect(await recordTurnFact(pg.db, await loadTurnProgress(pg.db, c.turn), fact)).toBe("recorded");
    const handoff = await loadPrHandoff(pg.db, { job: c.job, attempt: c.attempt, turn: c.turn, requestSeq: null });
    const branch = unrecorded ? attemptBranch((await jobRow(c)).key, 1) : "factory/pr-1";
    if (unrecorded) await recordPrHead(pg.db, handoff, HEAD);
    else await recordPrResult(pg.db, handoff, { kind: "opened", number: 1, url: "https://github.com/acme/web/pull/1", headSha: HEAD }, "trn-pr-1");
    const github = new FakeGitHub();
    github.seedRepo(repo, { "README.md": "hi\n" });
    github.refs.set(`${repo}#${branch}`, HEAD);
    if (pr !== "never_opened") github.pulls.push({ repo, number: 1, head: branch, base: "main", title: "Create hello.txt", body: "", state: "open", merged: null, draft: false, mergeable: true, author: github.bot.name });
    const starts: string[] = [];
    const deps: JobDeps = {
      db: pg.db,
      runId: "trn-advance-1",
      tasks: { start: async (_task, _args, key) => (starts.push(key), { runId: `trn-${starts.length}` }), status: async (runId) => (unrecorded && runId === "trn-pr-1" ? "failed" : "running"), cancel: async () => "canceled" },
      maxRunning: NO_LIMIT,
      keptSandboxMs: JOB_LIMITS.keptSandboxMs,
      llmSettleMs: 0,
      sandboxes: { terminate: async () => {} },
      deliverControl: async () => {},
      stopCommand: async () => {},
      followTurn: async () => {},
      publicUrl: async () => null,
      prReader: async () => prReader({ appId: github.appId, privateKey: github.privateKey }, github.fetch),
      links: sourceLinks(pg.db, { github: async () => prReader({ appId: github.appId, privateKey: github.privateKey }, github.fetch), linear: async () => null }),
      crash: noJobCrash,
      clock: () => new Date(),
      sleep: async () => {},
      log: () => {},
    };
    expect(await recordIntent(pg.db, OWNER, c.job, { kind: "stop", requestId: randomUUID(), reason: "owner" })).toMatchObject({ ok: true });
    await advanceJob(deps, { job: c.job });
    expect(await jobRow(c)).toMatchObject({ stage: "failed", attempt: 1 });
    return { c, github, deps, starts };
  }

  const jobRow = async (c: Started<Claimed>) => (await pg.db.select().from(schema.jobs).where(eq(schema.jobs.id, c.job)))[0]!;
  const jobFacts = async (c: Started<Claimed>, type: string) => (await readStream(pg.db, `job:${c.job}`)).filter((e) => e.type === type);
  const attempt2 = async (c: Started<Claimed>) => readStream(pg.db, `attempt:${c.job}#2`);
  const retry = (c: Started<Claimed>, note: string | null = "Use the v2 API.") => recordIntent(pg.db, OWNER, c.job, { kind: "retry_job", from: AttemptNumber.parse(1), note, requestId: randomUUID(), reason: "owner" });
  const patches = (github: FakeGitHub) => github.calls.filter((call) => call.method === "PATCH" && /\/pulls\/\d+$/.test(call.path));
  const superseded = (github: FakeGitHub, c: Started<Claimed>) => github.comments.filter((cm) => cm.body.includes(supersededMarker(c.job)));

  test("close_pr on an owned open PR comments once and closes, and attempt 2 starts on its own branch with the note and the failure", async () => {
    const { c, github, deps, starts } = await stoppedWithPr();
    expect(await retry(c)).toMatchObject({ ok: true });
    await advanceJob(deps, { job: c.job });
    expect(github.pulls[0]?.state).toBe("closed");
    expect(superseded(github, c)).toMatchObject([{ body: expect.stringContaining("Superseded by attempt 2") }]);
    expect(await jobRow(c)).toMatchObject({ stage: "queued", attempt: 2, retry: null, prNumber: null, stopRequestedAt: null });
    const [opened, requested] = await attempt2(c);
    expect(opened?.payload).toMatchObject({ retry: { of: 1, note: "Use the v2 API.", failure: { cause: "stop" }, pr: { number: 1, closedBy: "factory" }, spendUsd: 1.5 } });
    expect(requested).toMatchObject({ type: "turn.requested" });
    const prompt = (requested?.payload as { prompt: string }).prompt;
    expect(prompt).toContain("Attempt 1 ended because the owner stopped it.");
    expect(prompt).toContain("#1 https://github.com/acme/web/pull/1, which the factory closed.");
    expect(prompt).toContain(`branch factory/${(await jobRow(c)).key}-a2`);
    expect(prompt).toContain("> Use the v2 API.");
    expect(starts.filter((key) => key.startsWith("runTurn:")), "attempt 2's turn is dispatched").toHaveLength(1);
  });

  test.each(["refused", "ignored"] as const)("a human merge of the old PR in the seconds before the close, with the PATCH %s: attempt 2 never starts and the job settles merged", async (answer) => {
    const { c, github, deps } = await stoppedWithPr();
    github.mergedPatch = answer;
    expect(await retry(c)).toMatchObject({ ok: true });
    const pull = github.pulls[0]!;
    const racing = { ...deps, log: (msg: string) => void (msg === "reactor observed the PR" && pull.state === "open" && Object.assign(pull, { state: "closed", merged: { sha: "b".repeat(40), by: "jan" } })) };
    await advanceJob(racing, { job: c.job });
    await advanceJob(deps, { job: c.job });
    expect(github.updates, "nothing reopens or closes a merged PR").toEqual([]);
    const spent = answer === "refused" ? [{ reason: "close_refused" }] : [];
    expect((await jobFacts(c, "attempt.retry_refused")).map((e) => e.payload)).toMatchObject(spent);
    expect(await jobRow(c)).toMatchObject({ stage: "merged", attempt: 1 });
    expect(await attempt2(c)).toEqual([]);
  });

  test("a merge before the retry's read is decideSettle's: no close, and the request is void", async () => {
    const { c, github, deps } = await stoppedWithPr();
    expect(await retry(c)).toMatchObject({ ok: true });
    Object.assign(github.pulls[0]!, { state: "closed", merged: { sha: "b".repeat(40), by: "jan" } });
    await advanceJob(deps, { job: c.job });
    expect(patches(github)).toHaveLength(0);
    expect(superseded(github, c)).toEqual([]);
    expect(await jobRow(c)).toMatchObject({ stage: "merged", attempt: 1 });
  });

  test("a human push to attempt 1's branch refuses the retry pr_not_owned, and after the PR is closed a second press starts attempt 2", async () => {
    const { c, github, deps } = await stoppedWithPr();
    github.refs.set(`${repo}#factory/pr-1`, "f".repeat(40));
    expect(await retry(c)).toMatchObject({ ok: true });
    await advanceJob(deps, { job: c.job });
    expect((await jobFacts(c, "attempt.retry_refused")).map((e) => e.payload)).toMatchObject([{ from: 1, reason: "pr_not_owned" }]);
    expect(await jobRow(c)).toMatchObject({ stage: "failed", attempt: 1, retry: null });
    expect(github.pulls[0]?.state, "the factory leaves a PR it does not own open").toBe("open");

    github.pulls[0]!.state = "closed";
    expect(await retry(c, null)).toMatchObject({ ok: true });
    await advanceJob(deps, { job: c.job });
    expect(await jobRow(c)).toMatchObject({ stage: "queued", attempt: 2 });
    expect((await attempt2(c))[0]?.payload).toMatchObject({ retry: { pr: { number: 1, closedBy: "human" }, note: null } });
  });

  test("a PR that openPr opened and never recorded is found by its branch and closed before attempt 2 starts", async () => {
    const { c, github, deps } = await stoppedWithPr("opened_unrecorded");
    expect(await jobRow(c)).toMatchObject({ prNumber: null });
    expect(await retry(c)).toMatchObject({ ok: true });
    await advanceJob(deps, { job: c.job });
    expect(github.pulls[0]?.state, "invariant 18: attempt 2 never starts beside attempt 1's open PR").toBe("closed");
    expect(superseded(github, c)).toHaveLength(1);
    expect(await jobRow(c)).toMatchObject({ stage: "queued", attempt: 2 });
    expect((await attempt2(c))[0]?.payload).toMatchObject({ retry: { pr: { number: 1, url: "https://github.com/acme/web/pull/1", closedBy: "factory" } } });
  });

  test("a push that died before GitHub opened a PR asks the branch once and starts attempt 2", async () => {
    const { c, github, deps } = await stoppedWithPr("never_opened");
    expect(await retry(c)).toMatchObject({ ok: true });
    await advanceJob(deps, { job: c.job });
    expect(github.calls.filter((call) => call.method === "GET" && call.path.includes("/pulls?head="))).toHaveLength(1);
    expect(patches(github)).toHaveLength(0);
    expect(await jobRow(c)).toMatchObject({ stage: "queued", attempt: 2 });
    expect((await attempt2(c))[0]?.payload).toMatchObject({ retry: { pr: null } });
  });

  test("GitHub refusing the close ends the request with its message, and the job stays failed", async () => {
    const { c, github, deps } = await stoppedWithPr();
    github.closeRefusal = { status: 403, message: "Resource not accessible by integration" };
    expect(await retry(c)).toMatchObject({ ok: true });
    await advanceJob(deps, { job: c.job });
    expect((await jobFacts(c, "attempt.retry_refused")).map((e) => e.payload)).toMatchObject([{ reason: "close_refused", detail: "Resource not accessible by integration" }]);
    expect(await jobRow(c)).toMatchObject({ stage: "failed", attempt: 1, retry: null });
    expect(await attempt2(c)).toEqual([]);
    expect(github.pulls[0]?.state).toBe("open");
  });

  test("a crash after the comment edits it and does not repeat it, and the replay closes the PR and opens attempt 2", async () => {
    const { c, github, deps } = await stoppedWithPr();
    expect(await retry(c)).toMatchObject({ ok: true });
    const crashing = { ...deps, crash: (point: string) => (point === "after-close-comment" ? Promise.reject(new Crashed(point)) : undefined) };
    await expect(advanceJob(crashing, { job: c.job })).rejects.toBeInstanceOf(Crashed);
    expect(superseded(github, c)).toHaveLength(1);
    expect(github.pulls[0]?.state).toBe("open");

    const replay = { ...deps, clock: () => new Date(Date.now() + 10 * 60_000) };
    // Past the no-CI grace the replay's full read also reads the base's required checks, which spends the run's
    // budget, so the close waits one more run.
    expect(await advanceJob(replay, { job: c.job })).toMatchObject({ waiting: "effect" });
    await advanceJob(replay, { job: c.job });
    expect(superseded(github, c), "found by its marker and edited").toHaveLength(1);
    expect(github.pulls[0]?.state).toBe("closed");
    expect(await jobRow(c)).toMatchObject({ stage: "queued", attempt: 2 });
  });

  test("a crash between the close and openAttempt finds the close done and opens attempt 2 without a second PATCH", async () => {
    const { c, github, deps } = await stoppedWithPr();
    expect(await retry(c)).toMatchObject({ ok: true });
    const killed = {
      ...deps,
      log: (msg: string, fields?: Record<string, unknown>) => {
        if (msg === "reactor finished an effect" && fields?.op === "close_pr") throw new Crashed("killed after the close");
      },
    };
    await expect(advanceJob(killed, { job: c.job })).rejects.toBeInstanceOf(Crashed);
    expect(github.pulls[0]?.state).toBe("closed");
    expect(await jobRow(c)).toMatchObject({ stage: "failed", attempt: 1 });
    await advanceJob(deps, { job: c.job });
    expect(patches(github)).toHaveLength(1);
    expect(await jobRow(c)).toMatchObject({ stage: "queued", attempt: 2 });
    expect((await attempt2(c))[0]?.payload).toMatchObject({ retry: { pr: { closedBy: "factory" } } });
  });
});

describeDb("the sandbox question through the reactor", () => {
  let database: TestDatabase;
  let pg: Database;
  const frozenRepo = RepoFullName.parse("acme/frozen");
  const frozenSandbox = SandboxId.parse("sbx-frozen1");
  beforeAll(async () => {
    database = await freshDatabase({ setup: migrate });
    pg = createDatabase(database.url, 8);
    await pg.db.insert(schema.repos).values({ fullName: frozenRepo, autonomy: "trial", sandboxPlan: "2c-4g" });
  });
  afterAll(async () => {
    await pg?.end();
    await database?.drop();
  });

  const jobRow = async (job: JobId) => (await pg.db.select().from(schema.jobs).where(eq(schema.jobs.id, job)))[0]!;
  const repoPlan = async () => (await pg.db.select({ plan: schema.repos.sandboxPlan }).from(schema.repos).where(eq(schema.repos.fullName, frozenRepo)))[0]?.plan;
  const factsOf = async (stream: string, type: string) => (await readStream(pg.db, stream)).filter((e) => e.type === type);
  const AGENT_REASON = "bun test was killed at 4 GB";
  const saved = { branch: "factory/frozen-wip", sha: "c".repeat(40), base: "e".repeat(40), worktree: { branch: "factory/frozen-wip-api", sha: "f".repeat(40), name: "feat/api", path: "/workspace/frozen/.worktrees/api" } };
  const savedCheckpoint = (turn: TurnId): NewEvent => ({
    type: checkpointPushed,
    source: "workflows",
    payload: { turn_id: turn, branch: saved.branch, sha: saved.sha, tree_sha: "a".repeat(40), files: 3, base_sha: saved.base, worktrees: [{ branch: saved.worktree.branch, sha: saved.worktree.sha, files: 1, name: saved.worktree.name, path: saved.worktree.path }] },
    idempotencyKey: `checkpoint:${turn}:saved`,
  });

  /**
   * A turn after attempt 1's PR froze its sandbox: the turn ends failed_sandbox with reason frozen and the job waits on the
   * question. `asked`: instead its agent asked for a larger sandbox, and the turn ends done, with a checkpoint saved or none.
   */
  async function frozenWithPr(asked?: { saved: boolean }) {
    const c: Started<Claimed> = await claimJob(pg.db, { source: "dashboard", externalId: randomUUID(), task: "Build the site", repo: frozenRepo, claimedBy: "owner" }, NO_LIMIT).then(started);
    const facts: TurnFact[] = [
      { kind: "sandbox_reserved", name: "fx-frozen", recipeHash: null, plan: "2c-4g" },
      { kind: "sandbox_attached", name: "fx-frozen", sandboxId: frozenSandbox, snapshotId: SnapshotId.parse("snp-frozen1"), credential: "proxy" },
      { kind: "workspace_prepared", path: "/workspace/frozen", baseSha: "e".repeat(40), mode: "clone" },
      { kind: "turn_started", runId: "trn-turn", sandboxId: frozenSandbox, deadline: new Date(Date.now() + 3_600_000), credential: "proxy" },
    ];
    for (const fact of facts) expect(await recordTurnFact(pg.db, await loadTurnProgress(pg.db, c.turn), fact)).toBe("recorded");
    const branch = attemptBranch((await jobRow(c.job)).key, 1);
    const handoff = await loadPrHandoff(pg.db, { job: c.job, attempt: c.attempt, turn: c.turn, requestSeq: null });
    await recordPrResult(pg.db, handoff, { kind: "opened", number: 1, url: "https://github.com/acme/frozen/pull/1", headSha: HEAD }, "trn-pr-1");
    // A review's changes turn takes the job back to implementing, and its end is the one recordTurnFact writes for a frozen
    // sandbox: turn.ended with the reason, and the move to waiting.
    const moveNow = async (stage: "implementing" | "waiting", eventId: string, before: NewEvent[] = []) => {
      await Bun.sleep(5);
      await pg.db.transaction(async (tx) => {
        await insertEvents(tx, `attempt:${c.job}#1`, before);
        await moveStage(tx, c.job, { stage, at: new Date(), eventId, branch }, "workflows");
      });
    };
    await moveNow("implementing", factoryEventId("changes", "review", "r1"));
    if (asked) await pg.db.transaction((tx) => appendTurnLines(tx, { job: c.job, turn: c.turn }, [{ kind: "event", seq: 1, event: { type: "larger_sandbox.requested", payload: { reason: AGENT_REASON } } }]));
    const end = asked
      ? [...(asked.saved ? [savedCheckpoint(c.turn)] : []), { type: turnEnded, source: "workflows", payload: { turn_id: c.turn, outcome: "done", last_seq: 1, cost_usd: 0.5, reason: "agent_request" }, idempotencyKey: `turn-ended:${c.turn}` }]
      : [{ type: turnEnded, source: "workflows", payload: { turn_id: c.turn, outcome: "failed_sandbox", last_seq: 0, cost_usd: 0.5, reason: "frozen" }, idempotencyKey: `turn-ended:${c.turn}` }];
    await moveNow("waiting", sandboxAskMoveId(c.turn), end);
    await Bun.sleep(5);
    const github = new FakeGitHub();
    github.seedRepo(frozenRepo, { "README.md": "hi\n" });
    github.refs.set(`${frozenRepo}#${branch}`, HEAD);
    github.pulls.push({ repo: frozenRepo, number: 1, head: branch, base: "main", title: "Build the site", body: "", state: "open", merged: null, draft: false, mergeable: true, author: github.bot.name });
    const starts: string[] = [];
    const terminated: string[] = [];
    const deps: JobDeps = {
      db: pg.db,
      runId: "trn-advance-frozen",
      tasks: { start: async (_task, _args, key) => (starts.push(key), { runId: `trn-${starts.length}` }), status: async () => "succeeded", cancel: async () => "canceled" },
      maxRunning: NO_LIMIT,
      keptSandboxMs: JOB_LIMITS.keptSandboxMs,
      llmSettleMs: 0,
      sandboxes: { terminate: async (id) => void terminated.push(id) },
      deliverControl: async () => {},
      stopCommand: async () => {},
      followTurn: async () => {},
      publicUrl: async () => null,
      prReader: async () => prReader({ appId: github.appId, privateKey: github.privateKey }, github.fetch),
      links: sourceLinks(pg.db, { github: async () => prReader({ appId: github.appId, privateKey: github.privateKey }, github.fetch), linear: async () => null }),
      crash: noJobCrash,
      clock: () => new Date(),
      sleep: async () => {},
      log: () => {},
    };
    return { c, github, deps, starts, terminated, question: sandboxQuestionId(c.turn) };
  }

  test("the frozen sandbox is released while the job waits, and an upgrade saves the repo's size, supersedes the PR and starts attempt 2 on it", async () => {
    const { c, github, deps, starts, terminated, question } = await frozenWithPr();
    expect(await advanceJob(deps, { job: c.job })).toMatchObject({ waiting: "pr" });
    expect(terminated, "the frozen sandbox goes before anyone answers").toEqual([frozenSandbox]);
    expect(await factsOf(`job:${c.job}`, "sandbox.released")).toHaveLength(1);
    expect(await jobRow(c.job)).toMatchObject({ stage: "waiting", question: { id: question, sandbox: { cause: "frozen", plan: "2c-4g" } } });

    const requestId = randomUUID();
    expect(await recordIntent(pg.db, OWNER, c.job, { kind: "answer", questionId: question, option: 0, text: "", requestId })).toMatchObject({ ok: true });
    await advanceJob(deps, { job: c.job });
    expect(await repoPlan(), "no size picked: the next one up").toBe("4c-8g");
    expect((await factsOf(repoStream(frozenRepo), "repo.policy_changed")).map((e) => [e.source, e.payload])).toEqual([["workflows", { by: OWNER.actor, request_id: requestId, changes: { sandbox_plan: { from: "2c-4g", to: "4c-8g" } } }]]);
    expect(github.pulls[0]?.state, "the upgrade supersedes the open PR as a retry does").toBe("closed");
    expect(github.comments.filter((cm) => cm.body.includes(supersededMarker(c.job)))).toMatchObject([{ body: expect.stringContaining("Superseded by attempt 2") }]);
    expect(await jobRow(c.job)).toMatchObject({ stage: "queued", attempt: 2, retry: null, question: null });
    const [opened, requested] = await readStream(pg.db, `attempt:${c.job}#2`);
    expect(opened?.payload).toMatchObject({ retry: { of: 1, request_id: requestId, failure: { cause: "sandbox", outcome: "failed_sandbox" }, pr: { number: 1, closedBy: "factory" }, upgrade: { from: "2c-4g", to: "4c-8g" } } });
    expect((requested?.payload as { prompt: string }).prompt).toContain("A person moved this job to a larger sandbox: 4 CPU and 8 GB of memory.");
    expect(starts.filter((key) => key.startsWith("runTurn:")), "attempt 2's turn is dispatched").toHaveLength(1);

    await advanceJob(deps, { job: c.job });
    expect(terminated, "nothing terminates the old sandbox again").toEqual([frozenSandbox]);
    expect(await factsOf(repoStream(frozenRepo), "repo.policy_changed"), "a repeated run writes the repo's size once").toHaveLength(1);
    expect(github.calls.filter((call) => call.method === "PATCH" && /\/pulls\/\d+$/.test(call.path))).toHaveLength(1);
  });

  test("the agent's request keeps its sandbox, and migrate starts attempt 2 with the checkpoint and the agent's reason on its record", async () => {
    await pg.db.update(schema.repos).set({ sandboxPlan: "2c-4g" }).where(eq(schema.repos.fullName, frozenRepo));
    const { c, deps, terminated, question } = await frozenWithPr({ saved: true });
    await advanceJob(deps, { job: c.job });
    expect(terminated, "Continue on this size needs the sandbox, so it is kept").toEqual([]);
    const asked = (await jobRow(c.job)).question;
    expect(asked).toMatchObject({ options: ["Upgrade and start over", "Upgrade and migrate the files", "Continue on this size", "Keep stopped"], sandbox: { cause: "agent_request", reason: AGENT_REASON, checkpoint: { files: 3, worktrees: 1 } } });

    const requestId = randomUUID();
    expect(await recordIntent(pg.db, OWNER, c.job, { kind: "answer", questionId: question, option: 1, text: "", requestId })).toMatchObject({ ok: true });
    await advanceJob(deps, { job: c.job });
    expect(terminated, "the old sandbox goes before attempt 2 starts").toEqual([frozenSandbox]);
    expect(await repoPlan()).toBe("4c-8g");
    expect(await jobRow(c.job)).toMatchObject({ stage: "queued", attempt: 2, retry: null, question: null });
    const [opened, requested] = await readStream(pg.db, `attempt:${c.job}#2`);
    const [pushed] = await factsOf(`attempt:${c.job}#1`, "checkpoint.pushed");
    expect(opened?.payload).toMatchObject({
      retry: {
        of: 1,
        failure: { cause: "sandbox", outcome: "done" },
        upgrade: { from: "2c-4g", to: "4c-8g", cause: "agent_request", reason: AGENT_REASON },
        migrate: { at: pushed!.createdAt.toISOString(), base_sha: saved.base, main: { branch: saved.branch, sha: saved.sha }, worktrees: [saved.worktree] },
      },
    });
    expect((requested?.payload as { prompt: string }).prompt).toContain(`The agent of the previous run asked for a larger sandbox than its 2 CPU, 4 GB. Its reason: "${AGENT_REASON}".`);
  });

  test("Continue on this size resumes attempt 1 on the same sandbox with an answer turn that says the request was declined", async () => {
    const { c, deps, starts, terminated, question } = await frozenWithPr({ saved: false });
    expect((await jobRow(c.job)).question?.options).toEqual(["Upgrade and start over", "Continue on this size", "Keep stopped"]);
    expect(await recordIntent(pg.db, OWNER, c.job, { kind: "answer", questionId: question, option: 1, text: "", requestId: randomUUID() })).toMatchObject({ ok: true });
    await advanceJob(deps, { job: c.job });
    expect(terminated).toEqual([]);
    expect(await jobRow(c.job)).toMatchObject({ stage: "queued", attempt: 1, stageEventId: factoryEventId("resume", question), retry: null });
    const [request] = (await factsOf(`attempt:${c.job}#1`, "turn.requested")).slice(-1);
    expect(request?.payload).toMatchObject({ n: 2, cause: { kind: "answer", question } });
    expect((request?.payload as { prompt: string }).prompt).toContain("You asked for a larger sandbox. The owner declined: continue on this sandbox, at its current size (2 CPU, 4 GB).");
    expect(starts.filter((key) => key.startsWith("runTurn:")), "the answer turn is dispatched").toHaveLength(1);
    expect(await readStream(pg.db, `attempt:${c.job}#2`)).toEqual([]);
  });

  test("Keep stopped fails the job with cause sandbox and leaves the repo's size alone", async () => {
    await pg.db.update(schema.repos).set({ sandboxPlan: "2c-4g" }).where(eq(schema.repos.fullName, frozenRepo));
    const { c, deps, terminated, question } = await frozenWithPr();
    expect(await recordIntent(pg.db, OWNER, c.job, { kind: "answer", questionId: question, option: 1, text: "", requestId: randomUUID() })).toMatchObject({ ok: true });
    await advanceJob(deps, { job: c.job });
    expect(await jobRow(c.job)).toMatchObject({ stage: "failed", attempt: 1, stageEventId: sandboxKeptStoppedMoveId(question), question: null });
    expect(terminated).toEqual([frozenSandbox]);
    expect(await repoPlan()).toBe("2c-4g");
    expect(await readStream(pg.db, `attempt:${c.job}#2`)).toEqual([]);
  });
});
