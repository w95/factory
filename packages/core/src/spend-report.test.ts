import { describe, expect, test } from "bun:test";
import { RepoFullName } from "./ids";
import { addSpendLine, NO_SPEND_LINE, SPEND_SERIES_MAX, type SpendCompute, type SpendLine, type SpendTurn, type SpendWindow, summarizeSpend as summarizeIn } from "./spend-report";
import { SANDBOX_USD_PER_HOUR as RATE } from "./usage";

const web = RepoFullName.parse("acme/web");
const api = RepoFullName.parse("acme/api");
const tokens = { input: 100, output: 20, cacheRead: 0, cacheWrite: 0 };

const DAY = 86_400_000;
const day1 = Date.UTC(2026, 5, 10);
const PERIOD: SpendWindow = { from: day1, until: day1 + DAY };
const summarizeSpend = (turns: SpendTurn[], computes: SpendCompute[], rate: number) => summarizeIn(turns, computes, PERIOD, rate);
const at = (ms: number) => day1 + ms;

const priced = (usd: number, over: Partial<SpendTurn> = {}): SpendTurn => ({ harness: "claude", model: null, repo: web, metering: { kind: "cost", usd, tokens }, endedAt: at(1000), ...over });
const counted = (over: Partial<SpendTurn> = {}): SpendTurn => ({ harness: "codex", model: "gpt-6.2-sol", repo: api, metering: { kind: "tokens", tokens }, endedAt: at(1000), ...over });
const unmetered = (over: Partial<SpendTurn> = {}): SpendTurn => ({ harness: "cursor", model: null, repo: api, metering: { kind: "not_metered" }, endedAt: at(1000), ...over });
const awake = (seconds: number, over: Partial<SpendCompute> = {}): SpendCompute => ({ harness: "claude", model: null, repo: web, awake: [{ from: at(0), to: at(seconds * 1000) }], ...over });

describe("summarizeSpend", () => {
  test("time awake on a larger plan counts as many times over as the plan costs more, in the total, the groups and the series", () => {
    const larger: SpendCompute = { harness: "claude", model: null, repo: web, awake: [{ from: at(0), to: at(600_000), plan: "4c-8g" }] };
    const summary = summarizeSpend([], [larger, awake(60, { repo: api })], RATE);
    expect(summary.total.billableSeconds).toBe(4 * 600 + 60);
    expect(summary.byRepo.map((g) => [g.repo, g.line.billableSeconds])).toEqual([
      [web, 2400],
      [api, 60],
    ]);
    expect(summary.series.points.reduce((seconds, p) => seconds + p.line.billableSeconds, 0)).toBe(2460);
  });

  test("the total adds every turn's model spend, tokens and turn count, and the awake time", () => {
    const { total } = summarizeSpend([priced(0.5), priced(0.25), counted(), unmetered()], [awake(600), awake(60, { harness: "codex", repo: api })], RATE);
    expect(total).toEqual({ model: { usd: 0.75, tokens: { input: 300, output: 60, cacheRead: 0, cacheWrite: 0 }, unpricedTokens: tokens, unmeteredTurns: 1 }, billableSeconds: 660, turns: 4 });
  });

  test("each breakdown splits the same lines by harness, by harness and model, and by repo", () => {
    const summary = summarizeSpend([priced(0.5), priced(0.25, { model: "claude-opus-5-5" }), counted(), unmetered()], [awake(600), awake(60, { harness: "codex", model: "gpt-6.2-sol", repo: api })], RATE);
    expect(summary.byHarness.map((g) => [g.harness, g.line.turns, g.line.billableSeconds])).toEqual([
      ["claude", 2, 600],
      ["codex", 1, 60],
      ["cursor", 1, 0],
    ]);
    expect(summary.byModel.map((g) => [g.harness, g.model, g.line.model.usd])).toEqual([
      ["claude", null, 0.5],
      ["claude", "claude-opus-5-5", 0.25],
      ["codex", "gpt-6.2-sol", null],
      ["cursor", null, null],
    ]);
    expect(summary.byRepo.map((g) => [g.repo, g.line.turns, g.line.model.unmeteredTurns])).toEqual([
      [web, 2, 0],
      [api, 2, 1],
    ]);
    for (const lines of [summary.byHarness, summary.byModel, summary.byRepo]) {
      expect(lines.reduce((n, g) => n + g.line.turns, 0), "a breakdown loses no turn").toBe(summary.total.turns);
      expect(lines.reduce((n, g) => n + g.line.billableSeconds, 0), "a breakdown loses no compute").toBe(summary.total.billableSeconds);
    }
  });

  test("a line with only compute ranks by its estimated price, and an idle sandbox adds no line", () => {
    const summary = summarizeSpend([priced(RATE / 2)], [awake(3600, { repo: api }), awake(0, { harness: "grok" })], RATE);
    expect(summary.byRepo.map((g) => g.repo)).toEqual([api, web]);
    expect(summary.byHarness.map((g) => g.harness)).toEqual(["claude"]);
  });

  test("the compute rate decides how a line with only compute ranks against a priced one", () => {
    const rank = (usdPerHour: number) => summarizeSpend([priced(0.1)], [awake(3600, { repo: api })], usdPerHour).byRepo.map((g) => g.repo);
    expect(rank(0.2), "an hour at $0.20 outranks $0.10 of model spend").toEqual([api, web]);
    expect(rank(0.05), "an hour at $0.05 does not").toEqual([web, api]);
  });

  test("nothing in the period is an empty summary with an unknown price, and one empty day", () => {
    const empty = { model: { usd: null, tokens: null, unpricedTokens: null, unmeteredTurns: 0 }, billableSeconds: 0, turns: 0 };
    expect(summarizeSpend([], [], RATE)).toEqual({ total: empty, byHarness: [], byModel: [], byRepo: [], series: { bucket: "day", points: [{ start: day1, line: empty }], firstPartial: false, clipped: false } });
  });

  test("compute counts only the awake time inside the period, and a window still open runs to the period's end", () => {
    const window = { from: day1 + 6 * 3_600_000, until: day1 + 8 * 3_600_000 };
    const summary = summarizeIn([], [awake(0, { awake: [{ from: day1, to: day1 + 7 * 3_600_000 }, { from: day1 + 7.5 * 3_600_000, to: null }] })], window, RATE);
    expect(summary.total.billableSeconds).toBe(3600 + 1800);
  });
});

describe("summarizeSpend over time", () => {
  const window: SpendWindow = { from: day1 + 12 * 3_600_000, until: day1 + 2 * DAY + 3_600_000 };
  const iso = (at: number) => new Date(at).toISOString().slice(0, 10);

  test("every UTC day the period touches gets a line, empty days included, oldest first, and a period starting mid-day marks the first day partial", () => {
    const { series } = summarizeIn([], [], window, RATE);
    expect(series.bucket).toBe("day");
    expect(series.points.map((p) => iso(p.start))).toEqual(["2026-06-10", "2026-06-11", "2026-06-12"]);
    expect(series.points.every((p) => p.line.turns === 0 && p.line.model.usd === null && p.line.billableSeconds === 0)).toBe(true);
    expect([series.firstPartial, series.clipped]).toEqual([true, false]);
    expect(summarizeIn([], [], { from: day1, until: day1 + 30 * DAY }, RATE).series, "a period from UTC midnight has no partial first day").toMatchObject({ bucket: "day", firstPartial: false, clipped: false });
  });

  test(`a period over ${SPEND_SERIES_MAX} days buckets by ISO week, starting on Monday`, () => {
    const { series } = summarizeIn([priced(0.5, { endedAt: day1 + 1000 })], [], { from: day1, until: day1 + 200 * DAY }, RATE);
    expect(series.bucket).toBe("week");
    expect(series.points.length).toBeLessThanOrEqual(SPEND_SERIES_MAX);
    expect(series.points.every((p) => new Date(p.start).getUTCDay() === 1)).toBe(true);
    expect(iso(series.points[0]?.start ?? 0), "2026-06-10 is a Wednesday, so its week starts on Monday 2026-06-08").toBe("2026-06-08");
    expect(series.firstPartial).toBe(true);
    expect(series.points[0]?.line.model.usd).toBe(0.5);
  });

  test("a window from year 1 stays bounded: monthly buckets, only the newest shown, totals untouched", () => {
    const until = day1 + DAY;
    const ancient = priced(0.25, { endedAt: Date.UTC(1990, 0, 5) });
    const summary = summarizeIn([ancient, priced(0.5)], [awake(600)], { from: Date.parse("0001-01-01T00:00:00Z"), until }, RATE);
    expect(summary.series).toMatchObject({ bucket: "month", clipped: true, firstPartial: false });
    expect(summary.series.points).toHaveLength(SPEND_SERIES_MAX);
    expect(iso(summary.series.points.at(-1)?.start ?? 0)).toBe("2026-06-01");
    expect(summary.series.points.reduce((n, p) => n + p.line.turns, 0), "the series shows only the newest months").toBe(1);
    expect(summary.series.points.at(-1)?.line.billableSeconds).toBe(600);
    expect(summary.total.turns, "the totals still cover the whole window").toBe(2);
    expect(summary.total.model.usd).toBe(0.75);
  });

  test("a turn counts on the UTC day it ended, and awake time splits at UTC midnight", () => {
    const evening = day1 + 23 * 3_600_000;
    const summary = summarizeIn(
      [priced(0.5, { endedAt: day1 + 20 * 3_600_000 }), priced(0.25, { endedAt: day1 + DAY + 1000 }), counted({ endedAt: day1 + DAY + 2000 })],
      [awake(0, { awake: [{ from: evening, to: evening + 2 * 3_600_000 }] }), awake(0, { repo: api, awake: [{ from: day1 + 2 * DAY, to: null }] })],
      window,
      RATE,
    );
    expect(summary.series.points.map((p) => [p.line.turns, p.line.model.usd, p.line.billableSeconds])).toEqual([
      [1, 0.5, 3600],
      [2, 0.25, 3600],
      [0, null, 3600],
    ]);
    expect(summary.series.points.reduce((n, p) => n + p.line.turns, 0), "the days lose no turn").toBe(summary.total.turns);
    expect(summary.series.points.reduce((n, p) => n + p.line.billableSeconds, 0), "the days lose no compute").toBe(summary.total.billableSeconds);
  });
  test("each group's trend is its own line per bucket of the series, and the groups add up to the series", () => {
    const window = { from: day1, until: day1 + 3 * DAY };
    const summary = summarizeIn(
      [priced(0.5, { endedAt: day1 + 1000 }), priced(0.25, { endedAt: day1 + 2 * DAY + 1000 }), counted({ endedAt: day1 + DAY + 1000 })],
      [awake(0, { awake: [{ from: day1 + DAY - 1_800_000, to: day1 + DAY + 1_800_000 }] })],
      window,
      RATE,
    );
    expect(summary.byRepo.map((g) => [g.repo, g.trend.map((l) => [l.turns, l.model.usd, l.billableSeconds])])).toEqual([
      [web, [[1, 0.5, 1800], [0, null, 1800], [1, 0.25, 0]]],
      [api, [[0, null, 0], [1, null, 0], [0, null, 0]]],
    ]);
    for (const groups of [summary.byHarness, summary.byModel, summary.byRepo]) {
      for (const group of groups) expect(group.trend).toHaveLength(summary.series.points.length);
      summary.series.points.forEach((point, i) => {
        expect(groups.reduce((n, g) => n + (g.trend[i]?.turns ?? 0), 0), "a bucket loses no turn across groups").toBe(point.line.turns);
        expect(groups.reduce((n, g) => n + (g.trend[i]?.billableSeconds ?? 0), 0), "a bucket loses no compute across groups").toBe(point.line.billableSeconds);
      });
    }
  });
});

test("summing an unpriced line with a priced one keeps the unpriced tokens and the unmetered turns", () => {
  const tokens = { input: 100, output: 10, cacheRead: 0, cacheWrite: 0 };
  const priced: SpendLine = { model: { usd: 0.5, tokens, unpricedTokens: null, unmeteredTurns: 0 }, billableSeconds: 60, turns: 1 };
  const unpriced: SpendLine = { model: { usd: null, tokens, unpricedTokens: tokens, unmeteredTurns: 1 }, billableSeconds: 0, turns: 2 };
  expect(addSpendLine(priced, unpriced)).toEqual({ model: { usd: 0.5, tokens: { input: 200, output: 20, cacheRead: 0, cacheWrite: 0 }, unpricedTokens: tokens, unmeteredTurns: 1 }, billableSeconds: 60, turns: 3 });
  expect(addSpendLine(NO_SPEND_LINE, unpriced)).toEqual(unpriced);
});
