import type { TurnId } from "./ids";
import { sandboxMemoryLimitMb, type SandboxPlan } from "./sandbox-plan";

export { sandboxMemoryLimitMb };

export const MEMORY_RUNTIMES = ["node", "jvm", "go"] as const;
export type MemoryRuntime = (typeof MEMORY_RUNTIMES)[number];

export interface RaisedLimit {
  runtime: MemoryRuntime;
  askedMb: number;
  limitMb: number;
}

/** The newest turn whose agent set a memory limit above the factory's, as the job's projection carries it. */
export interface MemoryLimitNote {
  turn: TurnId;
  plan: SandboxPlan;
  raised: RaisedLimit[];
  at: Date;
}

const BYTES_PER_MB = 1024 * 1024;

const UNIT_BYTES: Readonly<Record<string, number>> = {
  "": 1,
  b: 1,
  k: 1024,
  kib: 1024,
  m: BYTES_PER_MB,
  mib: BYTES_PER_MB,
  g: 1024 * BYTES_PER_MB,
  gib: 1024 * BYTES_PER_MB,
  tib: 1024 * 1024 * BYTES_PER_MB,
};

const OPTION_START = String.raw`(?:^|[\s"'=;&|(])`;
const VALUE_END = String.raw`(?![\w.])`;

const LIMIT_PATTERNS: readonly { runtime: MemoryRuntime; pattern: RegExp; toMb: (amount: number, unit: string) => number }[] = [
  { runtime: "node", pattern: new RegExp(`${OPTION_START}--max[-_]old[-_]space[-_]size(?:=|\\s+)(\\d+)()${VALUE_END}`, "g"), toMb: (amount) => amount },
  { runtime: "jvm", pattern: new RegExp(`${OPTION_START}-Xmx(\\d+)([kmg]?)${VALUE_END}`, "gi"), toMb: bytesToMb },
  { runtime: "jvm", pattern: new RegExp(`${OPTION_START}-XX:MaxRAM=(\\d+)([kmg]?)${VALUE_END}`, "gi"), toMb: bytesToMb },
  { runtime: "go", pattern: new RegExp(`${OPTION_START}GOMEMLIMIT=["']?(\\d+)(B|KiB|MiB|GiB|TiB)?${VALUE_END}`, "g"), toMb: bytesToMb },
];

function bytesToMb(amount: number, unit: string): number {
  return (amount * (UNIT_BYTES[unit.toLowerCase()] ?? Number.NaN)) / BYTES_PER_MB;
}

/** The memory limits a command line sets above `limitMb`: --max-old-space-size (also inside NODE_OPTIONS), -Xmx / -XX:MaxRAM, GOMEMLIMIT. One entry per runtime, the largest ask. */
export function raisedMemoryLimits(command: string, limitMb: number): RaisedLimit[] {
  const largest = new Map<MemoryRuntime, number>();
  for (const { runtime, pattern, toMb } of LIMIT_PATTERNS) {
    for (const match of command.matchAll(pattern)) {
      const askedMb = Math.ceil(toMb(Number(match[1]), match[2] ?? ""));
      if (Number.isSafeInteger(askedMb) && askedMb > limitMb && askedMb > (largest.get(runtime) ?? 0)) largest.set(runtime, askedMb);
    }
  }
  return MEMORY_RUNTIMES.flatMap((runtime) => {
    const askedMb = largest.get(runtime);
    return askedMb === undefined ? [] : [{ runtime, askedMb, limitMb }];
  });
}
