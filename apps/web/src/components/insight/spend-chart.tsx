"use client";

import { computeUsd, SPEND_SERIES_MAX, type SpendBucket } from "@factory/core";
import { KEYS, pressedKey } from "@/components/palette/shortcuts";
import { AnimatePresence, motion, useReducedMotion } from "motion/react";
import { type KeyboardEvent, type PointerEvent, useEffect, useId, useRef, useState } from "react";
import { Tabs, TabsList, TabsTab } from "@/components/ui/tabs";
import { estimateUsd, formatUsd, type Missing, missingLabel } from "@/live/format";
import { cn } from "@/lib/utils";
import { Roll } from "./roll";
import { useScrub } from "./scrub";
import { BUCKET_TEXT, type SpendPoint, tickIndexes, tickLabel } from "./spend-buckets";

export interface SpendChartSeries {
  bucket: SpendBucket;
  points: readonly SpendPoint[];
  firstPartial: boolean;
  clipped: boolean;
}

type View = "spend" | "turns";
export type LineId = "model" | "compute" | "turns";

interface ChartLine {
  id: LineId;
  name: string;
  color: string;
  valueOf: (p: SpendPoint, usdPerHour: number) => number;
  readout: (p: SpendPoint, usdPerHour: number) => string;
}

const noPrice = (p: SpendPoint) => p.modelUsd === null && missingLabel(p.missing) !== null;

function modelReadout(p: SpendPoint) {
  const missing = missingLabel(p.missing);
  if (p.modelUsd === null) return missing ?? formatUsd(0);
  return missing ? `${formatUsd(p.modelUsd)} + ${missing}` : formatUsd(p.modelUsd);
}

const anyMissing = (points: readonly SpendPoint[]): Missing => ({ tokens: points.some((p) => p.missing.tokens), unmetered: points.some((p) => p.missing.unmetered) });

const LINES: Record<LineId, ChartLine> = {
  model: { id: "model", name: "Model spend", color: "var(--color-chart-1)", valueOf: (p) => p.modelUsd ?? 0, readout: modelReadout },
  compute: { id: "compute", name: "Compute estimate", color: "var(--color-chart-2)", valueOf: (p, rate) => computeUsd(p.billableSeconds, rate), readout: (p, rate) => estimateUsd(computeUsd(p.billableSeconds, rate)) },
  turns: { id: "turns", name: "Turns", color: "var(--color-chart-1)", valueOf: (p) => p.turns, readout: (p) => String(p.turns) },
};

const VIEWS: Record<View, { label: string; lines: LineId[] }> = {
  spend: { label: "Spend", lines: ["model", "compute"] },
  turns: { label: "Turns", lines: ["turns"] },
};

/** The axis says `$0.00` for nothing, as every other money figure does. Steps are whole cents, so `formatUsd` never rounds a tick. */
function axisUsd(v: number) {
  if (v >= 1000) return `$${new Intl.NumberFormat("en-US", { notation: "compact", maximumFractionDigits: 1 }).format(v)}`;
  return formatUsd(v);
}

/** What the visible spend lines add up to. While the model line shows, left-out turns are named as `missingLabel` names them, never folded into a bare total: `unpriced` when nothing has a price, `~$0.05 + unpriced` when only part does. */
export function spendReadout({ modelUsd, missing, compute }: { modelUsd: number | null; missing: Missing; compute: number }, show: ReadonlySet<LineId>) {
  const usd = (show.has("model") ? (modelUsd ?? 0) : 0) + (show.has("compute") ? compute : 0);
  const known = show.has("compute") && compute > 0 ? estimateUsd(usd) : formatUsd(usd);
  const left = missingLabel(missing);
  if (!show.has("model") || !left) return known;
  return usd === 0 ? left : `${known} + ${left}`;
}

const HEIGHT = 168;
const PAD_TOP = 10;
const PAD_BOTTOM = 22;
const AXIS = 44;
const SAMPLES = 180;

function sampleCurve(values: number[], count: number) {
  const n = values.length;
  if (n === 0) return [];
  if (n === 1) return Array.from({ length: count }, () => values[0] ?? 0);
  const at = (i: number) => values[Math.max(0, Math.min(n - 1, i))] ?? 0;
  return Array.from({ length: count }, (_, k) => {
    const u = (k / (count - 1)) * (n - 1);
    const i = Math.min(n - 2, Math.floor(u));
    const s = u - i;
    const p0 = at(i - 1);
    const p1 = at(i);
    const p2 = at(i + 1);
    const p3 = at(i + 2);
    return 0.5 * (2 * p1 + (-p0 + p2) * s + (2 * p0 - 5 * p1 + 4 * p2 - p3) * s * s + (-p0 + 3 * p1 - 3 * p2 + p3) * s * s * s);
  });
}

/** 1, 2, 2.5 or 5 times a power of ten. Money skips 2.5 below a dollar and never steps under a cent, so each tick is whole cents: $0.05, never $0.025 shown as $0.03. */
export function niceStep(raw: number, money = false) {
  const pow = 10 ** Math.floor(Math.log10(raw));
  const unit = raw / pow;
  const quarter = !money || pow >= 1;
  const step = (unit <= 1 ? 1 : unit <= 2 ? 2 : unit <= 2.5 && quarter ? 2.5 : unit <= 5 ? 5 : 10) * pow;
  return money ? Math.max(0.01, Math.round(step * 100) / 100) : step;
}

/** devl's metric card over the spend series core returns: one UTC day, week or month per point. The pointer, a tap or the arrow keys scrub a bucket; a bucket with nothing priced reads `unpriced` or `not metered` and gets a hollow mark on the baseline. The hidden table carries the same numbers for screen readers. */
export function SpendChart({ series, usdPerHour }: { series: SpendChartSeries; usdPerHour: number }) {
  const { bucket, points, firstPartial, clipped } = series;
  const reduce = useReducedMotion();
  const uid = useId().replace(/:/g, "");
  const wrapRef = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(420);
  const [view, setView] = useState<View>("spend");
  const [hidden, setHidden] = useState<ReadonlySet<LineId>>(() => new Set());
  const [{ index: active }, scrub] = useScrub(wrapRef);
  const [announce, setAnnounce] = useState("");
  const [scrubbing, setScrubbing] = useState(false);

  useEffect(() => {
    const el = wrapRef.current;
    if (!el) return;
    const ro = new ResizeObserver(([entry]) => setWidth(Math.max(200, entry?.contentRect.width ?? 0)));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const text = BUCKET_TEXT[bucket];
  const n = points.length;
  const lines = VIEWS[view].lines.map((id) => LINES[id]);
  const shown = new Set(lines.filter((l) => !hidden.has(l.id)).map((l) => l.id));
  const usd = view === "spend";
  const fmtAxis = usd ? axisUsd : (v: number) => String(Number(v.toPrecision(3)));

  const plotW = width - AXIS;
  const plotH = HEIGHT - PAD_TOP - PAD_BOTTOM;
  const peak = Math.max(0, ...points.flatMap((p) => lines.filter((l) => shown.has(l.id)).map((l) => l.valueOf(p, usdPerHour))));
  // An all-zero series draws only the zero baseline, not a made-up scale.
  const rawMax = peak || 1;
  const step = usd ? niceStep(rawMax / 3, true) : Math.max(1, niceStep(rawMax / 3));
  const max = Math.ceil((rawMax * 1.08) / step) * step;
  const xAt = (i: number) => AXIS + (n === 1 ? plotW / 2 : (i / Math.max(1, n - 1)) * plotW);
  const yAt = (v: number) => PAD_TOP + plotH - (Math.max(0, Math.min(max, v)) / max) * plotH;

  const paths = lines.map((l) => {
    const ys = sampleCurve(
      points.map((p) => l.valueOf(p, usdPerHour)),
      SAMPLES,
    );
    const line = ys.map((v, k) => `${k ? "L" : "M"}${(AXIS + (k / (SAMPLES - 1)) * plotW).toFixed(2)} ${yAt(v).toFixed(2)}`).join(" ");
    return { line, area: `${line} L${(AXIS + plotW).toFixed(2)} ${PAD_TOP + plotH} L${AXIS} ${PAD_TOP + plotH} Z` };
  });

  const sumOf = (l: ChartLine) => points.reduce((sum, p) => sum + l.valueOf(p, usdPerHour), 0);
  const filled = lines.filter((l) => shown.has(l.id)).reduce<ChartLine | null>((best, l) => (best === null || sumOf(l) > sumOf(best) ? l : best), null);
  const readoutAt = (p: SpendPoint) => (usd ? spendReadout({ modelUsd: p.modelUsd, missing: p.missing, compute: computeUsd(p.billableSeconds, usdPerHour) }, shown) : String(p.turns));
  const modelSum = points.some((p) => p.modelUsd !== null) ? points.reduce((s, p) => s + (p.modelUsd ?? 0), 0) : null;
  const turnSum = points.reduce((s, p) => s + p.turns, 0);
  const computeSum = points.reduce((s, p) => s + computeUsd(p.billableSeconds, usdPerHour), 0);
  const focused = active === null ? null : points[active];
  const headline = focused ? readoutAt(focused) : usd ? spendReadout({ modelUsd: modelSum, missing: anyMissing(points), compute: computeSum }, shown) : String(turnSum);
  const notes = [clipped && `newest ${SPEND_SERIES_MAX} months shown`, firstPartial && `first ${text.one} partial`].filter(Boolean);
  const caption = focused ? `${text.label(focused.start)}, UTC` : `${n} ${n === 1 ? text.one : text.many}, UTC${notes.length > 0 ? ` (${notes.join(", ")})` : ""}`;
  const gridValues = peak === 0 ? [0] : Array.from({ length: Math.round(max / step) + 1 }, (_, i) => Math.round(i * step * 100) / 100);
  const xLabels = tickIndexes(n);
  const estimated = usd && shown.has("compute") && (focused ? computeUsd(focused.billableSeconds, usdPerHour) : computeSum) > 0;
  const unpricedMarks = usd && shown.has("model") ? points.flatMap((p, i) => (noPrice(p) ? [i] : [])) : [];
  const spring = reduce ? { duration: 0 } : { type: "spring" as const, stiffness: 260, damping: 30 };
  const title = `${VIEWS[view].label} by ${text.one}`;

  function onPointer(e: PointerEvent<HTMLDivElement>) {
    if (n === 0) return;
    const rect = e.currentTarget.getBoundingClientRect();
    const x = e.clientX - rect.left - AXIS;
    setScrubbing(true);
    scrub({ type: "point", index: Math.max(0, Math.min(n - 1, Math.round((x / plotW) * (n - 1)))), pointerType: e.pointerType });
  }

  function onKeyDown(e: KeyboardEvent<HTMLDivElement>) {
    if (n === 0) return;
    let next: number | null = null;
    const key = pressedKey(KEYS.spend.inspect, e) ?? pressedKey(KEYS.spend.ends, e) ?? pressedKey(KEYS.spend.leave, e);
    if (key === "right") next = Math.min(n - 1, (active ?? -1) + 1);
    else if (key === "left") next = Math.max(0, (active ?? n) - 1);
    else if (key === "home") next = 0;
    else if (key === "end") next = n - 1;
    else if (key === "esc") {
      scrub({ type: "clear" });
      return;
    } else return;
    e.preventDefault();
    setScrubbing(true);
    scrub({ type: "key", index: next });
    const p = points[next];
    if (!p) return;
    setAnnounce(
      `${text.label(p.start)}: ${lines
        .filter((l) => shown.has(l.id))
        .map((l) => `${l.name} ${l.readout(p, usdPerHour)}`)
        .join(", ")}`,
    );
  }

  const tipLeft = active === null ? 0 : xAt(active);
  const flip = tipLeft > width * 0.58;

  return (
    <section aria-label="Spend over time" className="w-full rounded-xl border bg-card p-4 text-card-foreground shadow-xs/5 sm:p-5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex min-w-0 flex-col gap-1.5">
          <h2 className="font-medium text-sm">{title}</h2>
          <Roll className="font-semibold text-3xl tracking-tight" instant={scrubbing} text={headline} />
          <div className="flex items-center gap-2 text-xs">
            {estimated ? <span className="inline-flex items-center rounded-full bg-muted px-1.5 py-0.5 font-medium text-muted-foreground">Estimate</span> : null}
            <AnimatePresence initial={false} mode="popLayout">
              <motion.span
                animate={{ opacity: 1, y: 0 }}
                className="text-muted-foreground tabular-nums"
                exit={{ opacity: 0, y: -4 }}
                initial={{ opacity: 0, y: 4 }}
                key={view}
                transition={{ duration: reduce || scrubbing ? 0 : 0.15, ease: "easeOut" }}
              >
                {caption}
              </motion.span>
            </AnimatePresence>
          </div>
        </div>
        <Tabs
          onValueChange={(v) => {
            setScrubbing(false);
            setView(v as View);
            scrub({ type: "clear" });
          }}
          value={view}
        >
          <TabsList aria-label="Chart metric">
            {(Object.keys(VIEWS) as View[]).map((v) => (
              <TabsTab className="px-2 text-muted-foreground text-xs sm:text-xs" key={v} value={v}>
                {VIEWS[v].label}
              </TabsTab>
            ))}
          </TabsList>
        </Tabs>
      </div>

      <div
        aria-label={`${title}, UTC. Use the arrow keys to inspect each ${text.one}.`}
        className="relative mt-4 cursor-crosshair touch-pan-y rounded-lg outline-none focus-visible:ring-2 focus-visible:ring-ring"
        onBlur={() => {
          scrub({ type: "clear" });
          setScrubbing(false);
        }}
        onKeyDown={onKeyDown}
        onPointerDown={onPointer}
        onPointerLeave={() => scrub({ type: "leave" })}
        onPointerMove={onPointer}
        ref={wrapRef}
        role="application"
        tabIndex={0}
      >
        <svg aria-hidden className="block overflow-visible" height={HEIGHT} width={width}>
          <defs>
            {lines.map((l) => (
              <linearGradient id={`${uid}-fill-${l.id}`} key={l.id} x1="0" x2="0" y1="0" y2="1">
                <stop offset="0%" style={{ stopColor: l.color, stopOpacity: 0.22 }} />
                <stop offset="100%" style={{ stopColor: l.color, stopOpacity: 0 }} />
              </linearGradient>
            ))}
          </defs>

          {gridValues.map((v) => (
            <motion.g animate={{ y: yAt(v), opacity: 1 }} initial={{ y: yAt(v), opacity: 0 }} key={`${view}-${v}`} transition={spring}>
              <line className="stroke-border" strokeDasharray={v === 0 ? undefined : "2 4"} x1={AXIS} x2={width} y1={0} y2={0} />
              <text className="fill-muted-foreground text-[10px] tabular-nums" dominantBaseline="middle" x={0} y={0}>
                {fmtAxis(v)}
              </text>
            </motion.g>
          ))}

          {xLabels.map((i, k) => {
            const p = points[i];
            if (!p) return null;
            return (
              <text className="fill-muted-foreground text-[10px] tabular-nums" key={`${bucket}-${p.start}`} textAnchor={xLabels.length === 1 ? "middle" : k === 0 ? "start" : k === xLabels.length - 1 ? "end" : "middle"} x={xAt(i)} y={HEIGHT - 4}>
                {tickLabel(bucket, p.start)}
              </text>
            );
          })}

          {lines.map((l, i) => (
            <motion.path
              animate={{ d: paths[i]?.area, opacity: filled?.id === l.id ? 1 : 0 }}
              d={paths[i]?.area}
              fill={`url(#${uid}-fill-${l.id})`}
              initial={false}
              key={`area-${l.id}`}
              transition={spring}
            />
          ))}
          {lines.map((l, i) => (
            <motion.path
              animate={{ d: paths[i]?.line, opacity: shown.has(l.id) ? 1 : 0, pathLength: 1 }}
              d={paths[i]?.line}
              fill="none"
              initial={{ pathLength: 0 }}
              key={`line-${l.id}`}
              stroke={l.color}
              strokeLinecap="round"
              strokeLinejoin="round"
              strokeWidth={i === 0 ? 2 : 1.5}
              transition={{ ...spring, pathLength: reduce ? { duration: 0 } : { duration: 0.6, ease: [0.23, 1, 0.32, 1] } }}
            />
          ))}

          {unpricedMarks.map((i) => (
            <circle className="fill-card stroke-muted-foreground" cx={xAt(i)} cy={PAD_TOP + plotH} key={`unpriced-${i}`} r={2.5} strokeWidth={1.25} />
          ))}

          <AnimatePresence>
            {focused && active !== null ? (
              <motion.g animate={{ opacity: 1 }} exit={{ opacity: 0 }} initial={{ opacity: 0 }} transition={{ duration: reduce ? 0 : 0.12 }}>
                <motion.line animate={{ x1: xAt(active), x2: xAt(active) }} className="stroke-foreground/25" initial={false} strokeDasharray="3 3" transition={spring} x1={xAt(active)} x2={xAt(active)} y1={PAD_TOP - 4} y2={PAD_TOP + plotH} />
                {lines.map((l) =>
                  shown.has(l.id) ? (
                    <motion.circle
                      animate={{ cx: xAt(active), cy: yAt(l.valueOf(focused, usdPerHour)) }}
                      className="stroke-card"
                      cx={xAt(active)}
                      cy={yAt(l.valueOf(focused, usdPerHour))}
                      fill={l.color}
                      initial={false}
                      key={l.id}
                      r={4}
                      strokeWidth={2}
                      transition={spring}
                    />
                  ) : null,
                )}
              </motion.g>
            ) : null}
          </AnimatePresence>
        </svg>

        <AnimatePresence>
          {focused ? (
            <motion.div
              animate={{ opacity: 1, scale: 1, x: flip ? tipLeft - 12 : tipLeft + 12 }}
              className={cn(
                "pointer-events-none absolute top-0 left-0 z-10 min-w-40 rounded-xl border bg-popover p-2.5 text-popover-foreground text-xs shadow-md/5 transition-[translate] duration-200 ease-out",
                flip && "-translate-x-full",
              )}
              exit={{ opacity: 0, scale: 0.96, transition: { duration: reduce ? 0 : 0.1 } }}
              initial={{ opacity: 0, scale: 0.96, x: flip ? tipLeft - 12 : tipLeft + 12 }}
              style={{ originX: flip ? 1 : 0, originY: 0 }}
              transition={spring}
            >
              <div className="mb-1.5 font-medium">{text.label(focused.start)}</div>
              <div className="flex flex-col gap-1">
                {lines.map((l) =>
                  shown.has(l.id) ? (
                    <div className="flex items-center gap-2" key={l.id}>
                      <span className="size-2 rounded-full" style={{ background: l.color }} />
                      <span className="text-muted-foreground">{l.name}</span>
                      <span className={cn("ms-auto font-medium tabular-nums", l.id === "model" && noPrice(focused) && "font-normal text-muted-foreground")}>{l.readout(focused, usdPerHour)}</span>
                    </div>
                  ) : null,
                )}
                {usd ? (
                  <div className="flex items-center gap-2 text-muted-foreground">
                    <span className="size-2" />
                    Turns
                    <span className="ms-auto tabular-nums">{focused.turns}</span>
                  </div>
                ) : null}
              </div>
            </motion.div>
          ) : null}
        </AnimatePresence>
        <span aria-live="polite" className="sr-only">
          {announce}
        </span>
      </div>

      <div className="mt-3 flex flex-wrap items-center gap-1.5">
        {lines.map((l) => (
          <button
            aria-pressed={shown.has(l.id)}
            className={cn(
              "relative inline-flex h-7 cursor-pointer items-center gap-1.5 rounded-full border px-2.5 text-xs outline-none transition-[opacity,background-color,transform] duration-150 ease-out after:absolute after:-inset-y-0.5 after:inset-x-0 hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring motion-safe:active:scale-[0.97]",
              !shown.has(l.id) && "opacity-50",
            )}
            key={l.id}
            onClick={() => {
              setScrubbing(false);
              setHidden((prev) => {
                const next = new Set(prev);
                if (next.has(l.id)) next.delete(l.id);
                else if (lines.length - next.size > 1) next.add(l.id);
                return next;
              });
            }}
            type="button"
          >
            <motion.span
              animate={{ scale: shown.has(l.id) ? 1 : 0.5 }}
              className="size-2 rounded-full"
              style={{ background: l.color }}
              transition={reduce ? { duration: 0 } : { type: "spring", duration: 0.25, bounce: 0 }}
            />
            {l.name}
          </button>
        ))}
        {unpricedMarks.length > 0 ? (
          <span className="ms-1 inline-flex items-center gap-1.5 text-muted-foreground text-xs">
            <span aria-hidden className="size-2 rounded-full border border-muted-foreground" />
            {missingLabel(anyMissing(unpricedMarks.flatMap((i) => points[i] ?? [])))}
          </span>
        ) : null}
      </div>

      {/* sr-only on the table itself still lays it out at full width and scrolls a 320px page sideways; a clipped wrapper does not. */}
      <div className="sr-only">
        <table>
          <caption>Spend by UTC {text.one}</caption>
          <thead>
            <tr>
              <th scope="col">{text.column}</th>
              <th scope="col">Model spend</th>
              <th scope="col">Compute estimate</th>
              <th scope="col">Turns</th>
            </tr>
          </thead>
          <tbody>
            {points.map((p) => (
              <tr key={p.start}>
                <th scope="row">{text.label(p.start)}</th>
                <td>{LINES.model.readout(p, usdPerHour)}</td>
                <td>{LINES.compute.readout(p, usdPerHour)}</td>
                <td>{p.turns}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}
