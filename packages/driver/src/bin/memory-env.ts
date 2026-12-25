import { SANDBOX_MEMORY_ENV_NAMES } from "@factory/core";

/** The sandbox sets these at creation from its size, so build tools the agent runs stay inside the sandbox's memory. */
export function sandboxMemoryEnvOf(env: NodeJS.ProcessEnv): Record<string, string> {
  const set: Record<string, string> = {};
  for (const name of SANDBOX_MEMORY_ENV_NAMES) {
    const value = env[name];
    if (value) set[name] = value;
  }
  return set;
}
