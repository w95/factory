import type { SandboxCheckpoint, SandboxMigrate, SandboxPlan, SandboxQuestion, SandboxUpgrade } from "@factory/core";
import { checkpointPushed, turnEnded } from "@factory/events";
import { and, desc, eq, lt, sql } from "drizzle-orm";
import type { z } from "zod";
import type { Queryable } from "./pool";
import { events } from "./schema";

type PushedPayload = z.infer<typeof checkpointPushed.payload>;

/** A checkpoint.pushed as "Upgrade and migrate the files" restores it. */
export interface PushedAt {
  payload: PushedPayload;
  at: Date;
}

/**
 * The checkpoint a sandbox question offers to migrate: the attempt's newest checkpoint.pushed, when it can be restored.
 * A row written before slice 5 has no base_sha, or a worktree with no name or path, and is not restorable; an older
 * checkpoint is never offered in its place, because it would drop the newer work without saying so.
 */
export function migrateOf(pushed: PushedAt | null): SandboxMigrate | null {
  if (!pushed) return null;
  const { payload, at } = pushed;
  if (payload.base_sha === undefined) return null;
  const worktrees: SandboxMigrate["worktrees"] = [];
  for (const w of payload.worktrees) {
    if (w.name === undefined || w.path === undefined) return null;
    worktrees.push({ branch: w.branch, sha: w.sha, name: w.name, path: w.path });
  }
  return { at: at.toISOString(), base_sha: payload.base_sha, main: payload.sha === null ? null : { branch: payload.branch, sha: payload.sha }, worktrees };
}

export function checkpointOfPushed(pushed: PushedAt | null): SandboxCheckpoint | null {
  const migrate = migrateOf(pushed);
  return migrate && pushed && { at: migrate.at, files: pushed.payload.files, worktrees: migrate.worktrees.length };
}

/** The stream's newest checkpoint.pushed before `version`. Reads only earlier events, so db:rebuild folds it the same way. */
export async function pushedBefore(tx: Queryable, stream: string, version: number): Promise<PushedAt | null> {
  const [row] = await tx
    .select({ payload: events.payload, at: events.createdAt })
    .from(events)
    .where(and(eq(events.stream, stream), eq(events.type, checkpointPushed.type), lt(events.streamVersion, version)))
    .orderBy(desc(events.streamVersion))
    .limit(1);
  return row ? { payload: checkpointPushed.payload.parse(row.payload), at: row.at } : null;
}

/**
 * What the sandbox question of `turn` offered to migrate: the newest checkpoint.pushed before that turn's turn.ended,
 * the one the question was built from, however many were pushed after it.
 */
export async function migrateOfQuestion(tx: Queryable, stream: string, turn: string): Promise<SandboxMigrate | null> {
  const [ended] = await tx
    .select({ version: events.streamVersion })
    .from(events)
    .where(and(eq(events.stream, stream), eq(events.type, turnEnded.type), sql`${events.payload}->>'turn_id' = ${turn}`))
    .orderBy(desc(events.streamVersion))
    .limit(1);
  return ended ? migrateOf(await pushedBefore(tx, stream, ended.version)) : null;
}

/** The upgrade a person picked on the sandbox question, with the question's cause and the agent's reason for the handoff note. */
export const upgradeOfAnswer = (asked: SandboxQuestion, to: SandboxPlan): SandboxUpgrade => ({ from: asked.plan, to, cause: asked.cause, ...(asked.reason && { reason: asked.reason }) });
