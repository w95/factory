import { type MemoryLimitNote, type MemoryRuntime, type RaisedLimit, sandboxMemoryLimitMb, sandboxPlanLabel } from "@factory/core";

const RUNTIME_LIMIT: Readonly<Record<MemoryRuntime, string>> = { node: "Node's", jvm: "the JVM's", go: "Go's" };

/** Rounded down to a tenth of a GB, so the sandbox never reads as giving more than it does. */
export function memoryGb(mb: number): string {
  const tenths = Math.floor((mb / 1024) * 10);
  return `${tenths % 10 === 0 ? tenths / 10 : (tenths / 10).toFixed(1)} GB`;
}

function joined(parts: readonly string[]): string {
  if (parts.length <= 1) return parts[0] ?? "";
  return `${parts.slice(0, -1).join(", ")} and ${parts.at(-1)}`;
}

/** "set Node's memory limit to 8 GB and the JVM's to 6 GB" */
export function raisedText(raised: readonly Pick<RaisedLimit, "runtime" | "askedMb">[]): string {
  const [first, ...rest] = raised;
  if (!first) return "set no memory limit";
  return `set ${joined([`${RUNTIME_LIMIT[first.runtime]} memory limit to ${memoryGb(first.askedMb)}`, ...rest.map((r) => `${RUNTIME_LIMIT[r.runtime]} to ${memoryGb(r.askedMb)}`)])}`;
}

/** The Inbox note: what was asked, and what the repo's sandbox gives. */
export const memoryNoteText = (note: Pick<MemoryLimitNote, "plan" | "raised">): string =>
  `A command ${raisedText(note.raised)}. This repo's sandbox (${sandboxPlanLabel(note.plan)}) gives its builds ${memoryGb(sandboxMemoryLimitMb(note.plan))}.`;
