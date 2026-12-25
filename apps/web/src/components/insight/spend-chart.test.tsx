import { NO_MODEL_SPEND, SANDBOX_USD_PER_HOUR } from "@factory/core";
import { expect, test } from "bun:test";
import { renderToString } from "react-dom/server";
import { spendPointOf, tickIndexes } from "./spend-buckets";
import { type LineId, niceStep, SpendChart, type SpendChartSeries, spendReadout } from "./spend-chart";

const day = Date.UTC(2026, 11, 1);
const NONE = { tokens: false, unmetered: false };
const TOKENS = { tokens: true, unmetered: false };
const UNMETERED = { tokens: false, unmetered: true };
const series = (over: Partial<SpendChartSeries>): SpendChartSeries => ({ bucket: "day", points: [], firstPartial: false, clipped: false, ...over });

test("the day table names an unpriced day unpriced, not $0, and labels compute as an estimate", () => {
  const html = renderToString(
    <SpendChart
      series={series({
        points: [
          { start: day, modelUsd: null, missing: TOKENS, billableSeconds: 0, turns: 2 },
          { start: day + 86_400_000, modelUsd: 0.42, missing: NONE, billableSeconds: 3600, turns: 1 },
        ],
      })}
      usdPerHour={SANDBOX_USD_PER_HOUR}
    />,
  );
  const rows = [...html.matchAll(/<tr><th scope="row">(.*?)<\/th><td>(.*?)<\/td><td>(.*?)<\/td><td>(.*?)<\/td><\/tr>/g)].map((m) => m.slice(1));
  expect(rows).toEqual([
    ["Dec 1", "unpriced", "$0.00", "2"],
    ["Dec 2", "$0.42", `~$${SANDBOX_USD_PER_HOUR.toFixed(2)}`, "1"],
  ]);
  expect(html).toContain("Compute estimate");
  expect(tickIndexes(2), "a 2-day window labels each day once").toEqual([0, 1]);
  expect(tickIndexes(1)).toEqual([0]);
  expect(tickIndexes(30)).toEqual([0, 14, 29]);
});

test("a weekly series says so, and the header notes a partial first bucket and a clipped series", () => {
  const html = renderToString(<SpendChart series={series({ bucket: "week", firstPartial: true, clipped: true, points: [{ start: day, modelUsd: 1, missing: NONE, billableSeconds: 0, turns: 1 }] })} usdPerHour={SANDBOX_USD_PER_HOUR} />);
  expect(html).toContain("Spend by week");
  expect(html).toContain("Week of Dec 1, 2026");
  expect(html).toContain("newest 92 months shown, first week partial");
});

const spendLines = new Set<LineId>(["model", "compute"]);
const modelOnly = new Set<LineId>(["model"]);
const computeOnly = new Set<LineId>(["compute"]);

test("a bucket with unpriced turns says so in the headline, never a bare $0 or a total that drops them", () => {
  expect(spendReadout({ modelUsd: null, missing: TOKENS, compute: 0 }, spendLines), "nothing priced, no compute").toBe("unpriced");
  expect(spendReadout({ modelUsd: null, missing: TOKENS, compute: 0.05 }, spendLines), "only compute is known").toBe("~$0.05 + unpriced");
  expect(spendReadout({ modelUsd: 0.4, missing: TOKENS, compute: 0.1 }, spendLines), "part of the model spend is priced").toBe("~$0.50 + unpriced");
  expect(spendReadout({ modelUsd: 0.4, missing: TOKENS, compute: 0 }, modelOnly)).toBe("$0.40 + unpriced");
  expect(spendReadout({ modelUsd: null, missing: TOKENS, compute: 0.05 }, modelOnly)).toBe("unpriced");
  expect(spendReadout({ modelUsd: null, missing: TOKENS, compute: 0.05 }, computeOnly), "the compute line alone is complete").toBe("~$0.05");
  expect(spendReadout({ modelUsd: 0.4, missing: NONE, compute: 0.1 }, spendLines)).toBe("~$0.50");
  expect(spendReadout({ modelUsd: null, missing: NONE, compute: 0 }, spendLines), "nothing ran").toBe("$0.00");
  expect(spendReadout({ modelUsd: null, missing: UNMETERED, compute: 0 }, spendLines), "turns with no tokens are not metered, not unpriced").toBe("not metered");
  expect(spendReadout({ modelUsd: 0.4, missing: { tokens: true, unmetered: true }, compute: 0 }, modelOnly)).toBe("$0.40 + unpriced + not metered");
});

test("a point carries what it leaves out: tokens with no price, or no metering", () => {
  const tokens = { input: 10, output: 1, cacheRead: 0, cacheWrite: 0 };
  const line = (model: typeof NO_MODEL_SPEND) => ({ model, billableSeconds: 60, turns: 2 });
  expect(spendPointOf(day, line({ usd: 0.3, tokens, unpricedTokens: null, unmeteredTurns: 0 })).missing).toEqual(NONE);
  expect(spendPointOf(day, line({ usd: 0.3, tokens, unpricedTokens: tokens, unmeteredTurns: 0 })).missing).toEqual(TOKENS);
  expect(spendPointOf(day, line({ usd: null, tokens: null, unpricedTokens: null, unmeteredTurns: 1 })).missing).toEqual(UNMETERED);
  expect(spendPointOf(day, line(NO_MODEL_SPEND))).toEqual({ start: day, modelUsd: null, missing: NONE, billableSeconds: 60, turns: 2 });
});

test("money ticks step in whole cents, and an empty period draws only the $0.00 baseline", () => {
  expect(niceStep(0.07 / 3, true)).toBe(0.05);
  expect(niceStep(0.002, true)).toBe(0.01);
  expect(niceStep(2.2, true)).toBe(2.5);
  expect(niceStep(2.2)).toBe(2.5);
  const nothing = { modelUsd: 0, missing: NONE, billableSeconds: 0, turns: 0 };
  const html = renderToString(<SpendChart series={series({ points: [{ start: day, ...nothing }, { start: day + 86_400_000, ...nothing }] })} usdPerHour={SANDBOX_USD_PER_HOUR} />);
  expect(html).toContain("$0.00");
  expect(html).not.toContain("$0.50");
});
