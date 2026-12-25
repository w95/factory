import { type ActorId, DEFAULT_SETTINGS, settingsChanges, WorkspaceSettings } from "@factory/core";
import { settingsChanged } from "@factory/events";
import { eq, sql } from "drizzle-orm";
import type { Db, Queryable, Tx } from "./pool";
import { streamHead } from "./read";
import { events, settings } from "./schema";
import { insertEvents, withRetries } from "./store";
import { SETTINGS_STREAM } from "./streams";

const COLUMNS = { defaultHarness: settings.defaultHarness, defaultModel: settings.defaultModel, maxRunning: settings.maxRunning, computeUsdPerHour: settings.computeUsdPerHour, sandboxPlan: settings.sandboxPlan };

export async function loadSettings(db: Queryable): Promise<WorkspaceSettings> {
  const [row] = await db.select(COLUMNS).from(settings);
  return row ? WorkspaceSettings.parse(row) : DEFAULT_SETTINGS;
}

/**
 * The settings and the stream version they stand at, read by one statement so both come from the same snapshot. A form
 * sends the revision back with its save, so a save from a stale page is refused instead of undoing a newer one.
 */
export async function loadSettingsRevision(db: Queryable): Promise<{ settings: WorkspaceSettings; revision: number }> {
  const head = sql<number>`(select coalesce(max(${events.streamVersion}), 0)::int from ${events} where ${events.stream} = ${SETTINGS_STREAM})`;
  const [row] = await db.select({ ...COLUMNS, revision: head }).from(settings);
  if (!row) {
    const [empty] = await db.select({ revision: head }).from(sql`(select 1) as one`);
    return { settings: DEFAULT_SETTINGS, revision: empty?.revision ?? 0 };
  }
  const { revision, ...values } = row;
  return { settings: WorkspaceSettings.parse(values), revision };
}

/** Writes the row only when there is none, so a later deploy never undoes the owner's changes. */
export async function seedSettings(db: Queryable, initial: WorkspaceSettings): Promise<boolean> {
  const inserted = await db.insert(settings).values(initial).onConflictDoNothing().returning({ id: settings.id });
  return inserted.length > 0;
}

/** `basedOn` is the revision the form loaded. Without it the save applies over whatever is current. */
export type SettingsChange = { next: WorkspaceSettings; by: ActorId; requestId: string; basedOn?: number };
export type SettingsResult = "changed" | "unchanged" | "repeated" | "stale";

const lockRow = async (tx: Tx): Promise<WorkspaceSettings> => {
  await tx.insert(settings).values(DEFAULT_SETTINGS).onConflictDoNothing();
  const [row] = await tx.select(COLUMNS).from(settings).for("update");
  return WorkspaceSettings.parse(row);
};

export async function changeSettings(db: Db, input: SettingsChange): Promise<SettingsResult> {
  const next = WorkspaceSettings.parse(input.next);
  const key = `settings.changed:${input.requestId}`;
  return withRetries(() =>
    db.transaction(async (tx): Promise<SettingsResult> => {
      const current = await lockRow(tx);
      if ((await tx.select({ key: events.idempotencyKey }).from(events).where(eq(events.idempotencyKey, key))).length > 0) return "repeated";
      const changes = settingsChanges(current, next);
      if (Object.keys(changes).length === 0) return "unchanged";
      const head = await streamHead(tx, SETTINGS_STREAM);
      if (input.basedOn !== undefined && input.basedOn !== head) return "stale";
      const payload = { by: input.by, request_id: input.requestId, changes };
      await insertEvents(tx, SETTINGS_STREAM, [{ type: settingsChanged, source: "web", payload, idempotencyKey: key }], { expectedVersion: head });
      await tx.update(settings).set({ ...next, updatedBy: input.by, updatedAt: new Date() });
      return "changed";
    }),
  );
}
