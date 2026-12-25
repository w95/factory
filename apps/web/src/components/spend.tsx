"use client";

import type { ComputeUse, ModelSpend } from "@factory/core";
import { computeText, formatUsd, modelSpendText } from "../live/format";
import { useComputeRate } from "./compute-rate";

export function Spend({ model, compute: use, empty, suffix }: { model: ModelSpend; compute: ComputeUse; empty?: string | undefined; suffix?: string | undefined }) {
  const usdPerHour = useComputeRate();
  const compute = use.seconds > 0 ? computeText(use, usdPerHour) : null;
  const spent = modelSpendText(model, compute ? formatUsd(0) : empty);
  return (
    <span className="tabular-nums">
      <span title={spent.title ?? undefined}>
        {spent.text}
        {suffix}
      </span>
      {compute ? <span title={compute.title ?? undefined}> · {compute.text}</span> : null}
    </span>
  );
}
