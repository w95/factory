import type { SpendBucket, SpendLine } from "@factory/core";
import { type Missing, missingOf } from "@/live/format";

export const BUCKET_TEXT: Record<SpendBucket, { one: string; many: string; column: string; label: (start: number) => string }> = {
  day: { one: "day", many: "days", column: "Day", label: (start) => new Date(start).toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" }) },
  week: { one: "week", many: "weeks", column: "Week", label: (start) => `Week of ${new Date(start).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" })}` },
  month: { one: "month", many: "months", column: "Month", label: (start) => new Date(start).toLocaleDateString("en-US", { month: "short", year: "numeric", timeZone: "UTC" }) },
};

export const tickLabel = (bucket: SpendBucket, start: number) => (bucket === "week" ? BUCKET_TEXT.day.label(start) : BUCKET_TEXT[bucket].label(start));

/** The first, middle and last bucket, each once. */
export const tickIndexes = (count: number) => [...new Set([0, Math.floor((count - 1) / 2), Math.max(0, count - 1)])];

/** `missing` names the turns `modelUsd` leaves out: tokens with no price, or no metering at all. */
export interface SpendPoint {
  start: number;
  modelUsd: number | null;
  missing: Missing;
  billableSeconds: number;
  turns: number;
}

export const spendPointOf = (start: number, { model, billableSeconds, turns }: SpendLine): SpendPoint => ({
  start,
  modelUsd: model.usd,
  missing: missingOf(model),
  billableSeconds,
  turns,
});
