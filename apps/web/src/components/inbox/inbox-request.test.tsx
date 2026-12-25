import { type Actor, ActorId, type BoardCard, DRIVER_IDLE_MS, inboxItemOf, JobId, NO_JOB_SPEND, RepoFullName, TurnId } from "@factory/core";
import { describe, expect, test } from "bun:test";
import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { ActorNamesProvider } from "@/components/activity/actor-names";
import { BoardCard as Card } from "@/components/board/board-card";
import { ComputeRateProvider } from "@/components/compute-rate";
import { MeProvider } from "@/components/me";
import { repoSettingsPath } from "../repos/open-param";
import { InboxRequest } from "./inbox-request";

const ME = ActorId.parse("user:me");
const OTHER = ActorId.parse("user:other");
const NOW = new Date("2026-11-30T12:00:00Z");
const since = new Date(NOW.getTime() - DRIVER_IDLE_MS - 3_600_000);

const card = (over: Partial<BoardCard> = {}): BoardCard => ({
  id: JobId.parse("dashboard:00000000-0000-4000-8000-000000000001"),
  key: "d-job1",
  title: "Rename MAX_ITEMS",
  harness: "claude",
  model: null,
  repo: RepoFullName.parse("acme/web"),
  stage: "pr",
  stageAt: since,
  claimedAt: since,
  claimTx: "1",
  lastActivityAt: since,
  stageCause: null,
  stageEventId: null,
  dismissedItem: null,
  prDispatched: false,
  driver: null,
  attempt: 1,
  spend: NO_JOB_SPEND,
  pr: null,
  live: null,
  attention: null,
  ci: null,
  evidence: null,
  memoryLimitNote: null,
  acts: { stage: "pr", attempt: 1, stopRequested: false, prState: "open", decision: null, merging: null, watch: null, retryOpen: false, dismissible: null, turns: 1, live: false, pushing: false, question: false, driver: null, commandOpen: false, commandsUnpushed: 0, sandbox: "none" },
  ...over,
});
const heldBy = (by: ActorId) =>
  card({ driver: { by, since, activeAt: since }, attention: { kind: "taken_over", by, since, activeAt: since }, acts: { ...card().acts, driver: by } });

const wrap = (node: ReactNode, me: Actor = { actor: ME, role: "owner" }) =>
  renderToStaticMarkup(
    <ComputeRateProvider usdPerHour={0.158}>
      <MeProvider me={me}>
        <ActorNamesProvider names={{ [OTHER]: "hubot" }}>{node}</ActorNamesProvider>
      </MeProvider>
    </ComputeRateProvider>,
  );
const text = (html: string) => html.replace(/<[^>]+>/g, "").replace(/&#x27;|&rsquo;/g, "'");
const row = (c: BoardCard, at: Date = NOW) => wrap(<InboxRequest item={inboxItemOf(c, at)!} now={at.getTime()} at={at} />);

describe("the held_idle inbox card", () => {
  test("says whose hold went idle and offers Hand back and Dismiss", () => {
    const html = row(heldBy(ME));
    expect(text(html)).toMatch(/Taken over by you, idle since .*\. The factory starts nothing on its own until the job is handed back\./);
    expect(html).toContain("Hand back");
    expect(html).toContain("Dismiss");
    expect(text(row(heldBy(OTHER)))).toContain("Taken over by hubot, idle since");
  });

  test("Dismiss asks for the item the card was computed with, though the card's own acts were computed before the hold went idle", () => {
    const held = heldBy(ME);
    expect(held.acts.dismissible, "the server read the card before the idle time passed").toBeNull();
    const item = inboxItemOf(held, NOW)!;
    expect(row(held)).toContain(`name="item" value="${item.key}"`);
  });
});

describe("the failed inbox card after Retry job", () => {
  test("names the same wait as the job page: GitHub once the attempt dispatched a PR, the next attempt otherwise", () => {
    const retrying = (over: Partial<BoardCard>) =>
      card({ stage: "failed", stageAt: NOW, stageEventId: "evt-stop", attention: { kind: "failed", outcome: "cancelled", setup: null }, acts: { ...card().acts, stage: "failed", prState: null, retryOpen: true }, ...over });
    expect(text(row(retrying({ prDispatched: false })))).toContain("Starting attempt 2");
    expect(text(row(retrying({ prDispatched: true })))).toContain("Waiting on GitHub");
  });
});

describe("the failed inbox card after Keep stopped", () => {
  test("names what asked the sandbox question: a frozen sandbox, or the agent's request for a larger one", () => {
    const kept = (over: Partial<BoardCard>) => card({ stage: "failed", stageAt: NOW, stageCause: "sandbox", stageEventId: "evt-kept", acts: { ...card().acts, stage: "failed", prState: null }, ...over });
    expect(text(row(kept({ attention: { kind: "failed", outcome: "failed_sandbox", setup: null } })))).toContain("The sandbox stopped answering, and the job was kept stopped.");
    expect(text(row(kept({ attention: null })))).toContain("The agent asked for a larger sandbox, and the job was kept stopped.");
  });
});

describe("the idle inbox card", () => {
  test("offers Stop beside the message box", () => {
    const interrupted = card({ stage: "implementing", attention: { kind: "interrupted", turn: TurnId.parse("turn_a") }, acts: { ...card().acts, stage: "implementing" } });
    const html = row(interrupted);
    expect(html).toContain("Send a message");
    expect(html).toContain("Stop job");
  });
});

describe("the board card's hold chip", () => {
  test("reads Taken over by you for my hold and names another driver", () => {
    expect(text(wrap(<Card card={heldBy(ME)} now={Date.now()} movedAt={undefined} />))).toContain("Taken over by you");
    expect(text(wrap(<Card card={heldBy(OTHER)} now={Date.now()} movedAt={undefined} />))).toContain("Taken over by hubot");
  });
});

describe("the memory note's inbox card", () => {
  test("names what a command asked and what the sandbox gives, links to the repo's sandbox size, and offers Dismiss", () => {
    const noted = card({ stage: "implementing", memoryLimitNote: { turn: TurnId.parse("turn_a"), plan: "2c-4g", raised: [{ runtime: "node", askedMb: 8192, limitMb: 3328 }], at: since }, acts: { ...card().acts, stage: "implementing" } });
    const html = row(noted);
    expect(text(html)).toContain("Builds want more memory");
    expect(text(html)).toContain("A command set Node's memory limit to 8 GB. This repo's sandbox (2 CPU, 4 GB) gives its builds 3.2 GB.");
    expect(html).toContain("Change the sandbox size");
    expect(html).toContain(`href="${repoSettingsPath("acme/web").replaceAll("&", "&amp;")}"`);
    expect(html).toContain("Dismiss");
    expect(html).toContain(`name="item" value="${inboxItemOf(noted, NOW)!.key}"`);
  });
});
