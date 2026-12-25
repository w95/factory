import { ATTACHMENT_LIMITS, type AttachmentFile, HARNESS_IDS, HARNESSES, type HarnessId, MCP_LIMITS, McpServerName, offersModel, type Principal, RepoFullName, turnCredentialSource } from "@factory/core";
import { connectionMethod, type Db } from "@factory/db";
import { TASK_MAX } from "@factory/events";
import { intake, type IntakeDeps, type IntakeRefusal, type IntakeResult, uuidOf } from "@factory/sources";
import { z } from "zod";

export const NewJobForm = z
  .object({
    submissionId: z.uuid(),
    repo: z.string("Pick a repository.").pipe(RepoFullName),
    task: z.string().trim().min(1, "Describe the task first.").max(TASK_MAX, `Keep the task to ${TASK_MAX.toLocaleString("en-US")} characters or fewer.`),
    harness: z.enum(HARNESS_IDS, "Pick a harness.").optional(),
    model: z
      .string()
      .nullish()
      .transform((model) => model || null),
    /** Null when the composer showed no pick, so the job gets every server that is on. An empty list is a job with none. */
    mcpServers: z.array(McpServerName).max(MCP_LIMITS.servers).nullable().default(null),
    /** The composer's files, as `readAttachments` returned them. */
    attachments: z.array(z.custom<AttachmentFile>()).max(ATTACHMENT_LIMITS.count).default([]),
  })
  .refine((form) => (form.harness === undefined ? form.model === null : offersModel(form.harness, form.model)), { message: "That harness does not offer this model. Pick one from the list.", path: ["model"] });
export type NewJobForm = z.infer<typeof NewJobForm>;

/** A turn on a harness with no credential ends `failed_not_connected`, so nothing may start on one or make it a default. */
export const harnessConnected = async (db: Db, harness: HarnessId): Promise<boolean> => turnCredentialSource(harness, await connectionMethod(db, harness), null) !== null;

export async function notConnected(db: Db, form: NewJobForm): Promise<string | null> {
  if (form.harness === undefined || (await harnessConnected(db, form.harness))) return null;
  return `${HARNESSES[form.harness].label} is not connected. Connect it on the Connect page first.`;
}

/** The refusal for a default harness with no credential, which every job from an issue would fail on. */
export const unconnectedDefault = (harness: HarnessId) => `${HARNESSES[harness].label} is not connected, so jobs from issues would fail on it. Connect it under Harnesses, or pick another harness.`;

export const START_REFUSALS: Readonly<Record<IntakeRefusal, (form: NewJobForm) => string>> = {
  repo_unavailable: (form) => `${form.repo} is not a registered, enabled repository. Pick one from the list.`,
  job_pruned: () => "This form already started a job, and that job's history has since been deleted. Reload the page to file a new job.",
};

export function startJob(deps: IntakeDeps, me: Principal, form: NewJobForm): Promise<IntakeResult> {
  return intake(deps, { source: "dashboard", externalId: uuidOf(form.submissionId, form.task), task: form.task, repo: form.repo, by: me.actor, harness: form.harness, model: form.model, mcpServers: form.mcpServers, attachments: form.attachments });
}
