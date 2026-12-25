import { type Action, actorOf, can, DEFAULT_SETTINGS, type Role } from "@factory/core";
import { createDatabase, type Database, loadSettings, saveConnection, schema, sealingKeysFrom, SETTINGS_STREAM } from "@factory/db";
import { migrate } from "@factory/db/migrate";
import { describeDb, freshDatabase, type TestDatabase } from "@factory/testing";
import { afterAll, beforeAll, beforeEach, expect, mock, test } from "bun:test";
import { eq } from "drizzle-orm";
import { notFound } from "next/navigation";
import { randomUUID } from "node:crypto";
import * as services from "../../../services";

let role: Role = "owner";
const asked: Action[] = [];
let database: Database | undefined;

mock.module("../../../principal", () => ({
  requireCan: async (action: Action) => {
    asked.push(action);
    if (!can(role, action)) notFound();
    return { id: "owner1", actor: actorOf("owner1"), login: "octocat", role, sessionId: "s1" };
  },
}));
mock.module("next/cache", () => ({ revalidatePath: () => {} }));
mock.module("../../../services", () => ({
  ...services,
  db: () => {
    if (!database) throw new Error("the action reached the database");
    return database;
  },
  tasks: async () => ({ start: async () => ({ runId: "trn-1" }) }),
}));

const { saveSettings } = await import("./actions");

const formOf = (fields: Record<string, string>) => {
  const form = new FormData();
  for (const [name, value] of Object.entries({ requestId: randomUUID(), revision: "0", defaultHarness: "claude", defaultModel: "", maxRunning: "3", computeUsdPerHour: "0.158", sandboxPlan: "2c-4g", ...fields })) form.set(name, value);
  return form;
};

describeDb("the Settings page's action", () => {
  let pg: TestDatabase;
  const facts = () => database!.db.select({ payload: schema.events.payload }).from(schema.events).where(eq(schema.events.stream, SETTINGS_STREAM));

  beforeAll(async () => {
    pg = await freshDatabase({ setup: migrate });
    database = createDatabase(pg.url, 2);
  });
  beforeEach(async () => {
    role = "owner";
    asked.length = 0;
    await database!.db.delete(schema.settings);
    await database!.db.delete(schema.events).where(eq(schema.events.stream, SETTINGS_STREAM));
    await database!.db.delete(schema.connections);
  });

  const connectCodex = () => saveConnection(database!.db, sealingKeysFrom({ FACTORY_ENCRYPTION_KEY: Buffer.alloc(32, 7).toString("base64") }), "codex", { method: "api_key", apiKey: "sk-test-p3-000000000000" }, actorOf("owner1"));
  afterAll(async () => {
    await database?.end();
    await pg?.drop();
  });

  test("the owner's save asks for change_settings, writes the row, and records one change", async () => {
    await connectCodex();
    expect(await saveSettings({ kind: "idle" }, formOf({ defaultHarness: "codex", defaultModel: "gpt-6.2-sol", maxRunning: "5", computeUsdPerHour: "0.25", sandboxPlan: "4c-8g" }))).toEqual({ kind: "saved" });
    expect(asked).toEqual(["change_settings"]);
    expect(await loadSettings(database!.db)).toEqual({ defaultHarness: "codex", defaultModel: "gpt-6.2-sol", maxRunning: 5, computeUsdPerHour: 0.25, sandboxPlan: "4c-8g" });
    expect(await facts()).toHaveLength(1);
  });

  test("a rate typed with a decimal comma saves as the same price", async () => {
    expect(await saveSettings({ kind: "idle" }, formOf({ computeUsdPerHour: "0,25" }))).toEqual({ kind: "saved" });
    expect((await loadSettings(database!.db)).computeUsdPerHour).toBe(0.25);
  });

  test("a resubmit of the same request writes nothing more, and a save that changes nothing says so", async () => {
    const form = formOf({ maxRunning: "4" });
    expect(await saveSettings({ kind: "idle" }, form)).toEqual({ kind: "saved" });
    expect(await saveSettings({ kind: "idle" }, form)).toEqual({ kind: "saved" });
    expect(await saveSettings({ kind: "idle" }, formOf({ maxRunning: "4" }))).toEqual({ kind: "unchanged" });
    expect(await facts()).toHaveLength(1);
  });

  test.each([
    [{ defaultHarness: "claude", defaultModel: "gpt-6.2-sol" }, "That harness does not offer this model. Pick one from the list.", "defaultModel"],
    [{ maxRunning: "0" }, "At least one job must be able to run.", "maxRunning"],
    [{ maxRunning: "-2" }, "At least one job must be able to run.", "maxRunning"],
    [{ maxRunning: "lots" }, "Enter a whole number of jobs.", "maxRunning"],
    [{ defaultHarness: "gemini" }, "Pick a harness.", "defaultHarness"],
    [{ computeUsdPerHour: "" }, "Enter a price in dollars an hour.", "computeUsdPerHour"],
    [{ computeUsdPerHour: "-0.1" }, "The compute rate cannot be negative.", "computeUsdPerHour"],
    [{ computeUsdPerHour: "1,000.5" }, "Enter a price in dollars an hour.", "computeUsdPerHour"],
    [{ sandboxPlan: "3c-6g" }, "Pick a sandbox size.", "sandboxPlan"],
    [{ defaultHarness: "codex" }, "Codex is not connected, so jobs from issues would fail on it. Connect it under Harnesses, or pick another harness.", "defaultHarness"],
  ] as const)("refuses %p with a reason on its field and writes nothing", async (fields, message, field) => {
    expect(await saveSettings({ kind: "idle" }, formOf(fields))).toEqual({ kind: "error", message, field });
    expect(await loadSettings(database!.db)).toEqual(DEFAULT_SETTINGS);
    expect(await facts()).toEqual([]);
  });

  test("a save from a page loaded before another tab's save is refused as stale, so it cannot undo that save", async () => {
    expect(await saveSettings({ kind: "idle" }, formOf({ maxRunning: "7" }))).toEqual({ kind: "saved" });
    expect(await saveSettings({ kind: "idle" }, formOf({ computeUsdPerHour: "0.2" }))).toEqual({ kind: "stale" });
    expect(await loadSettings(database!.db)).toEqual({ ...DEFAULT_SETTINGS, maxRunning: 7 });
    expect(await facts()).toHaveLength(1);
    expect(await saveSettings({ kind: "idle" }, formOf({ revision: "1", maxRunning: "7", computeUsdPerHour: "0.2" }))).toEqual({ kind: "saved" });
  });

  test("a form without the revision it loaded is refused", async () => {
    const form = formOf({ maxRunning: "7" });
    form.delete("revision");
    expect(await saveSettings({ kind: "idle" }, form)).toEqual({ kind: "error", message: "The settings form is incomplete. Reload the page." });
  });

  test("a member is refused with a 404 before anything is read or written", async () => {
    role = "member";
    const refused = saveSettings({ kind: "idle" }, formOf({ maxRunning: "9" }));
    await expect(refused).rejects.toMatchObject({ digest: expect.stringContaining("404") });
    expect(asked).toEqual(["change_settings"]);
    expect(await loadSettings(database!.db)).toEqual(DEFAULT_SETTINGS);
    expect(await facts()).toEqual([]);
  });
});
