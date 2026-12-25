import { computeUse } from "@factory/core";
import type { PrunedJob } from "@factory/db";
import { STAGE_META } from "@/components/board/stage-meta";
import { LocalTime } from "@/components/local-time";
import { Spend } from "@/components/spend";
import { Card, CardPanel, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";

const day = (at: Date) => <LocalTime iso={at.toISOString()} format="date" />;

export function PrunedJobSummary({ job }: { job: PrunedJob }) {
  const rows: [string, React.ReactNode][] = [
    ["Repository", job.repo],
    ["Harness", job.model ? `${job.harness} · ${job.model}` : job.harness],
    ["Ended", <>{STAGE_META[job.stage].label} on {day(job.finishedAt)}, after {job.attempts === 1 ? "1 attempt" : `${job.attempts} attempts`}</>],
    ["PR", job.pr ? <a href={job.pr.url} className="underline underline-offset-2">#{job.pr.number}</a> : "None"],
    ["Turns", String(job.turns)],
    ["Spend", <Spend model={job.spend.model} compute={computeUse(job.spend.awake, job.prunedAt.getTime())} empty="No cost" />],
  ];
  return (
    <Card className="rounded-xl before:rounded-[calc(var(--radius-xl)-1px)]">
      <CardHeader>
        <CardTitle>{job.title}</CardTitle>
        <CardDescription>
          Archived on {day(job.archivedAt)}. Its timeline was deleted on {day(job.prunedAt)}, so only this summary is left.
        </CardDescription>
      </CardHeader>
      <CardPanel>
        <dl className="grid grid-cols-[auto_1fr] gap-x-6 gap-y-2 text-sm">
          {rows.map(([label, value]) => (
            <div key={label} className="contents">
              <dt className="text-muted-foreground">{label}</dt>
              <dd>{value}</dd>
            </div>
          ))}
        </dl>
      </CardPanel>
    </Card>
  );
}
