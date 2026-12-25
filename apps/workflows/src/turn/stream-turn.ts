import { DEADLINE_CONTROL_ID, HARD_DEADLINE_GRACE_MS, type SandboxId, type TurnProgress, type TurnStep } from "@factory/core";
import { driverHost, isGone } from "@factory/driver/host";
import type { LineProtocolError } from "@factory/events";
import { setTimeout as sleep } from "node:timers/promises";
import { FREEZE_PROBES, type FreezeProbes, type TurnDeps } from "./deps";
import { TurnIngester } from "./ingest";

export type StreamEnd =
  | { kind: "finished" }
  | { kind: "lost" }
  | { kind: "not_started"; detail: string }
  | { kind: "protocol_mismatch"; detail: string }
  | { kind: "protocol_error"; error: LineProtocolError | "gap" | "finish_refused" }
  | { kind: "sandbox_gone" }
  | { kind: "frozen" }
  | { kind: "hard_deadline" };

const MIN_SEGMENT_MS = 1_000;
const START_ATTEMPTS = 5;

type Health = "answered" | "unanswered" | "gone" | "frozen";

/**
 * Counts failed probes of the sandbox. `frozenAfter` failures in a row, `intervalMs` apart, with no new line
 * committed between them, mean frozen: a slow or flaky sandbox still answers `true` or still moves the log.
 */
class FreezeWatch {
  private failures = 0;
  private committedAtFailure = 0;
  private lastProbeAt = 0;

  private readonly probes: FreezeProbes;

  constructor(
    private readonly deps: TurnDeps,
    private readonly sandboxId: SandboxId,
  ) {
    this.probes = deps.timings.probes ?? FREEZE_PROBES;
  }

  get intervalMs(): number {
    return this.probes.intervalMs;
  }

  get suspect(): boolean {
    return this.failures > 0;
  }

  reset(): void {
    this.failures = 0;
  }

  async probe(committed: number): Promise<Health> {
    const { deps } = this;
    if (this.failures > 0 && committed !== this.committedAtFailure) this.failures = 0;
    if (this.failures > 0) await sleep(Math.max(0, this.lastProbeAt + this.probes.intervalMs - deps.clock().getTime()));
    this.lastProbeAt = deps.clock().getTime();
    try {
      await deps.sandboxes.exec(this.sandboxId, "true", { timeoutMs: this.probes.timeoutMs });
      this.failures = 0;
      return "answered";
    } catch (error) {
      if (isGone(error)) return "gone";
      this.failures++;
      this.committedAtFailure = committed;
      deps.log("the sandbox did not answer a probe", { sandboxId: this.sandboxId, failures: this.failures, committed, error: String(error) });
      return this.failures >= this.probes.frozenAfter ? "frozen" : "unanswered";
    }
  }
}

export async function streamTurn(deps: TurnDeps, p: TurnProgress, step: Extract<TurnStep, { kind: "follow" }>): Promise<StreamEnd> {
  const host = driverHost(deps.sandboxes, step.sandboxId, deps.driver);
  const turn = p.turn.id;
  const hard = step.deadline.getTime() + HARD_DEADLINE_GRACE_MS;
  const watch = new FreezeWatch(deps, step.sandboxId);
  const frozenUnlessPastHard = (): StreamEnd => (deps.clock().getTime() >= hard ? { kind: "hard_deadline" } : { kind: "frozen" });
  for (let health = await watch.probe(step.after); health !== "answered"; health = await watch.probe(step.after)) {
    if (health === "gone") return { kind: "sandbox_gone" };
    if (health === "frozen") return frozenUnlessPastHard();
  }
  let started = await host.start(turn);
  for (let failures = 1; started.kind === "start_failed" && failures < START_ATTEMPTS; failures++) {
    deps.log("driver start failed; retrying", { turn, detail: started.detail, failures });
    await sleep(deps.timings.reattachDelayMs(failures));
    started = await host.start(turn);
  }
  switch (started.kind) {
    case "started":
      await deps.crash("after-driver-start");
      break;
    case "running":
    case "finished":
    case "lost":
      break;
    case "no_input":
      return { kind: "not_started", detail: "input.json is missing" };
    case "start_failed":
      return { kind: "not_started", detail: started.detail };
    case "protocol_mismatch":
      return { kind: "protocol_mismatch", detail: started.detail };
    case "gone":
      return { kind: "sandbox_gone" };
  }

  let segment: { abort(): void } | null = null;
  const ingester = new TurnIngester({
    db: deps.db,
    ctx: { job: p.job.id, jobKey: p.job.key, attempt: p.attempt, turn },
    after: step.after,
    crash: deps.crash,
    batchLines: deps.timings.batchLines,
    batchMs: deps.timings.batchMs,
    abort: () => segment?.abort(),
  });
  for (let dropped = 0; ; ) {
    const now = deps.clock().getTime();
    if (now >= step.deadline.getTime()) {
      await host.control(turn, { type: "stop", control_id: DEADLINE_CONTROL_ID, reason: "deadline" }).catch((error: unknown) => {
        deps.log("could not upload the deadline stop; following on to the hard deadline", { turn, error: String(error) });
      });
    }
    const until = now < step.deadline.getTime() ? step.deadline.getTime() : hard;
    const segmentMs = watch.suspect ? Math.min(deps.timings.segmentMs, watch.intervalMs) : deps.timings.segmentMs;
    const controller = new AbortController() as unknown as { abort(): void; signal: AbortSignal };
    segment = controller;
    const end = await host.follow(turn, ingester.committed, (line) => ingester.push(line), {
      maxMs: Math.max(MIN_SEGMENT_MS, Math.min(segmentMs, until - now)),
      signal: controller.signal,
    });
    await ingester.flush();
    const stop = ingester.stop;
    if (stop?.kind === "protocol") return { kind: "protocol_error", error: stop.error };
    if (stop?.kind === "failed") throw stop.error;
    if (ingester.finished) return { kind: "finished" };
    switch (end.kind) {
      case "lost":
        return { kind: "lost" };
      case "not_started":
        return { kind: "not_started", detail: "the follower found no driver" };
      case "protocol_mismatch":
        return { kind: "protocol_mismatch", detail: end.detail };
      case "gone":
        return { kind: "sandbox_gone" };
      case "paused":
        if (now >= hard) return { kind: "hard_deadline" };
        dropped = 0;
        watch.reset();
        continue;
      case "finished":
        return { kind: "protocol_error", error: "finish_refused" };
      case "dropped":
        if (now >= hard) return { kind: "hard_deadline" };
        dropped++;
        deps.log("follow segment dropped", { turn, after: ingester.committed, error: String(end.error), dropped });
        switch (await watch.probe(ingester.committed)) {
          case "gone":
            return { kind: "sandbox_gone" };
          case "frozen":
            return frozenUnlessPastHard();
          case "answered":
            await sleep(deps.timings.reattachDelayMs(dropped));
        }
    }
  }
}
