import { RepoFullName, type TurnId } from "@factory/core";
import type { FeedEvent } from "@factory/db";
import { describe, expect, test } from "bun:test";
import { type AttemptTrace, EMPTY_TRACE, traceWith } from "../../../live/attempt-trace";
import { EMPTY_VIEW, foldFeed, type PathStage, pathStageAfter, type TimelineItem, walkPath, withOlder } from "../../../live/timeline";
import { prBadgeOf } from "./run-replay";
import { entriesOf, type Halt, planOf, settledStep, traceOf } from "./model";

const walk = (items: readonly TimelineItem[]): PathStage[] => items.reduce(walkPath, ["queued"]);

/** The facts the server folds, over these rows. */
function factsOf(items: readonly TimelineItem[]): AttemptTrace {
  let stage: PathStage = "queued";
  let trace = EMPTY_TRACE;
  for (const item of items) {
    const after = pathStageAfter(stage, item);
    trace = traceWith(trace, item, stage, after);
    stage = after;
  }
  return trace;
}

const HALT: Partial<Record<string, Halt>> = { waiting: "waiting", failed: "failed" };
const plan = (stage: string, items: readonly TimelineItem[], now: number) => planOf(stage === "merged", HALT[stage] ?? null, walk(items), factsOf(items), now);

const T0 = 1_700_000_000_000;
const TURN = "turn_a" as TurnId;
const TURN_2 = "turn_b" as TurnId;
let seq = 0;
const at = (s: number) => ({ key: `100-${++seq}`, at: new Date(T0 + s * 1000).toISOString() });
const metering = { kind: "not_metered" } as const;

const queued = (s: number): TimelineItem => ({ ...at(s), kind: "queued", title: "Add hello.txt", repo: "acme/web" });
const requested = (s: number, turn = TURN, n = 1): TimelineItem => ({ ...at(s), kind: "turn", turn, n, mark: { phase: "requested", prompt: "Add hello.txt" } });
const ended = (s: number, turn = TURN, n = 1, outcome: "done" | "failed_agent" = "done"): TimelineItem => ({ ...at(s), kind: "turn", turn, n, mark: { phase: "ended", outcome, text: outcome, metering } });
const report = (s: number, stage: "implementing" | "verifying"): TimelineItem => ({ ...at(s), kind: "report", turn: TURN, report: { stage, summary: `Now ${stage}` } });
const tool = (s: number, done: number | null, status: "running" | "completed" | "failed" = done === null ? "running" : "completed"): TimelineItem => ({
  ...at(s),
  kind: "tool",
  turn: TURN,
  callId: `call-${seq}`,
  title: `tool ${seq}`,
  toolKind: "execute",
  status,
  input: "ls",
  output: null,
  diffs: [],
  endedAt: done === null ? null : new Date(T0 + done * 1000).toISOString(),
});
const answer = (s: number): TimelineItem => ({ ...at(s), kind: "answer", by: "user:me", text: "Yes" });
const toWaiting = (s: number, from: "implementing" | "verifying"): TimelineItem => ({ ...at(s), kind: "stage", from, to: "waiting", cause: "pr_result" });

/** Queued, a turn that implements for 10 s and verifies for 10 s, then waits an hour for an answer that starts a second turn. */
const job = (): TimelineItem[] => [queued(0), requested(1), tool(2, 4), report(5, "implementing"), tool(6, 9), tool(10, 11, "failed"), report(15, "verifying"), tool(16, 17), ended(25), toWaiting(26, "verifying"), answer(3626), requested(3627, TURN_2, 2)];

describe("the activity entries", () => {
  test("a stage report and a later turn's request each head a new group, the first turn joins the claim's, and a halt such as waiting stays in the group it stopped", () => {
    const entries = entriesOf(job(), T0 + 3700_000, "queued");
    expect(entries.filter((e) => e.heads).map((e) => e.stage)).toEqual(["queued", "implementing", "verifying", "verifying"]);
    expect(entries.find((e) => e.item.kind === "answer")?.stage).toBe("verifying");
  });

  test("offsets count from the group's first row, and a finished tool call knows how long it took", () => {
    const entries = entriesOf(job(), T0 + 3700_000, "queued");
    const implementing = entries.filter((e) => e.stage === "implementing");
    expect(implementing.map((e) => e.offset)).toEqual([0, 1000, 5000]);
    expect(implementing[1]!.ms).toBe(3000);
    expect(implementing.every((e) => e.span === 6000)).toBe(true);
  });

  test("a running tool call stretches its group to now", () => {
    const entries = entriesOf([queued(0), requested(1), tool(2, null)], T0 + 12_000, "queued");
    expect(entries.at(-1)!.span, "from the claim to now").toBe(12_000);
    expect(entries.at(-1)!.ms).toBeNull();
  });

  test("a window that starts mid-job begins its first group at the stage the window started from", () => {
    const tail = [tool(30, 31), toWaiting(32, "verifying")];
    expect(entriesOf(tail, T0, "verifying")[0]).toMatchObject({ stage: "verifying", heads: true });
  });

  test("an attempt starts over at queued and heads a group even at the same stage, and its first turn joins that group", () => {
    const attempt: TimelineItem = { ...at(40), kind: "attempt", n: 2, by: "user:me", note: null, failure: "stop", outcome: null, pr: null };
    const entries = entriesOf([queued(0), attempt, requested(41)], T0 + 50_000, "queued");
    expect(entries.map((e) => [e.stage, e.heads])).toEqual([
      ["queued", true],
      ["queued", true],
      ["queued", false],
    ]);
  });
});

describe("the plan", () => {
  test("each stage counts its tool calls and the turn time spent there, and the job waiting on a person marks the stage it stopped at", () => {
    const items = job();
    const now = T0 + 3630_000;
    const steps = plan("waiting", items, now);
    const byStage = Object.fromEntries(steps.map((s) => [s.stage, s]));
    expect(byStage.queued).toMatchObject({ status: "done", tools: 1, ms: 4000 });
    expect(byStage.implementing).toMatchObject({ status: "done", tools: 2, ms: 10_000 });
    expect(byStage.verifying, "the hour of waiting is not turn time; the second turn's 3 s so far are").toMatchObject({ status: "waiting", tools: 1, ms: 13_000 });
    expect(byStage.pr).toMatchObject({ status: "pending", tools: 0, ms: 0 });
  });

  test("an answer turn that parks the job in Queued keeps the stage it waited on as current, and its work counts there", () => {
    const resumed: TimelineItem = { ...at(3628), kind: "stage", from: "waiting", to: "queued", cause: "resume" as never };
    const items = [...job(), resumed, tool(3630, 3632)];
    const now = T0 + 3640_000;
    const byStage = Object.fromEntries(plan("queued", items, now).map((s) => [s.stage, s]));
    expect(byStage.queued?.status).toBe("done");
    expect(byStage.triage?.status).toBe("skipped");
    expect(byStage.implementing?.status).toBe("done");
    expect(byStage.verifying).toMatchObject({ status: "running", tools: 2 });
    expect(byStage.pr?.status).toBe("pending");
  });

  test("a job still in Queued keeps Queued as its current step while its first turn runs a tool there", () => {
    const items = [queued(0), requested(1), tool(2, null)];
    const steps = plan("queued", items, T0 + 5000);
    expect(steps[0]).toMatchObject({ stage: "queued", status: "running", calling: expect.stringMatching(/^tool /) });
    expect(steps.filter((s) => s.status === "running")).toHaveLength(1);
  });

  test("a failure after a wait still points at the stage the job stood on", () => {
    const items = [queued(0), requested(1), report(2, "implementing"), toWaiting(3, "implementing"), { ...at(4), kind: "stage", from: "waiting", to: "failed", cause: "stop" } as TimelineItem];
    const steps = plan("failed", items, T0 + 5000);
    expect(steps.find((s) => s.stage === "implementing")?.status).toBe("failed");
  });

  test("a merged job keeps the stages it never entered skipped", () => {
    const items = [queued(0), requested(1), report(2, "implementing"), { ...at(3), kind: "stage", from: "implementing", to: "merged", cause: "merged" } as TimelineItem];
    const byStage = Object.fromEntries(plan("merged", items, T0 + 5000).map((s) => [s.stage, s.status]));
    expect(byStage).toMatchObject({ queued: "done", triage: "skipped", investigating: "skipped", implementing: "done", merged: "done" });
  });

  test("the current stage names the tool call the agent is in", () => {
    const items = [queued(0), requested(1), report(2, "implementing"), tool(3, null)];
    const steps = plan("implementing", items, T0 + 5000);
    expect(steps.find((s) => s.stage === "implementing")).toMatchObject({ status: "running", calling: expect.stringMatching(/^tool /) });
  });
});

describe("the trace", () => {
  test("turn time runs to scale, split at each stage, and an hour idle between turns shrinks to a small gap", () => {
    const items = [...job(), ended(3637, TURN_2, 2)];
    const trace = traceOf(factsOf(items), T0 + 3700_000);
    expect(trace.turns).toBe(2);
    expect(trace.ms).toBe(24_000 + 10_000);
    expect(trace.bars.map((b) => [b.turn, b.stage])).toEqual([
      [1, "queued"],
      [1, "implementing"],
      [1, "verifying"],
      [2, "verifying"],
    ]);
    const [, , firstEnd, second] = trace.bars;
    expect(second!.from - firstEnd!.to, "the idle hour takes a few percent, not nearly all of the trace").toBeLessThan(0.1);
    expect(trace.bars.at(-1)!.to).toBeCloseTo(1, 5);
    expect(trace.live).toBe(false);
    expect(trace.head).toBeNull();
  });

  test("what people and the factory did shows as marks of one kind each, with the mark's own title", () => {
    const trace = traceOf(factsOf(job()), T0 + 3630_000);
    expect(trace.marks.find((m) => m.title === "Answered")?.kind).toBe("people");
    expect(trace.marks.filter((m) => m.kind === "report")).toHaveLength(2);
  });

  test("a person's stop marks their Stop and the turn it ended, never a failure", () => {
    const stop: TimelineItem = { ...at(20), kind: "control", control: { id: "c1", kind: "stop", text: null, by: "user:me", reason: "owner", phase: "applied", appliedAs: null, turn: null } };
    const turnEnd: TimelineItem = { ...at(21), kind: "turn", turn: TURN, n: 1, mark: { phase: "ended", outcome: "cancelled", text: "stopped", metering } };
    const failed: TimelineItem = { ...at(22), kind: "stage", from: "implementing", to: "failed", cause: "stop" };
    const trace = traceOf(factsOf([queued(0), requested(1), report(2, "implementing"), stop, turnEnd, failed]), T0 + 30_000);
    expect(trace.marks.map((m) => [m.kind, m.title])).toEqual([
      ["report", "Stage report"],
      ["people", "Stop"],
      ["turn_ended", "Turn 1 ended: stopped"],
    ]);
  });

  test("a running turn leaves room ahead of now, so the trace does not read as finished", () => {
    const items = [queued(0), requested(1), tool(2, null)];
    const trace = traceOf(factsOf(items), T0 + 11_000);
    expect(trace.live).toBe(true);
    expect(trace.head).toBeCloseTo(0.8, 5);
    expect(trace.bars.at(-1)).toMatchObject({ live: true, to: trace.head });
  });
});

describe("the window's starting stage", () => {
  const TURN_ID = TURN;
  let n = 0;
  const feed = (event: FeedEvent["event"], stream: FeedEvent["stream"] = "attempt"): FeedEvent => {
    n++;
    return { cursor: `200-${n}`, at: new Date(T0 + n * 1000).toISOString(), stream, attempt: stream === "job" ? null : 1, turn: stream === "job" ? null : TURN_ID, streamVersion: n, source: "web", event };
  };
  const started = (id: string): FeedEvent => feed({ type: "tool.started", payload: { call_id: id, title: id, kind: "execute", input: "ls" } });
  const events = (): FeedEvent[] => [
    feed({ type: "job.claimed", payload: { key: "d-abc", title: "Add hello.txt", repo: RepoFullName.parse("acme/web"), harness: "claude", model: null, harness_from: null, mcp_servers: null, attachments: [] } }, "job"),
    feed({ type: "turn.requested", payload: { turn_id: TURN_ID, n: 1, kind: "start", prompt: "Add hello.txt", model: null } }),
    feed({ type: "stage.reported", payload: { stage: "implementing", summary: "Writing it." } }),
    started("a"),
    started("b"),
    started("c"),
  ];

  test("a window that drops an agent's report still groups its rows under the reported stage, not under queued", () => {
    const view = foldFeed(EMPTY_VIEW, events(), { keepNewest: 2 });
    expect(view.hasOlder).toBe(true);
    expect(view.windowStage).toBe("implementing");
    expect(entriesOf(view.items, T0 + 10_000, view.windowStage).map((e) => e.stage)).toEqual(["implementing", "implementing"]);
  });

  test("the stage carries across server pages, and an older page moves the window's start back with it", () => {
    const all = events();
    const paged = foldFeed(foldFeed(EMPTY_VIEW, all.slice(0, 4), { keepNewest: 2 }), all.slice(4), { keepNewest: 2 });
    expect(paged.windowStage).toBe("implementing");
    const older = withOlder(paged, { before: paged.items[0]!.key, through: paged.cursor, items: foldFeed(EMPTY_VIEW, all.slice(0, 4)).items, hasOlder: false, windowStage: "queued" });
    expect(older.windowStage).toBe("queued");
    expect(entriesOf(older.items, T0 + 10_000, older.windowStage).filter((e) => e.heads).map((e) => e.stage), "the first turn's request joins the claim's group").toEqual(["queued", "implementing"]);
  });
});

describe("the plan and the PR badge over a window", () => {
  const TURN_ID = TURN;
  let n = 0;
  const feed = (event: FeedEvent["event"], stream: FeedEvent["stream"] = "attempt"): FeedEvent => {
    n++;
    return { cursor: `300-${n}`, at: new Date(T0 + n * 1000).toISOString(), stream, attempt: stream === "job" ? null : 1, turn: stream === "job" ? null : TURN_ID, streamVersion: n, source: "web", event };
  };
  const tools = (k: number) => Array.from({ length: k }, (_, i) => feed({ type: "tool.started", payload: { call_id: `t${n}-${i}`, title: "ls", kind: "execute", input: "ls" } }));
  const moved = (from: "verifying" | "pr", to: "pr" | "implementing", cause: "pr_result" | "changes") =>
    feed({ type: "job.stage_changed", payload: { from, to, cause, move_id: `m:${n}`, at: new Date(T0).toISOString() } }, "job");
  /** Implementing, Verifying and a PR request, then the PR stage, then a review that sends the job back to Implementing. */
  const sentBack = (): FeedEvent[] => [
    feed({ type: "job.claimed", payload: { key: "d-abc", title: "Add hello.txt", repo: RepoFullName.parse("acme/web"), harness: "claude", model: null, harness_from: null, mcp_servers: null, attachments: [] } }, "job"),
    feed({ type: "turn.requested", payload: { turn_id: TURN_ID, n: 1, kind: "start", prompt: "Add hello.txt", model: null } }),
    feed({ type: "stage.reported", payload: { stage: "implementing", summary: "Writing it." } }),
    ...tools(3),
    feed({ type: "stage.reported", payload: { stage: "verifying", summary: "Checking it." } }),
    ...tools(3),
    feed({ type: "pr.requested", payload: { title: "Add hello.txt", body: "" } }),
    moved("verifying", "pr", "pr_result"),
    moved("pr", "implementing", "changes"),
    ...tools(3),
  ];
  const statuses = (view: ReturnType<typeof foldFeed>) => Object.fromEntries(planOf(view.stage === "merged", HALT[view.stage] ?? null, view.path, view.trace, T0 + 60_000).map((s) => [s.stage, s.status]));

  test("a send-back makes the stage it returned to current, and the later stages it worked in read done earlier, even with the early rows out of the window", () => {
    const view = foldFeed(EMPTY_VIEW, sentBack(), { keepNewest: 3 });
    expect(view.hasOlder).toBe(true);
    expect(view.path).toEqual(["queued", "implementing", "verifying", "pr", "implementing"]);
    expect(statuses(view)).toEqual({ queued: "done", triage: "skipped", investigating: "skipped", implementing: "running", verifying: "revisit", pr: "revisit", merged: "pending" });
  });

  test("stages whose rows left the window stay done, not skipped", () => {
    const events = sentBack().slice(0, 9);
    const view = foldFeed(EMPTY_VIEW, events, { keepNewest: 2 });
    expect(view.items.some((item) => item.kind === "report" && item.report.stage === "implementing")).toBe(false);
    expect(statuses(view)).toMatchObject({ implementing: "done", verifying: "running" });
  });

  test("the PR badge keeps a request whose row left the window, and Show earlier changes neither the badge nor the plan", () => {
    const all = sentBack();
    const view = foldFeed(EMPTY_VIEW, all, { keepNewest: 3 });
    expect(view.items.some((item) => item.kind === "pr")).toBe(false);
    expect(prBadgeOf(view).label).toBe("Requested");
    const full = foldFeed(EMPTY_VIEW, all);
    const shown = withOlder(view, { before: view.items[0]!.key, through: view.cursor, items: full.items.slice(0, full.items.length - 3), hasOlder: false, windowStage: "queued" });
    expect(shown.items).toHaveLength(full.items.length);
    expect(prBadgeOf(shown).label).toBe("Requested");
    expect(statuses(shown)).toEqual(statuses(view));
  });
});

describe("the plan, the trace and the tool calls over every row", () => {
  const TURN_2_ID = TURN_2;
  let n = 0;
  const feed = (event: FeedEvent["event"], stream: FeedEvent["stream"] = "attempt", turn: TurnId = TURN): FeedEvent => {
    n++;
    return { cursor: `400-${n}`, at: new Date(T0 + n * 1000).toISOString(), stream, attempt: stream === "job" ? null : 1, turn: stream === "job" ? null : turn, streamVersion: n, source: "web", event };
  };
  const call = (id: string, turn: TurnId = TURN) => [
    feed({ type: "tool.started", payload: { call_id: id, title: id, kind: "execute", input: "ls" } }, "attempt", turn),
    feed({ type: "tool.finished", payload: { call_id: id, status: "completed", output: "ok", diffs: [] } }, "attempt", turn),
  ];
  /** Two turns: the first implements with five calls and asks; after many holds, the second verifies with three calls. */
  const longJob = (): FeedEvent[] => [
    feed({ type: "job.claimed", payload: { key: "d-abc", title: "Add hello.txt", repo: RepoFullName.parse("acme/web"), harness: "claude", model: null, harness_from: null, mcp_servers: null, attachments: [] } }, "job"),
    feed({ type: "turn.requested", payload: { turn_id: TURN, n: 1, kind: "start", prompt: "Add hello.txt", model: null } }),
    feed({ type: "stage.reported", payload: { stage: "implementing", summary: "Writing it." } }),
    ...["a", "b", "c", "d", "e"].flatMap((id) => call(id)),
    feed({ type: "turn.ended", payload: { turn_id: TURN, outcome: "done", last_seq: 1, cost_usd: null } }),
    ...Array.from({ length: 30 }, (_, i) => feed({ type: "driver.changed", payload: { attempt: 1, how: i % 2 === 0 ? "take_over" : "hand_back", by: "user:me", driver: i % 2 === 0 ? "user:me" : null, previous: i % 2 === 0 ? null : "user:me", note: null } } as never, "job")),
    feed({ type: "turn.requested", payload: { turn_id: TURN_2_ID, n: 2, kind: "start", prompt: "Go on", model: null } }, "attempt", TURN_2_ID),
    feed({ type: "stage.reported", payload: { stage: "verifying", summary: "Checking it." } }, "attempt", TURN_2_ID),
    ...["f", "g", "h"].flatMap((id) => call(id, TURN_2_ID)),
    feed({ type: "turn.ended", payload: { turn_id: TURN_2_ID, outcome: "done", last_seq: 1, cost_usd: null } }, "attempt", TURN_2_ID),
  ];
  const now = T0 + 120_000;
  const read = (view: ReturnType<typeof foldFeed>) => {
    const trace = traceOf(view.trace, now);
    const steps = planOf(false, null, view.path, view.trace, now);
    return { turns: trace.turns, ms: trace.ms, kinds: [...new Set(trace.marks.map((m) => m.kind))], tools: steps.map((s) => s.tools), count: steps.filter(settledStep).length };
  };

  test("a window that holds only the last rows reads the same turns, time, marks and tool calls as the whole log, before and after Show earlier", () => {
    const all = longJob();
    const whole = foldFeed(EMPTY_VIEW, all);
    const windowed = foldFeed(EMPTY_VIEW, all, { keepNewest: 6 });
    expect(windowed.hasOlder).toBe(true);
    expect(windowed.items.some((item) => item.kind === "turn" && item.n === 1)).toBe(false);
    expect(read(windowed)).toEqual(read(whole));
    expect(read(whole)).toMatchObject({ turns: 2, tools: [0, 0, 0, 5, 3, 0, 0], kinds: ["report", "people"] });
    const shown = withOlder(windowed, { before: windowed.items[0]!.key, through: windowed.cursor, items: whole.items.slice(0, whole.items.length - 6), hasOlder: false, windowStage: "queued" });
    expect(read(shown)).toEqual(read(whole));
  });

  test("the first loaded group counts its rows from where the group began, not from the first loaded row", () => {
    const windowed = foldFeed(EMPTY_VIEW, longJob(), { keepNewest: 4 });
    const entries = entriesOf(windowed.items, now, windowed.windowStage, windowed.trace.stretches);
    expect(entries[0]!.offset).toBeGreaterThan(0);
  });

  test("a retry starts the facts over, so attempt 2 counts none of attempt 1's tool calls or turns", () => {
    const retried = foldFeed(foldFeed(EMPTY_VIEW, longJob()), [
      feed({ type: "attempt.started", payload: { retry: { of: 1, by: "user:me", request_id: crypto.randomUUID(), note: null, failure: { cause: "stop", outcome: "cancelled", at: new Date(T0).toISOString() }, pr: null, spendUsd: 0, keepSandboxUntil: null } } } as never),
    ]);
    expect(read(retried)).toMatchObject({ turns: 0, tools: [0, 0, 0, 0, 0, 0, 0], kinds: [] });
  });

  test("the agent's latest message holds when its rows leave the window, and a retry starts it over", () => {
    const message = (id: string, role: "assistant" | "thought", text: string) => feed({ type: "agent.message", payload: { message_id: id, role, text } } as never);
    const head = longJob().slice(0, 3);
    const all = [
      ...head,
      message("m1", "assistant", "I created "),
      message("m1", "assistant", "hello.txt."),
      message("t1", "thought", "Done, I think."),
      ...Array.from({ length: 10 }, (_, i) => feed({ type: "driver.changed", payload: { attempt: 1, how: i % 2 === 0 ? "take_over" : "hand_back", by: "user:me", driver: i % 2 === 0 ? "user:me" : null, previous: i % 2 === 0 ? null : "user:me", note: null } } as never, "job")),
    ];
    const windowed = foldFeed(EMPTY_VIEW, all, { keepNewest: 6 });
    expect(windowed.items.some((item) => item.kind === "message")).toBe(false);
    expect(windowed.latestMessage?.text, "streamed chunks join, and a thought is not a message").toBe("I created hello.txt.");
    const retry = feed({ type: "attempt.started", payload: { retry: { of: 1, by: "user:me", request_id: crypto.randomUUID(), note: null, failure: { cause: "stop", outcome: "cancelled", at: new Date(T0).toISOString() }, pr: null, spendUsd: 0, keepSandboxUntil: null } } } as never);
    const retried = foldFeed(windowed, [retry], { keepNewest: 6 });
    expect(retried.latestMessage).toBeNull();
    expect(foldFeed(retried, [message("m2", "assistant", "Attempt 2 says hi.")], { keepNewest: 6 }).latestMessage?.text).toBe("Attempt 2 says hi.");
  });

  test("a call that finished after its row left the window is no longer the one the agent is in", () => {
    const start = longJob().slice(0, 3);
    const [started] = call("z");
    const [other] = call("y");
    const finished = feed({ type: "tool.finished", payload: { call_id: "z", status: "completed", output: "ok", diffs: [] } });
    const view = foldFeed(foldFeed(EMPTY_VIEW, [...start, started!], { keepNewest: 1 }), [other!], { keepNewest: 1 });
    expect(view.items.map((item) => item.kind === "tool" && item.callId)).toEqual(["y"]);
    expect(view.trace.calling.map((c) => c.title)).toEqual(["z", "y"]);
    expect(foldFeed(view, [finished], { keepNewest: 1 }).trace.calling.map((c) => c.title)).toEqual(["y"]);
  });
});

describe("the plan's steps and count", () => {
  test("the count is out of every step and holds when a resumed turn reports an earlier stage again", () => {
    const before = [queued(0), requested(1), report(2, "implementing"), tool(3, 4), report(5, "verifying"), tool(6, 8), ended(10)];
    const again = [...before, requested(20, TURN_2, 2), { ...at(21), kind: "report", turn: TURN_2, report: { stage: "implementing", summary: "Fixing it." } } as TimelineItem];
    const now = T0 + 25_000;
    const first = plan("waiting", before, now);
    const second = plan("implementing", again, now);
    expect(first.filter(settledStep)).toHaveLength(4);
    expect(second.filter(settledStep), "Verifying keeps its work as done earlier").toHaveLength(4);
    expect(second.find((s) => s.stage === "verifying")).toMatchObject({ status: "revisit", tools: 1 });
  });

  test("a person's stop halts the current step as stopped, not failed", () => {
    const items = [queued(0), requested(1), report(2, "implementing")];
    const steps = planOf(false, "stopped", walk(items), factsOf(items), T0 + 5000);
    expect(steps.find((s) => s.stage === "implementing")?.status).toBe("stopped");
  });
});

describe("groups over attempts and turns", () => {
  test("a group cut inside an earlier attempt starts at its first loaded row, never at a current-attempt stretch", () => {
    const earlier = [tool(100, 101), tool(105, 106)];
    const attempt: TimelineItem = { ...at(200), kind: "attempt", n: 2, by: "user:me", note: null, failure: "stop", outcome: null, pr: null };
    const current = [attempt, requested(201, TURN_2, 1), report(205, "implementing")];
    const entries = entriesOf([...earlier, ...current], T0 + 300_000, "implementing", factsOf(current).stretches);
    expect(entries.slice(0, 2).map((e) => e.offset)).toEqual([0, 5000]);
    expect(entries[2]).toMatchObject({ heads: true, offset: 0 });
  });
});
