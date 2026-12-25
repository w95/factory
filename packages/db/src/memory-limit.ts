import { MEMORY_RUNTIMES, type MemoryLimitNote, type RaisedLimit, RENDER_DEFAULT_SANDBOX_PLAN, SandboxPlan, TurnId, type TurnProgress } from "@factory/core";
import { memoryLimitRaised, sandboxReserved, toolStarted } from "@factory/events";
import { and, asc, desc, eq } from "drizzle-orm";
import { z } from "zod";
import type { Db, Queryable } from "./pool";
import { events } from "./schema";
import { insertEvents, VersionConflict } from "./store";
import { attemptStream, turnStream } from "./streams";

/** jobs.memory_limit_note as stored: `MemoryLimitNote` with its time as ISO text. */
export interface MemoryLimitNoteRow {
  turn: TurnId;
  plan: SandboxPlan;
  raised: RaisedLimit[];
  at: string;
}

const StoredNote = z.object({
  turn: TurnId,
  plan: SandboxPlan,
  raised: z.array(z.object({ runtime: z.enum(MEMORY_RUNTIMES), askedMb: z.number(), limitMb: z.number() })).min(1),
  at: z.iso.datetime({ offset: true }),
});

export function memoryLimitNoteRow(payload: unknown, at: Date): MemoryLimitNoteRow {
  const { turn_id, plan, raised } = memoryLimitRaised.payload.parse(payload);
  return { turn: turn_id, plan, raised: raised.map(({ runtime, asked_mb, limit_mb }) => ({ runtime, askedMb: asked_mb, limitMb: limit_mb })), at: at.toISOString() };
}

/** A stored note this build cannot read, such as a runtime a newer build knows, reads as none: the card loses the note instead of failing. */
export function memoryLimitNoteOf(row: unknown): MemoryLimitNote | null {
  const note = StoredNote.safeParse(row).data;
  return note ? { ...note, at: new Date(note.at) } : null;
}

const COMMAND_TOOL_KIND = "execute";

/** The input preview of every command the turn's agent ran, oldest first. */
export async function turnCommandInputs(db: Queryable, turn: TurnId): Promise<string[]> {
  const rows = await db
    .select({ payload: events.payload })
    .from(events)
    .where(and(eq(events.stream, turnStream(turn)), eq(events.type, toolStarted.type)))
    .orderBy(asc(events.streamVersion));
  return rows.flatMap(({ payload }) => {
    const tool = toolStarted.payload.safeParse(payload).data;
    return tool?.kind === COMMAND_TOOL_KIND ? [tool.input] : [];
  });
}

/** The plan the attempt's sandbox was reserved on. A reservation older than plans created its sandbox at Render's default. */
export async function reservedPlanOf(db: Queryable, p: Pick<TurnProgress, "job" | "attempt">): Promise<SandboxPlan> {
  const [row] = await db
    .select({ payload: events.payload })
    .from(events)
    .where(and(eq(events.stream, attemptStream(p.job.id, p.attempt)), eq(events.type, sandboxReserved.type)))
    .orderBy(desc(events.streamVersion))
    .limit(1);
  return (row && sandboxReserved.payload.parse(row.payload).plan) ?? RENDER_DEFAULT_SANDBOX_PLAN;
}

/** Lands right after the attempt version `p` read, as the turn's other facts do, so the caller's next fact can follow it. */
export async function recordMemoryLimitRaised(db: Db, p: TurnProgress, plan: SandboxPlan, raised: readonly RaisedLimit[]): Promise<"recorded" | "already" | "conflict"> {
  const stream = attemptStream(p.job.id, p.attempt);
  const payload = { turn_id: p.turn.id, plan, raised: raised.map(({ runtime, askedMb, limitMb }) => ({ runtime, asked_mb: askedMb, limit_mb: limitMb })) };
  try {
    return await db.transaction(async (tx) => {
      const [row] = await insertEvents(tx, stream, [{ type: memoryLimitRaised, source: "workflows", payload, idempotencyKey: `memory-limit:${p.turn.id}` }], { expectedVersion: p.attemptVersion });
      return row?.inserted ? "recorded" : "already";
    });
  } catch (error) {
    if (error instanceof VersionConflict && error.stream === stream) return "conflict";
    throw error;
  }
}
