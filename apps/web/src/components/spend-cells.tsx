"use client";

import { type ModelSpend, totalTokens, type TurnTokens } from "@factory/core";
import { computePrice, computeRateTitle, formatTokens, formatUsd, missingLabel, missingOf, modelSpendText, NOT_METERED, tokensTitle, UNPRICED } from "../live/format";
import { useComputeRate } from "./compute-rate";

const NONE = <span className="text-muted-foreground">-</span>;

const unmeteredText = (n: number) => `${n} ${n === 1 ? "turn" : "turns"} ${NOT_METERED}`;

export function ModelPrice({ model }: { model: ModelSpend }) {
  const unmetered = model.unmeteredTurns > 0 ? unmeteredText(model.unmeteredTurns) : null;
  const unpriced = model.usd !== null && model.unpricedTokens !== null ? `${formatTokens(totalTokens(model.unpricedTokens))} tokens ${UNPRICED}` : null;
  return (
    <span className="flex flex-col items-end" title={modelSpendText(model).title ?? undefined}>
      {model.usd !== null ? formatUsd(model.usd) : missingLabel(missingOf(model)) ? <span className="text-muted-foreground">{missingLabel(missingOf(model))}</span> : NONE}
      {[unpriced, model.usd !== null ? unmetered : null].map((note) => (note ? <span key={note} className="block text-[11px] text-muted-foreground">+ {note}</span> : null))}
    </span>
  );
}

export function ComputePrice({ billableSeconds }: { billableSeconds: number }) {
  const usdPerHour = useComputeRate();
  return <span title={billableSeconds > 0 ? computeRateTitle(usdPerHour) : undefined}>{billableSeconds > 0 ? computePrice(billableSeconds, usdPerHour) : NONE}</span>;
}

export function Tokens({ tokens }: { tokens: TurnTokens | null }) {
  return <span title={tokens ? tokensTitle(tokens) : undefined}>{tokens ? formatTokens(totalTokens(tokens)) : NONE}</span>;
}
