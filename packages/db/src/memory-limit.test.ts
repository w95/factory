import { RepoFullName } from "@factory/core";
import { memoryLimitRaised, type ParsedLine } from "@factory/events";
import { describeDb, freshDatabase, NO_LIMIT, started, type TestDatabase } from "@factory/testing";
import { afterAll, beforeAll, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { loadBoardRow } from "./board";
import { claimJob } from "./jobs";
import { memoryLimitNoteOf, recordMemoryLimitRaised, reservedPlanOf, turnCommandInputs } from "./memory-limit";
import { migrate } from "./migrate";
import { createDatabase, type Database } from "./pool";
import { checkRebuild } from "./projections";
import { seedRepo } from "./repos";
import { jobs } from "./schema";
import { append } from "./store";
import { attemptStream } from "./streams";
import { appendTurnLines } from "./turn-log";
import { loadTurnProgress, recordTurnFact } from "./turns";

describeDb("the memory limit note", () => {
  let database: TestDatabase;
  let pg: Database;

  beforeAll(async () => {
    database = await freshDatabase({ setup: migrate });
    pg = createDatabase(database.url, 2);
    await seedRepo(pg.db, RepoFullName.parse("acme/web"));
  });
  afterAll(async () => {
    await pg?.end();
    await database?.drop();
  });

  const claim = (task: string) => claimJob(pg.db, { source: "dashboard", externalId: randomUUID(), task, repo: RepoFullName.parse("acme/web"), claimedBy: "test" }, NO_LIMIT).then(started);
  const raised = [{ runtime: "node", askedMb: 8192, limitMb: 3328 }] as const;

  test("the reserved plan is the attempt's, and a reservation older than plans reads as Render's default", async () => {
    const sized = await claim("A sized sandbox");
    await recordTurnFact(pg.db, await loadTurnProgress(pg.db, sized.turn), { kind: "sandbox_reserved", name: "fx-sized", recipeHash: null, plan: "2c-4g" });
    expect(await reservedPlanOf(pg.db, await loadTurnProgress(pg.db, sized.turn))).toBe("2c-4g");
    const legacy = await claim("A sandbox before plans");
    await recordTurnFact(pg.db, await loadTurnProgress(pg.db, legacy.turn), { kind: "sandbox_reserved", name: "fx-legacy", recipeHash: null });
    expect(await reservedPlanOf(pg.db, await loadTurnProgress(pg.db, legacy.turn))).toBe("1c-2g");
  });

  test("the turn's command inputs are its execute tool calls only, oldest first", async () => {
    const a = await claim("Run some commands");
    const tool = (seq: number, kind: string, input: string): ParsedLine => ({ kind: "event", seq, event: { type: "tool.started", payload: { call_id: `c${seq}`, title: "Run", kind, input } } });
    const lines = [tool(1, "execute", '{"command":"node --max-old-space-size=8192 build.js"}'), tool(2, "edit", '{"file_path":"--max-old-space-size=9999"}'), tool(3, "execute", '{"command":"bun test"}')];
    await pg.db.transaction((tx) => appendTurnLines(tx, { job: a.job, turn: a.turn }, lines));
    expect(await turnCommandInputs(pg.db, a.turn)).toEqual(['{"command":"node --max-old-space-size=8192 build.js"}', '{"command":"bun test"}']);
  });

  test("the writer records once per turn, lands where the turn's next fact expects, and the board and a rebuild read the note", async () => {
    const a = await claim("Raise a limit");
    const before = await loadTurnProgress(pg.db, a.turn);
    expect(await recordMemoryLimitRaised(pg.db, before, "2c-4g", raised)).toBe("recorded");
    expect(await recordMemoryLimitRaised(pg.db, before, "2c-4g", raised), "a retried step").toBe("already");
    expect(await recordMemoryLimitRaised(pg.db, await loadTurnProgress(pg.db, a.turn), "2c-4g", raised), "a retry that read after the write").toBe("already");
    const after = await loadTurnProgress(pg.db, a.turn);
    expect(after.attemptVersion).toBe(before.attemptVersion + 1);
    expect(await recordTurnFact(pg.db, { ...before, attemptVersion: before.attemptVersion + 1 }, { kind: "sandbox_reserved", name: "fx-raise", recipeHash: null, plan: "2c-4g" })).toBe("recorded");

    const note = (await loadBoardRow(pg.db, a.job))?.memoryLimitNote;
    expect(note).toEqual({ turn: a.turn, plan: "2c-4g", raised: [...raised], at: expect.any(Date) });
    expect((await checkRebuild(pg.db)).tables.find((t) => t.table === "jobs")!.differing[a.job], "db:rebuild --check").toBeUndefined();
  });

  test("a writer that read a stale attempt version reports a conflict and writes nothing", async () => {
    const a = await claim("Lose a race");
    const stale = await loadTurnProgress(pg.db, a.turn);
    await recordTurnFact(pg.db, stale, { kind: "sandbox_reserved", name: "fx-race", recipeHash: null, plan: "2c-4g" });
    expect(await recordMemoryLimitRaised(pg.db, stale, "2c-4g", raised)).toBe("conflict");
    expect((await pg.db.select({ note: jobs.memoryLimitNote }).from(jobs).where(eq(jobs.id, a.job)))[0]?.note).toBeNull();
  });

  test("only recordMemoryLimitRaised writes the fact", async () => {
    const a = await claim("Write it by hand");
    const payload = { turn_id: a.turn, plan: "2c-4g", raised: [{ runtime: "node", asked_mb: 8192, limit_mb: 3328 }] };
    expect(pg.db.transaction((tx) => append(tx, attemptStream(a.job, a.attempt), [{ type: memoryLimitRaised, source: "test", payload }]))).rejects.toThrow("recordMemoryLimitRaised");
  });

  test("a stored note this build cannot read is no note", () => {
    expect(memoryLimitNoteOf(null)).toBeNull();
    expect(memoryLimitNoteOf({ turn: "x", plan: "2c-4g", raised: [], at: "now" })).toBeNull();
    expect(memoryLimitNoteOf({ turn: "turn_" + "a".repeat(24), plan: "2c-4g", raised: [{ runtime: "dotnet", askedMb: 1, limitMb: 1 }], at: new Date().toISOString() })).toBeNull();
  });
});
