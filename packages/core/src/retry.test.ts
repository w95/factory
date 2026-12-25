import { describe, expect, test } from "bun:test";
import { AttemptNumber } from "./ids";
import { briefOf, failureText, isFailureCause, MAX_ATTEMPTS, mayOpenAttempt, RetryRecord, upgradeNote } from "./retry";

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
});
