import { RepoFullName } from "@factory/core";
import { describeDb, freshDatabase, NO_LIMIT, type TestDatabase } from "@factory/testing";
import { afterAll, beforeAll, expect, test } from "bun:test";
import { createHash, randomUUID } from "node:crypto";
import { eq, sql } from "drizzle-orm";
import { jobAttachment, jobAttachmentList } from "./attachments";
import { type Claimed, claimJob, JobDraft } from "./jobs";
import { seedRepo } from "./repos";
import { jobsAhead, jobsWaitingForSlot, otherLiveJobs, requestTurn } from "./requests";
import { migrate } from "./migrate";
import { createDatabase, type Database } from "./pool";
import { readStream } from "./read";
import { jobAttachments, jobs, turns } from "./schema";
import { attemptStream, jobStream } from "./streams";

test("a task with no text is refused, so a job's title is never blank", () => {
  const draft = { source: "dashboard", externalId: "x", repo: "ski043/marshal-factory-demo", claimedBy: "test" } as const;
  expect(JobDraft.safeParse({ ...draft, task: " \n\t " }).error?.issues[0]?.message).toBe("a task needs text");
  expect(JobDraft.safeParse({ ...draft, task: "\n Fix it" }).success).toBe(true);
});

describeDb("claimJob on Postgres", () => {
  let database: TestDatabase;
  let pg: Database;
  beforeAll(async () => {
    database = await freshDatabase({ setup: migrate });
    pg = createDatabase(database.url, 4);
    await seedRepo(pg.db, RepoFullName.parse("acme/web"));
    await seedRepo(pg.db, RepoFullName.parse("ski043/marshal-factory-demo"));
    const foreign = await claimJob(pg.db, { source: "dashboard", externalId: randomUUID(), task: "Left waiting by another test", repo: RepoFullName.parse("acme/web"), claimedBy: "owner" }, 0);
    expect(foreign.turn, "every test here shares the queue with an older job it did not create").toBeNull();
  });
  afterAll(async () => {
    await pg?.end();
    await database?.drop();
  });

  const draft = (task: string) => ({ source: "dashboard", externalId: randomUUID(), task, repo: RepoFullName.parse("acme/web"), claimedBy: "owner" }) as const;
  const liveJobs = async () => (await pg.db.execute<{ n: number }>(sql`select count(distinct job)::int as n from turns where state in ('pending', 'running')`)).rows[0]?.n ?? 0;

  test("a claim stores its files with the job, and a repeat of the claim keeps the first files", async () => {
    const mock = { name: "mock.png", mediaType: "image/png", data: new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]) } as const;
    const spec = { name: "spec.md", mediaType: "text/plain", data: new TextEncoder().encode("# Spec\n") } as const;
    const filed = { ...draft("Restyle the header"), attachments: [mock, spec] };
    const claimed = await claimJob(pg.db, filed, NO_LIMIT);
    const listed = await jobAttachmentList(pg.db, claimed.job);
    expect(listed).toEqual([
      { name: "mock.png", media_type: "image/png", bytes: 11, sha256: createHash("sha256").update(mock.data).digest("hex") },
      { name: "spec.md", media_type: "text/plain", bytes: 7, sha256: createHash("sha256").update(spec.data).digest("hex") },
    ]);
    const [claim] = await readStream(pg.db, jobStream(claimed.job));
    expect((claim?.payload as { attachments: unknown }).attachments, "the claim names what the table holds").toEqual(listed);
    expect((await jobAttachment(pg.db, claimed.job, listed[0]!.sha256))?.data).toEqual(mock.data);
    expect((await jobAttachment(pg.db, claimed.job, listed[1]!.sha256))?.meta.name).toBe("spec.md");

    const other = { name: "other.txt", mediaType: "text/plain", data: new TextEncoder().encode("other") } as const;
    expect(await claimJob(pg.db, { ...filed, attachments: [other] }, NO_LIMIT)).toEqual(claimed);
    expect(await jobAttachmentList(pg.db, claimed.job)).toEqual(listed);
    const otherSha = createHash("sha256").update(other.data).digest("hex");
    expect(await jobAttachment(pg.db, claimed.job, otherSha), "a file the claim does not name is never stored or served").toBeNull();
    expect(await pg.db.select({ sha256: jobAttachments.sha256 }).from(jobAttachments).where(eq(jobAttachments.job, claimed.job))).toHaveLength(2);

    const plain = await claimJob(pg.db, draft("No files"), NO_LIMIT);
    expect(await jobAttachmentList(pg.db, plain.job)).toEqual([]);
    expect(await jobAttachment(pg.db, plain.job, listed[0]!.sha256), "a file belongs to its own job only").toBeNull();
    expect(JobDraft.safeParse({ ...filed, attachments: [{ ...mock, name: "../mock.png" }] }).success).toBe(false);
    expect(JobDraft.safeParse({ ...filed, attachments: [{ ...mock, data: new Uint8Array() }] }).success).toBe(false);
  });

  test("claimJob at capacity leaves the job queued with no turn", async () => {
    await claimJob(pg.db, draft("Take the slot"), NO_LIMIT);
    const full = draft("Wait for a slot");
    const queued = await claimJob(pg.db, full, await liveJobs());
    expect(queued.turn).toBeNull();
    expect(await pg.db.select({ stage: jobs.stage, attempt: jobs.attempt }).from(jobs).where(eq(jobs.id, queued.job))).toEqual([{ stage: "queued", attempt: 1 }]);
    expect(await pg.db.select().from(turns).where(eq(turns.job, queued.job))).toEqual([]);
    expect((await readStream(pg.db, attemptStream(queued.job, queued.attempt))).map((e) => e.type)).toEqual(["attempt.started"]);

    const again = await claimJob(pg.db, full, (await jobsAhead(pg.db, queued.job)) + 1);
    expect(again.turn, "a repeated claim with a free slot requests turn 1").not.toBeNull();
    expect(await claimJob(pg.db, full, 1), "a third claim returns the turn the second requested").toEqual(again);
  });

  test("a claim with a free slot writes turn 1 in the Phase 1 shape", async () => {
    const claimed = await claimJob(pg.db, draft("Say hi"), NO_LIMIT);
    const [requested] = (await readStream(pg.db, attemptStream(claimed.job, claimed.attempt))).filter((e) => e.type === "turn.requested");
    expect(requested?.payload).toEqual({ turn_id: claimed.turn, n: 1, kind: "start", prompt: "Say hi", model: null });
  });

  test("a pending turn holds a slot unless its job is terminal and no run was dispatched for it", async () => {
    const before = await otherLiveJobs(pg.db, null);
    const c = await claimJob(pg.db, draft("Hold a slot"), NO_LIMIT);
    expect(await otherLiveJobs(pg.db, null)).toBe(before + 1);
    await pg.db.update(jobs).set({ stage: "failed" }).where(eq(jobs.id, c.job));
    expect(await otherLiveJobs(pg.db, null), "nothing will start an undispatched turn on a failed job").toBe(before);
    await pg.db.update(turns).set({ runId: "trn-follow", generation: 1 }).where(eq(turns.job, c.job));
    expect(await otherLiveJobs(pg.db, null), "a dispatched run will start it").toBe(before + 1);
  });

  const requestStart = (c: Claimed, max: number) =>
    pg.db.transaction((tx) => requestTurn(tx, { job: { id: c.job }, attempt: { n: c.attempt, version: 1 } }, { kind: "start", cause: { kind: "start" }, prompt: "Wait for a slot", model: null, resume: "previous" }, max));
  const olderWaitingThenNewerClaim = async () => {
    const live = await otherLiveJobs(pg.db, null);
    const waitingBefore = await jobsWaitingForSlot(pg.db, Number.MAX_SAFE_INTEGER);
    const older = await claimJob(pg.db, draft("Wait for a slot"), live);
    expect(older.turn, "every slot was taken").toBeNull();
    const max = (await jobsAhead(pg.db, older.job)) + 1;
    const newer = await claimJob(pg.db, draft("Wait for a slot"), max);
    return { live, waitingBefore, older, newer, max };
  };

  test("a new claim with a free slot stays queued while an older job waits for a slot", async () => {
    const { live, older, newer, max } = await olderWaitingThenNewerClaim();
    expect(newer.turn, "the free slot belongs to the older job").toBeNull();
    expect(await otherLiveJobs(pg.db, null)).toBe(live);
    expect(await requestStart(newer, max), "the reactor's request queues behind the older job too").toEqual({ kind: "no_slot" });
    expect(await requestStart(older, max)).toMatchObject({ kind: "requested", n: 1 });
    expect(await requestStart(newer, max + 1)).toMatchObject({ kind: "requested", n: 1 });
  });

  test("the oldest waiting job gets the freed slot, then the next freed slot goes to the newer job", async () => {
    const { waitingBefore, older, newer, max } = await olderWaitingThenNewerClaim();
    expect(await jobsWaitingForSlot(pg.db, max), "the turn-end kick wakes the older job after every job already waiting").toEqual([...waitingBefore, older.job]);
    expect(await requestStart(older, max)).toMatchObject({ kind: "requested", n: 1 });
    expect(await jobsWaitingForSlot(pg.db, max + 1)).toEqual([...waitingBefore, newer.job]);
    expect(await requestStart(newer, max + 1)).toMatchObject({ kind: "requested", n: 1 });
  });
});
