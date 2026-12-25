import { describe, expect, test } from "bun:test";
import { ANSWER_TEXT_MAX, AttemptNumber, briefOf, composeTurnPrompt, NOTE_MAX, ORIGIN_TASK_MAX, REPORTED_STAGES, PROMPT_MAX, SCREENSHOT_CAPTION_MAX, SCREENSHOT_LIMITS, ScreenshotName } from "@factory/core";
import * as agent from "./agent";
import type { EventSpec } from "./define";
import * as factory from "./factory";
import { ID_MAX, MESSAGE_PART_MAX, PATH_MAX, PREVIEW_MAX, SUMMARY_MAX, TEXT_MAX, TITLE_MAX } from "./limits";
import { encodeLine, MAX_LINE_BYTES } from "./line";
import { type AgentEvent, ATTEMPT_SCOPE, EVENT_SPECS, FACTORY_SPECS, LINE_SPECS, specFor, TURN_SPECS } from "./registry";

const isSpec = (value: unknown): value is EventSpec =>
  typeof value === "object" && value !== null && "type" in value && "stream" in value && "payload" in value && "version" in value;
const exported = [...Object.values(agent), ...Object.values(factory)].filter(isSpec);

describe("event registry", () => {
  test("every exported spec is registered, once", () => {
    expect(exported.length).toBeGreaterThan(0);
    for (const spec of exported) expect(EVENT_SPECS.filter((s) => s === spec)).toHaveLength(1);
    expect(EVENT_SPECS).toHaveLength(exported.length);
  });

  test("types are unique and specFor finds each", () => {
    const types = EVENT_SPECS.map((spec) => spec.type);
    expect(new Set(types).size).toBe(types.length);
    for (const spec of EVENT_SPECS) expect(specFor(spec.type)).toBe(spec);
  });

  test("lines carry turn events only, and never line.rejected", () => {
    for (const spec of TURN_SPECS) expect(spec.stream).toBe("turn");
    expect(LINE_SPECS.map((spec) => spec.type)).not.toContain("line.rejected");
    for (const spec of FACTORY_SPECS) expect(spec.stream).not.toBe("turn");
  });
});

describe("the attempt rule", () => {
  test("a stored attempt.started {}, a control.requested with no attempt and an effect.started with no job_attempt still parse, as attempt 1", () => {
    expect(factory.attemptStarted.payload.parse({})).toEqual({});
    const control = { control_id: "1795000000000-stop-abcdefgh", kind: "stop", text: null, reason: "owner", by: "jan", request_id: "3f1c2a8e-0000-4000-8000-000000000001" };
    expect(factory.attemptOf(factory.controlRequested.payload.parse(control).attempt)).toBe(1 as never);
    const effect = { op: "pr_comment", id: "comment:linear:FAC-1:12:decided", number: 12, event: "decided", cause: "c" };
    const started = factory.effectStarted.payload.parse({ effect_id: effect.id, args: effect, attempt: 3, run_id: "trn-1", lease_until: "2026-11-29T10:00:00.000Z" });
    expect(factory.attemptOf(started.job_attempt), "effect.started's attempt is the try number, not the job attempt").toBe(1 as never);
    expect(factory.controlRequested.payload.parse({ ...control, attempt: 2 }).attempt).toBe(2 as never);
  });

  test("a control.requested stop for a recipe that landed parses beside every older reason", () => {
    const control = { control_id: "1795000000000-stop-abcdefgh", kind: "stop", text: null, by: "factory", request_id: "3f1c2a8e-0000-4000-8000-000000000001" };
    for (const reason of ["owner", "pr_closed", "source", "recipe_landed"]) expect(factory.controlRequested.payload.parse({ ...control, reason }).reason).toBe(reason as never);
  });

  test("every job-stream type has an ATTEMPT_SCOPE row, and no other type has one", () => {
    const jobTypes = FACTORY_SPECS.filter((spec) => spec.stream === "job").map((spec) => spec.type);
    expect(Object.keys(ATTEMPT_SCOPE).sort()).toEqual([...jobTypes].sort());
  });

  test("a turn.ended stored before end reasons still parses, with none, and a frozen sandbox keeps its reason", () => {
    const ended = { turn_id: "trn_1", outcome: "failed_sandbox", last_seq: 4, cost_usd: null };
    expect(factory.turnEnded.payload.parse(ended).reason ?? null).toBeNull();
    expect(factory.turnEnded.payload.parse({ ...ended, reason: "frozen" }).reason).toBe("frozen");
    expect(factory.turnEnded.payload.safeParse({ ...ended, reason: "slow" }).success).toBe(false);
  });

  test("an answer.recorded stored before sandbox sizes still parses, and a size goes only with an option of the sandbox question", () => {
    const answer = { question_id: "q:trn_1:sandbox", option: 0, text: "", by: "user:owner", request_id: "3f1c2a8e-0000-4000-8000-000000000001" };
    expect(factory.answerRecorded.payload.parse(answer).sandbox_plan).toBeUndefined();
    expect(factory.answerRecorded.payload.parse({ ...answer, question_id: "q:trn_1:2" }).sandbox_plan).toBeUndefined();
    expect(factory.answerRecorded.payload.parse({ ...answer, sandbox_plan: "8c-16g" }).sandbox_plan).toBe("8c-16g");
    expect(factory.answerRecorded.payload.parse({ ...answer, sandbox_plan: "8c-16g", option: 1 }).option, "migrate is the second option when offered; recordAnswer reads the label").toBe(1);
    expect(factory.answerRecorded.payload.parse({ ...answer, option: 3 }).option, "four options when the agent asked").toBe(3);
    expect(factory.answerRecorded.payload.safeParse({ ...answer, option: 4 }).success).toBe(false);
    expect(factory.answerRecorded.payload.safeParse({ ...answer, sandbox_plan: "8c-16g", option: null, text: "upgrade" }).success).toBe(false);
    expect(factory.answerRecorded.payload.safeParse({ ...answer, sandbox_plan: "8c-16g", question_id: "q:trn_1:pr" }).success).toBe(false);
    expect(factory.answerRecorded.payload.safeParse({ ...answer, sandbox_plan: "3c-6g" }).success).toBe(false);
  });

  test("a turn.ended keeps the agent_request reason", () => {
    expect(factory.turnEnded.payload.parse({ turn_id: "trn_1", outcome: "done", last_seq: 4, cost_usd: null, reason: "agent_request" }).reason).toBe("agent_request");
  });

  test("a checkpoint.pushed stored before slice 5 still parses, without base_sha, worktree names or paths", () => {
    const wip = { branch: "factory/d-abc-wip-feature", sha: "b".repeat(40), files: 2 };
    const old = { turn_id: "trn_1", branch: "factory/d-abc-wip", sha: "a".repeat(40), tree_sha: "c".repeat(40), files: 3, worktrees: [wip] };
    const parsed = factory.checkpointPushed.payload.parse(old);
    expect([parsed.base_sha, parsed.worktrees[0]?.name, parsed.worktrees[0]?.path]).toEqual([undefined, undefined, undefined]);
    const now = factory.checkpointPushed.payload.parse({ ...old, base_sha: "d".repeat(40), worktrees: [{ ...wip, name: "feature", path: "/workspace/d-abc/.worktrees/feature" }] });
    expect(now).toMatchObject({ base_sha: "d".repeat(40), worktrees: [{ name: "feature", path: "/workspace/d-abc/.worktrees/feature" }] });
    expect(factory.checkpointPushed.payload.safeParse({ ...old, base_sha: "main" }).success).toBe(false);
  });

  test("an attempt.started retry carries a migrate only beside its upgrade, and one stored before slice 5 has neither", () => {
    const retry = {
      of: 1,
      by: "user:owner",
      request_id: "3f1c2a8e-0000-4000-8000-000000000001",
      note: null,
      failure: { cause: "sandbox", outcome: "done", at: "2026-12-26T10:00:00.000Z" },
      pr: null,
      spendUsd: 0,
      keepSandboxUntil: "2026-12-29T10:00:00.000Z",
      upgrade: { from: "2c-4g", to: "4c-8g" },
    };
    const migrate = {
      at: "2026-12-26T09:50:00.000Z",
      base_sha: "d".repeat(40),
      main: { branch: "factory/d-abc-wip", sha: "a".repeat(40) },
      worktrees: [{ branch: "factory/d-abc-wip-feature", sha: "b".repeat(40), name: "feature", path: "/workspace/d-abc/.worktrees/feature" }],
    };
    expect(factory.attemptStarted.payload.parse({ retry }).retry?.migrate).toBeUndefined();
    const agentAsked = { ...retry, upgrade: { ...retry.upgrade, cause: "agent_request", reason: "out of memory" }, migrate };
    expect(factory.attemptStarted.payload.parse({ retry: agentAsked }).retry).toMatchObject({ upgrade: { cause: "agent_request" }, migrate: { base_sha: "d".repeat(40) } });
    const { upgrade: _, ...noUpgrade } = agentAsked;
    expect(factory.attemptStarted.payload.safeParse({ retry: noUpgrade }).success, "a migrate is an upgrade's").toBe(false);
  });

  test("a workspace.prepared stored before migrates has no restore, and a restore lists every saved worktree", () => {
    const prepared = { path: "/workspace/d-abc", base_sha: "d".repeat(40), mode: "clone" };
    expect(factory.workspacePrepared.payload.parse(prepared).restore).toBeUndefined();
    const restore = { main: "restored", worktrees: [{ name: "feature", path: "/workspace/d-abc/.worktrees/feature", restored: true }, { name: "x", path: "/tmp/x", restored: false, why: "outside_workspace" }] };
    expect(factory.workspacePrepared.payload.parse({ ...prepared, restore }).restore).toEqual(restore as never);
    expect(factory.workspacePrepared.payload.safeParse({ ...prepared, restore: { ...restore, worktrees: [{ name: "x", path: "/tmp/x", restored: false }] } }).success, "a skip says why").toBe(false);
  });

  test("a larger_sandbox.requested needs a reason that is not blank", () => {
    expect(agent.largerSandboxRequested.payload.parse({ reason: "tsc runs out of memory" })).toEqual({ reason: "tsc runs out of memory" });
    expect(agent.largerSandboxRequested.payload.safeParse({ reason: "  " }).success).toBe(false);
    expect(agent.largerSandboxRequested.payload.safeParse({ reason: "x".repeat(SUMMARY_MAX + 1) }).success).toBe(false);
    expect(agent.LargerSandboxRequest.safeParse({ reason: "x", faster: true }).success).toBe(false);
  });

  test("a sandbox.reserved stored before recipes still parses, with no pinned recipe", () => {
    expect(factory.sandboxReserved.payload.parse({ name: "fx-old" }).recipe_hash ?? null).toBeNull();
    expect(factory.sandboxReserved.payload.parse({ name: "fx-new", recipe_hash: "a".repeat(64) }).recipe_hash).toBe("a".repeat(64) as never);
    expect(() => factory.sandboxReserved.payload.parse({ name: "fx-bad", recipe_hash: "nope" })).toThrow();
  });

  test("a pr.observed with a pending Bugbot parses, and a Bugbot state an older build cannot read is refused", () => {
    const observation = {
      number: 7, state: "open", draft: false, headSha: "a".repeat(40), baseRef: "main", author: "marshal-factory[bot]", mergedSha: null, mergedBy: null, mergeable: "mergeable",
      checks: { kind: "read", value: { kind: "success", names: ["test"] } }, bugbot: { state: "pending" }, reviews: [], files: [], filesTruncated: false,
    };
    const old = factory.prObserved.payload.parse({ attempt: 1, fingerprint: "0".repeat(16), head_owned: true, observation });
    expect(old.observation.bugbot).toEqual({ state: "pending" });
    expect(() => factory.prObserved.payload.parse({ attempt: 1, fingerprint: "0".repeat(16), head_owned: true, observation: { ...observation, bugbot: { state: "absent" } } })).toThrow();
  });

  test("a repo.policy_changed stored before the Bugbot requirement still parses, and a change of only the requirement is one change", () => {
    const by = "user:owner1";
    const request_id = "6f1c7a52-3c1b-4c8e-9a43-0f3e8a2b5d10";
    const old = factory.repoPolicyChanged.payload.parse({ by, request_id, changes: { autonomy: { from: "auto", to: "trial" } } });
    expect(old.changes.require_bugbot).toBeUndefined();
    expect(factory.repoPolicyChanged.payload.parse({ by, request_id, changes: { require_bugbot: { from: false, to: true } } }).changes).toEqual({ require_bugbot: { from: false, to: true } });
    expect(() => factory.repoPolicyChanged.payload.parse({ by, request_id, changes: { require_bugbot: { from: "off", to: "on" } } })).toThrow();
  });

  test("a sandbox.attached and a turn.started stored before credentials were recorded still parse, with none", () => {
    expect(factory.sandboxAttached.payload.parse({ name: "fx-old", sandbox_id: "sbx-1", snapshot_id: "snp-1" }).credential ?? null).toBeNull();
    expect(factory.sandboxAttached.payload.parse({ name: "fx-new", sandbox_id: "sbx-1", snapshot_id: "snp-1", credential: "subscription" }).credential).toBe("subscription");
    const started = { turn_id: "turn_1", run_id: "trn-1", sandbox_id: "sbx-1", deadline: "2026-11-29T10:00:00.000Z" };
    expect(factory.turnStarted.payload.parse(started).credential ?? null).toBeNull();
    expect(factory.turnStarted.payload.parse({ ...started, credential: "proxy" }).credential).toBe("proxy");
    expect(() => factory.turnStarted.payload.parse({ ...started, credential: "borrowed" })).toThrow();
  });

  test("a job.claimed stored before harness provenance parses with none, and an unknown provenance is refused", () => {
    const claim = { key: "d-abc", title: "Fix the footer", repo: "acme/web" };
    expect(factory.jobClaimed.payload.parse(claim).harness_from).toBeNull();
    expect(factory.jobClaimed.payload.parse({ ...claim, harness_from: "label" }).harness_from).toBe("label");
    expect(() => factory.jobClaimed.payload.parse({ ...claim, harness_from: "guessed" })).toThrow();
  });

  test("a job.claimed stored before the MCP pick parses as every server, and a pick keeps its names", () => {
    const claim = { key: "d-abc", title: "Fix the footer", repo: "acme/web" };
    expect(factory.jobClaimed.payload.parse(claim).mcp_servers).toBeNull();
    expect(factory.jobClaimed.payload.parse({ ...claim, mcp_servers: [] }).mcp_servers).toEqual([]);
    expect(factory.jobClaimed.payload.parse({ ...claim, mcp_servers: ["docs", "linear"] }).mcp_servers).toEqual(["docs", "linear"] as never);
    expect(() => factory.jobClaimed.payload.parse({ ...claim, mcp_servers: ["Not A Name"] })).toThrow();
  });

  test("a job.claimed stored before attachments parses with none, and one with files keeps them", () => {
    const claim = { key: "d-abc", title: "Fix the footer", repo: "acme/web" };
    const file = { name: "mock.png", media_type: "image/png", bytes: 1_024, sha256: "a".repeat(64) };
    expect(factory.jobClaimed.payload.parse(claim).attachments).toEqual([]);
    expect(factory.jobClaimed.payload.parse({ ...claim, attachments: [file] }).attachments).toEqual([file] as never);
    expect(() => factory.jobClaimed.payload.parse({ ...claim, attachments: [{ ...file, name: "../mock.png" }] })).toThrow();
    expect(() => factory.jobClaimed.payload.parse({ ...claim, attachments: [file, file] })).toThrow();
  });

  test("a writer stamps no attempt on attempt 1, so its rows parse on a build older than the attempt rule", () => {
    expect(factory.attemptIfLater(1 as never)).toBeUndefined();
    expect(factory.attemptIfLater(2 as never)).toBe(2 as never);
  });
});

const wide = (n: number) => "ü".repeat(n);
const id = wide(ID_MAX);
const largest: AgentEvent[] = [
  { type: "session.ready", payload: { harness: "claude", harness_version: id, session_id: id, resumed: true, mode: id } },
  { type: "prompt.sent", payload: { input_id: id, source: "steer", text: wide(TEXT_MAX) } },
  { type: "agent.message", payload: { message_id: id, part: Number.MAX_SAFE_INTEGER, role: "thought", text: wide(MESSAGE_PART_MAX) } },
  { type: "agent.plan", payload: { entries: Array.from({ length: 50 }, () => ({ content: wide(TITLE_MAX), status: "in_progress" as const })) } },
  { type: "tool.started", payload: { call_id: id, title: wide(TITLE_MAX), kind: id, input: wide(PREVIEW_MAX) } },
  {
    type: "tool.finished",
    payload: {
      call_id: id,
      status: "completed",
      output: wide(PREVIEW_MAX),
      diffs: Array.from({ length: 50 }, () => ({ path: wide(PATH_MAX), added: Number.MAX_SAFE_INTEGER, removed: Number.MAX_SAFE_INTEGER })),
    },
  },
  { type: "permission.decided", payload: { call_id: id, title: wide(TITLE_MAX), decision: "allow", reason: wide(TITLE_MAX) } },
  {
    type: "stage.reported",
    payload: { stage: "waiting", summary: wide(SUMMARY_MAX), question: { text: wide(SUMMARY_MAX), options: [wide(TITLE_MAX), wide(TITLE_MAX), wide(TITLE_MAX)] } },
  },
  {
    type: "pr.requested",
    payload: {
      title: wide(200),
      body: wide(TEXT_MAX),
      assessment: {
        recommendation: "handover",
        interpretation: wide(2000),
        assumptions: Array.from({ length: 12 }, () => wide(500)),
        confidence: { confident: false, reason: wide(1000) },
        notes: wide(2000),
      },
      screenshots: Array.from({ length: SCREENSHOT_LIMITS.count }, (_, i) => ({ file: ScreenshotName.parse(`${i}${"a".repeat(95)}.png`), caption: wide(SCREENSHOT_CAPTION_MAX) })),
    },
  },
  { type: "larger_sandbox.requested", payload: { reason: wide(SUMMARY_MAX) } },
  { type: "agent.usage", payload: { session_cost_usd: Number.MAX_VALUE, context_used: Number.MAX_SAFE_INTEGER, context_size: Number.MAX_SAFE_INTEGER } },
  { type: "control.received", payload: { control_id: id, control: "cancel" } },
  { type: "driver.notice", payload: { level: "error", code: id, message: wide(SUMMARY_MAX) } },
  {
    type: "driver.finished",
    payload: {
      stop: "max_turn_requests",
      stopped_by: id,
      tokens: { input: Number.MAX_SAFE_INTEGER, output: Number.MAX_SAFE_INTEGER, cache_read: Number.MAX_SAFE_INTEGER, cache_write: Number.MAX_SAFE_INTEGER },
      error: wide(SUMMARY_MAX),
    },
  },
];

describe("line size", () => {
  test("the largest legal payload of every line spec, all escaped to 6 bytes a unit, encodes under MAX_LINE_BYTES", () => {
    expect(largest.map((event) => event.type).sort()).toEqual(LINE_SPECS.map((spec) => spec.type).sort());
    for (const event of largest) expect(encodeLine(Number.MAX_SAFE_INTEGER, new Date(), event).length).toBeLessThan(MAX_LINE_BYTES);
  });

  test("every reported stage but waiting is a plain report", () => {
    for (const stage of REPORTED_STAGES.filter((s) => s !== "waiting")) expect(agent.StageReport.safeParse({ stage, summary: "s" }).success).toBe(true);
  });
});

describe("pr.requested", () => {
  const request = { title: "Add hello", body: "b", assessment: { recommendation: "merge", interpretation: "Add hello.txt.", assumptions: [], confidence: { confident: true } } };

  test("a request stored before screenshots still parses, and one with claims keeps them", () => {
    expect<unknown>(agent.PrRequest.parse(request)).toEqual(request);
    const claimed = { ...request, screenshots: [{ file: "home.png", caption: "The home page" }] };
    expect<unknown>(agent.PrRequest.parse(claimed)).toEqual(claimed);
  });

  test("refuses a claim that names a path", () => {
    expect(agent.PrRequest.safeParse({ ...request, screenshots: [{ file: "../home.png", caption: "x" }] }).success).toBe(false);
  });
});

describe("pr.opened", () => {
  const base = { turn_id: "dashboard_0f0f.1.1", number: 7, url: "https://github.com/o/r/pull/7", head_sha: "a".repeat(40) };
  const opened = (url: string) => factory.prOpened.payload.safeParse({ ...base, url });
  const shot = { file: "home.png", caption: "The home page", blob_sha: "b".repeat(40), sha256: "c".repeat(64), bytes: 70, width: 1280, height: 800 };
  const evidence = { ref: `refs/factory/evidence/dashboard_0f0f.1.1/${"d".repeat(40)}`, commit_sha: "d".repeat(40), shots: [shot], rejected: [{ file: "big.png", reason: "too_large" }] };

  test("a row stored before screenshots still parses, and one with evidence keeps it", () => {
    expect<unknown>(factory.prOpened.payload.parse(base)).toEqual(base);
    expect<unknown>(factory.prOpened.payload.parse({ ...base, evidence })).toEqual({ ...base, evidence });
  });

  test("evidence where nothing was stored keeps only the rejected files", () => {
    const refused = { ref: null, commit_sha: null, shots: [], rejected: [{ file: "home.png", reason: "store_refused" }] };
    expect<unknown>(factory.prOpened.payload.parse({ ...base, evidence: refused })).toEqual({ ...base, evidence: refused });
  });

  test.each([
    ["a ref outside refs/factory/evidence", { ...evidence, ref: `refs/heads/main/${"d".repeat(40)}` }],
    ["a ref named for the turn alone", { ...evidence, ref: "refs/factory/evidence/dashboard_0f0f.1.1" }],
    ["a ref named for another commit", { ...evidence, ref: `refs/factory/evidence/dashboard_0f0f.1.1/${"e".repeat(40)}` }],
    ["a ref whose turn is not a turn id", { ...evidence, ref: `refs/factory/evidence/../main/${"d".repeat(40)}` }],
    ["a reason outside the list", { ...evidence, rejected: [{ file: "big.png", reason: "nope" }] }],
    ["a file both stored and rejected", { ...evidence, rejected: [{ file: "home.png", reason: "secret" }] }],
    ["shots without the commit that holds them", { ...evidence, ref: null, commit_sha: null }],
    ["a ref without a commit", { ...evidence, shots: [], commit_sha: null }],
    ["more files than a claim may name", { ...evidence, rejected: ["1", "2", "3", "4", "5", "6"].map((n) => ({ file: `${n}.png`, reason: "missing" })) }],
  ])("refuses evidence with %s", (_, bad) => {
    expect(factory.prOpened.payload.safeParse({ ...base, evidence: bad }).success).toBe(false);
  });

  test("keeps an https link to the pull request", () => {
    expect(opened("https://github.com/o/r/pull/7").success).toBe(true);
  });

  test.each(["javascript:alert(1)", "data:text/html,hi", "http://github.com/o/r/pull/7", "vbscript:x"])("refuses %p, which the dashboard would render as a link", (url) => {
    expect(opened(url).success).toBe(false);
  });
});

test("TASK_MAX is TEXT_MAX less the longest wrapper, conflict's, around the short preamble that points at the factory skill", () => {
  expect(factory.TASK_MAX).toBe(15_599);
});

test("a retried attempt's start prompt fits a start turn: PROMPT_MAX is at most TASK_MAX", () => {
  expect(PROMPT_MAX).toBeLessThanOrEqual(factory.TASK_MAX);
});

describe("an answer prompt at the schema maxima fits a turn", () => {
  const lines = (n: number) => "a\n".repeat(n / 2);
  const two = AttemptNumber.parse(2);
  const record = {
    of: AttemptNumber.parse(1),
    by: "user:u1",
    request_id: "11111111-1111-4111-8111-111111111111",
    note: lines(NOTE_MAX),
    failure: { cause: "stop", outcome: "cancelled", at: "2026-11-26T10:00:00.000Z" },
    pr: { number: 12, url: `https://github.com/acme/web/pull/${"9".repeat(250)}`, closedBy: "factory" },
    spendUsd: 3.5,
    keepSandboxUntil: "2026-11-29T10:00:00.000Z",
  } as const;
  const first = { n: AttemptNumber.parse(1), branch: "factory/d-abc", retry: null };
  const retried = { n: two, branch: "factory/d-abc-a2", retry: briefOf(record, two, "d-abc") };
  const agentAsked = { source: "agent", text: lines(SUMMARY_MAX), options: [lines(TITLE_MAX), lines(TITLE_MAX), lines(TITLE_MAX)] } as const;
  const factoryAsked = { source: "factory", text: lines(SUMMARY_MAX), options: [] } as const;

  test.each([
    ["attempt 1", "agent", first, agentAsked],
    ["attempt 1", "factory", first, factoryAsked],
    ["a retried attempt", "agent", retried, agentAsked],
    ["a retried attempt", "factory", retried, factoryAsked],
  ] as const)("%s, %s question", (_, __, attempt, question) => {
    const job = { task: lines(ORIGIN_TASK_MAX * 2), branch: attempt.branch, attempt };
    const prompt = composeTurnPrompt({ kind: "answer", question, answer: { option: question.source === "agent" ? 2 : null, text: lines(ANSWER_TEXT_MAX) }, job });
    expect(prompt.length, "TASK_MAX is turn.requested's prompt limit less the answer wrapper").toBeLessThanOrEqual(factory.TASK_MAX);
    expect(prompt).toContain("git status and git log first");
    expect(prompt).toEndWith("report waiting with one more concrete question.");
  });
});
