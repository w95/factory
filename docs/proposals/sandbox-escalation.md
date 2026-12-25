# Proposal: sandbox size, checkpoints and the upgrade question

Status: slice 1 is built, the rest is a plan. When a slice is built, its rules move into [architecture.md](../architecture.md) and [turn-contract.md](../turn-contract.md). This file is deleted with the last slice.

## Why

Job `d-f5op4omh` failed on 2026-12-25 after 3 h 11 m. The agent ran `bun run typecheck` with a 6 GB Node heap in a sandbox that has 2 GB of memory. The sandbox stopped answering. `runTurn` dropped 17 follow segments and only the 3 hour turn deadline ended the turn. The work was never pushed, so it was lost.

Four gaps made that possible:

1. The factory never named a sandbox plan, so every sandbox was Render's default `1c-2g`. Slice 1 closes this.
2. Nothing sets a build memory limit, so the agent guessed one.
3. A sandbox that stops answering is not detected. Only `TURN_DEADLINE_MS` ends the turn.
4. Work leaves the sandbox only in `openPr`, after a turn ends `done`.

## Decisions

The owner made these on 2026-12-25.

| Topic | Decision |
|---|---|
| Who decides on a larger sandbox | A person, every time. The factory asks in the Inbox and never upgrades by itself. An automatic mode may come later. |
| Choices in the question | Upgrade and start over from `main`, upgrade and migrate the files, or keep the job stopped. |
| Size offered | A picker of every larger size, with the next size up preselected. |
| The repo's setting | The picked size always becomes `repos.sandbox_plan`, so the next job in that repo starts on it. |
| Who can raise the question | The agent, through a tool, and the platform, when the sandbox stops answering. |
| When a sandbox counts as frozen | After about 15 minutes of silence: one dropped 10 minute follow segment, then three failed 30 second probes, one minute apart. |
| The old sandbox while the job waits | A frozen sandbox is terminated at once. One that still answers gets a final checkpoint and is suspended. |
| Nobody answers | The job waits in Needs you, like any other question. |
| Checkpoint branch | A separate `factory/<job key>-wip` branch, so the PR branch sees no checkpoint pushes. |
| Checkpoint interval | Every 5 minutes. |
| Work in other git worktrees | A checkpoint also saves every worktree linked to the job's repo, each as its own branch. |
| Memory limits | The factory sets them for every language runtime it knows, to the sandbox's memory minus a small reserve. The agent never raises one. |
| An agent raises a limit anyway | The job continues and the owner gets a note in the Inbox. |
| Default size | `2c-4g`. |
| Compute estimate | Priced by sandbox size. Built in slice 1. |
| "Largest sandbox" setting | Removed. Nothing reads a cap while a person makes each decision. |
| Delivery | One pull request per slice. |

## Design

### 1. Sandbox size (built)

- `SANDBOX_PLANS` in `packages/core/src/sandbox-plan.ts` holds Render's plans with the CPUs and memory of each.
- `settings.sandbox_plan` is the factory default, `2c-4g`. `repos.sandbox_plan` is the repo's own size, null to inherit.
- `reserve_sandbox` pins the plan in `sandbox.reserved`. The job sandbox and the checks sandbox are created on it.
- The compute estimate prices each awake window at its plan. The compute rate on Settings is the price of `1c-2g`, and a larger plan costs as many times more as its list price.
- The factory's snapshots are filesystem snapshots. The base snapshot started on `4c-8g` in a live check, so one snapshot serves every size.

### 2. Memory limits

Sandbox creation adds these to `env`, derived from the pinned plan. The limit is the plan's memory minus a 512 MB reserve for the OS, the driver and the agent.

- `FACTORY_SANDBOX_MEMORY_MB` and `FACTORY_SANDBOX_CPUS`, so any tool can read the size.
- One variable per runtime that has a heap limit: Node (`NODE_OPTIONS=--max-old-space-size`), the JVM, Go (`GOMEMLIMIT`) and .NET. The exact variable of each is checked against that runtime's documentation when this slice is built.

The factory skill in the sandbox gains one rule: do not raise a memory limit of any tool. If a build runs out of memory or hangs, call `request_larger_sandbox`.

### 3. Detecting a frozen sandbox

After a dropped follow segment, `runTurn` runs a probe: `true` with a 30 second timeout. Three failed probes in a row, one minute apart, with no new line committed in between, mean the sandbox is frozen. The turn ends with outcome `failed_sandbox` and a new field `reason: "frozen"`, and `runTurn` terminates the sandbox. That takes about 15 minutes instead of 3 hours.

### 4. The upgrade question

Two triggers open the same question:

- **Platform**: a turn that ended `failed_sandbox` with reason `frozen`.
- **Agent**: a new report tool `request_larger_sandbox { reason }`. The driver ends the turn like a `waiting` report. `runTurn` takes a final checkpoint and suspends the sandbox.

The job moves to `waiting` with a question of a new kind. It names the cause, the current size, and what can be migrated: the live sandbox's files, the last checkpoint with its age, or nothing. The person picks one of:

1. **Upgrade and start over.** A size picker, next size up preselected. The job gets a new sandbox on that size and a fresh clone of the base branch.
2. **Upgrade and migrate the files.** The same picker. The new sandbox starts from the last checkpoint. The option is disabled when no checkpoint exists, and the question says so.
3. **Keep stopped.** The job fails with a text that names the cause.

On an upgrade the reactor:

1. Sets `repos.sandbox_plan` to the picked size and records `repo.policy_changed` by the person who answered.
2. Terminates the old sandbox, if it still exists.
3. Reserves a new sandbox on the picked size. The sandbox name becomes a function of the job, the attempt and a generation, so each generation has one sandbox and a retried task converges on it.
4. Requests a turn of a new kind `resize`. It starts a new agent session, because the old session's files were in the old sandbox. Its prompt carries a handoff note: the task, the last stage report, the agent's last message, the cause, the new memory and CPUs, and the checkpoint commit when files were migrated.

The attempt, its branch and any PR stay the same.

### 5. Checkpoints

A checkpoint is the workspace's change set, pushed by the Workflow side. The sandbox still holds no write credential.

- `runTurn` takes one every 5 minutes while a turn runs, on its own timer, because a follow segment is 10 minutes long. It takes one more when the agent asks for a larger sandbox.
- It reuses the `openPr` read, `host.changes(base.sha, limits)`, and pushes through the Git Data API to `factory/<job key>-wip`. No PR is opened, and the PR branch is not touched.
- `changes` also reads each git worktree linked to the job's repo. Each one is pushed as `factory/<job key>-wip-<worktree branch>`.
- A checkpoint whose tree equals the last one pushes nothing.
- Fact: `checkpoint.pushed { turn_id, sha, files }` on the attempt stream, key `checkpoint:<turn>:<tree sha>`.
- A checkpoint that fails or times out is logged and skipped. It never fails the turn.
- The `-wip` branches are deleted when the job reaches a final stage.

### 6. Note when an agent raises a limit

If a turn's command line sets a memory limit above the factory's (for example `--max-old-space-size`), the factory adds a note to the Inbox when the turn ends: this repo's builds want more memory, with a link to the repo's sandbox size. The job continues.

## What this does not cover

- **Several heavy processes at once.** Each runtime limit is per process. Two builds in parallel can still fill the sandbox. Frozen detection and the question cover that case.
- **Local commit history.** A checkpoint is one commit of the tree against the base. The agent's own commits and their messages are not kept.
- **Work since the last checkpoint.** A frozen sandbox loses up to 5 minutes.
- **Untracked build state.** `node_modules`, caches and local databases are rebuilt in the new sandbox by the recipe's setup.
- **Unattended runs.** A job that hits the question at night waits for a person.

## Open questions

1. **Change set limits.** `ChangeLimits` caps files and bytes. A checkpoint over the limit should be skipped and logged, not truncated.
2. **Keeping the session.** When the agent asks for the upgrade, the old sandbox is alive, so its session files could be copied to the new one. Left out of the first version.

## Build order

Each slice is one pull request and is useful alone.

1. Sandbox size and pricing by size. **Built.**
2. Memory limits: the `env` values and the factory skill rule.
3. Frozen detection, and the question with "upgrade and start over" and "keep stopped".
4. Checkpoints to the `-wip` branch, linked worktrees included.
5. "Upgrade and migrate the files", and the agent's `request_larger_sandbox` tool.
6. The Inbox note when an agent raises a limit.
