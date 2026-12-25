import { describe, expect, test } from "bun:test";
import { AttemptNumber } from "./ids";
import { briefOf, failureText, isFailureCause, MAX_ATTEMPTS, mayOpenAttempt, migrateNote, restoreNote, RetryRecord, type SandboxMigrate, upgradeNote, type WorkspaceRestore } from "./retry";

const stored = {
  of: 1,
  by: "user:u1",
  request_id: "11111111-1111-4111-8111-111111111111",
  note: null,
  failure: { cause: "turn_failed", outcome: "failed_sandbox", at: "2026-12-25T10:00:00.000Z" },
  pr: null,
  spendUsd: 0,
  keepSandboxUntil: "2026-12-28T10:00:00.000Z",
};

describe("a sandbox upgrade retry", () => {
  test("a person's upgrade opens an attempt past the limit, and a plain retry stops at it", () => {
    expect(mayOpenAttempt(MAX_ATTEMPTS - 1, { upgrade: false })).toBe(true);
    expect(mayOpenAttempt(MAX_ATTEMPTS, { upgrade: false })).toBe(false);
    expect(mayOpenAttempt(MAX_ATTEMPTS, { upgrade: true })).toBe(true);
  });

  test("a job kept stopped after its sandbox froze fails with a text that names the cause", () => {
    expect(isFailureCause("sandbox")).toBe(true);
    expect(failureText({ cause: "sandbox", outcome: "failed_sandbox" })).toBe("its sandbox stopped answering");
  });

  test("a record stored before upgrades still parses, with none", () => {
    const old = RetryRecord.parse(stored);
    expect(old.upgrade).toBeUndefined();
    expect(briefOf(old, AttemptNumber.parse(2), "d-abc").upgrade).toBeNull();
  });

  test("an upgrade record keeps its sizes, and a size Render does not offer is refused", () => {
    const record = RetryRecord.parse({ ...stored, failure: { ...stored.failure, cause: "sandbox" }, upgrade: { from: null, to: "2c-4g" } });
    expect(briefOf(record, AttemptNumber.parse(2), "d-abc")).toMatchObject({ failure: "its sandbox stopped answering", upgrade: { from: null, to: "2c-4g" } });
    expect(RetryRecord.safeParse({ ...stored, upgrade: { from: "2c-4g", to: "3c-6g" } }).success).toBe(false);
  });

  test("the handoff names the old size and the new CPUs and memory", () => {
    const note = upgradeNote({ from: "2c-4g", to: "8c-16g" });
    expect(note).toContain("Its sandbox (2 CPU, 4 GB) stopped answering");
    expect(note).toContain("8 CPU and 16 GB of memory");
    expect(upgradeNote({ from: null, to: "2c-4g" })).toContain("Its sandbox (1 CPU, 2 GB)");
  });

  test("a job kept stopped after its agent asked for a larger sandbox says so", () => {
    expect(failureText({ cause: "sandbox", outcome: "done" })).toBe("its agent asked for a larger sandbox");
  });

  test("an agent's request names itself and its reason in the handoff, where a frozen sandbox does not", () => {
    const note = upgradeNote({ from: "2c-4g", to: "4c-8g", cause: "agent_request", reason: "tsc runs out of memory" });
    expect(note).toBe('The agent of the previous run asked for a larger sandbox than its 2 CPU, 4 GB. Its reason: "tsc runs out of memory". A person moved this job to a larger sandbox: 4 CPU and 8 GB of memory.');
    expect(upgradeNote({ from: "2c-4g", to: "4c-8g", cause: "frozen" })).toBe(upgradeNote({ from: "2c-4g", to: "4c-8g" }));
  });
});

describe("a migrate", () => {
  const migrate: SandboxMigrate = {
    at: "2026-12-26T09:48:00.000Z",
    base_sha: "d".repeat(40),
    main: { branch: "factory/d-abc-wip", sha: "a".repeat(40) },
    worktrees: [
      { branch: "factory/d-abc-wip-feature", sha: "b".repeat(40), name: "feature", path: "/workspace/d-abc/.worktrees/feature" },
      { branch: "factory/d-abc-wip-elsewhere", sha: "c".repeat(40), name: "elsewhere", path: "/tmp/elsewhere" },
    ],
  };
  const stoppedAt = new Date("2026-12-26T10:00:00.000Z");
  const restore: WorkspaceRestore = {
    main: "restored",
    worktrees: [
      { name: "feature", path: "/workspace/d-abc/.worktrees/feature", restored: true },
      { name: "elsewhere", path: "/tmp/elsewhere", restored: false, why: "outside_workspace" },
    ],
  };

  test("its record keeps the checkpoint and briefs the new attempt with it", () => {
    const record = RetryRecord.parse({ ...stored, failure: { ...stored.failure, cause: "sandbox" }, upgrade: { from: "2c-4g", to: "4c-8g" }, migrate });
    expect(briefOf(record, AttemptNumber.parse(2), "d-abc").migrate).toEqual(migrate);
    expect(briefOf(RetryRecord.parse(stored), AttemptNumber.parse(2), "d-abc").migrate).toBeNull();
    expect(mayOpenAttempt(MAX_ATTEMPTS, { upgrade: true }), "a migrate is an upgrade").toBe(true);
  });

  test("the restore note says the files are unfinished and uncommitted, how old they are, and which worktrees came back", () => {
    const note = restoreNote({ migrate, stoppedAt, restore });
    expect(note).toContain("unfinished, uncommitted work from the previous run, saved 12 minutes before it stopped");
    expect(note).toContain("restored at their old paths, each on a branch of its old name, with their saved files uncommitted: feature at /workspace/d-abc/.worktrees/feature.");
    expect(note).toContain("could not be restored: elsewhere at /tmp/elsewhere.");
  });

  test("a restore that failed names the -wip branch, and a checkpoint with no main changes says so", () => {
    expect(restoreNote({ migrate, stoppedAt, restore: { main: "failed", worktrees: [] } })).toBe("The files of the previous run could not be restored, so the checkout is a fresh clone. They are saved on the branch factory/d-abc-wip.");
    expect(restoreNote({ migrate: { ...migrate, main: null }, stoppedAt, restore: { main: "nothing_saved", worktrees: [] } })).toContain("had no changes in the checkout");
  });

  test("the whole handoff is the upgrade's note, then the restore's", () => {
    const upgrade = { from: "2c-4g", to: "4c-8g", cause: "agent_request", reason: "out of memory" } as const;
    expect(migrateNote(upgrade, { migrate, stoppedAt, restore })).toBe(`${upgradeNote(upgrade)}\n\n${restoreNote({ migrate, stoppedAt, restore })}`);
  });
});
