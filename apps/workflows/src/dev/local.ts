import { randomUUID } from "node:crypto";
import { RETRY, SandboxGroupId, TurnId } from "@factory/core";
import { baseSnapshotStore, beginTaskAttempt, createDatabase, mcpServersOfTurn, llmTurnToken, loadSettings, mcpTurnToken, revivePr, reviveTurn, sealingKeysFrom, unsealRepoSecrets } from "@factory/db";
import { loadDriverBundle } from "@factory/driver/host";
import { baseProvision, localSandboxRoot, renderTasks, type SandboxApi, SandboxClient } from "@factory/sandbox";
import { FAKE_ACP_AGENT, LocalSandboxApi } from "@factory/testing";
import { linearEndpoint } from "@factory/sources/link";
import { task } from "@renderinc/sdk/workflows";
import { mkdirSync } from "node:fs";
import { z } from "zod";
import { fileURLToPath } from "node:url";
import { noCommandCrash } from "../command/crash";
import { RunChecksInput, runChecks } from "../checks/run-checks";
import { RunCommandInput, runCommand } from "../command/run-command";
import { AdvanceInput, advanceJob } from "../job/advance-job";
import { AnswerInput, ControlOpsInput, JobStateInput, jobState, smokeAnswer, smokeControl } from "../ops/question";
import { SmokeInput, smokeTurn } from "../ops/smoke";
import { SmokeCommandInput, smokeCommand } from "../ops/smoke-command";
import { SmokeTakeoverInput, smokeTakeover } from "../ops/smoke-takeover";
import { noJobCrash } from "../job/crash";
import { OpenPrInput, openPr } from "../pr/open-pr";
import { SyncRepoInput, syncRepo } from "../repo/sync-repo";
import { ConnectLinearInput, connectLinear } from "../sources/connect-linear";
import { commandDepsOf, connectionStore, jobDepsOf, type JobWiring, readerOf } from "../services";
import { BuildWarmSnapshotInput, buildWarmSnapshot } from "../warm/build-warm-snapshot";
import { noCrash, parseSelfKill, selfKillAt } from "../turn/crash";
import { FREEZE_PROBES, TURN_TIMINGS, type TurnDeps } from "../turn/deps";
import { runTurn } from "../turn/run-turn";
import { localFileCheckpoints } from "./local-checkpoints";
import { seedReadyBaseSnapshot } from "./seed-base-snapshot";

const REPO_ROOT = fileURLToPath(new URL("../../../../", import.meta.url));
const FIXTURE = process.env.FACTORY_LOCAL_FIXTURE ?? `${REPO_ROOT}packages/testing/fixtures/acp/claude-0.110.1-turn.acp.jsonl`;
const DELAY_MS = Number(process.env.FACTORY_LOCAL_AGENT_DELAY_MS ?? 400);
/** A check that freezes a sandbox (`FREEZE_NEXT_FOLLOW_FILE`) sets this low to see the frozen end in seconds. */
const PROBE_INTERVAL_MS = Number(process.env.FACTORY_LOCAL_PROBE_INTERVAL_MS ?? FREEZE_PROBES.intervalMs);
/** Set: checkpoint every turn at this interval to a local stand-in for GitHub. Unset: no checkpoints. */
const CHECKPOINT_INTERVAL_MS = process.env.FACTORY_LOCAL_CHECKPOINT_INTERVAL_MS ? Number(process.env.FACTORY_LOCAL_CHECKPOINT_INTERVAL_MS) : null;
const GROUP = SandboxGroupId.parse("sbg-local000000000000000");
const DRIVER_DIST = process.env.FACTORY_LOCAL_DRIVER_DIST ?? `${REPO_ROOT}packages/driver/dist`;
/** Every task run is its own process, so the sandboxes live on disk where the next run finds them. */
const SANDBOX_ROOT = localSandboxRoot(process.env);

const DEV_ONLY_LLM_KEY = process.env.FACTORY_ENCRYPTION_KEY ?? "local-dev-key-local-dev-key-local";
const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) throw new Error("set DATABASE_URL to the local database");

async function withLocalDeps<T>(run: (deps: TurnDeps, wiring: JobWiring) => Promise<T>): Promise<T> {
  const database = createDatabase(databaseUrl as string, 3);
  const api = new LocalSandboxApi({}, { root: SANDBOX_ROOT });
  mkdirSync(`${api.root}/workspace`, { recursive: true });
  try {
    const hash = baseProvision().hash;
    if (!(await baseSnapshotStore(database).findReady(hash, GROUP))) await seedReadyBaseSnapshot(database, hash, GROUP, "snp-local");
    const sandboxes = new SandboxClient(api as unknown as SandboxApi, { pollMs: 50 });
    const tasks = renderTasks("local-dev", process.env.FACTORY_WORKFLOW_SLUG ?? "local", { localDev: true });
    const localCheckpoints = localFileCheckpoints(`${api.root}/checkpoints.json`);
    const driver = { bundle: loadDriverBundle(DRIVER_DIST), root: `${api.root}/factory`, credsRoot: `${api.root}/factory/creds` };
    const deps: TurnDeps = {
      db: database.db,
      sandboxes,
      groupId: GROUP,
      provisionHash: hash,
      tasks,
      maxRunning: (await loadSettings(database.db)).maxRunning,
      networkPolicy: { type: "allow-all" },
      sandboxEnv: {
        FACTORY_AGENT_COMMAND: JSON.stringify(["bash", "-c", `FAKE_ACP_DELAY_MS=${DELAY_MS} exec bun '${FAKE_ACP_AGENT}' '${FIXTURE}'`]),
        FACTORY_AGENT_USER: "",
        FACTORY_WORKSPACE_ROOT: `${api.root}/workspace`,
        FACTORY_CREDS_ROOT: `${api.root}/factory/creds`,
      },
      llm: { baseUrl: process.env.FACTORY_LLM_URL ?? "http://127.0.0.1:3000/api/llm", tokenFor: (turn) => llmTurnToken(sealingKeysFrom({ FACTORY_ENCRYPTION_KEY: DEV_ONLY_LLM_KEY }), turn), openCallWaitMs: 0 },
      mcp: {
        baseUrl: new URL("/api/mcp", process.env.FACTORY_LLM_URL ?? "http://127.0.0.1:3000").toString(),
        tokenFor: (turn) => mcpTurnToken(sealingKeysFrom({ FACTORY_ENCRYPTION_KEY: DEV_ONLY_LLM_KEY }), turn),
        servers: (turn) => mcpServersOfTurn(database.db, turn),
      },
      connections: connectionStore(database.db, sealingKeysFrom({ FACTORY_ENCRYPTION_KEY: DEV_ONLY_LLM_KEY })),
      repoSecrets: (repo) => unsealRepoSecrets(database.db, sealingKeysFrom({ FACTORY_ENCRYPTION_KEY: DEV_ONLY_LLM_KEY }), repo),
      ...(CHECKPOINT_INTERVAL_MS !== null && { checkpoints: async () => localCheckpoints }),
      driver,
      workspace: { rootInSandbox: `${api.root}/workspace`, user: null },
      source: { mode: "scratch" },
      crash: noCrash,
      clock: () => new Date(),
      timings: { ...TURN_TIMINGS, probes: { ...FREEZE_PROBES, intervalMs: PROBE_INTERVAL_MS }, ...(CHECKPOINT_INTERVAL_MS !== null && { checkpoint: { intervalMs: CHECKPOINT_INTERVAL_MS } }) },
      log: (msg, fields = {}) => console.error(JSON.stringify({ level: "info", component: "turn", msg, ...fields })),
    };
    return await run(deps, { db: database.db, tasks, sandboxes, driver, turnDeps: async () => deps, prReader: async () => null, ...(CHECKPOINT_INTERVAL_MS !== null && { checkpoints: async () => localCheckpoints }) });
  } finally {
    api.dispose();
    await database.end();
  }
}

const LocalRunOps = z.strictObject({ crashAt: z.string(), workspace: z.literal("scratch") }).partial().optional();

task({ name: "runTurn", plan: "starter", retry: RETRY.runTurn }, (ctx, turnId: string, ops?: unknown) => {
  const crashAt = LocalRunOps.parse(ops)?.crashAt;
  const crash = crashAt ? selfKillAt(parseSelfKill(crashAt)) : noCrash;
  return withLocalDeps(async (deps) => runTurn({ ...deps, crash }, TurnId.parse(turnId), await beginTaskAttempt(deps.db, "runTurn", ctx.metadata.taskRunId)));
});

task({ name: "reviveTurn", plan: "starter" }, (_ctx, turnId: string) => withLocalDeps((deps) => reviveTurn(deps.db, deps.tasks, TurnId.parse(turnId))));

task({ name: "revivePr", plan: "starter" }, (_ctx, turnId: string) => withLocalDeps((deps) => revivePr(deps.db, deps.tasks, TurnId.parse(turnId))));

/** The workspace is a scratch repo with no GitHub remote, so openPr settles every request as failed: scratch_workspace. */
task({ name: "openPr", plan: "starter" }, (ctx, input: unknown) =>
  withLocalDeps(async (deps, wiring) =>
    openPr(
      { ...wiring, driver: deps.driver, pullRequests: async () => null, crash: () => {}, log: (msg, fields = {}) => console.error(JSON.stringify({ level: "info", component: "pr", msg, ...fields })) },
      OpenPrInput.parse(input),
      await beginTaskAttempt(deps.db, "openPr", ctx.metadata.taskRunId),
    ),
  ),
);

task({ name: "advanceJob", plan: "starter" }, (ctx, input: unknown) =>
  withLocalDeps(async (_deps, wiring) => advanceJob(await jobDepsOf(wiring, ctx.metadata.taskRunId ?? `local:${randomUUID()}`, noJobCrash, process.env), AdvanceInput.parse(input))),
);

task({ name: "runCommand", plan: "starter" }, (_ctx, input: unknown) => withLocalDeps((_deps, wiring) => runCommand(commandDepsOf(wiring, noCommandCrash), RunCommandInput.parse(input))));

/** The scratch workspace has no remote, so the checks fetch the commit from the job's own checkout on this machine. */
task({ name: "runChecks", plan: "starter" }, (ctx, input: unknown) =>
  withLocalDeps(async (deps) => runChecks({ ...deps, crash: () => {} }, RunChecksInput.parse(input), await beginTaskAttempt(deps.db, "runChecks", ctx.metadata.taskRunId))),
);

/** Reads GitHub through FACTORY_LOCAL_GITHUB_API_URL, where the verify harness serves its fake GitHub. */
task({ name: "syncRepo", plan: "starter" }, (_ctx, input: unknown) =>
  withLocalDeps((deps) =>
    syncRepo({ db: deps.db, prReader: () => readerOf(deps.db, process.env), clock: deps.clock, tasks: deps.tasks, baseTarget: async () => ({ provisionHash: deps.provisionHash, groupId: deps.groupId }) }, SyncRepoInput.parse(input)),
  ),
);

task({ name: "connectLinear", plan: "starter", retry: RETRY.connectLinear }, (ctx, input: unknown) =>
  withLocalDeps(async (deps) =>
    connectLinear({ db: deps.db, keys: sealingKeysFrom(process.env), publicUrl: process.env.BETTER_AUTH_URL ?? "http://localhost:3000", endpoint: linearEndpoint(process.env) }, ConnectLinearInput.parse(input), await beginTaskAttempt(deps.db, "connectLinear", ctx.metadata.taskRunId)),
  ),
);

/** LocalSandboxApi takes no snapshots and the workspace is scratch, so the build refuses before it writes a row. */
task({ name: "buildWarmSnapshot", plan: "starter" }, (ctx, input: unknown) =>
  withLocalDeps((deps) => buildWarmSnapshot({ ...deps, owner: ctx.metadata.taskRunId ?? `local:${randomUUID()}` }, BuildWarmSnapshotInput.parse(input))),
);

task({ name: "smokeTurn", plan: "starter" }, (_ctx, input: unknown) => withLocalDeps((deps) => smokeTurn(deps.db, deps.tasks, SmokeInput.parse(input), deps.maxRunning)));

task({ name: "jobState", plan: "starter" }, (_ctx, input: unknown) => withLocalDeps((deps) => jobState(deps.db, JobStateInput.parse(input), deps.maxRunning)));

task({ name: "smokeAnswer", plan: "starter" }, (_ctx, input: unknown) => withLocalDeps((deps) => smokeAnswer(deps.db, deps.tasks, AnswerInput.parse(input))));

task({ name: "smokeControl", plan: "starter" }, (_ctx, input: unknown) => withLocalDeps((deps) => smokeControl(deps.db, deps.tasks, ControlOpsInput.parse(input))));

task({ name: "smokeTakeover", plan: "starter" }, (_ctx, input: unknown) => withLocalDeps((deps) => smokeTakeover(deps.db, deps.tasks, SmokeTakeoverInput.parse(input))));

task({ name: "smokeCommand", plan: "starter" }, (_ctx, input: unknown) => withLocalDeps((deps) => smokeCommand(deps.db, deps.tasks, SmokeCommandInput.parse(input))));
