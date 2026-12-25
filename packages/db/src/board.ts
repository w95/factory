import { ActorId, AttemptNumber, type BoardRow, boardCard, parseSummary, causeOf, type CommandFact, commandsOf, INBOX_FAILED_MAX_AGE_MS, inboxItemOf, NO_COMMANDS, type ItemKey, type RetryRow, type WatchRow, type ChecksAtHead, type DecisionRow, type HarnessId, type JobId, NO_JOB_SPEND, type Readable, type RepoFullName, type Stage, TurnId, type TurnKind, TurnOutcome, type TurnState, WATCH_ENDS } from "@factory/core";
import { commandEnded, commandRequested, commandStarted, prFailed, prOpened, StoredPrFailure, turnRequested } from "@factory/events";
import { type SQL, sql } from "drizzle-orm";
import type { Queryable } from "./pool";
import { type QuestionRow, questionOf } from "./question";
import { reactorFailuresOf, type ReactorFailureRow } from "./reactor-failures";
import { lastActivityOf } from "./job-list";
import { memoryLimitNoteOf } from "./memory-limit";
import { jobSpends } from "./spend";
import { attemptStream } from "./streams";

export const BOARD_LIMIT = 200;

const WATCH_STATES: ReadonlySet<string> = new Set<NonNullable<WatchRow["state"]>>([...WATCH_ENDS, "reverting", "retrying"]);
const isWatchState = (state: string | null): state is WatchRow["state"] => state === null || WATCH_STATES.has(state);

interface Raw extends Record<string, unknown> {
  id: string;
  key: string;
  title: string;
  repo: string;
  stage: Stage;
  stage_at: Date | string;
  claimed_at: Date | string;
  claim_tx: string | null;
  last_activity_at: Date | string;
  stage_event_id: string | null;
  attempt: number;
  harness: HarnessId;
  model: string | null;
  pr_number: number | null;
  pr_url: string | null;
  turn_id: TurnId | null;
  turn_kind: TurnKind | null;
  turn_state: TurnState | null;
  turn_outcome: string | null;
  turn_since: Date | string | null;
  pr_failure: string | null;
  question: QuestionRow | null;
  stop_requested: boolean;
  pr_state: "open" | "closed" | "merged" | null;
  checks: Readable<ChecksAtHead> | null;
  pr_head_owned: boolean | null;
  pr_mergeable: "mergeable" | "conflicting" | "unknown" | null;
  decision: DecisionRow | null;
  merging: string | null;
  merged_at: Date | string | null;
  watch_state: string | null;
  watch_detail: string | null;
  revert_number: number | null;
  revert_retried: boolean | null;
  retry: RetryRow | null;
  dismissed_item: ItemKey | null;
  driver: string | null;
  driver_since: Date | string | null;
  driver_active_at: Date | string | null;
  turns: number;
  has_commands: boolean;
  command_facts?: RawCommandFact[] | null;
  sandbox_live: boolean;
  pr_pushing: boolean;
  pr_dispatched: boolean;
  setup_step: string | null;
  setup_exit_code: number | null;
  evidence: unknown;
  pr_head: string | null;
  reactor_failure: ReactorFailureRow | null;
  memory_limit_note: unknown;
}

interface RawCommandFact extends Record<string, unknown> {
  type: string;
  turn: string | null;
  id: string | null;
  text: string | null;
  by: string | null;
  outcome: string | null;
  exit_code: number | null;
  reason: string | null;
  run_id: string | null;
}

const COMMAND_FACT_TYPES = [turnRequested.type, prOpened.type, prFailed.type, commandRequested.type, commandStarted.type, commandEnded.type];

function commandFactOf(raw: RawCommandFact): CommandFact {
  switch (raw.type) {
    case turnRequested.type:
      return { kind: "turn_requested", turn: TurnId.parse(raw.turn) };
    case prOpened.type:
      return { kind: "pr_settled", turn: TurnId.parse(raw.turn), failure: null };
    case prFailed.type:
      return { kind: "pr_settled", turn: TurnId.parse(raw.turn), failure: StoredPrFailure.parse(raw.reason) };
    case commandRequested.type: {
      const { id, text, by } = commandRequested.payload.pick({ id: true, text: true, by: true }).parse({ id: raw.id, text: raw.text, by: raw.by });
      return { kind: "command_requested", id, text, by };
    }
    case commandStarted.type: {
      const { id, run_id } = commandStarted.payload.parse({ id: raw.id, run_id: raw.run_id });
      return { kind: "command_started", id, runId: run_id };
    }
    default: {
      const { id, outcome, exit_code } = commandEnded.payload.pick({ id: true, outcome: true, exit_code: true }).parse({ id: raw.id, outcome: raw.outcome, exit_code: raw.exit_code });
      return { kind: "command_ended", id, outcome, exitCode: exit_code };
    }
  }
}

/** Jobs whose newest turn of the current attempt ended interrupted, from the few interrupted turns rather than every job's newest. */
const interruptedJobs = sql`select i.job from turns i join jobs ij on ij.id = i.job and ij.attempt = i.attempt
  where i.outcome = 'interrupted' and not exists (select 1 from turns later where later.job = i.job and later.attempt = i.attempt and later.n > i.n)`;

/** memoryLimitNoteRow stores `at` as toISOString's UTC text, which sorts as its time does. */
const freshMemoryNote = (now: Date) => sql`j.memory_limit_note->>'at' >= ${new Date(now.getTime() - INBOX_FAILED_MAX_AGE_MS).toISOString()}`;

const mayNeedAPerson = (now: Date, listed: readonly JobId[]) =>
  sql`((j.stage = 'failed' and j.stage_at >= ${new Date(now.getTime() - INBOX_FAILED_MAX_AGE_MS)}) or ${freshMemoryNote(now)} or j.stage = 'waiting' or (j.stage = 'pr' and j.decision is not null) or (j.stage = 'merged' and m.watch_state = 'revert_failed') or j.driver is not null or j.reactor_failure is not null or j.id in (${interruptedJobs}))${listed.length ? sql` and j.id not in ${listed}` : sql``}`;

export async function listBoard(db: Queryable, limit = BOARD_LIMIT, now = new Date()): Promise<BoardRow[]> {
  const newest = cardableRows(await readRows(db, sql`j.archived_at is null`, limit), now);
  const older = cardableRows(await readRows(db, mayNeedAPerson(now, newest.map((row) => row.id)), null), now).filter((row) => inboxItemOf(boardCard({ ...row, spend: NO_JOB_SPEND }, now), now) !== null);
  return withSpend(db, [...newest, ...older]);
}

/** One job's board row. recordIntent reads it under the jobs row lock to ask jobActions, so the page and the intent agree. */
export async function loadBoardRow(db: Queryable, job: JobId): Promise<BoardRow | null> {
  const [row] = await withSpend(db, (await readRows(db, sql`j.id = ${job}`, 1)).map(boardRowOf));
  return row ?? null;
}

/** The rows that make a card. One that cannot is left off the board with a warning, so it never fails every other card's read. */
function cardableRows(raws: readonly Raw[], now: Date): Omit<BoardRow, "spend">[] {
  return raws.flatMap((raw) => {
    try {
      const row = boardRowOf(raw);
      boardCard({ ...row, spend: NO_JOB_SPEND }, now);
      return [row];
    } catch (error) {
      console.error(JSON.stringify({ level: "warn", component: "board", msg: "a job's row does not make a card; the board leaves it off", job: raw.id, error: String(error) }));
      return [];
    }
  });
}

async function withSpend(db: Queryable, rows: Omit<BoardRow, "spend">[]): Promise<BoardRow[]> {
  const spends = await jobSpends(db, rows);
  return rows.map((row) => ({ ...row, spend: spends.get(row.id) ?? NO_JOB_SPEND }));
}

async function readRows(db: Queryable, where: SQL, limit: number | null): Promise<Raw[]> {
  const result = await db.execute<Raw>(sql`
    select j.id, j.key, j.title, j.repo, j.stage, j.stage_at, j.claimed_at, j.claim_tx::text as claim_tx, j.stage_event_id, j.attempt, j.harness, j.model, j.pr_number, j.pr_url, j.pr_head, j.evidence, j.pr_state, j.checks, j.pr_head_owned, j.pr_mergeable, j.decision, j.merging, j.retry, j.dismissed_item, j.driver, j.driver_since, j.driver_active_at, j.reactor_failure, j.memory_limit_note, coalesce(a.has_commands, false) as has_commands,
      (select count(*)::int from turns where job = j.id and attempt = j.attempt) as turns,
      ${lastActivityOf(sql`j`)} as last_activity_at,
      t.id as turn_id, t.kind as turn_kind, t.state as turn_state, t.outcome as turn_outcome, coalesce(t.started_at, t.requested_at) as turn_since,
      case when t.pr_fold->>'state' = 'failed' then t.pr_fold->>'failure' end as pr_failure, coalesce(t.pr_fold->>'state' = 'in_flight', false) as pr_pushing, coalesce(a.pr_dispatched, false) as pr_dispatched,
      j.question, j.stop_requested_at is not null as stop_requested,
      coalesce(a.sandbox_id is not null and a.workspace_path is not null and not a.sandbox_released, false) as sandbox_live,
      m.at as merged_at, m.watch_state, m.watch_detail, m.revert_number, m.revert_retried,
      case when j.stage = 'failed' then a.setup_step end as setup_step, case when j.stage = 'failed' then a.setup_exit_code end as setup_exit_code
    from jobs j
    left join attempts a on a.job = j.id and a.n = j.attempt
    left join merges m on m.job = j.id and m.attempt = j.attempt and m.via = 'factory'
    left join lateral (
      select id, kind, state, outcome, started_at, requested_at, pr_fold from turns where job = j.id and attempt = j.attempt order by n desc limit 1
    ) t on true
    where ${where}
    order by j.stage_at desc, j.id
    limit ${limit}`);
  return withCommandFacts(db, result.rows);
}

/** The command facts of each row whose attempt took a command: the few attempts a person typed into, not every card's stream. */
async function withCommandFacts(db: Queryable, rows: Raw[]): Promise<Raw[]> {
  const streams = rows.filter((row) => row.has_commands).map((row) => attemptStream(row.id as JobId, AttemptNumber.parse(row.attempt)));
  if (streams.length === 0) return rows;
  const { rows: facts } = await db.execute<RawCommandFact & { stream: string }>(sql`
    select e.stream, e.type, e.payload->>'turn_id' as turn, e.payload->>'id' as id, e.payload->>'text' as text, e.payload->>'by' as by, e.payload->>'outcome' as outcome,
      (e.payload->>'exit_code')::int as exit_code, e.payload->>'reason' as reason, e.payload->>'run_id' as run_id
    from events e
    where e.stream in ${streams} and e.type in ${COMMAND_FACT_TYPES}
    order by e.stream, e.stream_version`);
  const byStream = new Map<string, RawCommandFact[]>();
  for (const fact of facts) byStream.set(fact.stream, [...(byStream.get(fact.stream) ?? []), fact]);
  return rows.map((row) => (row.has_commands ? { ...row, command_facts: byStream.get(attemptStream(row.id as JobId, AttemptNumber.parse(row.attempt))) ?? null } : row));
}

/**
 * A row as the board shows it. A value this build does not know, such as a turn outcome or watch state a newer
 * workflows build wrote, reads as unknown: the card loses that detail instead of failing the read.
 */
function boardRowOf(r: Raw): Omit<BoardRow, "spend"> {
  const outcome = r.turn_outcome === null ? null : (TurnOutcome.safeParse(r.turn_outcome).data ?? null);
  const watchState = isWatchState(r.watch_state) ? r.watch_state : undefined;
  return {
    id: r.id as JobId,
    key: r.key,
    title: r.title,
    repo: r.repo as RepoFullName,
    stage: r.stage,
    stageAt: new Date(r.stage_at),
    claimedAt: new Date(r.claimed_at),
    claimTx: r.claim_tx,
    lastActivityAt: new Date(r.last_activity_at),
    stageCause: r.stage_event_id === null ? null : causeOf(r.stage_event_id),
    stageEventId: r.stage_event_id,
    attempt: r.attempt,
    harness: r.harness,
    model: r.model,
    pr: r.pr_number !== null && r.pr_url !== null ? { number: r.pr_number, url: r.pr_url } : null,
    turn: r.turn_id && r.turn_kind && r.turn_state && r.turn_since ? { id: r.turn_id, kind: r.turn_kind, state: r.turn_state, outcome, since: new Date(r.turn_since) } : null,
    prFailure: r.pr_failure === null ? null : (StoredPrFailure.safeParse(r.pr_failure).data ?? null),
    question: questionOfRow(r.question),
    stopRequested: r.stop_requested,
    prState: r.pr_state,
    observed: r.pr_state && r.checks ? { state: r.pr_state, checks: r.checks, headOwned: r.pr_head_owned ?? true, mergeable: r.pr_mergeable ?? "unknown" } : null,
    decision: r.decision,
    merging: r.merging,
    watch: r.merged_at === null || watchState === undefined ? null : { at: new Date(r.merged_at), state: watchState, detail: r.watch_detail, revertNumber: r.revert_number, retried: r.revert_retried ?? false },
    retry: r.retry,
    dismissedItem: r.dismissed_item,
    driver: r.driver && r.driver_since && r.driver_active_at ? { by: ActorId.parse(r.driver), since: new Date(r.driver_since), activeAt: new Date(r.driver_active_at) } : null,
    turns: r.turns,
    commands: r.command_facts ? commandsOf(r.command_facts.map(commandFactOf)) : NO_COMMANDS,
    sandboxLive: r.sandbox_live,
    prPushing: r.pr_pushing,
    prDispatched: r.pr_dispatched,
    setupFailure: r.setup_step === null ? null : { step: r.setup_step, exitCode: r.setup_exit_code },
    evidence: parseSummary(r.evidence),
    prHead: r.pr_head,
    reactorFailure: reactorFailuresOf(r.reactor_failure),
    memoryLimitNote: memoryLimitNoteOf(r.memory_limit_note),
  };
}

function questionOfRow(row: QuestionRow | null): BoardRow["question"] {
  const question = questionOf(row);
  return question && { id: question.id, text: question.text, options: question.options, ...(question.sandbox && { sandbox: question.sandbox }) };
}
