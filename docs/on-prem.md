# Moving off Render to on-prem

Status: assessment, not a decision. Nothing in the code changed with this document. It was written from a read of the repo, and it names the files to check. Nothing here was run against a real cluster.

## What Render provides today

| Render product | What the factory uses it for | Where it shows in code |
|---|---|---|
| Postgres | All durable state, the event log, `NOTIFY` for live feeds | `DATABASE_URL`; `render.yaml` `databases` |
| Web service | Dashboard, webhooks, model proxy, `db:migrate` pre-deploy | `render.yaml`; `RENDER_EXTERNAL_URL` as the sign-in base URL fallback |
| Workflows | Every pipeline task (`runTurn`, `openPr`, `advanceJob`, …): retries, timeouts, run status, cancel, idempotent start | `packages/sandbox/src/workflows.ts`, `apps/workflows/src/index.ts` (`task` from `@renderinc/sdk/workflows`) |
| Cron job | Starts `reconcile` every minute | `apps/reconcile`, `render.yaml` |
| Sandboxes | One VM per job attempt: exec, files, snapshots, suspend and resume, network policy | `packages/sandbox/src/client.ts`, `api.ts`, `render.ts`, `snapshot-build.ts` |
| Env groups and API | Generated `FACTORY_ENCRYPTION_KEY`; `RENDER_API_KEY` looks up the workflow slug and workspace | `packages/sandbox/src/render.ts`, `workflows.ts` |

`@renderinc/sdk` is imported in only five source files: `packages/sandbox/src/{api,render,workflows}.ts`, `apps/workflows/src/index.ts` and `apps/workflows/src/dev/local.ts`. The rest of the code reaches Render through two interfaces, so the coupling is narrower than the docs make it sound.

## The two seams

1. **`TaskStarter`** (`packages/core/src/dispatch.ts`): `start(task, args, idempotencyKey)`, `status(runId)`, `cancel(runId)`. Today `renderTasks` implements it over the Render Workflows REST API. Retries (`RETRY`) and timeouts (`TASK_TIMEOUT_SECONDS`) are declared in code and handed to Render's `task()`.
2. **`SandboxApi`** (`packages/sandbox/src/api.ts`): create, get, list, exec (streamed), upload, download, terminate, snapshots create/get/delete. `SandboxClient` wraps it. Its types still come from `@renderinc/sdk`, and some error handling assumes Render's status codes (409 `SandboxEndedError`, 204 on a deleted snapshot).

`packages/testing/src/local-sandbox.ts` (`LocalSandboxApi`) is already a second `SandboxApi` implementation, which runs sandboxes as host directories and processes. `apps/workflows/src/dev/local.ts` is already a second task runner (`renderTasks(..., { localDev: true })`). Neither is isolated enough for production. They do prove that both seams can be implemented without Render.

## Per component: the on-prem replacement

**Postgres, web, cron.** These are standard. Any Postgres 17, plus a Node or Bun process for web, plus a scheduler (Kubernetes CronJob, systemd timer, or `while sleep 60`). Replace `render.yaml` with a Compose file or Helm chart. Changes needed: set `BETTER_AUTH_URL` explicitly (the `RENDER_EXTERNAL_URL` fallback goes away), generate and back up `FACTORY_ENCRYPTION_KEY` yourself (see `packages/db/src/key-backup.ts`), and run `db:migrate` as an init step. Low risk.

**Task runner (replaces Workflows).** Needs: durable at-least-once start with an idempotency key, per-task timeout and retry policy, status, cancel, and enough compute for 4-hour `runTurn` runs. Options:

- *A. Postgres-backed queue in this repo.* Add a `task_runs` table (key unique, args, status, attempt, lease), and a worker process that claims rows with `FOR UPDATE SKIP LOCKED`. It fits the architecture: the factory already keys everything by idempotency key, `reconcile` already revives lost runs (`decideRevive`), and no new service is needed. Cost: the factory owns a scheduler, and the run table should be an event-sourced or at least documented exception to the "projections are folds" rule.
- *B. Temporal, or another workflow engine.* Gives retries, timeouts and cancel for free. Adds a large service to operate, and a second SDK to learn. The task code is plain async functions, so porting is mechanical.
- *C. Kubernetes Jobs, one per task run.* Gives isolation and per-task resources. Slow start, and `status` and `cancel` map directly to the Job API. Pairs well with the sandbox choice below if you are already on Kubernetes.

Recommendation: A, unless the organisation already runs Temporal.

**Sandboxes (the hard part).** The agent runs untrusted code, so the replacement must give per-job isolation, a network policy (the model proxy and GitHub allowlist are part of the security model in [architecture.md](architecture.md)), filesystem snapshots for the base and warm images, and suspend/resume for idle sandboxes. Options:

- *Firecracker or Kata microVMs on Kubernetes (or a self-hosted equivalent such as a sandbox operator).* Closest match to Render's model. Snapshots are the weak point: Firecracker memory snapshots and filesystem snapshots are different things, and the factory uses filesystem snapshots (`kind: "filesystem"`).
- *gVisor or plain containers with one pod per attempt.* Easier. Snapshot becomes "commit a container image to an internal registry", and suspend becomes "delete the pod, keep a PVC". Weaker isolation than a VM, which matters if the agent can be prompt-injected by ticket text.
- *Docker on dedicated hosts.* Simplest. Reasonable only for a trusted team on trusted repos.

Whichever is chosen, implement `SandboxApi` against it, return the same shapes `client.ts` parses (`SandboxRecord`, `SnapshotRecord`), and run `packages/sandbox/src/client.test.ts` plus a new contract test against both the fake and the real backend. `packages/sandbox/provision/base.sh` already builds the base image as a script, so it can become a Dockerfile or a VM image build.

**Secrets and credential brokering.** `RENDER_API_KEY` disappears from web, which removes the largest blast-radius item listed in the security section of architecture.md. The replacement credential is whatever can create sandboxes and start tasks. Keep it out of the dashboard, as rule 6 in AGENTS.md already demands.

**Things that stay as they are.** GitHub (App, webhooks, PRs), Linear, Slack and Anthropic are external SaaS and are not part of this move. A fully air-gapped install would also need a GitHub Enterprise Server and a model endpoint, which is a separate project: `packages/github` hard-codes `api.github.com` in places, and the model proxy assumes the Anthropic API.

## Proposed phases

1. **Name the seam.** Move the Render-specific types out of `SandboxApi` (own `CreateInput`, `SnapshotRef`, status errors), so `@renderinc/sdk` is imported only by an adapter file. Add `FACTORY_PLATFORM=render|onprem` to select adapters. No behavior change, and the existing tests prove it.
2. **Task runner.** Build option A behind `TaskStarter`; keep Render as the default. Run the crash suites (`crash-suite.test.ts`, `webhook-chaos.test.ts`) against it, since they exercise retries and revival.
3. **Sandbox backend.** Implement `SandboxApi` for the chosen runtime; build the base image from `base.sh`; replay the acceptance checks in [acceptance.md](acceptance.md) against it.
4. **Packaging.** Compose or Helm chart replacing `render.yaml`; docs for `BETTER_AUTH_URL`, key backup and upgrade; drop `@renderinc/sdk` and the Render env vars when the Render adapter is retired.

Phase 1 is safe to start now. Phases 2 and 3 each take real design work, and phase 3 depends on a decision below.

## Questions only the owner can answer

- What does "on-prem" mean here: a Kubernetes cluster, plain VMs, or bare Docker hosts? This chooses the sandbox backend.
- Must Render remain a supported option (adapters side by side), or is it a one-way move?
- Is the install air-gapped (own Git host and model endpoint), or does it still reach GitHub and Anthropic?
- How strong must sandbox isolation be: microVM, or is a container acceptable?
