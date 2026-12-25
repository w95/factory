import type { AttemptNumber, JobId, RestoreHandoff, SandboxMigrate } from "@factory/core";
import { attemptStarted, workspacePrepared } from "@factory/events";
import { and, asc, eq, inArray } from "drizzle-orm";
import type { Queryable } from "./pool";
import { events } from "./schema";
import { attemptStream } from "./streams";

export interface AttemptMigrate {
  migrate: SandboxMigrate;
  /** When the attempt before it stopped. */
  stoppedAt: Date;
}

interface AttemptRestore {
  migrate: AttemptMigrate | null;
  restore: RestoreHandoff["restore"] | null;
}

async function attemptRestore(db: Queryable, job: JobId, attempt: AttemptNumber): Promise<AttemptRestore> {
  const rows = await db
    .select({ type: events.type, payload: events.payload })
    .from(events)
    .where(and(eq(events.stream, attemptStream(job, attempt)), inArray(events.type, [attemptStarted.type, workspacePrepared.type])))
    .orderBy(asc(events.streamVersion));
  let found: AttemptRestore = { migrate: null, restore: null };
  for (const row of rows) {
    if (row.type === attemptStarted.type) {
      const retry = attemptStarted.payload.parse(row.payload).retry;
      if (retry?.migrate) found = { ...found, migrate: { migrate: retry.migrate, stoppedAt: new Date(retry.failure.at) } };
    } else {
      found = { ...found, restore: workspacePrepared.payload.parse(row.payload).restore ?? null };
    }
  }
  return found;
}

/** The checkpoint "Upgrade and migrate the files" asked this attempt to restore, or null for any other attempt. */
export async function loadAttemptMigrate(db: Queryable, at: { job: JobId; attempt: AttemptNumber }): Promise<AttemptMigrate | null> {
  return (await attemptRestore(db, at.job, at.attempt)).migrate;
}

/** What the attempt's first turn is told of a migrate: null until prepare_workspace recorded what it restored. */
export async function loadRestoreHandoff(db: Queryable, at: { job: JobId; attempt: AttemptNumber }): Promise<RestoreHandoff | null> {
  const { migrate, restore } = await attemptRestore(db, at.job, at.attempt);
  return migrate && restore ? { ...migrate, restore } : null;
}
