import type { ConnectionMethod, LoginProviderId, McpServerName, ProviderId, ProvisionHash, RepoFullName, SandboxGroupId, TaskStarter, TurnId, TurnOutcome } from "@factory/core";
import type { ConnectionSecret, Db, RepoSecret } from "@factory/db";
import type { DriverHostOptions, HandedSecret } from "@factory/driver/host";
import type { Checkpoints } from "@factory/github";
import type { NetworkPolicy, SandboxClient } from "@factory/sandbox";
import type { CrashHook } from "./crash";

export interface TurnTimings {
  segmentMs: number;
  reattachDelayMs: (n: number) => number;
  batchLines: number;
  batchMs: number;
  /** How long the recipe's setup may run in the sandbox, from its first launch: a retried task does not restart it. */
  setupMs: number;
  /** Absent: `FREEZE_PROBES`. */
  probes?: FreezeProbes;
  /** Absent: `checkpointIntervalMs` of the jobs running, and `CHECKPOINT.timeoutMs`. */
  checkpoint?: { intervalMs?: number; timeoutMs?: number };
}

export interface FreezeProbes {
  /** How long a probe of the sandbox (`true`) may take before it counts as unanswered. */
  timeoutMs: number;
  /** The least time between two probes of a sandbox that did not answer. */
  intervalMs: number;
  /** Unanswered probes in a row, with no line committed between them, that make a sandbox frozen. */
  frozenAfter: number;
}

export const FREEZE_PROBES: FreezeProbes = { timeoutMs: 30_000, intervalMs: 60_000, frozenAfter: 3 };

export const TURN_TIMINGS: TurnTimings = {
  segmentMs: 10 * 60_000,
  reattachDelayMs: (n) => Math.min(1_000 * 2 ** (n - 1), 30_000),
  batchLines: 50,
  batchMs: 250,
  setupMs: 20 * 60_000,
  probes: FREEZE_PROBES,
};

export type GitHubBlock = Extract<TurnOutcome, "failed_no_github_app" | "failed_github_not_installed">;

export type RepoAccess = { kind: "granted" } | { kind: "blocked"; outcome: GitHubBlock };

export interface CloneCredential {
  cloneUrl: string;
  token: string;
  revoke(): Promise<void>;
}

export type WorkspaceSource =
  | { mode: "clone"; access: (repo: RepoFullName) => Promise<RepoAccess>; mint: (repo: RepoFullName) => Promise<CloneCredential> }
  | { mode: "scratch" };

export interface LlmAccess {
  baseUrl: string;
  tokenFor: (turn: TurnId) => string;
  openCallWaitMs: number;
}

/** The owner's MCP servers a turn is handed, reached through the factory's gateway with a token of the turn's own. */
export interface McpAccess {
  baseUrl: string;
  tokenFor: (turn: TurnId) => string;
  /** The servers turned on now, narrowed to the pick of the turn's job. A turn keeps the list it started with. */
  servers: (turn: TurnId) => Promise<McpServerName[]>;
}

export interface ConnectionStore {
  method(provider: ProviderId): Promise<ConnectionMethod | null>;
  open(provider: ProviderId): Promise<{ secret: ConnectionSecret; updatedAt: Date } | null>;
  writeBack(provider: LoginProviderId, authFile: string, readAt: Date): Promise<"written" | "stale">;
}

export interface TurnDeps {
  db: Db;
  sandboxes: SandboxClient;
  groupId: SandboxGroupId;
  provisionHash: ProvisionHash;
  tasks: TaskStarter;
  maxRunning: number;
  networkPolicy: NetworkPolicy;
  sandboxEnv: Record<string, string>;
  llm: LlmAccess;
  /** Absent where no gateway runs, such as a test that needs none. */
  mcp?: McpAccess;
  connections: ConnectionStore;
  /** Saves a running turn's workspace to its job's -wip branches. Absent, or null for this turn: no checkpoints. */
  checkpoints?: (turn: TurnId, handed: readonly HandedSecret[]) => Promise<Checkpoints | null>;
  /** The repo's saved secrets, unsealed. Only the setup step reads them. */
  repoSecrets: (repo: RepoFullName) => Promise<RepoSecret[]>;
  driver: DriverHostOptions;
  workspace: { rootInSandbox: string; user: string | null };
  source: WorkspaceSource;
  crash: CrashHook;
  clock: () => Date;
  timings: TurnTimings;
  log: (msg: string, fields?: Record<string, unknown>) => void;
}
