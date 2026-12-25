# Proposal: sandbox size, checkpoints and the upgrade question

Status: slices 1, 2, 3, 4 and 6 are built, the rest is a plan. When a slice is built, its rules move into [architecture.md](../architecture.md) and [turn-contract.md](../turn-contract.md). This file is deleted with the last slice.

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
| How "upgrade and start over" restarts | As a new attempt, through the Retry path: a new sandbox, a fresh clone, a new session. The branch becomes `factory/<key>-aN` and an open PR is closed as superseded. |
| A job on its last attempt | An upgrade the owner asked for does not count against `MAX_ATTEMPTS`. |
| An answer by issue comment or Slack reply | Picking the upgrade without a size means the next size up. A reply may name a size. |
| When the `-wip` branch is deleted | When the job merges, is stopped, or is pruned. A failed job keeps it. |
| CI on checkpoint pushes | The checkpoint commit message carries `[skip ci]`. |
| GitHub's write limit | Checkpoints back off as more jobs run, from every 5 minutes up to every 15, and never use more than about half the budget. PR pushes go first. |

## Design

### 1. Sandbox size (built)

- `SANDBOX_PLANS` in `packages/core/src/sandbox-plan.ts` holds Render's plans with the CPUs and memory of each.
- `settings.sandbox_plan` is the factory default, `2c-4g`. `repos.sandbox_plan` is the repo's own size, null to inherit.
- `reserve_sandbox` pins the plan in `sandbox.reserved`. The job sandbox and the checks sandbox are created on it.
- The compute estimate prices each awake window at its plan. The compute rate on Settings is the price of `1c-2g`, and a larger plan costs as many times more as its list price.
- The factory's snapshots are filesystem snapshots. The base snapshot started on `4c-8g` in a live check, so one snapshot serves every size.

### 2. Memory limits

Sandbox creation adds these to `env`, derived from the pinned plan. The limit is the plan's memory minus a 768 MB reserve for the OS, the driver, the agent and the part of the plan's memory the machine never reports (a 4 GB sandbox reports about 3.9 GB).

- `FACTORY_SANDBOX_MEMORY_MB` and `FACTORY_SANDBOX_CPUS`, so any tool can read the size.
- `NODE_OPTIONS=--max-old-space-size`, `JAVA_TOOL_OPTIONS=-Xmx` and `GOMEMLIMIT`. Node and the JVM stop well below the sandbox's memory unless told otherwise, and Go's collector is told where to start working harder. Runtimes with no limit of their own (.NET, Python, Rust) need nothing.

The factory skill in the sandbox gains one rule: do not raise a memory limit of any tool. If a build runs out of memory, say so in the report. Slice 5 adds `request_larger_sandbox` for that.

### 3. Detecting a frozen sandbox (built)

After a dropped follow segment, `runTurn` runs a probe: `true` with a 30 second timeout. Three failed probes in a row, one minute apart, with no new line committed in between, mean the sandbox is frozen. The turn ends with outcome `failed_sandbox` and a new field `reason: "frozen"`, and `runTurn` terminates the sandbox. That takes about 15 minutes instead of 3 hours.

Built in slice 3, with three additions. [turn-contract.md](../turn-contract.md) §7 has the rules.

- The follow step also probes once before it starts the driver, so a retried run on a sandbox that is already frozen concludes in three probes.
- A sandbox that Render removed before the frozen end was written ends the turn as a plain `failed_sandbox`, and the job fails without a question.
- A job in stage `pr` cannot wait for its sandbox, so a turn that freezes there also ends as a plain `failed_sandbox`.

### 4. The upgrade question

Slice 3 built the platform trigger, "Upgrade and start over" and "Keep stopped". [architecture.md](../architecture.md) §5.3 and §5.6 have the rules.

Two triggers open the same question:

- **Platform**: a turn that ended `failed_sandbox` with reason `frozen`.
- **Agent**: a new report tool `request_larger_sandbox { reason }`. The driver ends the turn like a `waiting` report. `runTurn` takes a final checkpoint and suspends the sandbox.

The job moves to `waiting` with a question of a new kind. It names the cause, the current size, and what can be migrated: the live sandbox's files, the last checkpoint with its age, or nothing. The person picks one of:

1. **Upgrade and start over.** A size picker, next size up preselected. The job starts a new attempt on that size, with a fresh clone of the base branch.
2. **Upgrade and migrate the files.** The same picker. The new sandbox starts from the last checkpoint. The option is disabled when no checkpoint exists, and the question says so.
3. **Keep stopped.** The job fails with a text that names the cause.

On "upgrade and start over" the reactor:

1. Sets `repos.sandbox_plan` to the picked size through a narrow `setRepoSandboxPlan`, keyed by the answer's request id. It never lowers the size.
2. Releases the old sandbox, if it still exists.
3. Opens a new attempt through the Retry path. `reserve_sandbox` reads the repo's size, so the new attempt runs on it. Its start prompt carries a handoff note: the cause and the new memory and CPUs.

An upgrade does not count against `MAX_ATTEMPTS`. A reply by issue comment or Slack that picks the upgrade without a size means the next size up.

"Upgrade and migrate the files" (slice 5) keeps the attempt, its branch and any PR, and needs a second sandbox inside the attempt. Its design waits for that slice.

### 5. Checkpoints (built)

A checkpoint is the workspace's change set, pushed by the Workflow side. The sandbox still holds no write credential.

- `runTurn` takes one every 5 minutes while a turn runs, on its own timer, because a follow segment is 10 minutes long. It takes one more when the agent asks for a larger sandbox.
- It reuses the `openPr` read, `host.changes(base.sha, limits)`, and pushes through the Git Data API to `factory/<job key>-wip`. No PR is opened, and the PR branch is not touched.
- `changes` also reads each git worktree linked to the job's repo. Each one is pushed as `factory/<job key>-wip-<worktree branch>`.
- A checkpoint whose tree equals the last one pushes nothing.
- Fact: `checkpoint.pushed { turn_id, sha, files }` on the attempt stream, key `checkpoint:<turn>:<tree sha>`.
- A checkpoint that fails or times out is logged and skipped. It never fails the turn.
- The `-wip` branches are deleted when the job merges, is stopped, or is pruned. A failed job keeps them, because that is when the saved work is needed.
- The commit message carries `[skip ci]`.
- The interval stretches from 5 minutes up to 15 as more jobs run, so checkpoints use at most about half of GitHub's write budget for the installation, and a PR push never waits behind one.

Built in slice 4, with these additions. [turn-contract.md](../turn-contract.md) §4.2 and [architecture.md](../architecture.md) §5.11 have the rules.

- A checkpoint commit carries a `Factory-Checkpoint: <job key>` trailer. The factory overwrites or deletes a `-wip` branch only when its head is such a commit made by the App, so a branch a person pushed, or another job's, is left alone.
- A checkpoint passes the PR push's gates for secrets, `.github` paths and size, and is skipped whole when it fails one. Conflict markers are allowed, because the work is unfinished.
- A checkpoint does not wait out a GitHub rate limit. It fails and the next interval tries again.
- A worktree inside the main checkout is left out of the main set and saved as its own branch.
- A stopped job is one a person stopped. A job whose PR was closed on GitHub keeps its branches until it is pruned, like any failed job.
- Removal is retried every 5 minutes for an hour, then recorded as kept. Prune waits up to 24 hours for a removal that keeps failing.

### 6. Note when an agent raises a limit (built)

If a turn's command line sets a memory limit above the factory's (for example `--max-old-space-size`), the factory adds a note to the Inbox when the turn ends: this repo's builds want more memory, with a link to the repo's sandbox size. The job continues.

Built in slice 6. `runTurn` reads the turn's command tool calls at `end_turn` and records `memory_limit.raised` when one sets `--max-old-space-size`, `-Xmx`, `-XX:MaxRAM` or `GOMEMLIMIT` above the limit of the sandbox's size. The Inbox shows the note only when nothing else about the job needs a person. It can be dismissed, ages out like a failed item, is never posted to Slack, and never holds a job back from archive or prune. A limit set past the clipped preview of a long command is missed.

## What this does not cover

- **Several heavy processes at once.** Each runtime limit is per process. Two builds in parallel can still fill the sandbox. Frozen detection and the question cover that case.
- **Local commit history.** A checkpoint is one commit of the tree against the base. The agent's own commits and their messages are not kept.
- **Work since the last checkpoint.** A frozen sandbox loses up to 5 minutes, or up to 15 when many jobs run.
- **Untracked build state.** `node_modules`, caches and local databases are rebuilt in the new sandbox by the recipe's setup.
- **Unattended runs.** A job that hits the question at night waits for a person.

## Open questions

1. **Keeping the session.** When the agent asks for the upgrade, the old sandbox is alive, so its session files could be copied to the new one. Left out of the first version.

## Build order

Each slice is one pull request and is useful alone.

1. Sandbox size and pricing by size. **Built.**
2. Memory limits: the `env` values and the factory skill rule. **Built.**
3. Frozen detection, and the question with "upgrade and start over" and "keep stopped". **Built.**
4. Checkpoints to the `-wip` branch, linked worktrees included. **Built.**
5. "Upgrade and migrate the files", and the agent's `request_larger_sandbox` tool.
6. The Inbox note when an agent raises a limit. **Built.**
