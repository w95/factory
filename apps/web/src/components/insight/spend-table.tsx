"use client";

import { knownSpendUsd, type SpendLine, totalTokens } from "@factory/core";
import { ArrowDownIcon, ArrowUpIcon, ChevronsUpDownIcon, ReceiptIcon } from "lucide-react";
import { AnimatePresence, LayoutGroup, motion, useReducedMotion } from "motion/react";
import { type KeyboardEvent, type PointerEvent, useEffect, useId, useRef, useState } from "react";
import { EmptyPane } from "@/components/empty-pane";
import { ComputePrice, ModelPrice, Tokens } from "@/components/spend-cells";
import { missingLabel, missingOf, spendText } from "@/live/format";
import { cn } from "@/lib/utils";
import { useScrub } from "./scrub";

export interface SpendTableRow {
  key: string;
  name: string;
  line: SpendLine;
  /** One line per bucket of the page's series. */
  trend: SpendLine[];
}

type SortKey = "spend" | "name" | "model" | "compute" | "tokens" | "turns" | "unmetered";
export interface TableSort {
  key: SortKey;
  dir: "asc" | "desc";
}

const SORT_VALUE: Record<Exclude<SortKey, "name">, (line: SpendLine, usdPerHour: number) => number> = {
  spend: knownSpendUsd,
  model: (line) => line.model.usd ?? -1,
  compute: (line) => line.billableSeconds,
  tokens: (line) => (line.model.tokens ? totalTokens(line.model.tokens) : -1),
  turns: (line) => line.turns,
  unmetered: (line) => line.model.unmeteredTurns,
};

/** `spend` is the known spend the trend draws, model spend with a price plus the compute estimate. Ties keep the order rows came in. */
export function sortRows<R extends { name: string; line: SpendLine }>(rows: readonly R[], sort: TableSort, usdPerHour: number): R[] {
  const sign = sort.dir === "asc" ? 1 : -1;
  const value = sort.key === "name" ? null : SORT_VALUE[sort.key];
  return rows
    .map((row, i) => ({ row, i }))
    .sort((a, b) => (value === null ? a.row.name.localeCompare(b.row.name) * sign : (value(a.row.line, usdPerHour) - value(b.row.line, usdPerHour)) * sign) || a.i - b.i)
    .map(({ row }) => row);
}

/**
 * One bucket's readout in a sparkline tooltip. By money it is the known spend, and turns left out of it are named as
 * `missingLabel` names them, never folded into a bare total: `unpriced` alone, or `~$0.05 + unpriced`.
 */
export function trendReadout(line: SpendLine, usdPerHour: number, byUsd: boolean): string {
  if (!byUsd) return `${line.turns} ${line.turns === 1 ? "turn" : "turns"}`;
  const known = spendText(line, usdPerHour);
  const left = missingLabel(missingOf(line.model));
  return left === null || known === left ? known : `${known} + ${left}`;
}

interface Trend {
  values: number[];
  labels: string[];
  readouts: string[];
}

function Sparkline({ name, trend }: { name: string; trend: Trend }) {
  const uid = useId().replace(/:/g, "");
  const reduce = useReducedMotion();
  const boxRef = useRef<HTMLDivElement>(null);
  const [{ index: hover }, scrub] = useScrub(boxRef);
  const [W, setW] = useState(88);
  const H = 28;
  useEffect(() => {
    const parent = boxRef.current?.parentElement;
    if (!parent) return;
    const ro = new ResizeObserver(([entry]) => setW(Math.max(40, Math.round(entry?.contentRect.width ?? 0))));
    ro.observe(parent);
    return () => ro.disconnect();
  }, []);
  const s = trend.values;
  if (s.length === 0) return null;
  const min = Math.min(...s);
  const max = Math.max(...s);
  const x = (i: number) => (s.length === 1 ? W / 2 : (i / (s.length - 1)) * (W - 4) + 2);
  const y = (v: number) => H - 3 - ((v - min) / (max - min || 1)) * (H - 6);
  const line = s.map((v, i) => `${i ? "L" : "M"}${x(i).toFixed(1)} ${y(v).toFixed(1)}`).join(" ");
  const stroke = "var(--color-muted-foreground)";
  const at = hover ?? s.length - 1;

  function onPointer(e: PointerEvent<HTMLDivElement>) {
    const r = e.currentTarget.getBoundingClientRect();
    scrub({ type: "point", index: Math.max(0, Math.min(s.length - 1, Math.round(((e.clientX - r.left - 2) / (W - 4)) * (s.length - 1)))), pointerType: e.pointerType });
  }
  function onKey(e: KeyboardEvent<HTMLDivElement>) {
    const cur = hover ?? s.length - 1;
    const next = e.key === "ArrowLeft" ? cur - 1 : e.key === "ArrowRight" ? cur + 1 : e.key === "Home" ? 0 : e.key === "End" ? s.length - 1 : null;
    if (e.key === "Escape") return scrub({ type: "clear" });
    if (next === null) return;
    e.preventDefault();
    scrub({ type: "key", index: Math.max(0, Math.min(s.length - 1, next)) });
  }

  return (
    <div
      aria-label={`${name} trend, ${trend.readouts[0] ?? ""} on ${trend.labels[0] ?? ""} to ${trend.readouts.at(-1) ?? ""} on ${trend.labels.at(-1) ?? ""}. Arrow keys to inspect.`}
      className="relative -my-1 cursor-crosshair rounded-md py-1 outline-none focus-visible:ring-2 focus-visible:ring-ring"
      onBlur={() => scrub({ type: "clear" })}
      onFocus={(e) => e.currentTarget.matches(":focus-visible") && scrub({ type: "key", index: s.length - 1 })}
      onKeyDown={onKey}
      onPointerDown={onPointer}
      onPointerLeave={() => scrub({ type: "leave" })}
      onPointerMove={onPointer}
      ref={boxRef}
      role="img"
      style={{ width: W }}
      tabIndex={0}
    >
      <svg aria-hidden className="block overflow-visible" height={H} width={W}>
        <defs>
          <linearGradient id={`${uid}-a`} x1="0" x2="0" y1="0" y2="1">
            <stop offset="0%" style={{ stopColor: stroke, stopOpacity: 0.18 }} />
            <stop offset="100%" style={{ stopColor: stroke, stopOpacity: 0 }} />
          </linearGradient>
        </defs>
        <path d={`${line} L${x(s.length - 1)} ${H} L${x(0)} ${H} Z`} fill={`url(#${uid}-a)`} />
        <motion.path animate={{ pathLength: 1 }} d={line} fill="none" initial={{ pathLength: 0 }} stroke={stroke} strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.5} transition={{ duration: reduce ? 0 : 0.7, ease: [0.23, 1, 0.32, 1] }} />
        {hover !== null ? <line className="stroke-foreground/20" x1={x(at)} x2={x(at)} y1={0} y2={H} /> : null}
        <circle className="stroke-card" cx={x(at)} cy={y(s[at] ?? 0)} fill={stroke} r={hover !== null ? 3 : 2.25} strokeWidth={1.5} />
      </svg>
      <AnimatePresence>
        {hover !== null ? (
          <motion.div
            animate={{ opacity: 1 }}
            className="pointer-events-none absolute top-full z-20 mt-1 -translate-x-1/2 whitespace-nowrap rounded-md border bg-popover px-2 py-1 text-popover-foreground text-xs shadow-md/5"
            exit={{ opacity: 0, transition: { duration: 0.08 } }}
            initial={{ opacity: 0 }}
            style={{ left: x(at) }}
            transition={{ duration: reduce ? 0 : 0.12 }}
          >
            <span className="text-muted-foreground">{trend.labels[at]}</span> <span className="font-medium tabular-nums">{trend.readouts[at]}</span>
          </motion.div>
        ) : null}
      </AnimatePresence>
    </div>
  );
}

/** A repository name may wrap after its owner, `acme/` then `web`, rather than inside a word. */
function BreakAfterSlash({ text }: { text: string }) {
  const at = text.indexOf("/");
  if (at === -1) return text;
  return (
    <>
      {text.slice(0, at + 1)}
      <wbr />
      {text.slice(at + 1)}
    </>
  );
}

/** devl's sparkline table over one breakdown of the period: a dense row per agent, model or repository with its trend over the page's buckets. The trend is the known spend (model spend with a price plus the compute estimate), or turns when nothing in the table has a price. */
export function SpendTable({ title, noun, rows, pointLabels, usdPerHour, mono = false, className }: { title: string; noun: { one: string; many: string }; rows: SpendTableRow[]; pointLabels: string[]; usdPerHour: number; mono?: boolean; className?: string }) {
  const reduce = useReducedMotion();
  const [sort, setSort] = useState<TableSort>({ key: "spend", dir: "desc" });
  const byUsd = rows.some((r) => knownSpendUsd(r.line, usdPerHour) > 0);
  const unmetered = rows.reduce((n, r) => n + r.line.model.unmeteredTurns, 0);

  const sorted = sortRows(rows, sort, usdPerHour);

  const trendOf = (row: SpendTableRow): Trend => ({
    values: row.trend.map((l) => (byUsd ? knownSpendUsd(l, usdPerHour) : l.turns)),
    labels: pointLabels,
    readouts: row.trend.map((l) => trendReadout(l, usdPerHour, byUsd)),
  });

  function toggle(key: SortKey) {
    setSort((s) => (s.key === key ? { key, dir: s.dir === "asc" ? "desc" : "asc" } : { key, dir: key === "name" ? "asc" : "desc" }));
  }

  const head = (key: SortKey | null, label: string, align: "start" | "end" = "start", extra?: string) => {
    const on = key !== null && sort.key === key;
    return (
      <div aria-sort={on ? (sort.dir === "asc" ? "ascending" : "descending") : key ? "none" : undefined} className={cn("flex", align === "end" ? "justify-end" : "justify-start", extra)} role="columnheader">
        {key ? (
          <button
            className={cn(
              "inline-flex h-7 cursor-pointer items-center gap-1 rounded-md px-1.5 outline-none transition-colors duration-150 hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring",
              // The button's padding hangs out on the side away from the next column, so two sortable headers never touch.
              align === "end" ? "-me-1.5" : "-ms-1.5",
              on && "text-foreground",
            )}
            onClick={() => toggle(key)}
            type="button"
          >
            {label}
            {on ? sort.dir === "asc" ? <ArrowUpIcon className="size-3" /> : <ArrowDownIcon className="size-3" /> : <ChevronsUpDownIcon className="size-3 opacity-50" />}
          </button>
        ) : (
          <span className="inline-flex h-7 items-center">{label}</span>
        )}
      </div>
    );
  };

  // Turns is 64px and Tokens 72px so their sort arrows never run into the column before them. Narrow: name, spend, turns, and the trend once the card has room. Wide: every measure, the known spend first.
  const cols = "grid grid-cols-[minmax(0,1fr)_80px_64px] items-center gap-x-3 @min-[28rem]:grid-cols-[minmax(0,1fr)_64px_80px_64px] @min-[48rem]:grid-cols-[minmax(0,1fr)_112px_80px_96px_80px_72px_64px_96px]";
  const wideOnly = "hidden @min-[48rem]:flex";
  const headingId = `breakdown-${title.toLowerCase().replaceAll(" ", "-")}`;

  return (
    <section aria-labelledby={headingId} className={cn("@container w-full rounded-xl border bg-card p-4 text-card-foreground shadow-xs/5 sm:p-5", className)}>
      <header className="flex flex-wrap items-start justify-between gap-x-3 gap-y-2">
        <div className="flex min-w-0 flex-col gap-0.5">
          <h2 className="font-medium text-sm" id={headingId}>
            {title}
          </h2>
          {rows.length > 0 ? <p className="text-muted-foreground text-xs">{byUsd ? "Trend of the model spend plus the compute estimate" : "Trend of the turns, since no turn here is priced"}</p> : null}
        </div>
        <div className="flex items-center gap-3 text-muted-foreground text-xs tabular-nums">
          {unmetered > 0 ? (
            <span className="inline-flex items-center gap-1.5">
              <span className="size-1.5 rounded-full bg-warning" />
              {unmetered} not metered
            </span>
          ) : null}
          <span>
            {rows.length} {rows.length === 1 ? noun.one : noun.many}
          </span>
        </div>
      </header>

      <div aria-label={title} className="mt-4 text-xs" role="table">
        <div className={cn(cols, "mb-1 border-b pb-1.5 text-muted-foreground")} role="row">
          {head("name", "Name")}
          {head(null, "Trend", "start", "hidden @min-[28rem]:flex")}
          {head("spend", "Spend", "end")}
          {head("model", "Model spend", "end", wideOnly)}
          {head("compute", "Compute", "end", wideOnly)}
          {head("tokens", "Tokens", "end", wideOnly)}
          {head("turns", "Turns", "end")}
          {head("unmetered", "Not metered", "end", wideOnly)}
        </div>
        <LayoutGroup>
          <div role="rowgroup">
            {sorted.length === 0 ? <EmptyPane size="inline" icon={ReceiptIcon} title="Nothing ran in this period" body="Rows show up once a turn ends in the period." /> : null}
            {sorted.map((r) => (
              <motion.div
                className={cn(cols, "relative -mx-2 min-h-11 rounded-lg px-2 py-1.5 text-[13px] transition-colors duration-150 hover:bg-accent/60")}
                data-key={r.key}
                key={r.key}
                layout="position"
                role="row"
                transition={reduce ? { duration: 0 } : { type: "spring", stiffness: 500, damping: 40 }}
              >
                <div className="min-w-0" role="cell">
                  <span className={cn("line-clamp-2 text-foreground @min-[48rem]:line-clamp-1", mono ? "font-mono text-xs break-words" : "font-medium [overflow-wrap:anywhere]")} title={r.name}>
                    {mono ? <BreakAfterSlash text={r.name} /> : r.name}
                  </span>
                </div>
                <div className="hidden @min-[28rem]:block" role="cell">
                  <Sparkline name={r.name} trend={trendOf(r)} />
                </div>
                <div className="flex justify-end whitespace-nowrap font-medium tabular-nums" role="cell">
                  {spendText(r.line, usdPerHour)}
                </div>
                <div className={cn(wideOnly, "justify-end text-right tabular-nums")} role="cell">
                  <ModelPrice model={r.line.model} />
                </div>
                <div className={cn(wideOnly, "justify-end tabular-nums")} role="cell">
                  <ComputePrice billableSeconds={r.line.billableSeconds} />
                </div>
                <div className={cn(wideOnly, "justify-end tabular-nums")} role="cell">
                  <Tokens tokens={r.line.model.tokens} />
                </div>
                <div className="flex justify-end tabular-nums" role="cell">
                  {r.line.turns}
                </div>
                <div className={cn(wideOnly, "justify-end text-muted-foreground tabular-nums")} role="cell">
                  {r.line.model.unmeteredTurns}
                </div>
              </motion.div>
            ))}
          </div>
        </LayoutGroup>
      </div>
    </section>
  );
}
