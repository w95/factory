"use client";

import { type AttachmentMeta, formatBytes, isImageAttachment, jobActions } from "@factory/core";
import { FileTextIcon, ImageIcon } from "lucide-react";
import { useCallback } from "react";
import { JobControls } from "@/app/(dashboard)/jobs/[id]/controls";
import { JobActivity } from "@/components/activity/job-activity";
import { useMe } from "@/components/me";
import { attachmentPath } from "../../jobs/attachment-form";
import { actsOf, type JobView, type MessageRoute, messageRoute } from "../../live/timeline";
import type { FeedStatus } from "../../live/use-event-source";
import { Attempts } from "./attempts";
import { ChecksPanel } from "./checks";
import { CommandBox } from "./command-box";
import { DetailRow } from "./detail-row";
import { FeedReachProvider } from "./feed-reach";
import type { JobTab } from "./job-tab";
import { controlsApply, focusOf, NextAction } from "./next-action";
import { ReplayHeader, RunReplay } from "./replay/run-replay";
import { JobTabs } from "./tabs";

const MESSAGE_SUMMARY: Record<MessageRoute, string> = { steer: "Steer the running turn", continue: "Start a new turn", send_back: "Send back to Implementing" };

/** An image opens in a new tab. The route serves any other file as a download. */
function AttachmentLink({ job, file }: { job: string; file: AttachmentMeta }) {
  const image = isImageAttachment(file.media_type);
  const Icon = image ? ImageIcon : FileTextIcon;
  return (
    <a href={attachmentPath(job, file.sha256)} {...(image ? { target: "_blank", rel: "noreferrer" } : { download: file.name })} className="inline-flex max-w-full items-center gap-1.5 rounded-sm text-foreground underline-offset-2 focus-ring hover:underline">
      <Icon aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
      <span className="truncate">{file.name}</span>
      <span className="shrink-0 text-muted-foreground">{formatBytes(file.bytes)}</span>
    </a>
  );
}

/** Everything below the focus, one hairline row each, closed until opened. */
function Details({ job, view, readAt }: { job: string; view: JobView; readAt: number }) {
  const can = jobActions(actsOf(view), useMe());
  const focus = focusOf(view, can);
  const prompt = view.prompt && view.prompt !== view.title ? view.prompt : null;
  const message = (focus === "merge" || focus === "pr_failed") && controlsApply(view, can);
  if (!prompt && view.attachments.length === 0 && !view.checks && view.earlier.length === 0 && !message) return null;
  const route = messageRoute(view);
  return (
    <div className="flex flex-col divide-y overflow-hidden rounded-lg border">
      {prompt ? (
        <DetailRow label="Prompt" summary={<span className="truncate">{prompt.split("\n", 1)[0]}</span>}>
          <p className="whitespace-pre-wrap break-words text-muted-foreground">{prompt}</p>
        </DetailRow>
      ) : null}
      {view.attachments.length > 0 ? (
        <DetailRow label="Attachments" summary={<span className="truncate">{view.attachments.map((file) => file.name).join(", ")}</span>}>
          <ul className="flex flex-col gap-1">
            {view.attachments.map((file) => (
              <li key={file.sha256}>
                <AttachmentLink job={job} file={file} />
              </li>
            ))}
          </ul>
        </DetailRow>
      ) : null}
      <ChecksPanel checks={view.checks} />
      <Attempts view={view} readAt={readAt} />
      {message ? (
        <DetailRow label="Message the agent" summary={route ? MESSAGE_SUMMARY[route] : "Interrupt the turn"}>
          <JobControls job={job} view={view} />
        </DetailRow>
      ) : null}
    </div>
  );
}

/** The answer box of the open question on the shown tab, which the Diff tab's review sends a person to. */
export const ANSWER_FIELD = "data-question-answer";

export interface JobDetailProps {
  job: string;
  view: JobView;
  status: FeedStatus;
  lastInitialKey: string | null;
  loadOlder: () => Promise<void>;
  tab: JobTab;
  onTab: (tab: JobTab) => void;
  readAt: number;
  /** False where the host already names the job, as the side panel's heading does. */
  titled?: boolean;
}

/** A job's one header, its tab bar right under it, and the tabs. It sizes to its container, so a page or a side panel can hold it. */
export function JobDetail({ job, view, status, lastInitialKey, loadOlder, tab, onTab, readAt, titled = true }: JobDetailProps) {
  const toQuestion = useCallback(() => {
    onTab("timeline");
    requestAnimationFrame(() => document.querySelector<HTMLElement>(`[role="tabpanel"]:not([hidden]) [${ANSWER_FIELD}]`)?.focus());
  }, [onTab]);
  return (
    <FeedReachProvider value={status}>
    <div className="@container flex min-w-0 flex-col">
      <ReplayHeader job={job} view={view} status={status} readAt={readAt} titled={titled} />
      <JobTabs
        job={job}
        view={view}
        tab={tab}
        onTab={onTab}
        onQuestion={toQuestion}
        lead={<NextAction job={job} view={view} />}
        timeline={<RunReplay job={job} view={view} status={status} lastInitialKey={lastInitialKey} loadOlder={loadOlder} onTab={onTab} readAt={readAt} details={<Details job={job} view={view} readAt={readAt} />} />}
        command={<CommandBox job={job} view={view} />}
        activity={<JobActivity activity={view.activity} />}
      />
    </div>
    </FeedReachProvider>
  );
}
