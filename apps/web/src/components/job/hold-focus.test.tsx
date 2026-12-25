import { ActorId, AttemptNumber, RepoFullName, TurnId } from "@factory/core";
import type { FeedEvent } from "@factory/db";
import { describe, expect, test } from "bun:test";
import { ActorNamesProvider } from "@/components/activity/actor-names";
import { MeProvider } from "@/components/me";
import { EMPTY_VIEW, foldFeed, type JobView } from "../../live/timeline";
import { DriverBar, useHoldFocus } from "./driver-bar";
import { lensDom } from "./test-dom";

lensDom(() => ({}));
const { act, render } = await import("@testing-library/react");

const JOB = "dashboard:abc";
const ME = ActorId.parse("user:me");
const OTHER = ActorId.parse("user:other");
const TURN = TurnId.parse("turn_a");

let seq = 0;
const at = (event: FeedEvent["event"], stream: FeedEvent["stream"] = "job"): FeedEvent => {
  seq++;
  return { cursor: `100-${seq}`, at: new Date(1_700_000_000_000 + seq * 1000).toISOString(), stream, attempt: stream === "attempt" ? 1 : null, turn: stream === "job" ? null : TURN, streamVersion: seq, source: "web", event };
};
const started = () => [
  at({ type: "job.claimed", payload: { key: "d-abc", title: "Create hello.txt", repo: RepoFullName.parse("acme/web"), harness: "claude", model: null, harness_from: null, mcp_servers: null, attachments: [] } }),
  at({ type: "turn.requested", payload: { turn_id: TURN, n: 1, kind: "start", prompt: "Create hello.txt", model: null } }, "attempt"),
  at({ type: "job.stage_changed", payload: { from: "queued", to: "implementing", cause: "report", move_id: "m:1", at: new Date().toISOString() } }),
];
const driver = (how: "take_over" | "force" | "hand_back", to: ActorId | null, previous: ActorId | null) =>
  at({ type: "driver.changed", payload: { attempt: AttemptNumber.parse(1), how, driver: to, previous, note: null, by: to ?? ME, request_id: crypto.randomUUID() } });

/** The job page's two homes for the hold controls: the header's Take over while free, the Output card's strip while held. */
function Page({ view }: { view: JobView }) {
  useHoldFocus(JOB, view);
  return <DriverBar job={JOB} view={view} />;
}
const page = (view: JobView) => (
  <MeProvider me={{ actor: ME, role: "owner" }}>
    <ActorNamesProvider names={{ [ME]: "octocat", [OTHER]: "hubot" }}>
      <Page view={view} />
    </ActorNamesProvider>
  </MeProvider>
);
const focused = () => (document.activeElement as HTMLElement | null)?.textContent?.trim() ?? null;

describe("focus across a change of hold", () => {
  test("taking the job plainly or by force focuses Hand back, letting it go focuses Take over, and a page that opens on a hold moves nothing", async () => {
    const free = foldFeed(EMPTY_VIEW, started());
    const mine = foldFeed(free, [driver("take_over", ME, null)]);
    const opened = render(page(mine));
    expect(document.activeElement, "opening on my hold").toBe(document.body);
    opened.unmount();

    const { rerender } = render(page(free));
    await act(async () => rerender(page(mine)));
    expect(focused(), "a plain take over").toBe("Hand back");

    (document.activeElement as HTMLElement).blur();
    const released = foldFeed(mine, [driver("hand_back", null, ME)]);
    await act(async () => rerender(page(released)));
    expect(focused(), "a hand back").toBe("Take over");

    (document.activeElement as HTMLElement).blur();
    const theirs = foldFeed(released, [driver("take_over", OTHER, null)]);
    await act(async () => rerender(page(theirs)));
    expect(document.activeElement, "someone else's hold takes no focus").toBe(document.body);
    await act(async () => rerender(page(foldFeed(theirs, [driver("force", ME, OTHER)]))));
    expect(focused(), "a forced take over, confirmed in its dialog").toBe("Hand back");
  });
});
