import { type JobId, QuestionId, RepoFullName, type TurnId } from "@factory/core";
import { actorOf } from "@factory/core";
import { claimJob, createDatabase, type Database, saveTelegramConnection, schema, sealingKeysFrom, seedRepo, telegramConnectionInfo, telegramMessageRows } from "@factory/db";
import { migrate } from "@factory/db/migrate";
import { describeDb, freshDatabase, NO_LIMIT, started, type TestDatabase } from "@factory/testing";
import { afterAll, beforeAll, beforeEach, expect, test } from "bun:test";
import { eq } from "drizzle-orm";
import { randomUUID } from "node:crypto";
import { type TelegramSyncDeps, telegramPlan, telegramSync } from "./telegram-sync";

const keys = sealingKeysFrom({ FACTORY_ENCRYPTION_KEY: "n".repeat(32) });
const REPO = RepoFullName.parse("acme/web");
const CHAT = "-1001";

/** Plays the Telegram Bot API: every send gets the next message id, and an edit of a known id records its text. */
class FakeTelegram {
  sent: { id: number; text: string; buttons: number }[] = [];
  edits: { id: number; text: string; buttons: number }[] = [];
  refuse: { status: number; description: string } | null = null;
  fetch = async (url: URL, init: RequestInit): Promise<Response> => {
    const method = url.pathname.split("/").pop();
    const body = JSON.parse(String(init.body));
    if (this.refuse) return new Response(JSON.stringify({ ok: false, error_code: this.refuse.status, description: this.refuse.description }), { status: this.refuse.status });
    const buttons = body.reply_markup?.inline_keyboard?.[0]?.length ?? 0;
    if (method === "sendMessage") {
      const id = 100 + this.sent.length;
      this.sent.push({ id, text: body.text, buttons });
      return Response.json({ ok: true, result: { message_id: id } });
    }
    if (method === "editMessageText") this.edits.push({ id: body.message_id, text: body.text, buttons });
    return Response.json({ ok: true, result: true });
  };
}

describeDb("telegramSync", () => {
  let database: TestDatabase;
  let pg: Database;
  let telegram: FakeTelegram;
  let clock: Date;

  beforeAll(async () => {
    database = await freshDatabase({ setup: migrate });
    pg = createDatabase(database.url, 4);
    await seedRepo(pg.db, REPO);
  });
  afterAll(async () => {
    await pg?.end();
    await database?.drop();
  });
  beforeEach(async () => {
    telegram = new FakeTelegram();
    clock = new Date();
    await pg.db.delete(schema.telegramMessages);
    await pg.db.delete(schema.telegramConnection);
    await pg.db.update(schema.jobs).set({ stage: "implementing", question: null });
    await saveTelegramConnection(pg.db, keys, { chatId: CHAT, botToken: "1:token" }, actorOf("owner1"), new Date(clock.getTime() - 3_600_000));
  });

  const deps = (): TelegramSyncDeps => ({ db: pg.db, keys, baseUrl: "https://factory.example", clock: () => clock, runId: randomUUID(), fetch: telegram.fetch, log: () => {} });
  const sync = () => telegramSync(deps(), { at: clock.toISOString() });

  async function ask(text: string): Promise<{ job: JobId; turn: TurnId }> {
    const claimed = started(await claimJob(pg.db, { source: "dashboard", externalId: randomUUID(), task: `Fix ${text}`, repo: REPO, claimedBy: "user:owner1" }, NO_LIMIT));
    await pg.db
      .update(schema.jobs)
      .set({ stage: "waiting", stageAt: clock, question: { id: QuestionId.parse(`q:${claimed.turn}:1`), source: "agent", text, options: ["Yes", "No"], turn: claimed.turn, asked_at: clock.toISOString() } })
      .where(eq(schema.jobs.id, claimed.job));
    return claimed;
  }

  test("the first run checks the token, then posts a question once; a second run changes nothing", async () => {
    await ask("the login bug");
    expect((await telegramPlan(pg.db, clock)).checking).toBe(true);
    expect(await sync()).toMatchObject({ kind: "synced", done: 1, failed: 0 });
    expect((await telegramConnectionInfo(pg.db))?.state).toBe("connected");
    expect(telegram.sent).toHaveLength(1);
    expect(telegram.sent[0]?.text).toContain("the login bug");
    expect(telegram.sent[0]?.buttons).toBe(1);
    expect(await sync()).toMatchObject({ done: 0 });
    expect(telegram.sent).toHaveLength(1);
  });

  test("an answered question is edited to its resolution with no buttons", async () => {
    const { job } = await ask("which db");
    await sync();
    await pg.db.update(schema.jobs).set({ stage: "implementing", question: null }).where(eq(schema.jobs.id, job));
    expect(await sync()).toMatchObject({ done: 1 });
    expect(telegram.edits).toHaveLength(1);
    expect(telegram.edits[0]).toMatchObject({ id: telegram.sent[0]?.id, buttons: 0 });
    expect((await telegramMessageRows(pg.db, [])).filter((row) => row.state !== "resolved")).toHaveLength(0);
  });

  test("items from before the connection was first saved are not posted", async () => {
    await saveTelegramConnection(pg.db, keys, { chatId: CHAT, botToken: "1:token" }, actorOf("owner1"), new Date(clock.getTime() + 60_000));
    await ask("old news");
    await pg.db.update(schema.telegramConnection).set({ notifyFrom: new Date(clock.getTime() + 3_600_000) });
    await sync();
    expect(telegram.sent).toHaveLength(0);
  });

  test("a refused token fails the connection with a reason and stops", async () => {
    await ask("anything");
    telegram.refuse = { status: 401, description: "Unauthorized" };
    expect(await sync()).toMatchObject({ kind: "synced", stopped: "token" });
    expect(await telegramConnectionInfo(pg.db)).toMatchObject({ state: "failed", detail: expect.stringContaining("refused the bot token") });
    expect((await telegramPlan(pg.db, clock)).ops).toEqual([]);
  });

  test("a chat the bot cannot post in fails the connection", async () => {
    await ask("anything");
    await sync();
    await pg.db.update(schema.jobs).set({ stage: "waiting" });
    await ask("another");
    telegram.refuse = { status: 403, description: "Forbidden: bot was kicked from the group chat" };
    expect(await sync()).toMatchObject({ stopped: "chat" });
    expect(await telegramConnectionInfo(pg.db)).toMatchObject({ state: "failed", detail: expect.stringContaining(CHAT) });
  });
});
