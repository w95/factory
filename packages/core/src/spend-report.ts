import type { HarnessId } from "./harness";
import type { RepoFullName } from "./ids";
import { addModelSpend, type AwakeWindow, billableSeconds, computeUsd, sandboxRateFactor, type ModelSpend, modelSpendOf, NO_MODEL_SPEND, type TurnMetering } from "./usage";

export interface SpendSubject {
  harness: HarnessId;
  model: string | null;
  repo: RepoFullName;
}

export interface SpendTurn extends SpendSubject {
  metering: TurnMetering;
  endedAt: number;
}

export interface SpendCompute extends SpendSubject {
  awake: readonly AwakeWindow[];
}

/** Epoch milliseconds. `until` is the period's end, or now when the period has not ended yet. */
export interface SpendWindow {
  from: number;
  until: number;
}

export interface SpendLine {
  model: ModelSpend;
  billableSeconds: number;
  turns: number;
}

export const NO_SPEND_LINE: SpendLine = { model: NO_MODEL_SPEND, billableSeconds: 0, turns: 0 };

/** The model spend that has a price plus the compute estimate. A turn with no price adds nothing. */
export const knownSpendUsd = (line: SpendLine, usdPerHour: number) => (line.model.usd ?? 0) + computeUsd(line.billableSeconds, usdPerHour);

/** `trend` holds the group's own line for each bucket of the summary's `series`, in the same order. */
export interface SpendGroup {
  line: SpendLine;
  trend: SpendLine[];
}

export interface SpendSummary {
  total: SpendLine;
  byHarness: (SpendGroup & { harness: HarnessId })[];
  byModel: (SpendGroup & { harness: HarnessId; model: string | null })[];
  byRepo: (SpendGroup & { repo: RepoFullName })[];
  series: SpendSeries;
}

/** A week starts on Monday, as in ISO weeks. Every bucket is in UTC. */
export type SpendBucket = "day" | "week" | "month";

export interface SpendSeries {
  bucket: SpendBucket;
  /** Oldest first, including buckets with nothing in them. `start` is the bucket's first UTC millisecond. */
  points: { start: number; line: SpendLine }[];
  /** The window starts after the first bucket does, so the first bucket covers only part of its day, week or month. */
  firstPartial: boolean;
  /** The window holds more than `SPEND_SERIES_MAX` months, and the series shows only the newest. The totals and breakdowns still cover the whole window. */
  clipped: boolean;
}

export const SPEND_SERIES_MAX = 92;

const DAY_MS = 86_400_000;

const utcDay = (at: number) => Math.floor(at / DAY_MS) * DAY_MS;

const monthIndex = (at: number) => new Date(at).getUTCFullYear() * 12 + new Date(at).getUTCMonth();

const BUCKETS: Record<SpendBucket, { startOf: (at: number) => number; shift: (start: number, by: number) => number; between: (a: number, b: number) => number }> = {
  day: { startOf: utcDay, shift: (start, by) => start + by * DAY_MS, between: (a, b) => Math.round((b - a) / DAY_MS) },
  week: { startOf: (at) => utcDay(at) - ((new Date(at).getUTCDay() + 6) % 7) * DAY_MS, shift: (start, by) => start + by * 7 * DAY_MS, between: (a, b) => Math.round((b - a) / (7 * DAY_MS)) },
  month: { startOf: (at) => Date.UTC(new Date(at).getUTCFullYear(), new Date(at).getUTCMonth(), 1), shift: (start, by) => Date.UTC(new Date(start).getUTCFullYear(), new Date(start).getUTCMonth() + by, 1), between: (a, b) => monthIndex(b) - monthIndex(a) },
};

/** Sums two lines and keeps what each leaves out (unpriced tokens, unmetered turns), so a sum classifies like a single line. */
export const addSpendLine = (a: SpendLine, b: SpendLine): SpendLine => ({ model: addModelSpend(a.model, b.model), billableSeconds: a.billableSeconds + b.billableSeconds, turns: a.turns + b.turns });

const lineOfTurn = (turn: SpendTurn): SpendLine => ({ model: modelSpendOf([{ metering: turn.metering, ran: true }]), billableSeconds: 0, turns: 1 });

interface SpendInput {
  turns: readonly SpendTurn[];
  computes: readonly SpendCompute[];
  lines: readonly { subject: SpendSubject; line: SpendLine }[];
  window: SpendWindow;
  usdPerHour: number;
}

function breakdown<K>({ turns, computes, lines, window, usdPerHour }: SpendInput, keyOf: (s: SpendSubject) => K, idOf: (k: K) => string): (SpendGroup & { key: K })[] {
  const knownUsd = (line: SpendLine) => knownSpendUsd(line, usdPerHour);
  const groups = new Map<string, { key: K; line: SpendLine }>();
  for (const { subject, line } of lines) {
    const key = keyOf(subject);
    const id = idOf(key);
    const group = groups.get(id);
    groups.set(id, { key, line: group ? addSpendLine(group.line, line) : line });
  }
  const inGroup = (id: string) => (s: SpendSubject) => idOf(keyOf(s)) === id;
  return [...groups.entries()]
    .sort(([a, x], [b, y]) => knownUsd(y.line) - knownUsd(x.line) || y.line.turns - x.line.turns || a.localeCompare(b))
    .map(([id, group]) => ({ ...group, trend: seriesOf(turns.filter(inGroup(id)), computes.filter(inGroup(id)), window).points.map((p) => p.line) }));
}

function seriesOf(turns: readonly SpendTurn[], computes: readonly SpendCompute[], { from, until }: SpendWindow): SpendSeries {
  const last = Math.max(from, until - 1);
  const count = (bucket: SpendBucket) => BUCKETS[bucket].between(BUCKETS[bucket].startOf(from), BUCKETS[bucket].startOf(last)) + 1;
  const bucket = (["day", "week"] as const).find((b) => count(b) <= SPEND_SERIES_MAX) ?? "month";
  const { startOf, shift } = BUCKETS[bucket];
  const clipped = count(bucket) > SPEND_SERIES_MAX;
  const first = clipped ? shift(startOf(last), 1 - SPEND_SERIES_MAX) : startOf(from);
  const shownFrom = Math.max(from, first);
  const buckets = new Map<number, { line: SpendLine; billableMs: number }>();
  for (let start = first; start < until; start = shift(start, 1)) buckets.set(start, { line: NO_SPEND_LINE, billableMs: 0 });
  for (const turn of turns) {
    const entry = buckets.get(startOf(turn.endedAt));
    if (entry) entry.line = addSpendLine(entry.line, lineOfTurn(turn));
  }
  for (const window of computes.flatMap((c) => c.awake)) {
    const end = Math.min(window.to ?? until, until);
    for (let at = Math.max(window.from, shownFrom); at < end; at = shift(startOf(at), 1)) {
      const entry = buckets.get(startOf(at));
      if (entry) entry.billableMs += (Math.min(end, shift(startOf(at), 1)) - at) * sandboxRateFactor(window.plan);
    }
  }
  return {
    bucket,
    points: [...buckets].map(([start, { line, billableMs }]) => ({ start, line: { ...line, billableSeconds: Math.round(billableMs / 1000) } })),
    firstPartial: from > first,
    clipped,
  };
}

export function summarizeSpend(turns: readonly SpendTurn[], computes: readonly SpendCompute[], window: SpendWindow, usdPerHour: number): SpendSummary {
  const awake = computes.map((c) => ({ subject: c, line: { ...NO_SPEND_LINE, billableSeconds: billableSeconds(c.awake, window.until, window.from) } }));
  const lines = [...turns.map((t) => ({ subject: t, line: lineOfTurn(t) })), ...awake.filter(({ line }) => line.billableSeconds > 0)];
  const input: SpendInput = { turns, computes, lines, window, usdPerHour };
  return {
    total: lines.reduce((total, { line }) => addSpendLine(total, line), NO_SPEND_LINE),
    byHarness: breakdown(input, (s) => s.harness, (h) => h).map(({ key, ...group }) => ({ harness: key, ...group })),
    byModel: breakdown(input, (s) => ({ harness: s.harness, model: s.model }), (k) => `${k.harness}\n${k.model ?? ""}`).map(({ key, ...group }) => ({ ...key, ...group })),
    byRepo: breakdown(input, (s) => s.repo, (r) => r).map(({ key, ...group }) => ({ repo: key, ...group })),
    series: seriesOf(turns, computes, window),
  };
}
