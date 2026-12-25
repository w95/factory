import { AS_FACTORY, AttemptNumber, can, type ExternalSource, externalIdOf, type HarnessChoice, type JobId, jobIdOf, noteEffectId, parseAnswer, parseOverrides, parseSandboxAnswer, RepoFullName, routeRepo, type SandboxAsked, type SandboxDecision, sandboxRefusalText, sandboxUnclearText, type SourceRef } from "@factory/core";
import { type Db, effectHasResult, type IntentState, isEnabledRepo, listRepos, questionOf, schema, submitIntent } from "@factory/db";
import { eq } from "drizzle-orm";
import { type SourceEvent, taskOf } from "./events";
import { uuidOf } from "./ids";
import { intake, type IntakeDeps } from "./intake";
import type { SourceLink, SourceThread } from "./link";

export interface IngestDeps extends IntakeDeps {
  links: { readonly [S in ExternalSource]?: () => Promise<SourceLink<S> | null> };
}

export const INGEST_REFUSALS = ["repo_unavailable", "not_permitted", "no_repo", "bad_label", "job_pruned", "too_many_attempts"] as const;
export type IngestRefusal = (typeof INGEST_REFUSALS)[number];

/** `repo`: the repo a filing routed to, when it has one. `note`: what is wrong with a `bad_label`. */
export interface RefusalDetail {
  repo: RepoFullName | null;
  note: string | null;
}

/** One per thread and reason, so a repeat edits the refusal instead of posting another. */
export const refusalMarker = (reason: IngestRefusal, ref: SourceRef): string => `refused:${reason}:${externalIdOf(ref)}`;

/**
 * withdrawn: a file event's thread is not fileable by the time it is read, or for a retry not open and filed. not_a_retry: the event files only new jobs and
 * the job failed. stale_filing: the thread's last filing on a failed job is the factory's own or predates the attempt's
 * end, so a late delivery of it retries nothing. retry_open: a retry of the failed job is already asked for. stale_attempt: the job left the attempt the
 * relabel read. still_filed: a stop event's thread is open and filed again. marking: the retry note that puts back the label
 * a retry needs has no result yet. stale_reply: the reply was written before the question was asked. sandbox_refused and
 * sandbox_unclear: a reply to the sandbox question that names no larger size, or picks neither option; the thread is told
 * why, and the question stays open.
 */
export type DropReason =
  | "withdrawn"
  | "not_a_retry"
  | "retry_open"
  | "stale_attempt"
  | "stale_filing"
  | "still_filed"
  | "marking"
  | "not_connected"
  | "ignored"
  | "no_job"
  | "not_permitted"
  | "no_open_question"
  | "stale_reply"
  | "empty_reply"
  | "sandbox_refused"
  | "sandbox_unclear";

export type IngestOutcome =
  | { kind: "claimed"; job: JobId }
  | { kind: "refused"; ref: SourceRef; reason: IngestRefusal }
  | { kind: "intent"; job: JobId; state: IntentState }
  | { kind: "dropped"; why: DropReason };

type Of<K extends SourceEvent["kind"]> = Extract<SourceEvent, { kind: K }>;

const dropped = (why: DropReason): IngestOutcome => ({ kind: "dropped", why });

/** Applies one source event. Safe to run twice: the claim, the stop key, the answer key and each refusal comment dedupe. */
export async function ingest(deps: IngestDeps, event: SourceEvent): Promise<IngestOutcome> {
  if (event.kind === "ignore") return dropped("ignored");
  const link: SourceLink | null = (await deps.links[event.ref.source]?.()) ?? null;
  if (!link) return dropped("not_connected");
  switch (event.kind) {
    case "file":
      return file(deps, link, event);
    case "stop":
      return stop(deps, link, event);
    case "answer":
      return answer(deps, link, event);
  }
}

type Route = { kind: "routed"; repo: RepoFullName; label: HarnessChoice | null } | { kind: "refused"; reason: "no_repo" | "bad_label"; note: string | null };

/** A ticket's labels apply when it is first filed. A retry keeps the job's repo and harness. */
async function routeFiling(db: Db, thread: SourceThread, fallback: RepoFullName | null): Promise<Route> {
  const overrides = parseOverrides(thread.labels);
  if (overrides.kind === "refused") return { kind: "refused", reason: "bad_label", note: overrides.note };
  const named = overrides.repo;
  const repo = named === null ? fallback : (routeRepo(named, (await listRepos(db)).map((r) => r.fullName)) ?? RepoFullName.safeParse(named).data ?? null);
  return repo ? { kind: "routed", repo, label: overrides.harness } : { kind: "refused", reason: "no_repo", note: null };
}

async function file(deps: IngestDeps, link: SourceLink, event: Of<"file">): Promise<IngestOutcome> {
  const { ref } = event;
  const job = jobIdOf(ref);
  const refuse = async (reason: IngestRefusal, detail: RefusalDetail = { repo: null, note: null }): Promise<IngestOutcome> => {
    await link.post(ref, refusalMarker(reason, ref), link.refusal(reason, ref, detail));
    return { kind: "refused", ref, reason };
  };
  const [row] = await deps.db
    .select({ stage: schema.jobs.stage, stageAt: schema.jobs.stageAt, stopRequestedAt: schema.jobs.stopRequestedAt, attempt: schema.jobs.attempt, repo: schema.jobs.repo })
    .from(schema.jobs)
    .where(eq(schema.jobs.id, job));
  const failed = row?.stage === "failed" ? row : null;
  if (failed && event.newOnly) return dropped("not_a_retry");
  const thread = await link.current(ref);
  if (!(failed ? thread.open && thread.filed : thread.fileable)) return dropped("withdrawn");
  const route: Route = failed ? { kind: "routed", repo: RepoFullName.parse(failed.repo), label: null } : await routeFiling(deps.db, thread, thread.defaultRepo ?? event.repo);
  if (route.kind === "refused") return refuse(route.reason, { repo: null, note: route.note });
  const { repo } = route;
  if (!(await isEnabledRepo(deps.db, repo))) return refuse("repo_unavailable", { repo, note: null });
  const endedAt = failed && (failed.stopRequestedAt ?? failed.stageAt);
  const filing = endedAt && link.lastFiled ? await link.lastFiled(ref) : null;
  if (endedAt && filing && (filing.bot || filing.at <= endedAt)) return dropped("stale_filing");
  const actor = await link.verify(event.by, ref, "file", repo);
  if (!actor || !can(actor.role, failed ? "retry_job" : "file")) return refuse("not_permitted", { repo, note: null });
  if (failed && endedAt) {
    const from = AttemptNumber.parse(failed.attempt);
    const note = (await link.retryNote?.(ref, event.by, endedAt)) ?? null;
    const requestId = filing ? uuidOf("retry", job, from, filing.at.toISOString()) : uuidOf("retry", job, from);
    const state = await submitIntent(deps.db, deps.tasks, actor, job, { kind: "retry_job", from, note, requestId, reason: "source" });
    if (state.ok) return { kind: "intent", job, state };
    switch (state.refusal) {
      case "too_many_attempts":
        return refuse("too_many_attempts");
      case "retry_open":
      case "stale_attempt":
        return dropped(state.refusal);
      default:
        return { kind: "intent", job, state };
    }
  }
  const result = await intake(deps, { source: ref.source, externalId: externalIdOf(ref), task: taskOf(thread.title, thread.body), repo, by: actor.actor, label: route.label });
  return result.kind === "claimed" ? { kind: "claimed", job: result.claimed.job } : refuse(result.reason, { repo, note: null });
}

/**
 * Read again before stopping, so a label removed and added back, delivered late, does not stop the job. A retry from the
 * dashboard runs before the factory puts the label back, so until its note has a result, a missing label the poll inferred
 * is the factory's own lag, not a person's stop. A refused note, such as one on a deleted issue, will never put the label
 * back, so the stop goes ahead. A note that gave up never put the label back, so the poll never stops that attempt; a
 * person still can, from the issue or the dashboard.
 */
async function stop(deps: IngestDeps, link: SourceLink, event: Of<"stop">): Promise<IngestOutcome> {
  const job = jobIdOf(event.ref);
  const [row] = await deps.db.select({ attempt: schema.jobs.attempt }).from(schema.jobs).where(eq(schema.jobs.id, job));
  if (!row) return dropped("no_job");
  const thread = await link.current(event.ref);
  if (thread.open && thread.filed) return dropped("still_filed");
  if (event.by === null && row.attempt > 1) {
    const retried = noteEffectId(job, { kind: "retried", attempt: AttemptNumber.parse(row.attempt) });
    if (!(await effectHasResult(deps.db, job, retried))) return dropped("marking");
  }
  const actor = event.by ? await link.verify(event.by, event.ref, "stop") : AS_FACTORY;
  if (!actor) return dropped("not_permitted");
  const state = await submitIntent(deps.db, deps.tasks, actor, job, { kind: "stop", requestId: uuidOf("stop", job, row.attempt), reason: "source" });
  return { kind: "intent", job, state };
}

/** Why a reply cannot answer the sandbox question, in the words the thread gets back. Null for any reply it can take. */
function sandboxReplyRefusal(question: SandboxAsked, decision: SandboxDecision): { why: "sandbox_refused" | "sandbox_unclear"; text: string } | null {
  if (decision.kind === "refused") return { why: "sandbox_refused", text: sandboxRefusalText(decision.reason, question.sandbox.plan, decision.plan) };
  return decision.kind === "unclear" ? { why: "sandbox_unclear", text: sandboxUnclearText(question) } : null;
}

/** The reply answers the job's one open question. The first answer wins, from the dashboard or the thread. */
async function answer(deps: IngestDeps, link: SourceLink, event: Of<"answer">): Promise<IngestOutcome> {
  const job = jobIdOf(event.ref);
  const [row] = await deps.db.select({ stage: schema.jobs.stage, question: schema.jobs.question, repo: schema.jobs.repo }).from(schema.jobs).where(eq(schema.jobs.id, job));
  const question = row?.stage === "waiting" ? questionOf(row.question) : null;
  if (!row || !question) return dropped("no_open_question");
  if (Date.parse(event.at) <= question.askedAt.getTime()) return dropped("stale_reply");
  const actor = await link.verify(event.by, event.ref, "answer", RepoFullName.parse(row.repo));
  if (!actor) return dropped("not_permitted");
  const asked = question.sandbox ? { options: question.options, sandbox: question.sandbox } : null;
  const parsed = asked ? parseSandboxAnswer(asked, event.body) : { ...parseAnswer(question, event.body), decision: null };
  const { option, text } = parsed;
  if (option === null && text === "") return dropped("empty_reply");
  const refused = asked && parsed.decision ? sandboxReplyRefusal(asked, parsed.decision) : null;
  if (refused) {
    await link.post(event.ref, `sandbox-reply:${externalIdOf(event.ref)}:${event.replyId}`, refused.text);
    return dropped(refused.why);
  }
  const requestId = uuidOf("answer", externalIdOf(event.ref), event.replyId);
  const state = await submitIntent(deps.db, deps.tasks, actor, job, { kind: "answer", questionId: question.id, option, text, requestId });
  return { kind: "intent", job, state };
}
