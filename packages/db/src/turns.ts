import {
  AttemptNumber,
  asksSandboxQuestion,
  attemptBranch,
  canTransition,
  type CredentialSource,
  endReasonOf,
  factoryEventId,
  type HarnessId,
  JobId,
  legacySandboxCredential,
  legacyTurnCredential,
  outcomeOf,
  type RecipeHash,
  RepoFullName,
  type SandboxId,
  sandboxAskMoveId,
  settleMoveId,
  type SandboxSlot,
  type SnapshotId,
  type Stage,
  type TurnId,
  type TurnEndReason,
  turnEndMove,
  type TurnLife,
  type TurnOutcome,
  type TurnProgress,
  type WorkspaceSetup,
  type SandboxPlan,
  type WorkspaceRestore,
} from "@factory/core";
import {
  baseRefreshed,
  driverFinished,
  prDispatched,
  prFailed,
  prRequested,
  largerSandboxRequested,
  sandboxAttached,
  sandboxReserved,
  stageReported,
  turnEnded,
  turnRequested,
  turnStarted,
  workspacePrepared,
  workspaceSetUp,
} from "@factory/events";
import { and, asc, eq, inArray, sql } from "drizzle-orm";
import { sandboxNameOf } from "./jobs";
import type { Db, Queryable, Tx } from "./pool";
import { EVENT_COLUMNS, readStream } from "./read";
import { events, jobs, turns } from "./schema";
import { sessionShareUsd } from "./spend";
import { closeLlmAccess } from "./llm";
import { moveStage } from "./stage";
import { insertEvents, type NewEvent, VersionConflict } from "./store";
import { attemptStream, turnStream } from "./streams";
import { turnHead } from "./turn-log";
import { wakeJob } from "./wakes";

export type SetupResult = { ok: true } | { ok: false; exitCode: number | null; step: string; excerpt: string };

export type TurnFact =
  | { kind: "sandbox_reserved"; name: string; recipeHash: RecipeHash | null; plan?: SandboxPlan | null }
  | { kind: "sandbox_attached"; name: string; sandboxId: SandboxId; snapshotId: SnapshotId; credential: CredentialSource }
  | { kind: "workspace_prepared"; path: string; baseSha: string; mode: "scratch" | "clone"; restore?: WorkspaceRestore }
  | { kind: "workspace_set_up"; result: SetupResult }
  | { kind: "base_refreshed"; baseSha: string }
  | { kind: "turn_started"; runId: string; sandboxId: SandboxId; deadline: Date; credential: CredentialSource }
  | { kind: "turn_ended"; outcome: TurnOutcome; lastSeq: number; costUsd: number | null; reason?: TurnEndReason }
  | { kind: "pr_dispatched"; requestSeq: number | null; runId: string; generation: number };

export class UnknownTurn extends Error {
  override readonly name = "UnknownTurn";
  constructor(readonly turn: TurnId) {
    super(`turn ${turn} was never requested`);
  }
}

export async function turnHome(db: Queryable, turn: TurnId): Promise<{ job: JobId; attempt: AttemptNumber }> {
  const [row] = await db.select({ job: turns.job, attempt: turns.attempt }).from(turns).where(eq(turns.id, turn));
  if (!row) throw new UnknownTurn(turn);
  return { job: JobId.parse(row.job), attempt: AttemptNumber.parse(row.attempt) };
}

export async function harnessOfTurn(db: Queryable, turn: TurnId): Promise<HarnessId> {
  const [row] = await db.select({ harness: jobs.harness }).from(turns).innerJoin(jobs, eq(jobs.id, turns.job)).where(eq(turns.id, turn));
  if (!row) throw new UnknownTurn(turn);
  return row.harness;
}

export function loadTurnProgress(db: Db, turn: TurnId): Promise<TurnProgress> {
  return db.transaction(
    async (tx) => {
      const { job, attempt } = await turnHome(tx, turn);
      const [jobRow] = await tx.select({ key: jobs.key, repo: jobs.repo, harness: jobs.harness, model: jobs.model }).from(jobs).where(eq(jobs.id, job));
      if (!jobRow) throw new Error(`job ${job} of turn ${turn} has no row`);

      let attemptVersion = 0;
      let sandbox: SandboxSlot = { state: "none", name: sandboxNameOf(job, attempt) };
      let workspace: TurnProgress["workspace"] = null;
      let setup: WorkspaceSetup = { state: "none" };
      let requested: Pick<TurnProgress["turn"], "n" | "kind" | "prompt" | "model" | "resume"> | null = null;
      let life: TurnLife = { phase: "pending" };
      let credential: CredentialSource | null = null;
      let prSettled = false;
      let baseRefresh: TurnProgress["turn"]["baseRefresh"] = null;
      let endReason: TurnEndReason | null = null;
      for (const fact of await readStream(tx, attemptStream(job, attempt), 0, 10_000)) {
        attemptVersion = fact.streamVersion;
        switch (fact.type) {
          case sandboxReserved.type: {
            const { name, recipe_hash, plan } = sandboxReserved.payload.parse(fact.payload);
            sandbox = { state: "reserved", name, plan: plan ?? null };
            setup = recipe_hash ? { state: "pending", recipe: recipe_hash } : { state: "none" };
            break;
          }
          case sandboxAttached.type: {
            const { name, sandbox_id, credential = legacySandboxCredential(jobRow.harness) } = sandboxAttached.payload.parse(fact.payload);
            sandbox = { state: "attached", name, sandboxId: sandbox_id, credential };
            break;
          }
          case workspacePrepared.type: {
            const { path, base_sha } = workspacePrepared.payload.parse(fact.payload);
            workspace = { path, baseSha: base_sha };
            break;
          }
          case workspaceSetUp.type:
            if (setup.state !== "none") setup = { state: workspaceSetUp.payload.parse(fact.payload).ok ? "ok" : "failed", recipe: setup.recipe };
            break;
          case turnRequested.type: {
            const { turn_id, n, kind, prompt, model, resume } = turnRequested.payload.parse(fact.payload);
            if (turn_id === turn) requested = { n, kind, prompt, model, resume: resume ? { sessionId: resume.session_id } : null };
            break;
          }
          case baseRefreshed.type: {
            const { turn_id, base_sha } = baseRefreshed.payload.parse(fact.payload);
            if (turn_id === turn) baseRefresh = { sha: base_sha };
            break;
          }
          case turnStarted.type: {
            const started = turnStarted.payload.parse(fact.payload);
            if (started.turn_id === turn) {
              life = { phase: "running", deadline: new Date(started.deadline) };
              credential = started.credential ?? null;
            }
            break;
          }
          case turnEnded.type: {
            const { turn_id, outcome, reason } = turnEnded.payload.parse(fact.payload);
            if (turn_id === turn) {
              life = { phase: "ended", outcome };
              endReason = reason ?? null;
            }
            break;
          }
          case prDispatched.type:
            if (prDispatched.payload.parse(fact.payload).turn_id === turn) prSettled = true;
            break;
          case prFailed.type:
            if (prFailed.payload.parse(fact.payload).turn_id === turn) prSettled = true;
            break;
        }
      }
      if (!requested) throw new UnknownTurn(turn);

      let finished: TurnProgress["turn"]["finished"] = null;
      let prRequestSeq: number | null = null;
      let lastReport: Stage | null = null;
      let sandboxRequest: TurnProgress["turn"]["sandboxRequest"] = null;
      const lines = await tx
        .select(EVENT_COLUMNS)
        .from(events)
        .where(and(eq(events.stream, turnStream(turn)), inArray(events.type, [driverFinished.type, prRequested.type, stageReported.type, largerSandboxRequested.type])))
        .orderBy(asc(events.streamVersion));
      for (const line of lines) {
        if (line.type === driverFinished.type) {
          const { stop, stopped_by } = driverFinished.payload.parse(line.payload);
          finished = { stop, stoppedBy: stopped_by };
        } else if (line.type === stageReported.type) lastReport = stageReported.payload.parse(line.payload).stage;
        else if (line.type === largerSandboxRequested.type) sandboxRequest = { seq: line.streamVersion, reason: largerSandboxRequested.payload.parse(line.payload).reason };
        else prRequestSeq = line.streamVersion;
      }

      return {
        job: { id: job, key: jobRow.key, repo: RepoFullName.parse(jobRow.repo), harness: jobRow.harness, model: jobRow.model },
        attempt,
        attemptVersion,
        sandbox,
        workspace,
        setup,
        turn: {
          id: turn,
          ...requested,
          model: requested.model ?? jobRow.model,
          life,
          credential,
          ingestedSeq: await turnHead(tx, turn),
          finished,
          prRequestSeq,
          prSettled,
          lastReport,
          baseRefresh,
          sandboxRequest,
          endReason,
        },
      };
    },
    { isolationLevel: "repeatable read", accessMode: "read only" },
  );
}

function factEvent(p: TurnProgress, fact: TurnFact): NewEvent {
  const source = "workflows";
  const of = `${p.job.id}#${p.attempt}`;
  const turn_id = p.turn.id;
  switch (fact.kind) {
    case "sandbox_reserved":
      return { type: sandboxReserved, source, payload: { name: fact.name, ...(fact.recipeHash && { recipe_hash: fact.recipeHash }), ...(fact.plan && { plan: fact.plan }) }, idempotencyKey: `sandbox-reserved:${of}` };
    case "sandbox_attached":
      return {
        type: sandboxAttached,
        source,
        payload: { name: fact.name, sandbox_id: fact.sandboxId, snapshot_id: fact.snapshotId, credential: fact.credential },
        idempotencyKey: `sandbox-attached:${of}`,
      };
    case "workspace_prepared":
      return { type: workspacePrepared, source, payload: { path: fact.path, base_sha: fact.baseSha, mode: fact.mode, ...(fact.restore && { restore: fact.restore }) }, idempotencyKey: `workspace-prepared:${of}` };
    case "workspace_set_up": {
      const { result } = fact;
      const payload = result.ok ? { ok: true as const } : { ok: false as const, exit_code: result.exitCode, step: result.step, excerpt: result.excerpt };
      return { type: workspaceSetUp, source, payload, idempotencyKey: `workspace-set-up:${of}` };
    }
    case "base_refreshed":
      return { type: baseRefreshed, source, payload: { turn_id, base_sha: fact.baseSha }, idempotencyKey: `base-refreshed:${turn_id}` };
    case "turn_started":
      return {
        type: turnStarted,
        source,
        payload: { turn_id, run_id: fact.runId, sandbox_id: fact.sandboxId, deadline: fact.deadline.toISOString(), credential: fact.credential },
        idempotencyKey: `turn-started:${turn_id}`,
      };
    case "turn_ended": {
      const reason = asksSandboxQuestion(fact.outcome, fact.reason) ? fact.reason : undefined;
      return { type: turnEnded, source, payload: { turn_id, outcome: fact.outcome, last_seq: fact.lastSeq, cost_usd: fact.costUsd, ...(reason && { reason }) }, idempotencyKey: `turn-ended:${turn_id}` };
    }
    case "pr_dispatched":
      return fact.generation === 1
        ? { type: prDispatched, source, payload: { turn_id, request_seq: fact.requestSeq, run_id: fact.runId }, idempotencyKey: `pr-dispatched:${turn_id}` }
        : {
            type: prDispatched,
            source,
            payload: { turn_id, request_seq: fact.requestSeq, run_id: fact.runId, generation: fact.generation },
            idempotencyKey: `pr-dispatched:${turn_id}:${fact.generation}`,
          };
  }
}

type TurnEndedFact = Extract<TurnFact, { kind: "turn_ended" }>;

/** A job in a stage that cannot move to waiting for its sandbox (pr) gets no sandbox question, so its turn ends as a plain sandbox failure. */
async function withAskableReason(tx: Tx, job: JobId, fact: TurnEndedFact): Promise<TurnEndedFact> {
  if (!asksSandboxQuestion(fact.outcome, fact.reason)) return fact;
  const [row] = await tx.select({ stage: jobs.stage }).from(jobs).where(eq(jobs.id, job));
  if (row && canTransition(row.stage, "waiting", "sandbox")) return fact;
  return { kind: "turn_ended", outcome: fact.outcome, lastSeq: fact.lastSeq, costUsd: fact.costUsd };
}

export async function recordTurnFact(db: Db, p: TurnProgress, fact: TurnFact): Promise<"recorded" | "already" | "conflict"> {
  const stream = attemptStream(p.job.id, p.attempt);
  try {
    return await db.transaction(async (tx) => {
      const written = fact.kind === "turn_ended" ? await withAskableReason(tx, p.job.id, fact) : fact;
      const [row] = await insertEvents(tx, stream, [factEvent(p, written)], { expectedVersion: p.attemptVersion });
      if (!row?.inserted) return "already";
      if (written.kind === "turn_ended") await wakeJob(tx, p.job.id);
      const move = written.kind === "turn_ended" ? turnEndMove(written.outcome, written.reason) : null;
      if (move?.stage === "waiting") await moveStage(tx, p.job.id, { stage: "waiting", at: row.createdAt, eventId: sandboxAskMoveId(p.turn.id) });
      else if (move) {
        const eventId = move.cause === "stop" ? settleMoveId("stop", p.job.id, p.attempt) : factoryEventId(move.cause, p.turn.id);
        await moveStage(tx, p.job.id, { stage: "failed", at: row.createdAt, eventId, branch: attemptBranch(p.job.key, p.attempt) });
      }
      return "recorded";
    });
  } catch (error) {
    if (error instanceof VersionConflict && error.stream === stream) return "conflict";
    throw error;
  }
}

export async function turnCostUsd(db: Db, p: TurnProgress, settleMs: number): Promise<number | null> {
  if (p.turn.life.phase === "pending") return null;
  const credential = p.turn.credential ?? legacyTurnCredential(p.job.harness);
  if (credential === "subscription") return null;
  if (credential === "proxy") return closeLlmAccess(db, p.turn.id, { settleMs });
  const [row] = await db.select({ usd: sql<number | null>`${sessionShareUsd("turns")}` }).from(turns).where(eq(turns.id, p.turn.id));
  return row?.usd ?? null;
}

async function recordEnd(db: Db, p: TurnProgress, outcome: TurnOutcome, settleMs: number, reason?: TurnEndReason): Promise<"recorded" | "already" | "conflict"> {
  return recordTurnFact(db, p, { kind: "turn_ended", outcome, lastSeq: p.turn.ingestedSeq, costUsd: await turnCostUsd(db, p, settleMs), ...(reason && { reason }) });
}

/**
 * "ended": this call wrote the end. "decided": the turn had already ended, or its driver finished, so the end_turn step
 * records the driver's outcome. "conflict": the attempt moved on meanwhile and nothing was written; the caller decides again.
 */
export async function endTurnUnlessDecided(db: Db, turn: TurnId, outcome: TurnOutcome, { settleMs, reason }: { settleMs: number; reason?: TurnEndReason }): Promise<"ended" | "decided" | "conflict"> {
  const fresh = await loadTurnProgress(db, turn);
  if (fresh.turn.life.phase === "ended" || fresh.turn.finished) return "decided";
  const recorded = await recordEnd(db, fresh, outcome, settleMs, reason);
  return recorded === "recorded" ? "ended" : recorded === "already" ? "decided" : "conflict";
}

/** No run is left to end the turn, so a turn whose driver already finished ends with what the driver reported. */
export async function endLostTurn(db: Db, turn: TurnId, { settleMs, otherwise = "failed_lost" }: { settleMs: number; otherwise?: TurnOutcome }): Promise<void> {
  const fresh = await loadTurnProgress(db, turn);
  if (fresh.turn.life.phase === "ended") return;
  const outcome = fresh.turn.finished ? outcomeOf(fresh.turn.finished) : otherwise;
  await recordEnd(db, fresh, outcome, settleMs, endReasonOf(outcome, fresh.turn) ?? undefined);
}

/** "started": runTurn recorded turn.started first, so the turn is no longer pending and the caller decides again. */
export async function endPendingTurn(db: Db, turn: TurnId, outcome: TurnOutcome): Promise<"ended" | "started" | "conflict"> {
  const fresh = await loadTurnProgress(db, turn);
  if (fresh.turn.life.phase !== "pending") return fresh.turn.life.phase === "ended" ? "ended" : "started";
  const recorded = await recordTurnFact(db, fresh, { kind: "turn_ended", outcome, lastSeq: fresh.turn.ingestedSeq, costUsd: null });
  return recorded === "conflict" ? "conflict" : "ended";
}
