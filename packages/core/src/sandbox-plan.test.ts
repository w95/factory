import { describe, expect, test } from "bun:test";
import { SANDBOX_PLAN_SIZE, SANDBOX_PLANS, sandboxPlanFor, sandboxPlanLabel } from "./sandbox-plan";

describe("sandbox plans", () => {
  test("the ladder never shrinks in CPU or memory, so a higher rank is never a smaller sandbox", () => {
    for (let i = 1; i < SANDBOX_PLANS.length; i++) {
      const [smaller, larger] = [SANDBOX_PLAN_SIZE[SANDBOX_PLANS[i - 1]!], SANDBOX_PLAN_SIZE[SANDBOX_PLANS[i]!]];
      expect(larger.cpus).toBeGreaterThanOrEqual(smaller.cpus);
      expect(larger.memoryGb).toBeGreaterThan(smaller.memoryGb);
    }
  });

  test("each plan's size is the one its name states", () => {
    for (const plan of SANDBOX_PLANS) expect(plan).toBe(`${SANDBOX_PLAN_SIZE[plan].cpus}c-${SANDBOX_PLAN_SIZE[plan].memoryGb}g` as typeof plan);
  });

  test("a repo's own plan wins over the factory default, and a repo without one inherits it", () => {
    expect(sandboxPlanFor("8c-16g", { sandboxPlan: "2c-4g" })).toBe("8c-16g");
    expect(sandboxPlanFor(null, { sandboxPlan: "2c-4g" })).toBe("2c-4g");
  });

  test("the label reads as CPU and memory", () => {
    expect(sandboxPlanLabel("4c-8g")).toBe("4 CPU, 8 GB");
  });
});
