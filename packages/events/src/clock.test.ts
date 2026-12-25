import { describe, expect, test } from "bun:test";
import { clockEventOf, clockFactsOf } from "./clock";

describe("clock facts", () => {
  test("a reservation sizes the attempt's clock with its plan", () => {
    const event = clockEventOf("sandbox.reserved", { name: "fx-a", plan: "4c-8g" });
    expect(event && clockFactsOf(event, 1000, 2)).toEqual({ attempt: 2, facts: [{ kind: "sized", plan: "4c-8g" }] });
  });

  test("a reservation written before plans existed says nothing about size", () => {
    const event = clockEventOf("sandbox.reserved", { name: "fx-a" });
    expect(event && clockFactsOf(event, 1000, 2)).toEqual({ attempt: 2, facts: [] });
  });

  test("a turn opens and closes its own span, and a release names its attempt", () => {
    const started = clockEventOf("turn.started", { turn_id: "t-1" });
    const ended = clockEventOf("turn.ended", { turn_id: "t-1" });
    const released = clockEventOf("sandbox.released", { attempt: 3 });
    expect(started && clockFactsOf(started, 1000, 1).facts).toEqual([{ kind: "began", key: "turn:t-1", at: 1000, sandbox: "job" }]);
    expect(ended && clockFactsOf(ended, 2000, 1).facts).toEqual([{ kind: "ended", key: "turn:t-1", at: 2000 }]);
    expect(released && clockFactsOf(released, 3000, null)).toEqual({ attempt: 3, facts: [{ kind: "released", at: 3000 }] });
  });

  test("an event that moves no clock is not a clock event", () => {
    expect(clockEventOf("job.claimed", {})).toBeNull();
  });
});
