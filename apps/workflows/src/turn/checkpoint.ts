import { CHECKPOINT, checkpointBranch, checkpointIntervalMs, checkpointTitle, type SandboxId, type TurnProgress, worktreeCheckpointBranch } from "@factory/core";
import { loadPrHandoff, otherLiveJobs, type PushedCheckpoint, recordCheckpoint } from "@factory/db";
import { type CheckpointRead, driverHost, handedSecretsOf } from "@factory/driver/host";
import { type ChangeSet, changeSetDigest, type CheckpointResult } from "@factory/github";
import { createHash } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";
import type { TurnDeps } from "./deps";

export type CheckpointTaken = "pushed" | "unchanged" | "skipped";

/** What one loop of checkpoints carries from a checkpoint to the next: the workspace it last saved. */
export interface CheckpointMemory {
  digest: string | null;
}

export interface CheckpointOptions {
  /** Aborted: no further GitHub write starts. A commit already pushed is still recorded, so cleanup finds its branch. */
  signal?: AbortSignal;
  memory?: CheckpointMemory;
  timeoutMs?: number;
}

/** How long stop() waits for the loop to wind down before it lets the turn's end go on. */
const STOP_GRACE_MS = 1_000;

const hasChanges = (set: ChangeSet) => set.files.length > 0 || set.truncated;

function digestOf(read: CheckpointRead): string {
  const worktrees = read.worktrees.map((w) => [w.branch, changeSetDigest(w.set)]).sort(([a], [b]) => (a! < b! ? -1 : a! > b! ? 1 : 0));
  return createHash("sha256").update(JSON.stringify([changeSetDigest(read.main), worktrees])).digest("hex");
}

interface CheckpointSet {
  branch: string;
  set: ChangeSet;
  isMain: boolean;
  /** A worktree's own branch and directory. */
  name?: string;
  path?: string;
}

function setsOf(deps: TurnDeps, p: TurnProgress, read: CheckpointRead): CheckpointSet[] {
  const key = p.job.key;
  const sets: CheckpointSet[] = [{ branch: checkpointBranch(key), set: read.main, isMain: true }];
  for (const worktree of read.worktrees) {
    const branch = worktreeCheckpointBranch(key, worktree.branch);
    if (sets.some((s) => s.branch === branch)) {
      deps.log("a worktree was left out of the checkpoint", { turn: p.turn.id, branch: worktree.branch, reason: `another worktree already saves to ${branch}` });
      continue;
    }
    sets.push({ branch, set: worktree.set, isMain: false, name: worktree.branch, ...(worktree.path !== undefined && { path: worktree.path }) });
  }
  return sets.filter((s) => hasChanges(s.set));
}

/**
 * Saves the turn's workspace, and each linked worktree, as one commit on the base openPr would push onto. Records
 * checkpoint.pushed only when a commit was created. A workspace equal to `memory.digest` makes no GitHub call.
 */
export async function takeCheckpoint(deps: TurnDeps, p: TurnProgress, sandboxId: SandboxId, options: CheckpointOptions = {}): Promise<CheckpointTaken> {
  const { signal, memory, timeoutMs = deps.timings.checkpoint?.timeoutMs ?? CHECKPOINT.timeoutMs } = options;
  const turn = p.turn.id;
  if (!deps.checkpoints) return "skipped";
  const handoff = await loadPrHandoff(deps.db, { job: p.job.id, attempt: p.attempt, turn, requestSeq: null });
  const host = driverHost(deps.sandboxes, sandboxId, deps.driver);
  const read = await host.checkpoint(turn, handoff.base.sha, { timeoutMs });
  for (const skipped of read.skipped) deps.log("a worktree was left out of the checkpoint", { turn, ...skipped });
  const digest = digestOf(read);
  if (memory?.digest === digest) return "unchanged";
  const sets = setsOf(deps, p, read);
  if (sets.length === 0) {
    if (memory) memory.digest = digest;
    return "unchanged";
  }
  signal?.throwIfAborted();
  const inputs = await Promise.all(handoff.attemptTurns.map((t) => host.input(t)));
  const github = await deps.checkpoints(turn, inputs.flatMap((input) => (input ? handedSecretsOf(input) : [])));
  if (!github) return "skipped";

  const pushed: (CheckpointSet & { result: Extract<CheckpointResult, { kind: "pushed" }> })[] = [];
  let failed = false;
  for (const s of sets) {
    if (signal?.aborted) {
      failed = true;
      break;
    }
    try {
      const result = await github.push({ repo: handoff.repo, jobKey: p.job.key, baseSha: handoff.base.sha, branch: s.branch, title: checkpointTitle(p.job.key), changes: s.set });
      if (result.kind === "pushed") pushed.push({ ...s, result });
      else deps.log("GitHub refused the checkpoint", { turn, branch: s.branch, reason: result.reason, detail: result.detail });
    } catch (error) {
      failed = true;
      deps.log("the checkpoint push failed", { turn, branch: s.branch, error: String(error) });
    }
  }
  if (!failed && memory) memory.digest = digest;
  if (!pushed.some((s) => s.result.commit === "created")) return pushed.length > 0 ? "unchanged" : "skipped";

  const asPushed = ({ branch, result, name, path }: (typeof pushed)[number]): PushedCheckpoint => ({ branch, sha: result.sha, treeSha: result.treeSha, files: result.files, ...(name !== undefined && { name }), ...(path !== undefined && { path }) });
  const main = pushed.find((s) => s.isMain);
  await recordCheckpoint(deps.db, {
    job: p.job.id,
    attempt: p.attempt,
    turn,
    branch: checkpointBranch(p.job.key),
    baseSha: handoff.base.sha,
    main: main ? { sha: main.result.sha, treeSha: main.result.treeSha, files: main.result.files } : null,
    worktrees: pushed.filter((s) => !s.isMain).map(asPushed),
  });
  return "pushed";
}

async function intervalOf(deps: TurnDeps, p: TurnProgress): Promise<number> {
  const override = deps.timings.checkpoint?.intervalMs;
  if (override !== undefined) return override;
  try {
    return checkpointIntervalMs((await otherLiveJobs(deps.db, p.job.id)) + 1);
  } catch (error) {
    deps.log("could not count the running jobs; checkpointing at the longest interval", { turn: p.turn.id, error: String(error) });
    return CHECKPOINT.maxIntervalMs;
  }
}

class CheckpointTimedOut extends Error {
  override readonly name = "CheckpointTimedOut";
}

/** Never throws: every failure, refusal and timeout is logged, and the loop goes on to the next interval. */
async function boundedCheckpoint(deps: TurnDeps, p: TurnProgress, sandboxId: SandboxId, memory: CheckpointMemory, stopped: AbortSignal): Promise<void> {
  const timeoutMs = deps.timings.checkpoint?.timeoutMs ?? CHECKPOINT.timeoutMs;
  const timeout = new AbortController();
  const timer = setTimeout(() => timeout.abort(new CheckpointTimedOut(`the checkpoint took longer than ${timeoutMs} ms`)), timeoutMs);
  const signal = AbortSignal.any([stopped, timeout.signal]);
  const cut = new Promise<{ cut: unknown }>((resolve) => {
    if (signal.aborted) resolve({ cut: signal.reason });
    signal.addEventListener("abort", () => resolve({ cut: signal.reason }), { once: true });
  });
  try {
    const taken = takeCheckpoint(deps, p, sandboxId, { signal, memory, timeoutMs }).then(
      (kind) => ({ kind }),
      (error: unknown) => ({ error }),
    );
    const outcome = await Promise.race([taken, cut]);
    if ("kind" in outcome) deps.log("checkpoint", { turn: p.turn.id, taken: outcome.kind });
    else if ("error" in outcome) deps.log("the checkpoint failed; the next one tries again", { turn: p.turn.id, error: String(outcome.error) });
    else if (outcome.cut instanceof CheckpointTimedOut) deps.log("the checkpoint timed out; the next one tries again", { turn: p.turn.id, timeoutMs });
  } finally {
    clearTimeout(timer);
  }
}

/** One last checkpoint before a turn's end is recorded, bounded like the loop's. Never throws, never changes the end. */
export function takeFinalCheckpoint(deps: TurnDeps, p: TurnProgress, sandboxId: SandboxId): Promise<void> {
  if (!deps.checkpoints) return Promise.resolve();
  return boundedCheckpoint(deps, p, sandboxId, { digest: null }, new AbortController().signal).catch((error: unknown) =>
    deps.log("the final checkpoint failed", { turn: p.turn.id, error: String(error) }),
  );
}

/** Checkpoints the running turn on its own timer until stop(). A checkpoint never changes or holds up the turn's end. */
export function startCheckpoints(deps: TurnDeps, p: TurnProgress, sandboxId: SandboxId): { stop(): Promise<void> } {
  if (!deps.checkpoints) return { stop: async () => {} };
  const stopped = new AbortController();
  const memory: CheckpointMemory = { digest: null };
  const loop = (async () => {
    while (!stopped.signal.aborted) {
      const waited = await sleep(await intervalOf(deps, p), true, { signal: stopped.signal }).catch(() => false);
      if (!waited) return;
      await boundedCheckpoint(deps, p, sandboxId, memory, stopped.signal);
    }
  })().catch((error: unknown) => deps.log("the checkpoint loop stopped", { turn: p.turn.id, error: String(error) }));
  return {
    async stop() {
      stopped.abort();
      await Promise.race([loop, sleep(STOP_GRACE_MS, undefined, { ref: false })]);
    },
  };
}
