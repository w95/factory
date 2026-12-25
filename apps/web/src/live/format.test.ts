import { describe, expect, test } from "bun:test";
import { sandboxQuestionOptions } from "@factory/core";
import { afterAnswerText, computeRateTitle, computeText, estimateUsd, formatAge, formatAgo, formatClock, formatDate, formatDateTime, formatDayRange, formatDuration, formatFullTime, formatRange, formatTokens, formatUsd, formatUtc, meteringText, missingLabel, missingOf, modelSpendText, outcomeText, restoreText, sandboxAnswerText, shownAnswerText, spendText, turnEndLine, turnEndText, unpricedText, upgradeText } from "./format";

const tokens = { input: 12_000, output: 300, cacheRead: 0, cacheWrite: 0 };

test("a turn shows its price, its tokens when it has no price, or not metered", () => {
  expect(meteringText({ kind: "cost", usd: 0.5, tokens: null })).toEqual({ text: "$0.50", title: null });
  expect(meteringText({ kind: "tokens", tokens }).text).toBe("12.3k tokens");
  expect(meteringText({ kind: "tokens", tokens }).title).toContain("12,000 in, 300 out");
  expect(meteringText({ kind: "not_metered" }).text).toBe("not metered");
});

test("a job's model spend shows a price, tokens, or not metered, and is 'No cost yet' before any turn ran", () => {
  expect(modelSpendText({ usd: 0.004, tokens, unpricedTokens: null, unmeteredTurns: 0 })).toEqual({ text: "<$0.01", title: "$0.0040. 12,000 in, 300 out, 0 cache read, 0 cache write" });
  expect(modelSpendText({ usd: null, tokens, unpricedTokens: tokens, unmeteredTurns: 0 }).text).toBe("12.3k tokens");
  expect(modelSpendText({ usd: null, tokens: null, unpricedTokens: null, unmeteredTurns: 2 }).text).toBe("not metered");
  expect(modelSpendText({ usd: null, tokens: null, unpricedTokens: null, unmeteredTurns: 0 }).text).toBe("No cost yet");
});

test("a job that mixes priced, token-only and unmetered turns shows every part in its text", () => {
  const unpricedTokens = { input: 4_000, output: 100, cacheRead: 0, cacheWrite: 0 };
  expect(modelSpendText({ usd: 0.12, tokens, unpricedTokens, unmeteredTurns: 0 }).text).toBe("$0.12 + 4.1k tokens");
  expect(modelSpendText({ usd: 0.12, tokens: null, unpricedTokens: null, unmeteredTurns: 2 }).text).toBe("$0.12 + 2 turns not metered");
  expect(modelSpendText({ usd: null, tokens: unpricedTokens, unpricedTokens, unmeteredTurns: 1 }).text).toBe("4.1k tokens + 1 turn not metered");
});

const flat = (seconds: number) => ({ seconds, billableSeconds: seconds });

test("compute is labeled as an estimate at the rate it was priced at, and less than a cent reads <$0.01", () => {
  expect(computeText(flat(3600), 0.158).text).toBe("~$0.16 compute");
  expect(computeText(flat(3600), 0.158).title).toStartWith("Estimate:");
  expect(computeText(flat(3600), 0.158).title).toContain("at up to $0.158/h");
  expect(computeText(flat(29), 0.158).text).toBe("<$0.01 compute");
  expect(computeText(flat(228), 0.158).text, "$0.01 at the 0.158 rate").toBe("~$0.01 compute");
  expect(computeText(flat(3600), 0.5).text, "an hour at the owner's $0.50 rate").toBe("~$0.50 compute");
  expect(computeText(flat(3600), 0).text, "a free sandbox costs nothing, not under a cent").toBe("$0.00 compute");
});

test("an hour on a sandbox that costs twice the rate is priced twice, and the title names that hour and that price", () => {
  const larger = computeText({ seconds: 3600, billableSeconds: 7200 }, 0.158);
  expect(larger.text).toBe("~$0.32 compute");
  expect(larger.title).toContain("awake about 1h 0m, at up to $0.316/h for its size");
  expect(computeRateTitle(0.158)).toStartWith("Up to $0.158/h while a 1 CPU / 2 GB sandbox is awake");
});

test("token counts read k up to 999.9k and roll over to M", () => {
  expect(formatTokens(840)).toBe("840");
  expect(formatTokens(999_949)).toBe("999.9k");
  expect(formatTokens(999_950)).toBe("1.0M");
  expect(formatTokens(999_999)).toBe("1.0M");
  expect(formatTokens(4_100_000)).toBe("4.1M");
});

test("a line's known spend adds the compute estimate with ~, says unpriced when nothing is priced, and names what it leaves out", () => {
  const model = (over: Partial<Parameters<typeof unpricedText>[0]>) => ({ usd: null, tokens: null, unpricedTokens: null, unmeteredTurns: 0, ...over });
  expect(spendText({ model: model({ usd: 0.5 }), billableSeconds: 3600, turns: 1 }, 0.5)).toBe("~$1.00");
  expect(spendText({ model: model({ usd: 0.5 }), billableSeconds: 0, turns: 1 }, 0.5), "no estimate in it, no ~").toBe("$0.50");
  expect(spendText({ model: model({ tokens }), billableSeconds: 0, turns: 1 }, 0.5)).toBe("unpriced");
  expect(spendText({ model: model({}), billableSeconds: 0, turns: 0 }, 0.5), "nothing ran costs nothing").toBe("$0.00");
  expect(spendText({ model: model({ tokens }), billableSeconds: 3600, turns: 1 }, 0.5), "compute alone when the model has no price").toBe("~$0.50");
  expect(unpricedText(model({ usd: 0.5 }))).toBeNull();
  expect(unpricedText(model({ tokens, unmeteredTurns: 2 }))).toBe("12.3k tokens unpriced, 2 turns not metered");
  expect(unpricedText(model({ usd: 0.5, tokens, unpricedTokens: { input: 4_000, output: 100, cacheRead: 0, cacheWrite: 0 } }))).toBe("4.1k tokens unpriced");
});

test("money has one rule: two decimals, <$0.01 under a cent, $0.00 for nothing, and ~ only on an estimate above a cent", () => {
  expect([0, 0.0022, 0.009, 0.01, 0.5, 1234.5].map(formatUsd)).toEqual(["$0.00", "<$0.01", "<$0.01", "$0.01", "$0.50", "$1,234.50"]);
  expect([0, 0.004, 0.16].map(estimateUsd)).toEqual(["$0.00", "<$0.01", "~$0.16"]);
  expect(meteringText({ kind: "cost", usd: 0.0022, tokens: null }), "the four decimals wait in the title").toEqual({ text: "<$0.01", title: "$0.0022" });
});

test("a duration keeps two units and never shows tenths; a running clock reads the same way", () => {
  expect([0, 400, 9_700, 59_999, 72_000, 710_000, 3_780_000, 90_000_000].map(formatDuration)).toEqual(["0s", "<1s", "9s", "59s", "1m 12s", "11m 50s", "1h 3m", "1d 1h"]);
});

test("an age keeps one unit for a dense row, and reads 'ago' in a sentence", () => {
  expect([-5, 59_000, 61_000, 3 * 3_600_000 + 59 * 60_000, 50 * 3_600_000].map(formatAge)).toEqual(["0s", "59s", "1m", "3h", "2d"]);
  expect([30_000, 20 * 60_000, 26 * 3_600_000].map(formatAgo)).toEqual(["just now", "20m ago", "1d ago"]);
});

describe("absolute times", () => {
  const at = new Date("2026-12-13T23:25:12Z");
  test("read in the given zone, 24-hour, without seconds, so a UTC+4 viewer sees the next day", () => {
    expect(formatClock(at, "UTC")).toBe("23:25");
    expect(formatClock(at, "Asia/Dubai")).toBe("03:25");
    expect(formatDate(at, "UTC")).toBe("Dec 13, 2026");
    expect(formatDate(at, "Asia/Dubai")).toBe("Dec 14, 2026");
  });

  test("drop the date for today and the year for this year", () => {
    expect(formatDateTime(at, new Date("2026-12-13T23:59:00Z"), "UTC")).toBe("23:25");
    expect(formatDateTime(at, new Date("2026-12-13T23:59:00Z"), "UTC", true), "the end of a range keeps its day").toBe("Dec 13, 23:25");
    expect(formatDateTime(at, new Date("2026-12-20T10:00:00Z"), "UTC")).toBe("Dec 13, 23:25");
    expect(formatDateTime(at, new Date("2027-01-02T10:00:00Z"), "UTC")).toBe("Dec 13, 2026, 23:25");
    expect(formatDateTime(at, new Date("2026-12-14T00:10:00Z"), "Asia/Dubai"), "today in the viewer's zone, though not in UTC").toBe("03:25");
  });

  test("name their zone: the hover title always, and a server-rendered time says UTC", () => {
    expect(formatFullTime(at, "UTC")).toBe("Sun, Dec 13, 2026, 23:25:12 UTC");
    expect(formatUtc(at, new Date("2026-12-20T10:00:00Z"))).toBe("Dec 13, 23:25 UTC");
  });
});


test("a range shows the day on both ends whenever they differ, even when the end is today", () => {
  const now = new Date("2026-12-14T00:13:30Z");
  expect(formatRange(new Date("2026-11-14T00:13:00Z"), new Date("2026-12-14T00:13:00Z"), now, "UTC")).toBe("Nov 14, 00:13 to Dec 14, 00:13");
  expect(formatRange(new Date("2026-12-13T23:00:00Z"), new Date("2026-12-14T00:13:00Z"), now, "UTC"), "a range that crosses midnight into today").toBe("Dec 13, 23:00 to Dec 14, 00:13");
  expect(formatRange(new Date("2026-12-14T00:00:00Z"), new Date("2026-12-14T00:13:00Z"), now, "UTC"), "one day: the end needs no second date").toBe("Dec 14, 00:00 to 00:13");
  expect(formatRange(new Date("2020-01-01T00:00:00Z"), new Date("2020-02-01T00:00:00Z"), now, "UTC")).toBe("Jan 1, 2020, 00:00 to Feb 1, 2020, 00:00");
});

test("left-out turns have one classification: unpriced for tokens, not metered for neither, both when both", () => {
  const tokens = { input: 1, output: 1, cacheRead: 0, cacheWrite: 0 };
  expect(missingLabel(missingOf({ usd: null, tokens, unpricedTokens: tokens, unmeteredTurns: 0 }))).toBe("unpriced");
  expect(missingLabel(missingOf({ usd: null, tokens: null, unpricedTokens: null, unmeteredTurns: 2 }))).toBe("not metered");
  expect(missingLabel(missingOf({ usd: 0.2, tokens, unpricedTokens: tokens, unmeteredTurns: 1 }))).toBe("unpriced + not metered");
  expect(missingLabel(missingOf({ usd: 0.2, tokens, unpricedTokens: null, unmeteredTurns: 0 }))).toBeNull();
  expect(spendText({ model: { usd: null, tokens: null, unpricedTokens: null, unmeteredTurns: 2 }, billableSeconds: 0, turns: 2 }, 0.5)).toBe("not metered");
});

test("an ended turn reads one line in the header, the activity and the trace, a failure included", () => {
  expect(turnEndText(2, "interrupted", null)).toBe("Turn 2 ended: interrupted");
  expect(turnEndText(1, "cancelled", null)).toBe("Turn 1 ended: stopped");
  expect(turnEndText(1, "failed_agent", null)).toBe("Turn 1 ended: the agent failed");
  expect(turnEndText(1, "failed_github_not_installed", "acme/web")).toBe(turnEndLine(1, outcomeText("failed_github_not_installed", "acme/web")));
});

test("a custom range names its whole UTC days, both included, without the next midnight", () => {
  const day = (iso: string) => new Date(`${iso}T00:00:00Z`);
  expect(formatDayRange(day("2020-01-01"), day("2020-02-01"))).toBe("Jan 1 – Feb 1, 2020");
  expect(formatDayRange(day("2026-12-01"), day("2026-12-14"))).toBe("Dec 1 – 14, 2026");
  expect(formatDayRange(day("2025-12-30"), day("2026-01-02"))).toBe("Dec 30, 2025 – Jan 2, 2026");
  expect(formatDayRange(day("2026-12-14"), day("2026-12-14"))).toBe("Dec 14, 2026");
});

describe("the sandbox question's texts", () => {
  const sandbox = { cause: "frozen", plan: "2c-4g" } as const;
  const question = { options: sandboxQuestionOptions(sandbox), sandbox };

  test("a frozen sandbox names itself where the turn's end is said", () => {
    expect(outcomeText("failed_sandbox", null, "frozen")).toBe("the sandbox stopped answering");
    expect(turnEndText(2, "failed_sandbox", null, "frozen")).toBe("Turn 2 ended: the sandbox stopped answering");
    expect(outcomeText("failed_sandbox", null)).toBe("the sandbox is gone");
  });

  test("an answer reads as the choice it made, and an agent's question reads as before", () => {
    expect(sandboxAnswerText(question, { option: 0, text: "", sandboxPlan: "8c-16g" })).toBe("Upgrade to 8 CPU, 16 GB and start over");
    expect(sandboxAnswerText(question, { option: 0, text: "upgrade" }), "a text reply that names no size takes the next one up").toBe("Upgrade to 4 CPU, 8 GB and start over");
    expect(sandboxAnswerText(question, { option: 1, text: "" })).toBe("Keep stopped");
    expect(sandboxAnswerText(question, { option: null, text: "hmm" })).toBeNull();
    expect(shownAnswerText(question, { option: null, text: "hmm" })).toBe("hmm");
    expect(shownAnswerText({ options: ["Yes", "No"] }, { option: 1, text: "because" })).toBe("No: because");
  });

  test("what follows an answer: a new attempt, the stop, or the agent's answer turn", () => {
    expect(afterAnswerText(question, { option: 0, text: "" })).toBe("Starting a new attempt on the larger sandbox.");
    expect(afterAnswerText(question, { option: 1, text: "" })).toBe("The job stops.");
    expect(afterAnswerText({ options: [] }, { option: 0, text: "" })).toBe("Starting the answer turn.");
  });

  test("an upgrade names the size it moved to", () => {
    expect(upgradeText({ from: null, to: "4c-8g" })).toBe("moved the job to a larger sandbox (4 CPU, 8 GB)");
    expect(upgradeText({ from: null, to: "4c-8g" }, true)).toBe("moved the job to a larger sandbox (4 CPU, 8 GB) with the files of its last checkpoint");
  });

  test("a migrate and a continue read as the choice they made, and say what follows", () => {
    const agent = { cause: "agent_request", plan: "2c-4g", checkpoint: { at: "2026-12-20T11:56:00Z", files: 3, worktrees: 0 } } as const;
    const asked = { options: sandboxQuestionOptions(agent), sandbox: agent };
    expect(sandboxAnswerText(asked, { option: 1, text: "", sandboxPlan: "8c-16g" })).toBe("Upgrade to 8 CPU, 16 GB and migrate the files");
    expect(sandboxAnswerText(asked, { option: 2, text: "" })).toBe("Continue on this size");
    expect(afterAnswerText(asked, { option: 1, text: "" })).toBe("Starting a new attempt on the larger sandbox with the saved files.");
    expect(afterAnswerText(asked, { option: 2, text: "" })).toBe("Starting the answer turn on this size.");
  });

  test("a migrate's restore says what came back, and warns when files or worktrees did not", () => {
    expect(restoreText({ main: "restored", worktrees: [{ name: "docs", path: "/workspace/docs", restored: true }] })).toEqual({ level: "info", text: "Restored the saved files as uncommitted changes · 1 worktree restored" });
    expect(restoreText({ main: "nothing_saved", worktrees: [] })).toEqual({ level: "info", text: "The checkpoint saved no changes in the checkout" });
    expect(restoreText({ main: "failed", worktrees: [{ name: "api", path: "/workspace/api", restored: false, why: "failed" }] })).toEqual({ level: "warn", text: "The saved files could not be restored, so the checkout is a fresh clone · 1 worktree not: api (failed)" });
  });
});
