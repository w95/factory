import { attachmentsNote, withAttachmentsNote, nextTurnStep, openPrKey, type RestoreHandoff, restoreNote, type SandboxId, type TaskAttempt, TURN_DEADLINE_MS, type TurnEndReason, type TurnId, type TurnOutcome, turnPrompt, type TurnProgress, type TurnStep } from "@factory/core";
import { endTurnUnlessDecided, kickJob, kickWaitingJobs, loadAttemptMigrate, loadPrHandoff, loadRepoRecipe, loadRestoreHandoff, loadTurnProgress, recordPrResult, recordTurnFact, repoSandboxPlan, stopRequested, turnCostUsd } from "@factory/db";
import { TASK_MAX } from "@factory/events";
import { driverHost, type TurnAuth, type TurnInputFields, turnInputIssue, type TurnMcp } from "@factory/driver/host";
import { classify, type Failure } from "../failure";
import { type PlacedAttachments, placeAttachments } from "./attachments";
import type { OpenPrInput } from "../pr/open-pr";
import { jobPolicy, recordSignIn, turnCredential, writeBackLogin } from "./connection";
import type { TurnDeps } from "./deps";
import { startCheckpoints, takeFinalCheckpoint } from "./checkpoint";
import { attachSandbox, prepareWorkspace, refreshBase } from "./ensure-sandbox";
import { noteRaisedMemoryLimits } from "./memory-limit";
import { setupWorkspace } from "./setup-workspace";
import { type StreamEnd, streamTurn } from "./stream-turn";

export interface TurnResult {
  turnId: TurnId;
  outcome: TurnOutcome;
}

type ActiveStep = Exclude<TurnStep, { kind: "finished" }>;

/** No new effect starts after a stop (contract §3.4): a stopped job's done turn finishes without openPr. */
export async function runTurn(deps: TurnDeps, turnId: TurnId, attempt: TaskAttempt): Promise<TurnResult> {
  for (;;) {
    const progress = await loadTurnProgress(deps.db, turnId);
    const next = nextTurnStep(progress);
    const stopped = next.kind === "dispatch_pr" && progress.turn.life.phase === "ended" && (await stopRequested(deps.db, progress.job.id));
    const step: TurnStep = stopped && progress.turn.life.phase === "ended" ? { kind: "finished", outcome: progress.turn.life.outcome } : next;
    if (step.kind === "finished") {
      await kickJob(deps.tasks, progress.job.id, { cause: "turn", id: turnId });
      await kickWaitingJobs(deps.db, deps.tasks, deps.maxRunning, turnId);
      return { turnId, outcome: step.outcome };
    }
    deps.log("turn step", { turn: turnId, run: attempt.runId, step: step.kind, head: progress.turn.ingestedSeq, attemptVersion: progress.attemptVersion });
    try {
      await performTurnStep(deps, progress, step, attempt.runId);
    } catch (error) {
      await afterStepFailed(deps, progress, step, attempt, error);
    }
  }
}

type GiveUp = { kind: "end_turn"; outcome: TurnOutcome } | { kind: "fail_pr" } | { kind: "rethrow" };

const GIVE_UP: { readonly [K in ActiveStep["kind"]]: GiveUp } = {
  reserve_sandbox: { kind: "end_turn", outcome: "failed_start" },
  attach_sandbox: { kind: "end_turn", outcome: "failed_start" },
  prepare_workspace: { kind: "end_turn", outcome: "failed_start" },
  setup_workspace: { kind: "end_turn", outcome: "failed_start" },
  refresh_base: { kind: "end_turn", outcome: "failed_start" },
  start_turn: { kind: "end_turn", outcome: "failed_start" },
  follow: { kind: "end_turn", outcome: "failed_lost" },
  end_turn: { kind: "rethrow" },
  dispatch_pr: { kind: "fail_pr" },
};

function giveUpOn(step: ActiveStep, failure: Failure, attempt: TaskAttempt): GiveUp {
  if (failure.kind === "gone" && "sandboxId" in step) return { kind: "end_turn", outcome: "failed_sandbox" };
  if (failure.kind === "repeatable" || attempt.last) return GIVE_UP[step.kind];
  return { kind: "rethrow" };
}

/** Only a throw from starting openPr may give up on the PR. Once it started, a retry finds the same run by its key. */
class OpenPrNotStarted extends Error {
  override readonly name = "OpenPrNotStarted";
}

async function afterStepFailed(deps: TurnDeps, p: TurnProgress, step: ActiveStep, attempt: TaskAttempt, thrown: unknown): Promise<void> {
  const error = thrown instanceof OpenPrNotStarted ? thrown.cause : thrown;
  const failure = classify(error);
  const giveUp: GiveUp = step.kind === "dispatch_pr" && !(thrown instanceof OpenPrNotStarted) ? { kind: "rethrow" } : giveUpOn(step, failure, attempt);
  deps.log("turn step failed", { turn: p.turn.id, run: attempt.runId, step: step.kind, failure: failure.kind, lastAttempt: attempt.last, then: giveUp.kind, detail: failure.detail });
  switch (giveUp.kind) {
    case "rethrow":
      throw error;
    case "end_turn":
      return writeBackAndEnd(deps, p, giveUp.outcome);
    case "fail_pr": {
      const handoff = await loadPrHandoff(deps.db, { job: p.job.id, attempt: p.attempt, turn: p.turn.id, requestSeq: p.turn.prRequestSeq });
      await recordPrResult(deps.db, handoff, { kind: "failed", reason: "open_failed", detail: `the openPr task could not be started: ${failure.detail}` }, null);
      return;
    }
  }
}

async function mcpOf(deps: TurnDeps, turn: TurnId): Promise<TurnMcp | null> {
  if (!deps.mcp) return null;
  const servers = await deps.mcp.servers(turn);
  return servers.length ? { base_url: deps.mcp.baseUrl, token: deps.mcp.tokenFor(turn), servers } : null;
}

/** The attempt's start turn after Upgrade and migrate the files is told what of the old run's files the checkout holds. */
export const withRestoreNote = (prompt: string, handoff: RestoreHandoff | null): string => (handoff ? `${prompt}\n\n${restoreNote(handoff)}` : prompt);

/** A turn that opens a session is told of the files: a resumed session already read them. */
function promptOf(p: TurnProgress, attachments: PlacedAttachments, restored: RestoreHandoff | null): string {
  const asked = withRestoreNote(p.turn.prompt, restored);
  const prompt = p.turn.baseRefresh ? `${asked}\n\norigin/main is at ${p.turn.baseRefresh.sha}.` : asked;
  const opensSession = p.turn.kind === "start" || !p.turn.resume;
  if (!opensSession || attachments.files.length === 0) return prompt;
  return withAttachmentsNote(prompt, attachmentsNote(attachments.dir, attachments.files), TASK_MAX);
}

const inputOf = (p: TurnProgress, cwd: string, auth: TurnAuth, mcp: TurnMcp | null, attachments: PlacedAttachments, restored: RestoreHandoff | null): TurnInputFields => ({
  turn_id: p.turn.id,
  input_id: p.turn.id,
  prompt: turnPrompt(p.turn.kind, promptOf(p, attachments, restored)),
  resume: p.turn.resume ? { session_id: p.turn.resume.sessionId } : null,
  cwd,
  model: p.turn.model,
  harness: p.job.harness,
  auth,
  ...(mcp && { mcp }),
});

const STREAM_OUTCOMES: { readonly [K in Exclude<StreamEnd["kind"], "finished" | "frozen">]: TurnOutcome } = {
  lost: "failed_lost",
  not_started: "failed_start",
  protocol_mismatch: "failed_protocol",
  protocol_error: "failed_protocol",
  sandbox_gone: "failed_sandbox",
  hard_deadline: "stopped_deadline",
};

async function performTurnStep(deps: TurnDeps, p: TurnProgress, step: ActiveStep, runId: string): Promise<void> {
  const { db, crash } = deps;
  switch (step.kind) {
    case "reserve_sandbox": {
      const recipeHash = (await loadRepoRecipe(db, p.job.repo))?.recipe?.hash ?? null;
      const plan = await repoSandboxPlan(db, p.job.repo);
      if ((await recordTurnFact(db, p, { kind: "sandbox_reserved", name: step.name, recipeHash, plan })) === "recorded") await crash("after-reserve");
      return;
    }
    case "attach_sandbox": {
      const egress = await jobPolicy(deps, p);
      if (egress.kind === "not_connected") {
        deps.log("the job's harness is not connected", { turn: p.turn.id, harness: p.job.harness });
        return writeBackAndEnd(deps, p, "failed_not_connected");
      }
      if (deps.source.mode === "clone") {
        const access = await deps.source.access(p.job.repo);
        if (access.kind === "blocked") {
          deps.log("the job's repo is out of the GitHub App's reach", { turn: p.turn.id, repo: p.job.repo, outcome: access.outcome });
          return writeBackAndEnd(deps, p, access.outcome);
        }
      }
      const attached = await attachSandbox(deps, p, step.name, egress.policy, egress.credential);
      if (attached.kind === "no_snapshot") {
        deps.log("no base snapshot; run buildBaseSnapshot", { turn: p.turn.id, provisionHash: deps.provisionHash, groupId: deps.groupId });
        return writeBackAndEnd(deps, p, "failed_start");
      }
      await crash("after-attach");
      return;
    }
    case "prepare_workspace": {
      const migrate = await loadAttemptMigrate(db, { job: p.job.id, attempt: p.attempt });
      const prepared = await prepareWorkspace(deps, p, step.sandboxId, migrate?.migrate ?? null);
      if (prepared.kind === "blocked") return writeBackAndEnd(deps, p, prepared.outcome);
      await crash("after-prepare");
      if (prepared.restore) deps.log("workspace restored", { turn: p.turn.id, run: runId, main: prepared.restore.main, worktrees: prepared.restore.worktrees });
      await recordTurnFact(db, p, { kind: "workspace_prepared", path: prepared.path, baseSha: prepared.baseSha, mode: prepared.mode, ...(prepared.restore && { restore: prepared.restore }) });
      return;
    }
    case "setup_workspace": {
      const result = await setupWorkspace(deps, p.job, step.sandboxId, step.recipe);
      await crash("after-setup");
      await recordTurnFact(db, p, { kind: "workspace_set_up", result });
      deps.log(result.ok ? "workspace set up" : "workspace setup failed", { turn: p.turn.id, run: runId, recipe: step.recipe, ...(!result.ok && { exitCode: result.exitCode, step: result.step }) });
      return;
    }
    case "refresh_base": {
      const refreshed = await refreshBase(deps, p, step.sandboxId);
      if (refreshed.kind === "blocked") return writeBackAndEnd(deps, p, refreshed.outcome);
      await crash("after-refresh-fetch");
      await recordTurnFact(db, p, { kind: "base_refreshed", baseSha: refreshed.baseSha });
      deps.log("base refreshed", { turn: p.turn.id, run: runId, baseSha: refreshed.baseSha });
      return;
    }
    case "start_turn": {
      const workspace = p.workspace;
      if (!workspace) throw new Error(`turn ${p.turn.id} is starting without a workspace`);
      const credential = await turnCredential(deps, p);
      if (credential.kind === "not_connected") {
        deps.log("the job's harness was disconnected before its turn started", { turn: p.turn.id, harness: p.job.harness });
        return writeBackAndEnd(deps, p, "failed_not_connected");
      }
      const restored = p.turn.kind === "start" ? await loadRestoreHandoff(db, { job: p.job.id, attempt: p.attempt }) : null;
      const input = inputOf(p, workspace.path, credential.auth, await mcpOf(deps, p.turn.id), await placeAttachments(deps, p.job.id, step.sandboxId), restored);
      const issue = turnInputIssue(input);
      if (issue) {
        deps.log("the driver would refuse this turn's input", { turn: p.turn.id, issue });
        return writeBackAndEnd(deps, p, "failed_start");
      }
      const { sha256 } = await driverHost(deps.sandboxes, step.sandboxId, deps.driver).putInput(p.turn.id, input);
      if (credential.loginSignedInAt) await recordSignIn(deps, p, step.sandboxId, credential.loginSignedInAt);
      deps.log("turn input", { turn: p.turn.id, run: runId, "input.sha256": sha256, resume: input.resume?.session_id ?? null, credential: credential.source, mcp: input.mcp?.servers ?? [] });
      await crash("after-input");
      const deadline = new Date(deps.clock().getTime() + TURN_DEADLINE_MS);
      if ((await recordTurnFact(db, p, { kind: "turn_started", runId, sandboxId: step.sandboxId, deadline, credential: credential.source })) === "recorded") await crash("after-turn-started");
      return;
    }
    case "follow": {
      const checkpoints = startCheckpoints(deps, p, step.sandboxId);
      let end: StreamEnd;
      try {
        end = await streamTurn(deps, p, step);
      } finally {
        await checkpoints.stop();
      }
      if (end.kind === "finished") return;
      deps.log("the turn ended in the sandbox", { turn: p.turn.id, end });
      if (end.kind === "frozen") return endFrozen(deps, p, step.sandboxId);
      if (end.kind !== "sandbox_gone") await reapQuietly(deps, p, step.sandboxId);
      return writeBackAndEnd(deps, p, STREAM_OUTCOMES[end.kind]);
    }
    case "end_turn": {
      await crash("after-finished-ingested");
      await writeBackLogin(deps, p);
      if (step.reason === "agent_request" && p.sandbox.state === "attached") await takeFinalCheckpoint(deps, p, p.sandbox.sandboxId);
      const noted = await noteRaisedMemoryLimits(deps, p);
      if ((await recordTurnFact(db, noted, await ended(deps, noted, step.outcome, step.reason))) === "recorded") await crash("after-turn-ended");
      return;
    }
    case "dispatch_pr": {
      const input: OpenPrInput = { job: p.job.id, attempt: p.attempt, turn_id: p.turn.id, request_seq: step.requestSeq };
      const { runId: prRun } = await deps.tasks.start("openPr", [input], openPrKey(p.turn.id)).catch((error: unknown) => Promise.reject(new OpenPrNotStarted("could not start openPr", { cause: error })));
      await crash("after-pr-start");
      await recordTurnFact(db, p, { kind: "pr_dispatched", requestSeq: step.requestSeq, runId: prRun, generation: 1 });
      return;
    }
  }
}

/**
 * The end is written before the terminate, and only the run that wrote it terminates. A run that dies after the end
 * leaves the sandbox to the reactor's release. One that dies before it, or loses the write, finds the sandbox still
 * there and probes it again, so it never finds it gone by its own hand.
 */
async function endFrozen(deps: TurnDeps, p: TurnProgress, sandboxId: SandboxId): Promise<void> {
  if ((await endTurnUnlessDecided(deps.db, p.turn.id, "failed_sandbox", { settleMs: deps.llm.openCallWaitMs, reason: "frozen" })) !== "ended") return;
  await deps.crash("after-frozen-turn-ended");
  try {
    await deps.sandboxes.terminate(sandboxId);
  } catch (error) {
    deps.log("could not terminate the frozen sandbox; the reactor's release terminates it", { turn: p.turn.id, sandboxId, error: String(error) });
  }
}

async function reapQuietly(deps: TurnDeps, p: TurnProgress, sandboxId: SandboxId): Promise<void> {
  try {
    await driverHost(deps.sandboxes, sandboxId, deps.driver).reap(p.turn.id);
  } catch (error) {
    deps.log("could not reap the turn's driver", { turn: p.turn.id, sandboxId, error: String(error) });
  }
}

const ended = async (deps: TurnDeps, p: TurnProgress, outcome: TurnOutcome, reason: TurnEndReason | null) =>
  ({
    kind: "turn_ended",
    outcome,
    lastSeq: p.turn.ingestedSeq,
    costUsd: await turnCostUsd(deps.db, p, deps.llm.openCallWaitMs),
    ...(reason && { reason }),
  }) as const;

async function writeBackAndEnd(deps: TurnDeps, p: TurnProgress, outcome: TurnOutcome): Promise<void> {
  if (outcome !== "failed_sandbox") await writeBackLogin(deps, p);
  await endTurnUnlessDecided(deps.db, p.turn.id, outcome, { settleMs: deps.llm.openCallWaitMs });
}
