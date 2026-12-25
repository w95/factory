import { AttemptNumber, checkpointBranch, JOB_LIMITS, RepoFullName, type RetryRecord, type SandboxMigrate, settleMoveId, type WorkspaceRestore } from "@factory/core";
import { workspacePrepared } from "@factory/events";
import { describeDb, freshDatabase, NO_LIMIT, started, type TestDatabase } from "@factory/testing";
import { afterAll, beforeAll, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { openAttempt } from "./attempts";
import { claimJob } from "./jobs";
import { migrate as migrateDb } from "./migrate";
import { createDatabase, type Database } from "./pool";
import { seedRepo } from "./repos";
import { insertEvents } from "./store";
import { moveStageNow } from "./testing";
import { attemptStream } from "./streams";
import { loadAttemptMigrate, loadRestoreHandoff } from "./workspace-restore";

const web = RepoFullName.parse("acme/web");

describeDb("the restore a migrate asked an attempt for", () => {
  let database: TestDatabase;
  let pg: Database;

  beforeAll(async () => {
    database = await freshDatabase({ setup: migrateDb });
    pg = createDatabase(database.url, 4);
    await seedRepo(pg.db, web);
  });
  afterAll(async () => {
    await pg?.end();
    await database?.drop();
  });

  const saved: SandboxMigrate = { at: "2026-12-26T10:00:00.000Z", base_sha: "a".repeat(40), main: { branch: checkpointBranch("FAC-1"), sha: "b".repeat(40) }, worktrees: [] };
  const restore: WorkspaceRestore = { main: "restored", worktrees: [] };

  async function retried(migrate: SandboxMigrate | null) {
    const c = started(await claimJob(pg.db, { source: "dashboard", externalId: randomUUID(), task: "Restyle the header", repo: web, claimedBy: "owner" }, NO_LIMIT));
    await pg.db.transaction((tx) => moveStageNow(tx, c.job, { stage: "failed", eventId: settleMoveId("stop", c.job, 1) }));
    const failedAt = "2026-12-26T10:15:00.000Z";
    const record: RetryRecord = {
      of: c.attempt,
      by: "jan",
      request_id: randomUUID(),
      note: null,
      failure: { cause: "sandbox", outcome: "failed_sandbox", at: failedAt },
      pr: null,
      spendUsd: 0,
      keepSandboxUntil: new Date(Date.parse(failedAt) + JOB_LIMITS.keptSandboxMs).toISOString(),
      upgrade: { from: "1c-2g", to: "2c-4g" },
      ...(migrate && { migrate }),
    };
    const attempt = AttemptNumber.parse(2);
    await pg.db.transaction((tx) => openAttempt(tx, c.job, attempt, record, "test"));
    return { job: c.job, attempt };
  }

  const prepare = (at: { job: Parameters<typeof attemptStream>[0]; attempt: AttemptNumber }, payload: object) =>
    pg.db.transaction((tx) => insertEvents(tx, attemptStream(at.job, at.attempt), [{ type: workspacePrepared, source: "workflows", payload: { path: "/workspace/FAC-1", base_sha: "a".repeat(40), mode: "clone", ...payload } }]));

  test("prepare_workspace reads the checkpoint from the attempt's retry record, and the start turn reads it with what was restored", async () => {
    const at = await retried(saved);
    expect(await loadAttemptMigrate(pg.db, at)).toEqual({ migrate: saved, stoppedAt: new Date("2026-12-26T10:15:00.000Z") });
    expect(await loadRestoreHandoff(pg.db, at), "nothing to tell before the workspace was prepared").toBeNull();
    await prepare(at, { restore });
    expect(await loadRestoreHandoff(pg.db, at)).toEqual({ migrate: saved, stoppedAt: new Date("2026-12-26T10:15:00.000Z"), restore });
  });

  test("an attempt opened without a migrate has nothing to restore or tell", async () => {
    const at = await retried(null);
    await prepare(at, {});
    expect(await loadAttemptMigrate(pg.db, at)).toBeNull();
    expect(await loadRestoreHandoff(pg.db, at)).toBeNull();
  });
});
