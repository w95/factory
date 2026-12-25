import { NO_MODEL_SPEND, type SpendLine } from "@factory/core";
import { expect, test } from "bun:test";
import { renderToString } from "react-dom/server";
import { SpendSplitCard } from "./spend-split-card";

const tokens = { input: 12_000, output: 300, cacheRead: 0, cacheWrite: 0 };
const line = (over: Partial<SpendLine>): SpendLine => ({ model: NO_MODEL_SPEND, billableSeconds: 0, turns: 0, ...over });
const text = (html: string) => html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");

test("the total marks the compute estimate with ~ and Estimate, and names the turns it leaves out", () => {
  const priced = line({ model: { usd: 0.5, tokens, unpricedTokens: null, unmeteredTurns: 0 }, billableSeconds: 3600, turns: 2 });
  const codex = line({ model: { usd: null, tokens, unpricedTokens: tokens, unmeteredTurns: 1 }, turns: 3 });
  const total = line({ model: { usd: 0.5, tokens, unpricedTokens: tokens, unmeteredTurns: 1 }, billableSeconds: 3600, turns: 5 });
  const html = text(renderToString(<SpendSplitCard total={total} usdPerHour={0.5} groupings={[{ id: "harness", label: "Harness", groups: [{ id: "claude", label: "Claude Code", line: priced }, { id: "codex", label: "Codex", line: codex }] }]} />));
  expect(html).toContain("~$1.00");
  expect(html).toContain("Estimate");
  expect(html).toContain("Leaves out 12.3k tokens unpriced, 1 turn not metered.");
  expect(html, "an unpriced group reads unpriced, never $0").toContain("Codex unpriced");
});

test("with nothing priced the split falls back to turns and says so", () => {
  const codex = line({ model: { usd: null, tokens, unpricedTokens: tokens, unmeteredTurns: 0 }, turns: 3 });
  const html = text(renderToString(<SpendSplitCard total={codex} usdPerHour={0.5} groupings={[{ id: "harness", label: "Harness", groups: [{ id: "codex", label: "Codex", line: codex }] }]} />));
  expect(html).toContain("Model spend unpriced");
  expect(html).toContain("Codex 3 turns");
  expect(html).toContain("Split by turns, since no turn in this period is priced.");
});

test("turns that reported neither a price nor tokens read not metered in the totals, never unpriced", () => {
  const unmetered = line({ model: { usd: null, tokens: null, unpricedTokens: null, unmeteredTurns: 2 }, turns: 2 });
  const html = text(renderToString(<SpendSplitCard total={unmetered} usdPerHour={0.5} groupings={[{ id: "harness", label: "Harness", groups: [{ id: "cursor", label: "Cursor", line: unmetered }] }]} />));
  expect(html).toContain("Model spend not metered");
  expect(html).not.toContain("unpriced");
});

test("the folded more row keeps its turns' unpriced and not metered counts, never a bare $0.00", () => {
  const priced = (usd: number) => line({ model: { usd, tokens, unpricedTokens: null, unmeteredTurns: 0 }, turns: 1 });
  const codex = line({ model: { usd: null, tokens, unpricedTokens: tokens, unmeteredTurns: 0 }, turns: 1 });
  const cursor = line({ model: { usd: null, tokens: null, unpricedTokens: null, unmeteredTurns: 1 }, turns: 1 });
  const groups = [priced(0.4), priced(0.3), priced(0.2), priced(0.1), codex, cursor].map((l, i) => ({ id: `g${i}`, label: `Group ${i}`, line: l }));
  const html = text(renderToString(<SpendSplitCard total={priced(1)} usdPerHour={0.5} groupings={[{ id: "repo", label: "Repository", groups }]} />));
  expect(html).toContain("2 more unpriced + not metered");
});
