import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { afterAll, afterEach, beforeEach, describe, expect, mock, test } from "bun:test";
import { ActorId, type BoardCard, inboxItemOf, JobId, NO_JOB_SPEND, RepoFullName, reportMoveId, type SandboxPlan, sandboxAskMoveId, sandboxQuestion, TurnId } from "@factory/core";
import type { FeedEvent } from "@factory/db";
import * as actions from "../../jobs/actions";
import type { AnswerState } from "../../jobs/actions";

GlobalRegistrator.register();
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

// The answer action records what each form sent and answers what the test sets; the action itself is covered by its own tests.
let answer: AnswerState = { kind: "recorded" };
const sent: Record<string, string>[] = [];
mock.module("../../jobs/actions", () => ({
  ...actions,
  answerQuestion: (_previous: AnswerState, form: FormData) => {
    sent.push(Object.fromEntries([...form.entries()].map(([k, v]) => [k, String(v)])));
    return Promise.resolve(answer);
  },
}));

const { act, cleanup, render, within } = await import("@testing-library/react");
/** Queries the body this file's DOM renders into: testing-library's own `screen` keeps the first body any test file registered. */
const page = () => within(document.body);
const { MotionGlobalConfig } = await import("motion/react");
MotionGlobalConfig.skipAnimations = true;
const { NextAction } = await import("./next-action");
const { InboxRequest } = await import("../inbox/inbox-request");
const { MeProvider } = await import("@/components/me");
const { ComputeRateProvider } = await import("@/components/compute-rate");
const { EMPTY_VIEW, foldFeed } = await import("../../live/timeline");
const { LARGEST_SANDBOX_TEXT, UPGRADE_HINT } = await import("./sandbox-question");

beforeEach(() => {
  answer = { kind: "recorded" };
  sent.length = 0;
});
afterEach(() => cleanup());
afterAll(() => GlobalRegistrator.unregister());

const ME = ActorId.parse("user:me");
const TURN = TurnId.parse("turn_frozen");
const JOB = JobId.parse("dashboard:00000000-0000-4000-8000-0000000000f1");
const NOW = new Date("2026-12-20T12:00:00Z");

let seq = 0;
const at = (event: FeedEvent["event"], stream: FeedEvent["stream"] = "attempt"): FeedEvent => {
  seq++;
  return { cursor: `200-${seq}`, at: new Date(1_700_000_000_000 + seq * 1000).toISOString(), stream, attempt: stream === "job" ? null : 1, turn: stream === "job" ? null : TURN, streamVersion: seq, source: "web", event };
};

/** A job whose sandbox, reserved on `plan` (none before plans existed), stopped answering, so the factory asks the sandbox question. */
function frozenView(plan: SandboxPlan | undefined) {
  return foldFeed(EMPTY_VIEW, [
    at({ type: "job.claimed", payload: { key: "d-frozen", title: "Frozen", repo: RepoFullName.parse("acme/web"), harness: "claude", model: null, harness_from: null, mcp_servers: null, attachments: [] } }, "job"),
    at({ type: "sandbox.reserved", payload: { name: "fx-frozen", ...(plan && { plan }) } }),
    at({ type: "turn.requested", payload: { turn_id: TURN, n: 1, kind: "start", prompt: "Frozen", model: null } }),
    at({ type: "turn.started", payload: { turn_id: TURN, run_id: "trn-1", sandbox_id: "sbx-1" as never, deadline: NOW.toISOString() } }),
    at({ type: "turn.ended", payload: { turn_id: TURN, outcome: "failed_sandbox", last_seq: 4, cost_usd: null, reason: "frozen" } }),
    at({ type: "job.stage_changed", payload: { from: "implementing", to: "waiting", cause: "sandbox", move_id: sandboxAskMoveId(TURN), at: NOW.toISOString() } }, "job"),
  ]);
}

/** The same job as the Inbox reads it from the board. */
function frozenCard(plan: SandboxPlan | null): BoardCard {
  const { askedAt: _, ...question } = sandboxQuestion(TURN, { cause: "frozen", plan }, NOW);
  return {
    id: JOB,
    key: "d-frozen",
    title: "Frozen",
    memoryLimitNote: null,
    harness: "claude",
    model: null,
    repo: RepoFullName.parse("acme/web"),
    stage: "waiting",
    stageAt: NOW,
    claimedAt: NOW,
    claimTx: "1",
    lastActivityAt: NOW,
    stageCause: "sandbox",
    stageEventId: sandboxAskMoveId(TURN),
    dismissedItem: null,
    prDispatched: false,
    driver: null,
    attempt: 1,
    spend: NO_JOB_SPEND,
    pr: null,
    live: null,
    attention: { kind: "question", ...question },
    ci: null,
    evidence: null,
    acts: { stage: "waiting", attempt: 1, stopRequested: false, prState: null, decision: null, merging: null, watch: null, retryOpen: false, dismissible: null, turns: 1, live: false, pushing: false, question: true, driver: null, commandOpen: false, commandsUnpushed: 0, sandbox: "none" },
  };
}

const owner = (node: React.ReactNode) => (
  <ComputeRateProvider usdPerHour={0.158}>
    <MeProvider me={{ actor: ME, role: "owner" }}>{node}</MeProvider>
  </ComputeRateProvider>
);

const PLACES = {
  "job page": (plan: SandboxPlan | null) => render(owner(<NextAction job={JOB} view={frozenView(plan ?? undefined)} />)),
  Inbox: (plan: SandboxPlan | null) => render(owner(<InboxRequest item={inboxItemOf(frozenCard(plan), NOW)!} now={NOW.getTime()} at={NOW} />)),
};

const sizeSelect = () => page().queryByLabelText<HTMLSelectElement>("Sandbox size");
const sizes = () => [...sizeSelect()!.options].map((o) => o.textContent);
const press = (name: string) => act(async () => page().getByRole("button", { name }).click());

for (const [place, show] of Object.entries(PLACES)) {
  describe(`the sandbox question on the ${place}`, () => {
    test("lists only the sizes larger than the one the attempt ran on, the next one preselected, and takes no free text", () => {
      show("2c-4g");
      expect(sizes()).toEqual(["4 CPU, 8 GB", "8 CPU, 16 GB", "16 CPU, 32 GB", "32 CPU, 64 GB", "32 CPU, 128 GB"]);
      expect(sizeSelect()!.value).toBe("4c-8g");
      expect(page().getByText(UPGRADE_HINT)).toBeTruthy();
      expect(page().getByRole("button", { name: "Upgrade and start over" })).toBeTruthy();
      expect(page().getByRole("button", { name: "Keep stopped" })).toBeTruthy();
      expect(document.querySelector("textarea"), "no free-text answer").toBeNull();
      expect(page().queryByRole("button", { name: "Send answer" })).toBeNull();
    });

    test("an attempt reserved before plans counts as Render's default, 1 CPU and 2 GB", () => {
      show(null);
      expect(sizes()[0]).toBe("2 CPU, 4 GB");
      expect(sizeSelect()!.value).toBe("2c-4g");
      expect(document.body.textContent).toContain("1 CPU, 2 GB, Render's default size");
    });

    test("on the largest size it offers only Keep stopped, and says why", () => {
      show("32c-128g");
      expect(sizeSelect()).toBeNull();
      expect(page().queryByRole("button", { name: "Upgrade and start over" })).toBeNull();
      expect(page().getByRole("button", { name: "Keep stopped" })).toBeTruthy();
      expect(page().getByText(LARGEST_SANDBOX_TEXT)).toBeTruthy();
    });

    test("Upgrade and start over sends option 0 with the size picked; Keep stopped sends option 1 with none", async () => {
      show("2c-4g");
      await act(async () => {
        sizeSelect()!.value = "8c-16g";
        sizeSelect()!.dispatchEvent(new Event("change", { bubbles: true }));
      });
      await press("Upgrade and start over");
      expect(sent).toEqual([expect.objectContaining({ job: JOB, question: `q:${TURN}:sandbox`, option: "0", sandboxPlan: "8c-16g" })]);
      cleanup();
      sent.length = 0;
      show("2c-4g");
      await press("Keep stopped");
      expect(sent).toHaveLength(1);
      expect(sent[0]).toMatchObject({ option: "1" });
      expect(sent[0]).not.toHaveProperty("sandboxPlan");
    });

    test("a refused answer shows its sentence beside the form and marks the size", async () => {
      answer = { kind: "error", message: "2 CPU, 4 GB is not larger than the 2 CPU, 4 GB the sandbox ran on. Pick a larger size.", field: "sandboxPlan" };
      show("2c-4g");
      await press("Upgrade and start over");
      const message = page().getByText(answer.message);
      expect(sizeSelect()!.getAttribute("aria-invalid")).toBe("true");
      expect(sizeSelect()!.getAttribute("aria-describedby")).toContain(message.parentElement!.id);
      expect(page().getByRole("button", { name: "Upgrade and start over" }).hasAttribute("disabled"), "a refusal leaves the form open").toBe(false);
    });
  });
}

describe("an agent's question", () => {
  test("keeps its options, its free-text answer and Send answer on the job page", () => {
    const claimed = at({ type: "job.claimed", payload: { key: "d-agent", title: "Agent", repo: RepoFullName.parse("acme/web"), harness: "claude", model: null, harness_from: null, mcp_servers: null, attachments: [] } }, "job");
    const requested = at({ type: "turn.requested", payload: { turn_id: TURN, n: 1, kind: "start", prompt: "Agent", model: null } });
    const asked = at({ type: "stage.reported", payload: { stage: "waiting", summary: "Asking.", question: { text: "Which file?", options: ["README", "CHANGELOG"] } } });
    const view = foldFeed(EMPTY_VIEW, [
      claimed,
      requested,
      asked,
      at({ type: "job.stage_changed", payload: { from: "queued", to: "waiting", cause: "report", move_id: reportMoveId(TURN, asked.streamVersion), at: NOW.toISOString() } }, "job"),
    ]);
    render(owner(<NextAction job={JOB} view={view} />));
    expect(page().getByRole("button", { name: "README" })).toBeTruthy();
    expect(page().getByRole("button", { name: "Send answer" })).toBeTruthy();
    expect(document.querySelector("textarea")).toBeTruthy();
    expect(sizeSelect()).toBeNull();
  });
});
