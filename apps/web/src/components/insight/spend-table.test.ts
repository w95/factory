import { NO_MODEL_SPEND, type SpendLine } from "@factory/core";
import { expect, test } from "bun:test";
import { sortRows, trendReadout } from "./spend-table";

const usdPerHour = 0.5;
const row = (name: string, modelUsd: number | null, billableSeconds: number) => ({ name, line: { model: { ...NO_MODEL_SPEND, usd: modelUsd }, billableSeconds, turns: 1 } satisfies SpendLine });

test("the spend sort orders by model spend plus the compute estimate, the total the trend draws", () => {
  const rows = [row("cheap model, long compute", 0.1, 7200), row("pricier model, no compute", 0.5, 0), row("no price, some compute", null, 1800)];
  expect(sortRows(rows, { key: "spend", dir: "desc" }, usdPerHour).map((r) => r.name)).toEqual(["cheap model, long compute", "pricier model, no compute", "no price, some compute"]);
  expect(sortRows(rows, { key: "model", dir: "desc" }, usdPerHour).map((r) => r.name), "model alone ranks differently").toEqual(["pricier model, no compute", "cheap model, long compute", "no price, some compute"]);
});

test("ties keep the order rows came in, in either direction", () => {
  const rows = [row("a", 0.2, 0), row("b", 0.2, 0), row("c", 0.1, 0)];
  expect(sortRows(rows, { key: "spend", dir: "desc" }, usdPerHour).map((r) => r.name)).toEqual(["a", "b", "c"]);
  expect(sortRows(rows, { key: "spend", dir: "asc" }, usdPerHour).map((r) => r.name)).toEqual(["c", "a", "b"]);
});

test("a sparkline readout names the turns its known spend leaves out, as the chart does", () => {
  const tokens = { input: 1000, output: 50, cacheRead: 0, cacheWrite: 0 };
  const line = (model: Partial<SpendLine["model"]>, billableSeconds = 0, turns = 1): SpendLine => ({ model: { ...NO_MODEL_SPEND, ...model }, billableSeconds, turns });
  expect(trendReadout(line({ usd: 0.3 }), usdPerHour, true)).toBe("$0.30");
  expect(trendReadout(line({ usd: 0.3, unpricedTokens: tokens }), usdPerHour, true)).toBe("$0.30 + unpriced");
  expect(trendReadout(line({ usd: null, tokens }, 1800), usdPerHour, true), "compute only, the model turns unpriced").toBe("~$0.25 + unpriced");
  expect(trendReadout(line({ usd: null, tokens }), usdPerHour, true), "nothing priced reads unpriced once").toBe("unpriced");
  expect(trendReadout(line({ usd: 0.3, unmeteredTurns: 1 }), usdPerHour, true)).toBe("$0.30 + not metered");
  expect(trendReadout(line({}, 0, 2), usdPerHour, false)).toBe("2 turns");
});
