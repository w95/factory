import { type BoardCard, JobId, NO_JOB_SPEND, RepoFullName, type Stage } from "@factory/core";

const AT = new Date("2026-12-01T12:00:00Z").getTime();

export function boardCard({ n, title, stage, minutesAgo, repo = "acme/web" }: { n: number; title: string; stage: Stage; minutesAgo: number; repo?: string }): BoardCard {
  return {
    id: JobId.parse(`dashboard:00000000-0000-4000-8000-00000000000${n}`),
    key: `d-job${n}`,
    title,
    harness: "claude",
    model: null,
    repo: RepoFullName.parse(repo),
    stage,
    stageAt: new Date(AT - minutesAgo * 60_000),
    claimedAt: new Date(AT - minutesAgo * 60_000),
    claimTx: "1",
    lastActivityAt: new Date(AT - minutesAgo * 60_000),
    stageCause: null,
    stageEventId: null,
    dismissedItem: null,
    memoryLimitNote: null,
    prDispatched: false,
    driver: null,
    attempt: 1,
    spend: NO_JOB_SPEND,
    pr: null,
    live: null,
    attention: null,
    ci: null,
    evidence: null,
    acts: { stage, attempt: 1, stopRequested: false, prState: null, decision: null, merging: null, watch: null, retryOpen: false, dismissible: null, turns: 1, live: false, pushing: false, question: false, driver: null, commandOpen: false, commandsUnpushed: 0, sandbox: "none" },
  };
}
