import { raisedMemoryLimits, sandboxMemoryLimitMb, type TurnProgress } from "@factory/core";
import { recordMemoryLimitRaised, reservedPlanOf, turnCommandInputs } from "@factory/db";
import type { TurnDeps } from "./deps";

/**
 * Records memory_limit.raised when the turn's agent ran a command that set a memory limit above the factory's. Best effort:
 * a failure is logged and the turn ends as it would have. Returns the progress the turn's end lands after.
 */
export async function noteRaisedMemoryLimits(deps: TurnDeps, p: TurnProgress): Promise<TurnProgress> {
  try {
    const plan = await reservedPlanOf(deps.db, p);
    const commands = await turnCommandInputs(deps.db, p.turn.id);
    const raised = raisedMemoryLimits(commands.join("\n"), sandboxMemoryLimitMb(plan));
    if (raised.length === 0 || (await recordMemoryLimitRaised(deps.db, p, plan, raised)) !== "recorded") return p;
    deps.log("the agent raised a memory limit", { turn: p.turn.id, plan, raised });
    return { ...p, attemptVersion: p.attemptVersion + 1 };
  } catch (error) {
    deps.log("could not check the turn's commands for a raised memory limit", { turn: p.turn.id, error: String(error) });
    return p;
  }
}
