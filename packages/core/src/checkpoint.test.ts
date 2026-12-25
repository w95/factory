import { expect, test } from "bun:test";
import { CHECKPOINT, checkpointBranch, checkpointIntervalMs, checkpointTitle, worktreeCheckpointBranch } from "./checkpoint";

const FACTORY_BRANCH = /^factory\/[A-Za-z0-9][A-Za-z0-9._-]{0,180}$/;
const validFactoryBranch = (branch: string) =>
  FACTORY_BRANCH.test(branch) && !branch.includes("..") && !branch.endsWith(".") && !branch.endsWith(".lock");

test("few running jobs checkpoint every five minutes", () => {
  expect([0, 1, 2, 5].map(checkpointIntervalMs)).toEqual([5, 5, 5, 5].map((m) => m * 60_000));
});

test("the interval stretches so all running jobs stay inside the hourly write budget", () => {
  for (const jobs of [6, 8, 10, 15]) {
    const interval = checkpointIntervalMs(jobs);
    expect(interval).toBeGreaterThan(CHECKPOINT.minIntervalMs);
    expect(jobs * CHECKPOINT.writesPerCheckpoint * 3_600_000).toBeLessThanOrEqual(CHECKPOINT.hourlyWriteBudget * interval);
  }
  expect(checkpointIntervalMs(10)).toBe(576_000);
});

test("the interval never passes fifteen minutes, however many jobs run", () => {
  expect(checkpointIntervalMs(16)).toBe(CHECKPOINT.maxIntervalMs);
  expect(checkpointIntervalMs(1_000)).toBe(CHECKPOINT.maxIntervalMs);
});

test("a nonsense job count falls back to the shortest interval", () => {
  expect(checkpointIntervalMs(-3)).toBe(CHECKPOINT.minIntervalMs);
  expect(checkpointIntervalMs(Number.NaN)).toBe(CHECKPOINT.minIntervalMs);
});

test("the main checkpoint branch and title name the job", () => {
  expect(checkpointBranch("FAC-5")).toBe("factory/FAC-5-wip");
  expect(checkpointTitle("FAC-5")).toBe("wip: checkpoint of FAC-5 [skip ci]");
});

test("a worktree's checkpoint branch slugs its branch name", () => {
  expect(worktreeCheckpointBranch("FAC-5", "feature/login")).toBe("factory/FAC-5-wip-feature-login");
  expect(worktreeCheckpointBranch("FAC-5", "detached-1a2b3c4d")).toBe("factory/FAC-5-wip-detached-1a2b3c4d");
  expect(worktreeCheckpointBranch("FAC-5", "fix ü/émoji ✨")).toBe("factory/FAC-5-wip-fix-moji-");
});

test("a worktree's checkpoint branch is always a valid factory branch", () => {
  const names = ["a..b", "release.", "x.lock", "...", "", "/", "a".repeat(400), `${"b".repeat(179)}.lock`];
  for (const name of names) {
    const branch = worktreeCheckpointBranch("FAC-5", name);
    expect(validFactoryBranch(branch)).toBe(true);
    expect(branch.startsWith("factory/FAC-5-wip-")).toBe(true);
  }
  expect(worktreeCheckpointBranch("FAC-5", "a..b")).toBe("factory/FAC-5-wip-a.b");
  expect(worktreeCheckpointBranch("FAC-5", "...")).toBe("factory/FAC-5-wip-worktree");
});
