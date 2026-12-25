import { z } from "zod";

/** Render's sandbox compute plans, smallest first. A filesystem snapshot starts on any of them. */
export const SANDBOX_PLANS = ["1c-2g", "2c-4g", "4c-8g", "8c-16g", "16c-32g", "32c-64g", "32c-128g"] as const;
export const SandboxPlan = z.enum(SANDBOX_PLANS, "Pick a sandbox size.");
export type SandboxPlan = z.infer<typeof SandboxPlan>;

export const SANDBOX_PLAN_SIZE: Readonly<Record<SandboxPlan, { cpus: number; memoryGb: number }>> = {
  "1c-2g": { cpus: 1, memoryGb: 2 },
  "2c-4g": { cpus: 2, memoryGb: 4 },
  "4c-8g": { cpus: 4, memoryGb: 8 },
  "8c-16g": { cpus: 8, memoryGb: 16 },
  "16c-32g": { cpus: 16, memoryGb: 32 },
  "32c-64g": { cpus: 32, memoryGb: 64 },
  "32c-128g": { cpus: 32, memoryGb: 128 },
};

export const DEFAULT_SANDBOX_PLAN: SandboxPlan = "2c-4g";

export function sandboxPlanLabel(plan: SandboxPlan): string {
  const { cpus, memoryGb } = SANDBOX_PLAN_SIZE[plan];
  return `${cpus} CPU, ${memoryGb} GB`;
}

/** A repo's own size wins; a repo without one runs on the factory default. */
export const sandboxPlanFor = (repoPlan: SandboxPlan | null, workspace: { sandboxPlan: SandboxPlan }): SandboxPlan => repoPlan ?? workspace.sandboxPlan;

/** The size Render gives a sandbox created without a plan, which every attempt reserved before plans ran on. */
export const RENDER_DEFAULT_SANDBOX_PLAN: SandboxPlan = "1c-2g";

/** Every plan above `plan` on the ladder, smallest first. Null is an attempt reserved before plans, on Render's default. */
export const largerSandboxPlans = (plan: SandboxPlan | null): SandboxPlan[] => SANDBOX_PLANS.slice(SANDBOX_PLANS.indexOf(plan ?? RENDER_DEFAULT_SANDBOX_PLAN) + 1);

/** The next size up, or null on the largest plan. */
export const nextSandboxPlan = (plan: SandboxPlan | null): SandboxPlan | null => largerSandboxPlans(plan)[0] ?? null;

export const isLargerSandboxPlan = (current: SandboxPlan | null, candidate: SandboxPlan): boolean => largerSandboxPlans(current).includes(candidate);
