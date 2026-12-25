import { z } from "zod";
import { DEFAULT_MAX_RUNNING, MAX_RUNNING_LIMIT } from "./dispatch";
import { DEFAULT_JOB_HARNESS, HARNESS_IDS, harnessLabel, type JobHarness, modelLabel, offersModel } from "./harness";
import { DEFAULT_SANDBOX_PLAN, SandboxPlan, sandboxPlanLabel } from "./sandbox-plan";
import { SANDBOX_USD_PER_HOUR } from "./usage";

export const MODEL_ID_MAX = 100;

export const MaxRunning = z
  .number("Enter a whole number of jobs.")
  .int("Enter a whole number of jobs.")
  .min(1, "At least one job must be able to run.")
  .max(MAX_RUNNING_LIMIT, `At most ${MAX_RUNNING_LIMIT} jobs can run at once.`);

export const COMPUTE_RATE_LIMIT = 10;

export const ComputeRate = z
  .number("Enter a price in dollars an hour.")
  .min(0, "The compute rate cannot be negative.")
  .max(COMPUTE_RATE_LIMIT, `At most $${COMPUTE_RATE_LIMIT} an hour.`);

/** The factory-wide defaults the owner edits on /settings. One row; a factory without it runs on DEFAULT_SETTINGS. */
export const WorkspaceSettings = z
  .strictObject({
    defaultHarness: z.enum(HARNESS_IDS, "Pick a harness."),
    defaultModel: z.string().min(1).max(MODEL_ID_MAX).nullable(),
    maxRunning: MaxRunning,
    computeUsdPerHour: ComputeRate,
    sandboxPlan: SandboxPlan,
  })
  .refine((s) => offersModel(s.defaultHarness, s.defaultModel), { message: "That harness does not offer this model. Pick one from the list.", path: ["defaultModel"] });
export type WorkspaceSettings = z.infer<typeof WorkspaceSettings>;

export const DEFAULT_SETTINGS: WorkspaceSettings = { defaultHarness: DEFAULT_JOB_HARNESS.harness, defaultModel: DEFAULT_JOB_HARNESS.model, maxRunning: DEFAULT_MAX_RUNNING, computeUsdPerHour: SANDBOX_USD_PER_HOUR, sandboxPlan: DEFAULT_SANDBOX_PLAN };

export const workspaceHarness = (s: WorkspaceSettings): JobHarness => ({ harness: s.defaultHarness, model: s.defaultModel });

const FIELD = { default_harness: "defaultHarness", default_model: "defaultModel", max_running: "maxRunning", compute_usd_per_hour: "computeUsdPerHour", sandbox_plan: "sandboxPlan" } as const satisfies Record<string, keyof WorkspaceSettings>;
export type SettingName = keyof typeof FIELD;
export const SETTING_NAMES = Object.keys(FIELD) as SettingName[];

export type SettingsChanges = { [K in SettingName]?: { from: WorkspaceSettings[(typeof FIELD)[K]]; to: WorkspaceSettings[(typeof FIELD)[K]] } | undefined };

/** Only the settings that differ, keyed by their names in the `settings.changed` payload. */
export function settingsChanges(from: WorkspaceSettings, to: WorkspaceSettings): SettingsChanges {
  const changes: Record<string, { from: unknown; to: unknown }> = {};
  for (const name of SETTING_NAMES) if (from[FIELD[name]] !== to[FIELD[name]]) changes[name] = { from: from[FIELD[name]], to: to[FIELD[name]] };
  return changes as SettingsChanges;
}

export const formatRate = (usdPerHour: number): string => `$${usdPerHour.toFixed(3)}/h`;

const LABEL: Record<SettingName, string> = { default_harness: "Default harness", default_model: "Default model", max_running: "Max running jobs", compute_usd_per_hour: "Compute rate", sandbox_plan: "Sandbox size" };

const shown = (name: SettingName, value: string | number | null): string => {
  if (name === "default_harness") return harnessLabel(String(value));
  if (name === "default_model") return value === null ? "Harness default" : modelLabel(String(value));
  if (name === "compute_usd_per_hour") return formatRate(Number(value));
  if (name === "sandbox_plan") return sandboxPlanLabel(SandboxPlan.parse(value));
  return String(value);
};

/** One line for the activity log, such as `Max running jobs: 3 → 1`. */
export const describeSettingsChanges = (changes: SettingsChanges): string =>
  SETTING_NAMES.flatMap((name) => {
    const change = changes[name];
    return change ? [`${LABEL[name]}: ${shown(name, change.from)} → ${shown(name, change.to)}`] : [];
  }).join("; ");
