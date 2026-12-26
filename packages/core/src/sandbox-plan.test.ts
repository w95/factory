import { describe, expect, test } from "bun:test";
import { isLargerSandboxPlan, largerSandboxPlans, nextSandboxPlan, SANDBOX_MEMORY_ENV_NAMES, SANDBOX_MEMORY_RESERVE_MB, SANDBOX_PLAN_SIZE, SANDBOX_PLANS, sandboxMemoryEnv, sandboxMemoryLimitMb, sandboxPlanFor, sandboxPlanLabel } from "./sandbox-plan";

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

  test("a plan tells build tools its size and gives each runtime its memory less the reserve", () => {
    expect(sandboxMemoryEnv("2c-4g")).toEqual({ FACTORY_SANDBOX_MEMORY_MB: "4096", FACTORY_SANDBOX_CPUS: "2", NODE_OPTIONS: "--max-old-space-size=3328", JAVA_TOOL_OPTIONS: "-Xmx3328m", GOMEMLIMIT: "3328MiB" });
    expect(sandboxMemoryEnv("32c-128g").GOMEMLIMIT).toBe(`${128 * 1024 - SANDBOX_MEMORY_RESERVE_MB}MiB`);
  });

  test("every plan leaves the reserve free and still gives a build more than half its memory", () => {
    for (const plan of SANDBOX_PLANS) {
      const env = sandboxMemoryEnv(plan);
      const limitMb = Number(/^--max-old-space-size=(\d+)$/.exec(env.NODE_OPTIONS)?.[1]);
      expect(limitMb).toBe(Number(env.FACTORY_SANDBOX_MEMORY_MB) - SANDBOX_MEMORY_RESERVE_MB);
      expect(limitMb).toBeGreaterThan(Number(env.FACTORY_SANDBOX_MEMORY_MB) / 2);
      expect(Object.keys(env).sort()).toEqual([...SANDBOX_MEMORY_ENV_NAMES].sort());
    }
  });

  test("every plan's GOMEMLIMIT is in MiB and equals the plan's memory limit", () => {
    for (const plan of SANDBOX_PLANS) {
      const { GOMEMLIMIT } = sandboxMemoryEnv(plan);
      expect(GOMEMLIMIT.endsWith("MiB")).toBe(true);
      expect(Number(GOMEMLIMIT.slice(0, -"MiB".length))).toBe(sandboxMemoryLimitMb(plan));
    }
  });

  test("the label reads as CPU and memory", () => {
    expect(sandboxPlanLabel("4c-8g")).toBe("4 CPU, 8 GB");
  });

  test("the larger plans are every plan above the current one, smallest first", () => {
    expect(largerSandboxPlans("4c-8g")).toEqual(["8c-16g", "16c-32g", "32c-64g", "32c-128g"]);
    expect(largerSandboxPlans("32c-128g")).toEqual([]);
  });

  test("an attempt reserved before plans counts as Render's default 1c-2g", () => {
    expect(largerSandboxPlans(null)).toEqual(SANDBOX_PLANS.slice(1));
    expect(nextSandboxPlan(null)).toBe("2c-4g");
  });

  test("the next plan is one step up, and there is none above the largest", () => {
    expect(nextSandboxPlan("2c-4g")).toBe("4c-8g");
    expect(nextSandboxPlan("32c-64g")).toBe("32c-128g");
    expect(nextSandboxPlan("32c-128g")).toBeNull();
  });

  test("only a plan above the current one is larger", () => {
    expect(isLargerSandboxPlan("2c-4g", "8c-16g")).toBe(true);
    expect(isLargerSandboxPlan("2c-4g", "2c-4g")).toBe(false);
    expect(isLargerSandboxPlan("4c-8g", "2c-4g")).toBe(false);
    expect(isLargerSandboxPlan(null, "1c-2g")).toBe(false);
    expect(isLargerSandboxPlan(null, "2c-4g")).toBe(true);
  });
});
