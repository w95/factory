import { attentionOf, awakeSeconds, type HarnessId, type JobId, newestClaimFirst, snapshotSaw, RepoFullName, SandboxId, SnapshotId } from "@factory/core";
import type { ParsedLine } from "@factory/events";
import { describeDb, freshDatabase, NO_LIMIT, started, type TestDatabase } from "@factory/testing";
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { eq, sql } from "drizzle-orm";
import { randomUUID } from "node:crypto";
import { type JobListFilter, jobListQuery, listJobGroups, listJobs, NO_JOB_FILTER } from "./job-list";
import { listBoard } from "./board";
import { claimJob } from "./jobs";
import { migrate } from "./migrate";
import { createDatabase, type Database } from "./pool";
import { seedRepo } from "./repos";
import { jobs, turns } from "./schema";
import { spendSummary } from "./spend";
import { appendTurnLines } from "./turn-log";
import { loadTurnProgress, recordTurnFact, type TurnFact } from "./turns";

const web = RepoFullName.parse("acme/web");
const api = RepoFullName.parse("acme/api");
const HOUR = 3_600_000;

describeDb("the jobs list and the spend summary", () => {
  let database: TestDatabase;
  let pg: Database;

  beforeAll(async () => {
    database = await freshDatabase({ setup: migrate });
    pg = createDatabase(database.url, 2);
    await seedRepo(pg.db, web);
    await seedRepo(pg.db, api);
  });
  afterAll(async () => {
    await pg?.end();
    await database?.drop();
  });

  const claim = (task: string, repo: RepoFullName, harness: HarnessId = "claude", model: string | null = null) =>
    claimJob(pg.db, { source: "dashboard", externalId: randomUUID(), task, repo, claimedBy: "test", harness, model }, NO_LIMIT).then(started);

  const finished = (input: number, output: number): ParsedLine => ({ kind: "event", seq: 1, event: { type: "driver.finished", payload: { stop: "end_turn", stopped_by: null, tokens: { input, output, cache_read: 0, cache_write: 0 }, error: null } } });

  async function run(job: Awaited<ReturnType<typeof claim>>, line: ParsedLine, costUsd: number | null) {
    const sandboxId = SandboxId.parse(`sbx-${job.turn.slice(-8)}`);
    const facts: TurnFact[] = [
      { kind: "sandbox_attached", name: `fx-${job.turn.slice(-6)}`, sandboxId, snapshotId: SnapshotId.parse("snp-list1"), credential: "proxy" },
      { kind: "turn_started", runId: `trn-${job.turn.slice(-6)}`, sandboxId, deadline: new Date(Date.now() + HOUR), credential: "proxy" },
    ];
    for (const fact of facts) await recordTurnFact(pg.db, await loadTurnProgress(pg.db, job.turn), fact);
    await pg.db.transaction((tx) => appendTurnLines(tx, { job: job.job, turn: job.turn }, [line]));
    await recordTurnFact(pg.db, await loadTurnProgress(pg.db, job.turn), { kind: "turn_ended", outcome: "done", lastSeq: 1, costUsd });
  }

  let first: Awaited<ReturnType<typeof claim>>;
  let second: Awaited<ReturnType<typeof claim>>;
  let third: Awaited<ReturnType<typeof claim>>;
  let fourth: Awaited<ReturnType<typeof claim>>;
  let startedAt: Date;

  beforeAll(async () => {
    startedAt = new Date();
    first = await claim("Price the turn", web);
    second = await claim("Count the tokens", api, "codex", "gpt-6.2-sol");
    third = await claim("Say nothing", api, "cursor");
    fourth = await claim("Never start", web, "claude", "claude-opus-5-5");
    await run(first, finished(1000, 50), 0.3);
    await run(second, finished(2000, 100), null);
    await run(third, finished(0, 0), null);
  });

  describe("listJobs", () => {
    const ids = async (filter: Partial<JobListFilter>) => (await listJobs(pg.db, { filter: { ...NO_JOB_FILTER, ...filter }, after: null, limit: 50 })).rows.map((r) => r.id);

    test("lists every job newest claim first, with its spend", async () => {
      const { rows, next } = await listJobs(pg.db, { filter: NO_JOB_FILTER, after: null, limit: 50 });
      expect(rows.map((r) => r.id)).toEqual([fourth.job, third.job, second.job, first.job]);
      expect(next).toBeNull();
      const row = rows.find((r) => r.id === first.job)!;
      expect(row).toMatchObject({ title: "Price the turn", repo: web, harness: "claude", model: null, stage: "queued" });
      expect(row.spend.model).toEqual({ usd: 0.3, tokens: { input: 1000, output: 50, cacheRead: 0, cacheWrite: 0 }, unpricedTokens: null, unmeteredTurns: 0 });
      expect(awakeSeconds(row.spend.awake, Date.now() + HOUR), "attach to turn end, plus the idle tail").toBeGreaterThanOrEqual(900);
      expect(row.lastActivityAt.getTime(), "the turn's end is later than the claim").toBeGreaterThan(row.claimedAt.getTime());
    });

    test("each filter narrows the list", async () => {
      expect(await ids({ repo: api })).toEqual([third.job, second.job]);
      expect(await ids({ harness: "codex" })).toEqual([second.job]);
      expect(await ids({ model: { kind: "named", model: "claude-opus-5-5" } })).toEqual([fourth.job]);
      expect(await ids({ model: { kind: "default" } }), "the default model is a null model").toEqual([third.job, first.job]);
      expect(await ids({ group: "active" })).toHaveLength(4);
      expect(await ids({ group: "failed" })).toEqual([]);
      expect(await ids({ source: "github" })).toEqual([]);
      expect(await ids({ repo: web, harness: "claude", model: { kind: "default" } }), "filters combine").toEqual([first.job]);
    });

    test("the activity period matches the last stage move or turn, not the claim", async () => {
      expect(await ids({ activity: { from: new Date(Date.now() - HOUR), to: new Date(Date.now() + HOUR) } })).toHaveLength(4);
      expect(await ids({ activity: { from: new Date(Date.now() - 2 * HOUR), to: startedAt } })).toEqual([]);
    });

    test("the board card's last activity is the list's own, a finished turn included", async () => {
      const { rows } = await listJobs(pg.db, { filter: NO_JOB_FILTER, after: null, limit: 50 });
      const board = new Map((await listBoard(pg.db)).map((row) => [row.id, row.lastActivityAt.getTime()]));
      const finished = rows.find((r) => r.id === first.job)!;
      expect(finished.lastActivityAt.getTime(), "the ended turn is later than the stage move").toBeGreaterThan(finished.claimedAt.getTime());
      expect(rows.map((r) => [r.id, board.get(r.id)])).toEqual(rows.map((r) => [r.id, r.lastActivityAt.getTime()]));
    });

    test("pages walk every job once, in order", async () => {
      const seen: string[] = [];
      let after = null;
      do {
        const page: Awaited<ReturnType<typeof listJobs>> = await listJobs(pg.db, { filter: NO_JOB_FILTER, after, limit: 1 });
        seen.push(...page.rows.map((r) => r.id));
        after = page.next;
      } while (after !== null);
      expect(seen).toEqual([fourth.job, third.job, second.job, first.job]);
    });

    test("the newest-claim order and the page cursor read jobs_claimed in order, with no sort", async () => {
      const after = { claimedUs: "1800000000000000", id: first.job };
      for (const page of [{ after: null }, { after }]) {
        const plan = await pg.db.transaction(async (tx) => {
          await tx.execute(sql`set local enable_seqscan = off`);
          await tx.execute(sql`set local enable_sort = off`);
          const { rows } = await tx.execute<{ "QUERY PLAN": string }>(sql`explain ${jobListQuery(tx, { filter: NO_JOB_FILTER, limit: 50, ...page })}`);
          return rows.map((r) => r["QUERY PLAN"]).join("\n");
        });
        expect(plan).toContain("Index Scan using jobs_claimed");
        expect(plan).not.toContain("Sort");
      }
    });
  });

  describe("spendSummary", () => {
    test("adds the turns that ended in the period and the sandbox time awake in it, by harness, model and repo", async () => {
      const now = new Date(Date.now() + HOUR);
      const summary = await spendSummary(pg.db, { from: new Date(startedAt.getTime() - HOUR), to: now }, now);
      expect(summary.total.turns, "a turn that never started is not a turn of the period").toBe(3);
      expect(summary.total.model).toEqual({ usd: 0.3, tokens: { input: 3000, output: 150, cacheRead: 0, cacheWrite: 0 }, unpricedTokens: { input: 2000, output: 100, cacheRead: 0, cacheWrite: 0 }, unmeteredTurns: 1 });
      expect(summary.total.billableSeconds).toBeGreaterThanOrEqual(3 * 900);
      expect(summary.total.billableSeconds).toBeLessThan(3 * 960);
      expect(summary.byHarness.map((g) => [g.harness, g.line.turns])).toEqual([
        ["claude", 1],
        ["codex", 1],
        ["cursor", 1],
      ]);
      expect(summary.byModel.map((g) => [g.harness, g.model])).toEqual([
        ["claude", null],
        ["codex", "gpt-6.2-sol"],
        ["cursor", null],
      ]);
      expect(summary.byRepo.map((g) => [g.repo, g.line.turns, g.line.model.unmeteredTurns])).toEqual([
        [web, 1, 0],
        [api, 2, 1],
      ]);
      expect(summary.series.points.reduce((n, p) => n + p.line.turns, 0), "each turn lands on the UTC day it ended").toBe(3);
    });

    test("over a period that holds every job, the compute equals the jobs list's per-job compute", async () => {
      const now = new Date(Date.now() + 10 * 60_000);
      const summary = await spendSummary(pg.db, { from: new Date(startedAt.getTime() - HOUR), to: now }, now);
      const { rows } = await listJobs(pg.db, { filter: NO_JOB_FILTER, after: null, limit: 50 });
      expect(summary.total.billableSeconds).toBe(rows.reduce((total, row) => total + awakeSeconds(row.spend.awake, now.getTime()), 0));
    });

    test("a period after the idle tail holds no compute, and one before the turns holds nothing", async () => {
      const later = new Date(Date.now() + 2 * HOUR);
      const after = await spendSummary(pg.db, { from: new Date(Date.now() + HOUR), to: later }, later);
      expect(after.total).toEqual({ model: { usd: null, tokens: null, unpricedTokens: null, unmeteredTurns: 0 }, billableSeconds: 0, turns: 0 });
      const before = await spendSummary(pg.db, { from: new Date(startedAt.getTime() - 2 * HOUR), to: new Date(startedAt.getTime() - HOUR) });
      expect(before).toMatchObject({ total: { turns: 0, billableSeconds: 0 }, byHarness: [], byModel: [], byRepo: [] });
    });

    test("a period that ends now cuts the idle tail at now", async () => {
      const now = new Date();
      const summary = await spendSummary(pg.db, { from: new Date(startedAt.getTime() - HOUR), to: new Date(now.getTime() + HOUR) }, now);
      expect(summary.total.billableSeconds).toBeLessThan(3 * 60);
    });
  });
});

describeDb("the jobs list groups before it pages", () => {
  let database: TestDatabase;
  let pg: Database;
  const claimed: JobId[] = [];
  const job = (i: number) => claimed[i]!;

  beforeAll(async () => {
    database = await freshDatabase({ setup: migrate });
    pg = createDatabase(database.url, 3);
    await seedRepo(pg.db, web);
    await seedRepo(pg.db, api);
    for (let i = 0; i < 7; i++) {
      const job = await claimJob(pg.db, { source: "dashboard", externalId: randomUUID(), task: `Job ${i}`, repo: i % 2 ? api : web, claimedBy: "test", harness: "claude", model: null }, NO_LIMIT).then(started);
      claimed.push(job.job);
    }
    const set = (job: string, values: Partial<typeof jobs.$inferInsert>) => pg.db.update(jobs).set(values).where(eq(jobs.id, job));
    // The oldest claims: a job that needs an answer, a failed one, and an archived merge, all behind five newer active jobs.
    await set(job(0), { stage: "waiting" });
    await set(job(1), { stage: "failed" });
    await set(job(2), { stage: "merged", archivedAt: new Date() });
  });
  afterAll(async () => {
    await pg?.end();
    await database?.drop();
  });

  const read = (filter: Partial<JobListFilter>, after: Awaited<ReturnType<typeof listJobGroups>>["next"] = null) => listJobGroups(pg.db, { filter: { ...NO_JOB_FILTER, ...filter }, after, limit: 2 });

  test("the first page holds every job that needs the owner, however old, and counts each group over every page", async () => {
    const first = await read({});
    expect(first.unpaged.map((r) => r.id)).toEqual([job(1), job(0)]);
    expect(first.paged.map((r) => r.id), "only active, merged and archived jobs page").toEqual([job(6), job(5)]);
    expect(first.counts).toEqual({ waiting: 1, active: 4, failed: 1, merged: 0, archived: 1 });
  });

  test("later pages walk the paged groups once and do not repeat the unpaged ones", async () => {
    const seen: string[] = [];
    let page = await read({});
    seen.push(...page.paged.map((r) => r.id));
    while (page.next !== null) {
      page = await read({}, page.next);
      expect(page.unpaged).toEqual([]);
      seen.push(...page.paged.map((r) => r.id));
    }
    expect(seen).toEqual([job(6), job(5), job(4), job(3), job(2)]);
    const { rows } = await listJobs(pg.db, { filter: NO_JOB_FILTER, after: null, limit: 50 });
    expect(rows.map((r) => r.id), "SQL orders as core's newestClaimFirst, the rule rows added live follow").toEqual([...rows].sort(newestClaimFirst).map((r) => r.id));
  });

  test("Newer steps back one page at a time to the first page", async () => {
    const pages = [await read({})];
    while (pages.at(-1)!.next !== null) pages.push(await read({}, pages.at(-1)!.next));
    expect(pages.length, "the seed spans three pages of two").toBe(3);
    expect(pages[0]!.newer, "the first page has nothing newer").toBeNull();
    for (let i = pages.length - 1; i > 0; i--) {
      const back = await read({}, pages[i]!.newer!.after);
      expect(back.paged.map((r) => r.id), `Newer from page ${i + 1}`).toEqual(pages[i - 1]!.paged.map((r) => r.id));
    }
    expect(pages[1]!.newer, "the page before page 2 is the first page").toEqual({ after: null });
  });

  test("a claim committed between the read and the live feed is in neither the rows nor the counts, and the board card says so once", async () => {
    const draft = (task: string) => ({ source: "dashboard" as const, externalId: randomUUID(), task, repo: web, claimedBy: "test", harness: "claude" as const, model: null });
    const before = await claimJob(pg.db, draft("Committed before the read"), NO_LIMIT).then(started);
    // An in-flight claim: its transaction starts before the read and commits after it.
    let commit!: () => void;
    const held = new Promise<void>((resolve) => (commit = resolve));
    let claimed!: () => void;
    const begun = new Promise<void>((resolve) => (claimed = resolve));
    const inFlight = pg.db.transaction(async (tx) => {
      const c = await claimJob(tx as unknown as Database["db"], draft("Committed after the read"), NO_LIMIT).then(started);
      claimed();
      await held;
      return c;
    });
    await begun;
    const view = await read({});
    commit();
    const late = await inFlight;
    const after = await claimJob(pg.db, draft("Begun after the read"), NO_LIMIT).then(started);

    const listed = [...view.unpaged, ...view.paged].map((r) => r.id);
    expect(listed).toContain(before.job);
    expect(listed).not.toContain(late.job);
    const board = await listBoard(pg.db);
    const unseen = board.filter((row) => row.claimTx !== null && !snapshotSaw(view.snapshot, row.claimTx)).map((row) => row.id);
    expect(unseen.sort(), "the live list adds exactly the claims the read missed").toEqual([late.job, after.job].sort());
    const counted = Object.values(view.counts).reduce((n, c) => n + c, 0);
    const total = Number((await pg.db.execute<{ n: number }>(sql`select count(*)::int as n from jobs`)).rows[0]?.n);
    expect(counted + unseen.length, "every job is counted once: by the read, or as a live addition").toBe(total);
  });

  test("a stage filter reads only its group, and the other filters narrow the counts too", async () => {
    const waiting = await read({ group: "waiting" });
    expect(waiting.unpaged.map((r) => r.id)).toEqual([job(0)]);
    expect(waiting.paged).toEqual([]);
    const active = await read({ group: "active" });
    expect(active.unpaged).toEqual([]);
    expect(active.paged).toHaveLength(2);
    expect(active.next).not.toBeNull();
    expect((await read({ repo: api })).counts).toEqual({ waiting: 0, active: 2, failed: 1, merged: 0, archived: 0 });
  });
});

describeDb("an interrupted job needs the owner on the jobs list", () => {
  let database: TestDatabase;
  let pg: Database;

  beforeAll(async () => {
    database = await freshDatabase({ setup: migrate });
    pg = createDatabase(database.url, 2);
    await seedRepo(pg.db, web);
  });
  afterAll(async () => {
    await pg?.end();
    await database?.drop();
  });

  test("its newest turn ended interrupted puts it under Needs you, unless someone drives it or a stop is asked", async () => {
    const claimOne = (task: string) => claimJob(pg.db, { source: "dashboard", externalId: randomUUID(), task, repo: web, claimedBy: "test", harness: "claude", model: null }, NO_LIMIT).then(started);
    const interrupted = await claimOne("Interrupted");
    const driven = await claimOne("Interrupted, then taken over");
    const running = await claimOne("Running");
    await pg.db.update(jobs).set({ stage: "implementing" }).where(sql`true`);
    await pg.db.update(turns).set({ outcome: "interrupted", state: "cancelled" }).where(sql`${turns.job} in (${interrupted.job}, ${driven.job})`);
    await pg.db.update(jobs).set({ driver: "user:owner", driverSince: new Date(), driverActiveAt: new Date() }).where(eq(jobs.id, driven.job));

    const view = await listJobGroups(pg.db, { filter: NO_JOB_FILTER, after: null, limit: 10 });
    expect(view.unpaged.map((r) => [r.id, r.interrupted])).toEqual([[interrupted.job, true]]);
    expect(view.paged.map((r) => r.id)).toEqual([running.job, driven.job]);
    expect(view.counts).toEqual({ waiting: 1, failed: 0, active: 2, merged: 0, archived: 0 });
    const board = await listBoard(pg.db);
    const attention = (job: JobId) => {
      const row = board.find((r) => r.id === job);
      return row ? attentionOf(row, new Date())?.kind : undefined;
    };
    expect(attention(interrupted.job), "the board card's attention agrees with the SQL rule").toBe("interrupted");
    expect(attention(driven.job)).toBe("taken_over");
  });
});

describeDb("the spend summary over many jobs", () => {
  let database: TestDatabase;
  let pg: Database;
  const MIN = 60_000;
  const from = new Date("2026-06-10T00:00:00Z");
  const to = new Date("2026-06-11T00:00:00Z");
  const at = (offsetMs: number) => new Date(from.getTime() + offsetMs).toISOString();

  beforeAll(async () => {
    database = await freshDatabase({ setup: migrate });
    pg = createDatabase(database.url, 2);
    await seedRepo(pg.db, web);
  });
  afterAll(async () => {
    await pg?.end();
    await database?.drop();
  });

  async function seed(prefix: string, count: number, startMs: number, endMs: number) {
    await pg.db.execute(sql`insert into jobs (id, source, key, title, repo, stage, stage_at, attempt, claimed_at)
      select ${prefix} || g, 'dashboard', ${prefix} || g, 'Job ' || g, ${web}, 'merged', now(), 1, ${at(startMs)}::timestamptz from generate_series(1, ${count}) g`);
    await pg.db.execute(sql`insert into events (stream, stream_version, job, type, version, source, payload, created_at)
      select 'attempt:' || ${prefix} || g || '#1', v, ${prefix} || g, t, 1, 'test', jsonb_build_object('turn_id', 'turn-' || ${prefix} || g), c::timestamptz
      from generate_series(1, ${count}) g, (values (1, 'turn.started', ${at(startMs)}), (2, 'turn.ended', ${at(endMs)})) e(v, t, c)`);
  }

  test("more jobs than Postgres binds in one statement sum without a list of them", async () => {
    await seed("dashboard:many-", 70_000, 60 * MIN, 70 * MIN);
    const summary = await spendSummary(pg.db, { from, to }, to);
    expect(summary.total.billableSeconds, "ten minutes of turn and the idle tail, for every job").toBe(70_000 * 25 * 60);
  }, 60_000);

  test("a span that began before the period and ended after it counts the whole period, and work far outside counts nothing", async () => {
    await pg.db.execute(sql`delete from events`);
    await pg.db.execute(sql`delete from jobs`);
    await seed("dashboard:long-", 1, -2 * 60 * MIN, 25 * 60 * MIN);
    await seed("dashboard:before-", 1, -3 * 60 * MIN, -2 * 60 * MIN);
    await seed("dashboard:after-", 1, 25 * 60 * MIN, 26 * 60 * MIN);
    const summary = await spendSummary(pg.db, { from, to }, new Date(to.getTime() + 30 * 24 * 60 * MIN));
    expect(summary.total.billableSeconds).toBe(24 * 60 * 60);
    expect(summary.byRepo).toHaveLength(1);
  });

  test("an attempt bills on the plan it was reserved on, even when the reservation is far older than the period", async () => {
    await pg.db.execute(sql`delete from events`);
    await pg.db.execute(sql`delete from jobs`);
    await pg.db.execute(sql`insert into events (stream, stream_version, job, type, version, source, payload, created_at)
      values ('attempt:dashboard:sized-1#1', 0, 'dashboard:sized-1', 'sandbox.reserved', 1, 'test', '{"name":"fx-sized","plan":"4c-8g"}'::jsonb, ${at(-30 * 24 * 60 * MIN)}::timestamptz)`);
    await seed("dashboard:sized-", 1, 60 * MIN, 70 * MIN);
    await seed("dashboard:unsized-", 1, 60 * MIN, 70 * MIN);
    const summary = await spendSummary(pg.db, { from, to }, to);
    expect(summary.total.billableSeconds, "25 minutes awake each: four times over on 4 CPU / 8 GB, once on an attempt with no plan").toBe(4 * 25 * 60 + 25 * 60);
    expect(summary.series.points.reduce((seconds, p) => seconds + p.line.billableSeconds, 0)).toBe(5 * 25 * 60);
    const [sized] = await listJobs(pg.db, { filter: NO_JOB_FILTER, after: null, limit: 50 }).then(({ rows }) => rows.filter((row) => row.id === "dashboard:sized-1"));
    expect(sized?.spend.awake.map((w) => w.plan)).toEqual(["4c-8g"]);
  });
});

