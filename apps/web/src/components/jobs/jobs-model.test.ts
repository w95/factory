import { type BoardCard, type CardCi, JobId, listGroupOf, QuestionId, NO_JOB_SPEND, RepoFullName, type Stage, TurnId } from "@factory/core";
import { describe, expect, test } from "bun:test";
import { statusOf } from "./job-status";
import { boardColumnsOf, cardBeside, type ListedJob, type ListFilters, type LiveBoard, listRowOf, livePage, type PageRead, rememberCards, shownCards, TERMINAL_LIMIT } from "./jobs-model";
import { jobsHref, jobsLocationOf } from "./jobs-url";

const AT = new Date("2026-12-01T12:00:00Z");
let n = 0;
const id = () => JobId.parse(`dashboard:00000000-0000-4000-8000-${String(++n).padStart(12, "0")}`);

const card = (over: Partial<BoardCard> = {}): BoardCard => ({
  id: id(),
  key: "d-key",
  title: "A job",
  harness: "claude",
  model: null,
  repo: RepoFullName.parse("acme/web"),
  stage: "implementing",
  stageAt: AT,
  claimedAt: AT,
  claimTx: "1",
  lastActivityAt: AT,
  stageCause: null,
  stageEventId: null,
  dismissedItem: null,
  memoryLimitNote: null,
  prDispatched: false,
  driver: null,
  attempt: 1,
  spend: NO_JOB_SPEND,
  pr: null,
  live: null,
  attention: null,
  ci: null,
  evidence: null,
  acts: { stage: "implementing", attempt: 1, stopRequested: false, prState: null, decision: null, merging: null, watch: null, retryOpen: false, dismissible: null, turns: 1, live: false, pushing: false, question: false, driver: null, commandOpen: false, commandsUnpushed: 0, sandbox: "none" },
  ...over,
});

const listed = (stage: Stage, archived = false): ListedJob => ({
  id: id(),
  key: "d-key",
  title: `${stage} job`,
  repo: RepoFullName.parse("acme/web"),
  harness: "claude",
  model: null,
  stage,
  archivedAt: archived ? AT : null,
  interrupted: false,
  claimedAt: AT,
  lastActivityAt: AT,
  spend: NO_JOB_SPEND,
});

describe("statusOf", () => {
  test("a question reads Question on both the chip and the card line, never the question's sentence", () => {
    const status = statusOf(card({ stage: "waiting", attention: { kind: "question", id: QuestionId.parse("q:turn_a:pr"), text: "No PR: the workspace has no GitHub remote.", options: [] } }));
    expect(status).toEqual({ label: "Question", line: "Question", tone: "primary", busy: false });
  });

  test("what needs the owner wins over CI, and CI over the recipe's checks", () => {
    const failedCi: CardCi = { state: "failed", names: ["test"] };
    const evidence = { text: "Checks failed at abc1234 · 1/2 checks", tone: "destructive" } as const;
    expect(statusOf(card({ attention: { kind: "slot" }, ci: failedCi, evidence }))?.label).toBe("Waiting for a slot");
    expect(statusOf(card({ ci: failedCi, evidence }))?.line).toBe("CI failed · test");
    expect(statusOf(card({ evidence }))).toEqual({ label: "Checks failed", line: "Checks failed at abc1234 · 1/2 checks", tone: "error", busy: false });
  });

  test("a running turn with nothing else to say reads Working, and an idle job has no chip", () => {
    expect(statusOf(card({ live: { kind: "start", state: "running", since: AT } }))).toEqual({ label: "Working", line: "Working", tone: "secondary", busy: true });
    expect(statusOf(card())).toBeNull();
  });

  test("a failing or stale recipe check outranks a passing or running CI, since the list chip is the only status", () => {
    const failed = { text: "Checks failed at abc1234 · 1/2 checks", tone: "destructive" } as const;
    const stale = { text: "Not verified at head", tone: "warning" } as const;
    const verified = { text: "Verified at abc1234 · 2/2 checks", tone: "success" } as const;
    expect(statusOf(card({ ci: { state: "passed" }, evidence: failed }))).toEqual({ label: "Checks failed", line: failed.text, tone: "error", busy: false });
    expect(statusOf(card({ ci: { state: "running" }, evidence: stale }))?.label).toBe("Not verified");
    expect(statusOf(card({ ci: { state: "passed" }, evidence: verified }))?.label).toBe("CI passed");
    expect(statusOf(card({ ci: { state: "failed", names: [] }, evidence: failed }))?.label).toBe("CI failed");
  });

  test("a running turn on a job still in Queued reads Starting, so the Queued column never says Working", () => {
    const live = { kind: "start" as const, state: "running" as const, since: AT };
    expect(statusOf(card({ stage: "queued", live }))?.label).toBe("Starting");
    expect(statusOf(card({ stage: "triage", live }))?.label).toBe("Working");
  });

  test("an interrupted turn is a short label, not the sentence", () => {
    expect(statusOf(card({ attention: { kind: "interrupted", turn: TurnId.parse("turn_a") } }))?.line).toBe("Interrupted");
  });
});

describe("the live first page", () => {
  const at = (seconds: number) => new Date(AT.getTime() + seconds * 1_000);
  const NONE = { waiting: 0, active: 0, failed: 0, merged: 0, archived: 0 };
  // The read saw every transaction below 100 and 101; 100 was still running, and 102 on started after it.
  const SNAPSHOT = "100:102:100";
  const ALL: ListFilters = { group: null, repo: null, harness: null, model: null, source: null, period: null };
  const read = (rows: ListedJob[], counts: Partial<typeof NONE> = {}, first = true, boundary: PageRead["boundary"] = null): PageRead => ({ rows, counts: { ...NONE, ...counts }, snapshot: SNAPSHOT, first, boundary });
  // Later pages exist, and the first page's window ends an hour before AT.
  const WINDOW = { claimedAt: at(-3_600), id: "dashboard:00000000-0000-4000-8000-000000000000" };
  const board = (atRead: BoardCard[], now: BoardCard[] = atRead): LiveBoard => ({ atRead: rememberCards(new Map(), atRead), now: rememberCards(new Map(), now) });
  const shape = (page: ReturnType<typeof livePage>) => page.groups.map((g) => [g.group, g.rows.map((row) => row.title), g.count]);

  test("groups run Needs you, Active, Failed, Merged, Archived, each sorted newest claim first, with the read's totals", () => {
    const jobs = [{ ...listed("implementing"), title: "older active", claimedAt: at(1) }, listed("waiting"), listed("failed", true), { ...listed("queued"), title: "newer active", claimedAt: at(2) }, listed("merged")];
    expect(shape(livePage(read(jobs, { waiting: 1, active: 40, merged: 3, archived: 7 }), board([]), ALL))).toEqual([
      ["waiting", ["waiting job"], 1],
      ["active", ["newer active", "older active"], 40],
      ["merged", ["merged job"], 3],
      ["archived", ["failed job"], 7],
    ]);
  });

  test("a card the feed sent before the read never pulls a row's last activity back, and a newer one moves it forward", () => {
    const job = { ...listed("implementing"), lastActivityAt: new Date(AT.getTime() + 60_000) };
    expect(listRowOf(job, card({ id: job.id, lastActivityAt: AT })).lastActivityAt).toEqual(job.lastActivityAt);
    const later = new Date(AT.getTime() + 120_000);
    expect(listRowOf(job, card({ id: job.id, lastActivityAt: later })).lastActivityAt).toEqual(later);
  });

  test("a failed row is marked stopped only when a person stopped it", () => {
    const job = listed("failed");
    expect(listRowOf(job, card({ id: job.id, stage: "failed", stageCause: "stop" })).stopped).toBe(true);
    expect(listRowOf(job, card({ id: job.id, stage: "failed", stageCause: "turn_failed" })).stopped).toBe(false);
    expect(listRowOf(job, undefined).stopped).toBe(false);
  });

  test("a job on the board takes its live stage and moves group; a card that leaves the board keeps its last stage", () => {
    const job = listed("implementing");
    const answered = card({ id: job.id, stage: "waiting", title: job.title });
    const now = rememberCards(rememberCards(new Map(), [answered]), []);
    const page = livePage(read([job], { active: 5 }), { atRead: new Map(), now }, ALL);
    expect(shape(page)).toEqual([["waiting", ["implementing job"], 1]]);
  });

  test("with a stage filter, rows that moved out leave, and a page whose rows all left says so", () => {
    const first = listed("implementing");
    const second = listed("queued");
    const moved = board([], [card({ id: first.id, stage: "waiting" }), card({ id: second.id, stage: "merged" })]);
    expect(livePage(read([first, second]), moved, { ...ALL, group: "active" })).toEqual({ groups: [], total: 0, movedOut: true });
    expect(livePage(read([]), moved, { ...ALL, group: "active" }).movedOut).toBe(false);
  });

  test("an older job that becomes waiting shows in Needs you, and leaves the Active count it was counted in", () => {
    const old = card({ title: "old job", stage: "implementing", claimedAt: at(-86_400) });
    const page = livePage(read([listed("implementing")], { active: 30 }), board([old], [{ ...old, stage: "waiting" }]), ALL);
    expect(shape(page)).toEqual([
      ["waiting", ["old job"], 1],
      ["active", ["implementing job"], 29],
    ]);
  });

  test("a claim begun before the read and committed after it joins once, sorted by its claim among the read rows, and counts once", () => {
    const newer = { ...listed("implementing"), title: "read, claimed later", claimedAt: at(5) };
    const inFlight = card({ title: "in flight, claimed earlier", stage: "queued", claimTx: "100", claimedAt: at(3) });
    const page = livePage(read([newer], { active: 10 }), board([], [inFlight]), ALL);
    expect(shape(page)).toEqual([["active", ["read, claimed later", "in flight, claimed earlier"], 11]]);
  });

  test("an older job the read saw is not new when it first shows on the board, and a card with no claim never joins", () => {
    const older = at(-86_400);
    const seenOlder = card({ title: "seen older", claimTx: "42", claimedAt: older });
    const committedBefore = card({ title: "committed before", claimTx: "101", claimedAt: older });
    const noClaim = card({ title: "no claim", claimTx: null, claimedAt: older });
    const filed = card({ title: "filed since", claimTx: "105" });
    const page = livePage(read([], { active: 10 }, true, WINDOW), board([], [seenOlder, committedBefore, noClaim, filed]), ALL);
    expect(shape(page)).toEqual([["active", ["filed since"], 11]]);
  });

  test("jobs filed since sort among themselves by claim time, then id, not by feed order or claim transaction", () => {
    const a = card({ id: JobId.parse("dashboard:00000000-0000-4000-8000-0000000000a1"), title: "tie a1", claimTx: "120", claimedAt: at(3) });
    const b = card({ id: JobId.parse("dashboard:00000000-0000-4000-8000-0000000000b2"), title: "tie b2", claimTx: "110", claimedAt: at(3) });
    const early = card({ title: "early", claimTx: "1000", claimedAt: at(1) });
    expect(shape(livePage(read([]), board([], [early, a, b]), ALL))[0]?.[1]).toEqual(["tie b2", "tie a1", "early"]);
  });

  test("the period applies to the last activity with the server's bounds: a preset runs up to now, a custom range does not", () => {
    const filed = card({ title: "filed now", claimTx: "105", stageAt: at(0) });
    const live = board([], [filed]);
    const titles = (period: ListFilters["period"]) => livePage(read([]), live, { ...ALL, period }).groups.flatMap((g) => g.rows.map((row) => row.title));
    expect(titles({ from: at(-7 * 86_400), to: null }), "a preset ends now and moves with it").toEqual(["filed now"]);
    expect(titles({ from: at(-86_400), to: at(86_400) }), "a custom range through today").toEqual(["filed now"]);
    expect(titles({ from: at(86_400), to: at(2 * 86_400) }), "a custom range that starts later").toEqual([]);
    expect(titles({ from: at(-2 * 86_400), to: at(-86_400) }), "a custom range that ended").toEqual([]);
  });

  test("the other filters apply to every live card", () => {
    const filed = card({ claimTx: "105" });
    const live = board([], [filed]);
    expect(livePage(read([]), live, { ...ALL, repo: "acme/api" }).groups).toEqual([]);
    expect(livePage(read([]), live, { ...ALL, source: "github" }).groups).toEqual([]);
    expect(livePage(read([]), live, { ...ALL, source: "dashboard" }).groups).toHaveLength(1);
  });

  test("a later page shows neither the unpaged groups nor jobs filed since, only its own paged rows", () => {
    const own = listed("merged");
    const waiting = card({ stage: "waiting" });
    const filed = card({ claimTx: "105" });
    expect(shape(livePage(read([own], { merged: 60 }, false), board([waiting], [waiting, filed]), ALL))).toEqual([["merged", ["merged job"], 60]]);
  });

  test("a job the read saw but filtered out, that comes to match, shows when its claim sorts inside the first page's window", () => {
    const period = { from: at(-7 * 86_400), to: null };
    // Claimed eight days ago and quiet since, so the 7-day read left it out; a new turn brings its activity into the period.
    const quiet = card({ title: "quiet, inside window", claimTx: "42", claimedAt: at(-60), stageAt: at(-8 * 86_400), lastActivityAt: at(-8 * 86_400) });
    const old = card({ title: "quiet, outside window", claimTx: "43", claimedAt: at(-86_400), stageAt: at(-8 * 86_400), lastActivityAt: at(-8 * 86_400) });
    const woke = board([quiet, old], [{ ...quiet, lastActivityAt: at(0) }, { ...old, lastActivityAt: at(0) }]);
    expect(shape(livePage(read([], { active: 50 }, true, WINDOW), woke, { ...ALL, period })), "a reload puts the newer one on page 1, the older one later").toEqual([["active", ["quiet, inside window"], 52]]);
    expect(shape(livePage(read([], { active: 3 }), woke, { ...ALL, period }))[0]?.[1], "with no later pages, every matching job is on page 1").toEqual(["quiet, inside window", "quiet, outside window"]);
  });

  test("a woken job stays after its turn ends, because the card carries the server's exact last activity", () => {
    const period = { from: at(-7 * 86_400), to: null };
    const quiet = card({ title: "woken", claimTx: "42", claimedAt: at(-60), stage: "implementing", stageAt: at(-8 * 86_400), lastActivityAt: at(-8 * 86_400) });
    const running = { ...quiet, live: { kind: "steer" as const, state: "running" as const, since: at(0) }, lastActivityAt: at(0) };
    // The turn ended: no live turn, the stage never moved, and only the turn's end makes the activity recent.
    const ended = { ...quiet, live: null, lastActivityAt: at(30) };
    for (const now of [running, ended]) {
      expect(shape(livePage(read([], { active: 3 }), board([quiet], [now]), { ...ALL, period }))[0]?.[1]).toEqual(["woken"]);
    }
  });

  test("moved out means the stage filter lost every row to a stage move, not a period end or a later page", () => {
    const job = { ...listed("implementing"), lastActivityAt: at(-10) };
    const ended = { from: at(-86_400), to: at(0) };
    const ranOn = board([], [card({ id: job.id, stage: "verifying", lastActivityAt: at(10) })]);
    expect(livePage(read([job]), ranOn, { ...ALL, group: "active", period: ended }), "activity passed the range's end").toMatchObject({ groups: [], movedOut: false });
    const nowWaiting = board([], [card({ id: job.id, stage: "waiting" })]);
    expect(livePage(read([job], {}, false), nowWaiting, ALL), "a later page hides Needs you").toMatchObject({ groups: [], movedOut: false });
    expect(livePage(read([job]), nowWaiting, { ...ALL, group: "active" }).movedOut, "the stage filter lost it").toBe(true);
  });

  test("an interrupted job is under Needs you, on the list and the board, from the read or a live card", () => {
    const interrupted = { kind: "interrupted", turn: TurnId.parse("turn_a") } as const;
    const fromRead = { ...listed("implementing"), interrupted: true };
    expect(livePage(read([fromRead]), board([], []), ALL).groups.map((g) => g.group)).toEqual(["waiting"]);
    const job = listed("implementing");
    const live = card({ id: job.id, stage: "implementing", attention: interrupted });
    expect(livePage(read([job]), board([], [live]), ALL).groups.map((g) => g.group)).toEqual(["waiting"]);
    expect(boardColumnsOf([live], { repo: null, harness: null, model: null }).find((column) => column.cards.length > 0)?.stage).toBe("waiting");
  });

  test("a failed job's chip gives its reason, as the Inbox does", () => {
    expect(statusOf(card({ stage: "failed", stageCause: "stop" }))?.label).toBe("Stopped");
  });

  test("an archived job stays in Archived whatever its stage", () => {
    expect(listGroupOf({ stage: "failed", archived: true, interrupted: false })).toBe("archived");
    expect(listGroupOf({ stage: "failed", archived: false, interrupted: false })).toBe("failed");
  });
});

describe("the board's column keys", () => {
  const [a1, a2, a3, b1, c1, c2] = ["a1", "a2", "a3", "b1", "c1", "c2"].map((k) => JobId.parse(`dashboard:${k}`)) as [JobId, JobId, JobId, JobId, JobId, JobId];
  const columns = [[a1, a2, a3], [], [b1], [c1, c2]];

  test("step to the next column with a card, keeping the row or taking its last", () => {
    expect(cardBeside(columns, a3, 1)).toBe(b1);
    expect(cardBeside(columns, b1, 1)).toBe(c1);
    expect(cardBeside(columns, c2, -1)).toBe(b1);
    expect(cardBeside(columns, b1, -1)).toBe(a1);
  });

  test("stop at the edges, and start on the first card when nothing is active", () => {
    expect(cardBeside(columns, c1, 1)).toBeNull();
    expect(cardBeside(columns, a1, -1)).toBeNull();
    expect(cardBeside(columns, null, 1)).toBe(a1);
  });
});

describe("the board columns", () => {
  test("filter by repository and agent, and show Failed only while it holds a job", () => {
    const other = card({ repo: RepoFullName.parse("acme/api") });
    const mine = card();
    const columns = boardColumnsOf([other, mine], { repo: "acme/web", harness: null, model: null });
    expect(columns.map((c) => c.stage)).not.toContain("failed");
    expect(columns.flatMap((c) => c.cards.map((x) => x.id))).toEqual([mine.id]);
    expect(boardColumnsOf([card({ stage: "failed" })], { repo: null, harness: null, model: null }).map((c) => c.stage)).toContain("failed");
  });

  test("filter by model, where the agent's default matches only a job with no model", () => {
    const named = card({ harness: "codex", model: "gpt-6.2-sol" });
    const plain = card();
    const ids = (model: Parameters<typeof boardColumnsOf>[1]["model"]) => boardColumnsOf([named, plain], { repo: null, harness: null, model }).flatMap((c) => c.cards.map((x) => x.id));
    expect(ids({ kind: "named", model: "gpt-6.2-sol" })).toEqual([named.id]);
    expect(ids({ kind: "default" })).toEqual([plain.id]);
    expect(ids(null).sort()).toEqual([named.id, plain.id].sort());
  });

  test("Merged shows its newest cards until expanded", () => {
    const merged = Array.from({ length: TERMINAL_LIMIT + 3 }, () => card({ stage: "merged" }));
    const column = boardColumnsOf(merged, { repo: null, harness: null, model: null }).find((c) => c.stage === "merged")!;
    expect(shownCards(column, new Set()).hidden).toBe(3);
    expect(shownCards(column, new Set(["merged"])).cards).toHaveLength(TERMINAL_LIMIT + 3);
  });
});

describe("the jobs URL", () => {
  test("reads the layout and the panel's job, and an unreadable job as none", () => {
    expect(jobsLocationOf({ view: "board", job: "dashboard:00000000-0000-4000-8000-000000000001" })).toEqual({ layout: "board", job: JobId.parse("dashboard:00000000-0000-4000-8000-000000000001") });
    expect(jobsLocationOf({ view: "grid", job: "" })).toEqual({ layout: "list", job: null });
  });

  test("the URL's layout beats the remembered one, which answers only when the URL names none", () => {
    expect(jobsLocationOf({ view: "list" }, "board").layout).toBe("list");
    expect(jobsLocationOf({ view: "board" }, "list").layout).toBe("board");
    expect(jobsLocationOf({}, "board").layout).toBe("board");
    expect(jobsLocationOf({}, null).layout).toBe("list");
    expect(jobsLocationOf({ view: "grid" }, "board").layout).toBe("board");
  });

  test("keeps the filters, names the layout and drops the cursor when the layout changes", () => {
    const current = new URLSearchParams("repo=acme%2Fweb&after=abc&view=board");
    expect(jobsHref(current, { layout: "list" })).toBe("/jobs?repo=acme%2Fweb&view=list");
    expect(jobsHref(new URLSearchParams("repo=acme%2Fweb"), { job: "dashboard:x" })).toBe("/jobs?repo=acme%2Fweb&job=dashboard%3Ax");
    expect(jobsHref(new URLSearchParams("job=dashboard%3Ax"), { job: null })).toBe("/jobs");
  });
});
