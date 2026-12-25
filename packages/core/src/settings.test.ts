import { describe, expect, test } from "bun:test";
import { DEFAULT_SETTINGS, describeSettingsChanges, settingsChanges, WorkspaceSettings } from "./settings";
import { SANDBOX_USD_PER_HOUR } from "./usage";

describe("workspace settings", () => {
  test("the defaults are Claude Code with its own default model and three running jobs", () => {
    expect(DEFAULT_SETTINGS).toEqual({ defaultHarness: "claude", defaultModel: null, maxRunning: 3, computeUsdPerHour: SANDBOX_USD_PER_HOUR, sandboxPlan: "2c-4g" });
  });

  test("a model the harness does not offer, a cap below one or above the limit, and a rate out of range are refused", () => {
    expect(WorkspaceSettings.safeParse({ ...DEFAULT_SETTINGS, defaultHarness: "codex", defaultModel: "gpt-6.2-sol", maxRunning: 5 }).success).toBe(true);
    expect(WorkspaceSettings.safeParse({ ...DEFAULT_SETTINGS, computeUsdPerHour: 0 }).success, "a free sandbox is a valid rate").toBe(true);
    const messages = (input: Partial<WorkspaceSettings>) => WorkspaceSettings.safeParse({ ...DEFAULT_SETTINGS, ...input }).error?.issues.map((i) => i.message);
    expect(messages({ defaultHarness: "codex", defaultModel: "grok-4.6" })).toEqual(["That harness does not offer this model. Pick one from the list."]);
    expect(messages({ maxRunning: 0 })).toEqual(["At least one job must be able to run."]);
    expect(messages({ maxRunning: 2.5 })).toEqual(["Enter a whole number of jobs."]);
    expect(messages({ maxRunning: 51 })).toEqual(["At most 50 jobs can run at once."]);
    expect(messages({ computeUsdPerHour: -0.01 })).toEqual(["The compute rate cannot be negative."]);
    expect(messages({ computeUsdPerHour: 11 })).toEqual(["At most $10 an hour."]);
    expect(messages({ computeUsdPerHour: Number.NaN })).toEqual(["Enter a price in dollars an hour."]);
    expect(messages({ sandboxPlan: "3c-6g" as never })).toEqual(["Pick a sandbox size."]);
  });

  test("settingsChanges names only the settings that differ, as from and to", () => {
    expect(settingsChanges(DEFAULT_SETTINGS, DEFAULT_SETTINGS)).toEqual({});
    const next = { ...DEFAULT_SETTINGS, defaultHarness: "codex", defaultModel: "gpt-6.2-sol" } as const;
    expect(settingsChanges(DEFAULT_SETTINGS, next)).toEqual({ default_harness: { from: "claude", to: "codex" }, default_model: { from: null, to: "gpt-6.2-sol" } });
    expect(describeSettingsChanges(settingsChanges(DEFAULT_SETTINGS, { ...DEFAULT_SETTINGS, maxRunning: 1 }))).toBe("Max running jobs: 3 → 1");
    expect(describeSettingsChanges(settingsChanges(DEFAULT_SETTINGS, { ...DEFAULT_SETTINGS, sandboxPlan: "4c-8g" }))).toBe("Sandbox size: 2 CPU, 4 GB → 4 CPU, 8 GB");
    expect(describeSettingsChanges(settingsChanges(DEFAULT_SETTINGS, next))).toBe("Default harness: Claude Code → Codex; Default model: Harness default → GPT-6.2 Sol");
  });
});
