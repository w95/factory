import { CHECKPOINT, checkpointBranch, type RepoFullName } from "@factory/core";
import { z } from "zod";
import type { GitHubApp } from "./app";
import { ChangeSet, changeSetDigest } from "./changes";
import { type Fetch, GitHubError, gitHubCall, RATE_LIMIT_RETRY, type RetryPolicy, repoPath } from "./http";
import { buildTree, DIGEST_TRAILER, FactoryBranch, type GitCall, GitCommit, GitCreated, GitRef, madeByApp, readRef, refusalOf, type Secret } from "./push";

export const CHECKPOINT_TRAILER = "Factory-Checkpoint";

export type CheckpointRefusal = "empty" | "truncated" | "secret_in_changes" | "github_files" | "head_unknown" | "too_many_blobs";
export type CheckpointResult =
  | { kind: "pushed"; sha: string; treeSha: string; files: number; commit: "created" | "unchanged" }
  | { kind: "refused"; reason: CheckpointRefusal; detail: string };

export interface CheckpointPush {
  repo: RepoFullName;
  jobKey: string;
  baseSha: string;
  branch: string;
  title: string;
  changes: unknown;
}

export interface Checkpoints {
  /** One commit on `baseSha` alone, which the branch is forced to. A branch whose head this App did not make for this job is left alone. */
  push(input: CheckpointPush): Promise<CheckpointResult>;
  /** Deletes the job's -wip branches. */
  remove(repo: RepoFullName, jobKey: string): Promise<{ deleted: string[]; kept: { branch: string; reason: string }[] }>;
}

export interface CheckpointOptions {
  secrets?: readonly Secret[];
  retry?: RetryPolicy;
}

/** A checkpoint never waits out a rate limit, so a PR push never queues behind one. */
export const CHECKPOINT_RETRY: RetryPolicy = { ...RATE_LIMIT_RETRY, attempts: 1 };

const TRAILERS = new RegExp(`\n\n${CHECKPOINT_TRAILER}: (\\S+)\n${DIGEST_TRAILER}: ([0-9a-f]{64})\n?$`);

const trailersOf = (message: string) => {
  const found = TRAILERS.exec(message);
  return found ? { jobKey: found[1], digest: found[2] } : null;
};

const checkpointMessage = (title: string, jobKey: string, digest: string) => `${title}\n\n${CHECKPOINT_TRAILER}: ${jobKey}\n${DIGEST_TRAILER}: ${digest}`;

const refPath = (branch: string) => `heads/${branch.split("/").map(encodeURIComponent).join("/")}`;

type Gate = Extract<CheckpointResult, { kind: "refused" }>;
const GATED = new Set<string>(["empty", "truncated", "secret_in_changes", "github_files"] satisfies CheckpointRefusal[]);

/** The PR push's gates, less conflict markers: a checkpoint saves work in progress, and a merge in progress is work. */
function gateOf(changes: ChangeSet, title: string, secrets: readonly Secret[]): Gate | null {
  const refused = refusalOf({ ...changes, markers: [] }, [title], secrets);
  if (!refused) return null;
  if (!GATED.has(refused.reason)) throw new Error(`a checkpoint has no refusal for ${refused.reason}`);
  return refused as Gate;
}

const alreadyGone = (error: unknown) => error instanceof GitHubError && (error.status === 404 || (error.status === 422 && /does not exist/i.test(error.githubMessage ?? "")));

export function checkpoints(app: GitHubApp, fetchFn: Fetch = fetch, options: CheckpointOptions = {}): Checkpoints {
  const retry = options.retry ?? CHECKPOINT_RETRY;
  const caller = async (repo: RepoFullName): Promise<GitCall> => {
    const { token } = await app.token(repo, "push");
    return (method, path, schema, body) => gitHubCall(fetchFn, { method, path: `${repoPath(repo)}/git${path}`, authorization: `token ${token}`, body }, schema, retry);
  };

  return {
    async push(input) {
      const branch = FactoryBranch.parse(input.branch);
      const changes = ChangeSet.parse(input.changes);
      if (changes.baseSha !== input.baseSha) throw new Error(`The change set is against ${changes.baseSha}, but the checkpoint's base is ${input.baseSha}`);
      const gate = gateOf(changes, input.title, options.secrets ?? []);
      if (gate) return gate;

      const call = await caller(input.repo);
      const ref = refPath(branch);
      const digest = changeSetDigest(changes);
      const current = await readRef(call, ref, branch);
      const head = current === null ? null : await call("GET", `/commits/${current}`, GitCommit);
      if (head) {
        const trailers = trailersOf(head.message);
        if (trailers?.jobKey !== input.jobKey || !madeByApp(head, await app.botLogin())) {
          return { kind: "refused", reason: "head_unknown", detail: `refs/heads/${branch} points at ${current}, which is no checkpoint this App made for ${input.jobKey}` };
        }
        const [parent, ...more] = head.parents.map((p) => p.sha);
        if (trailers.digest === digest && parent === input.baseSha && more.length === 0) {
          return { kind: "pushed", sha: head.sha, treeSha: head.tree.sha, files: changes.files.length, commit: "unchanged" };
        }
      }

      const base = await call("GET", `/commits/${input.baseSha}`, GitCommit);
      const tree = await buildTree(call, changes, base.tree.sha, head?.tree.sha ?? base.tree.sha, CHECKPOINT.maxBlobUploads);
      if (typeof tree !== "string") {
        return { kind: "refused", reason: "too_many_blobs", detail: `at least ${tree.newBlobs} new blobs need uploading, and one checkpoint uploads at most ${CHECKPOINT.maxBlobUploads}` };
      }
      const commit = await call("POST", "/commits", GitCreated, { message: checkpointMessage(input.title, input.jobKey, digest), tree, parents: [input.baseSha] });
      if (current) await call("PATCH", `/refs/${ref}`, GitRef, { sha: commit.sha, force: true });
      else await call("POST", "/refs", GitRef, { ref: `refs/heads/${branch}`, sha: commit.sha });
      return { kind: "pushed", sha: commit.sha, treeSha: tree, files: changes.files.length, commit: "created" };
    },

    async remove(repo, jobKey) {
      const prefix = FactoryBranch.parse(checkpointBranch(jobKey));
      const call = await caller(repo);
      const listed = await call("GET", `/matching-refs/${refPath(prefix)}`, z.array(GitRef));
      const branches = listed
        .filter((found) => found.object.type === "commit")
        .map((found) => ({ branch: found.ref.replace(/^refs\/heads\//, ""), sha: found.object.sha }))
        .filter(({ branch }) => branch === prefix || branch.startsWith(`${prefix}-`))
        .sort((a, b) => (a.branch < b.branch ? -1 : a.branch > b.branch ? 1 : 0));
      const botLogin = await app.botLogin();
      const deleted: string[] = [];
      const kept: { branch: string; reason: string }[] = [];
      for (const { branch, sha } of branches) {
        const head = await call("GET", `/commits/${sha}`, GitCommit);
        if (trailersOf(head.message)?.jobKey !== jobKey || !madeByApp(head, botLogin)) {
          kept.push({ branch, reason: `its head ${sha} is no checkpoint this App made for ${jobKey}` });
          continue;
        }
        try {
          await call("DELETE", `/refs/${refPath(branch)}`, z.undefined());
        } catch (error) {
          if (!alreadyGone(error)) throw error;
        }
        deleted.push(branch);
      }
      return { deleted, kept };
    },
  };
}
