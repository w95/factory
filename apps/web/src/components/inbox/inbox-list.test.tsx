import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { afterAll, afterEach, describe, expect, test } from "bun:test";
import { ActorId, type BoardCard, JobId, NO_JOB_SPEND, QuestionId, RepoFullName } from "@factory/core";
import type { BoardFrame } from "../../live/board-stream";

GlobalRegistrator.register({ url: "http://localhost/inbox" });
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
// The board feed never opens in a test; frames reach the list only through `feed`.
class FakeEventSource {
  static readonly CONNECTING = 0;
  static readonly OPEN = 1;
  static open = new Set<FakeEventSource>();
  readyState = 0;
  onmessage: ((message: { data: string }) => void) | null = null;
  constructor() {
    FakeEventSource.open.add(this);
  }
  close() {
    FakeEventSource.open.delete(this);
  }
}
(globalThis as { EventSource?: unknown }).EventSource = FakeEventSource;
const { act, cleanup, fireEvent, render, waitFor, within } = await import("@testing-library/react");
const { BoardProvider } = await import("../../live/board-provider");
const { MeProvider } = await import("@/components/me");
const { ActorNamesProvider } = await import("@/components/activity/actor-names");
const { CHIP_LIMIT, InboxList, shownChips } = await import("./inbox-list");
const { InboxCursor, InboxKeys } = await import("./inbox-keys");
const { MotionGlobalConfig } = await import("motion/react");
MotionGlobalConfig.skipAnimations = true;

afterEach(() => {
  cleanup();
  window.history.replaceState(null, "", "/inbox");
});
// A card leaving through AnimatePresence finishes on a scheduler task, which must run before the DOM goes away.
afterAll(async () => {
  await new Promise((resolve) => setTimeout(resolve, 50));
  GlobalRegistrator.unregister();
});

const READ_AT = Date.now();
const acts: BoardCard["acts"] = { stage: "waiting", attempt: 1, stopRequested: false, prState: null, decision: null, merging: null, watch: null, retryOpen: false, dismissible: null, turns: 1, live: false, pushing: false, question: true, driver: null, commandOpen: false, commandsUnpushed: 0, sandbox: "none" };
const base = (n: number, over: Partial<BoardCard>): BoardCard => ({
  id: JobId.parse(`dashboard:00000000-0000-4000-8000-00000000000${n}`),
  key: `d-job${n}`,
  title: `Job ${n}`,
  harness: "claude",
  model: null,
  repo: RepoFullName.parse("acme/web"),
  stage: "waiting",
  stageAt: new Date(READ_AT - n * 60_000),
  claimedAt: new Date(READ_AT - n * 60_000),
  claimTx: "1",
  lastActivityAt: new Date(READ_AT - n * 60_000),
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
  acts,
  ...over,
});
const failed = base(1, { title: "Failed job", stage: "failed", stageCause: "stop", stageEventId: "stop:job1#1", acts: { ...acts, stage: "failed", question: false } });
const asking = base(2, { title: "Asking job", attention: { kind: "question", id: QuestionId.parse("q:t-1:1"), text: "Which branch?", options: [] } });

const mount = (cards: BoardCard[], initialItem: string | null = null) =>
  render(
    <BoardProvider initial={cards} readAt={READ_AT}>
      <MeProvider me={{ actor: ActorId.parse("user:me"), role: "owner" }}>
        <ActorNamesProvider names={{}}>
          <InboxList initialItem={initialItem} />
        </ActorNamesProvider>
      </MeProvider>
    </BoardProvider>,
  );
const press = (key: string) =>
  act(() => {
    document.body.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }));
  });
const screen = () => within(document.body);
const feed = (frame: BoardFrame) =>
  act(() => {
    for (const source of FakeEventSource.open) source.onmessage?.({ data: JSON.stringify(frame) });
  });
const desk = () => screen().getByRole("region", { name: "Inbox items" });
const chip = (title: string) => within(desk()).getByRole("button", { name: `Details for ${title}` });
const card = () => within(desk()).getByRole("article");

describe("the inbox desk", () => {
  test("queues items most urgent first, shows the first one's card, and counts what waits", () => {
    mount([failed, asking]);
    const chips = within(within(desk()).getByRole("list", { name: /Queue/ })).getAllByRole("button");
    expect(chips.map((c) => c.getAttribute("aria-label"))).toEqual(["Details for Asking job", "Details for Failed job"]);
    expect(chip("Asking job").getAttribute("aria-current")).toBe("true");
    expect(card().getAttribute("aria-label")).toBe("Asking job");
    expect(within(card()).getByRole("region", { name: "Question" }).textContent).toContain("Which branch?");
    expect(desk().textContent).toContain("2 need you");
    expect(within(desk()).queryByRole("form", { name: "Retry job" })).toBeNull();
  });

  test("J and K walk the queue and the card follows, with the failed job's reason and its Retry and Dismiss", async () => {
    mount([failed, asking]);
    await press("j");
    expect(chip("Failed job").getAttribute("aria-current")).toBe("true");
    expect(document.activeElement).toBe(chip("Failed job"));
    await waitFor(() => expect(card().getAttribute("aria-label")).toBe("Failed job"));
    expect(card().textContent).toContain("Stopped");
    expect(within(desk()).getByRole("form", { name: "Retry job" })).toBeTruthy();
    expect(within(desk()).getByRole("button", { name: /Dismiss/ }).getAttribute("aria-keyshortcuts")).toBe("N");
    expect(within(desk()).getByRole("button", { name: /Retry job/ }).getAttribute("aria-keyshortcuts")).toBe("Y");
    await press("k");
    await waitFor(() => expect(card().getAttribute("aria-label")).toBe("Asking job"));
  });

  test("clicking a chip picks its item, and Later moves on and wraps", async () => {
    mount([failed, asking]);
    await act(() => fireEvent.click(chip("Failed job")));
    await waitFor(() => expect(card().getAttribute("aria-label")).toBe("Failed job"));
    await act(() => fireEvent.click(within(desk()).getByRole("button", { name: /^Later/ })));
    await waitFor(() => expect(card().getAttribute("aria-label")).toBe("Asking job"));
  });

  test("a half-written answer survives moving to another item and back", async () => {
    mount([failed, asking]);
    const answer = within(desk()).getByRole("textbox", { name: "Your answer" }) as HTMLTextAreaElement;
    await act(() => fireEvent.change(answer, { target: { value: "Use main" } }));
    await press("j");
    await waitFor(() => expect(within(desk()).queryByRole("textbox", { name: "Your answer" })).toBeNull());
    await press("k");
    await waitFor(() => expect((within(desk()).getByRole("textbox", { name: "Your answer" }) as HTMLTextAreaElement).value).toBe("Use main"));
  });

  test("Enter opens the current item's job through its title link", async () => {
    mount([failed, asking]);
    let opened = 0;
    within(card())
      .getByRole("link", { name: "Asking job" })
      .addEventListener("click", (event) => {
        event.preventDefault();
        opened++;
      });
    await press("Enter");
    expect(opened).toBe(1);
  });

  test("the current item leaving the inbox hands the card to the next one", async () => {
    mount([failed, asking]);
    await feed({ type: "remove", ids: [asking.id] });
    await waitFor(() => expect(card().getAttribute("aria-label")).toBe("Failed job"));
    expect(chip("Failed job").getAttribute("aria-current")).toBe("true");
  });

  test("the footer hints follow the current item: no Y or N for a question, retry and dismiss for a failed job, none on an empty inbox", async () => {
    const withHints = (cards: BoardCard[]) =>
      render(
        <BoardProvider initial={cards} readAt={READ_AT}>
          <MeProvider me={{ actor: ActorId.parse("user:me"), role: "owner" }}>
            <ActorNamesProvider names={{}}>
              <InboxCursor>
                <footer data-testid="hints">
                  <InboxKeys />
                </footer>
                <InboxList />
              </InboxCursor>
            </ActorNamesProvider>
          </MeProvider>
        </BoardProvider>,
      );
    const hints = () => screen().getByTestId("hints").textContent ?? "";
    const { unmount } = withHints([failed, asking]);
    expect(hints()).toBe("JKmoveEnteropen job");
    await press("j");
    await waitFor(() => expect(hints()).toBe("JKmoveEnteropen jobYretryNdismiss"));
    unmount();
    const { unmount: unmountOne } = withHints([failed]);
    expect(hints(), "one item has nothing to move to").toBe("Enteropen jobYretryNdismiss");
    unmountOne();
    withHints([]);
    expect(hints()).toBe("");
  });

  test("Enter on the focused current chip opens its job once, and Enter in the answer box opens nothing", async () => {
    mount([failed, asking]);
    let opened = 0;
    const counting = () =>
      within(card()).getByRole("link", { name: card().getAttribute("aria-label") ?? "" }).addEventListener("click", (event) => {
        event.preventDefault();
        opened++;
      });
    await act(() => fireEvent.keyDown(within(desk()).getByRole("textbox", { name: "Your answer" }), { key: "Enter" }));
    await press("j");
    expect(document.activeElement).toBe(chip("Failed job"));
    await waitFor(() => expect(card().getAttribute("aria-label")).toBe("Failed job"));
    counting();
    await act(() => fireEvent.keyDown(chip("Failed job"), { key: "Enter" }));
    expect(opened).toBe(1);
  });

  test("N on the page body presses the offered Dismiss before anything on the desk has focus, and N typed into a box does not", async () => {
    mount([failed]);
    let dismissed = 0;
    within(desk())
      .getByRole("button", { name: /Dismiss/ })
      .addEventListener("click", (event) => {
        event.preventDefault();
        dismissed++;
      });
    expect(document.activeElement).toBe(document.body);
    await act(() => fireEvent.keyDown(within(desk()).getByRole("textbox"), { key: "n" }));
    expect(dismissed).toBe(0);
    await press("n");
    expect(dismissed).toBe(1);
  });

  test("Y, N and Enter skip a card that is still animating out, which stays mounted but inert", async () => {
    mount([failed]);
    const current = card().closest<HTMLElement>(".group\\/request")!;
    const leaving = current.cloneNode(true) as HTMLElement;
    leaving.setAttribute("inert", "");
    current.before(leaving);
    const clicks = { leaving: 0, current: 0 };
    const count = (root: HTMLElement, side: keyof typeof clicks) => {
      for (const el of root.querySelectorAll('[aria-keyshortcuts="N"], article h3 a'))
        el.addEventListener("click", (event) => {
          event.preventDefault();
          clicks[side]++;
        });
    };
    count(leaving, "leaving");
    count(current, "current");
    await press("n");
    await press("Enter");
    expect(clicks).toEqual({ leaving: 0, current: 2 });
  });

  test("the current item is kept in the URL, so Back from its job lands on it again", async () => {
    mount([failed, asking]);
    await press("j");
    await waitFor(() => expect(new URLSearchParams(window.location.search).get("item")).toBeTruthy());
    const kept = new URLSearchParams(window.location.search).get("item");
    cleanup();
    mount([failed, asking], kept);
    expect(card().getAttribute("aria-label")).toBe("Failed job");
    expect(chip("Failed job").getAttribute("aria-current")).toBe("true");
  });

  test("when the focused item leaves the queue, focus stays on the desk instead of falling to the page", async () => {
    mount([failed, asking]);
    await press("j");
    expect(document.activeElement).toBe(chip("Failed job"));
    await feed({ type: "remove", ids: [failed.id] });
    await waitFor(() => expect(card().getAttribute("aria-label")).toBe("Asking job"));
    await waitFor(() => expect(document.activeElement).toBe(desk()));
  });

  test("Send answer waits for an answer to send", async () => {
    mount([asking]);
    const send = () => within(desk()).getByRole("button", { name: /Send answer/ }) as HTMLButtonElement;
    expect(send().disabled).toBe(true);
    await act(() => fireEvent.change(within(desk()).getByRole("textbox", { name: "Your answer" }), { target: { value: "Use main" } }));
    expect(send().disabled).toBe(false);
  });

  test("a crowded queue folds its chips past the limit, always keeping the current one", () => {
    const items = Array.from({ length: CHIP_LIMIT + 5 }, (_, i) => ({ key: `k${i}`, kind: "question" }));
    expect(shownChips(items, "k0", false)).toMatchObject({ folded: 5 });
    const { shown, folded } = shownChips(items, `k${CHIP_LIMIT + 3}`, false);
    expect([shown.length, folded, shown.at(-1)?.key]).toEqual([CHIP_LIMIT + 1, 4, `k${CHIP_LIMIT + 3}`]);
    expect(shownChips(items, null, true)).toMatchObject({ folded: 0, foldable: 5 });
  });

  test("the folded row keeps the first item of every kind, so a failure last in the queue still shows", () => {
    const items = [...Array.from({ length: CHIP_LIMIT + 5 }, (_, i) => ({ key: `q${i}`, kind: "question" })), { key: "f0", kind: "failed" }, { key: "f1", kind: "failed" }];
    const { shown, folded } = shownChips(items, null, false);
    expect(shown.at(-1)?.key).toBe("f0");
    expect(folded).toBe(6);
  });

  test("an empty inbox reads Inbox zero", () => {
    mount([]);
    expect(screen().getByRole("region", { name: "Inbox items" }).textContent).toContain("Nothing needs you");
  });
});
