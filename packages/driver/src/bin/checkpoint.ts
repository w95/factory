import { createHash } from "node:crypto";
import { existsSync, realpathSync } from "node:fs";
import { relative } from "node:path";
import { type ChangeLimits, ChangeSetRefused } from "../protocol";
import { type ChangeSet, collectWorkTree, gitAsAgent } from "./changes";
import type { AgentUser } from "./shell";

export interface CheckpointSet {
  main: ChangeSet;
  /** `branch` is the worktree's branch name as git has it, or `detached-<hash of its path>`; `path` is its directory as git lists it. */
  worktrees: { branch: string; path: string; set: ChangeSet }[];
  skipped: { branch: string; reason: string }[];
}

interface LinkedWorktree {
  path: string;
  branch: string;
  prunable: string | null;
}

const REASON_MAX = 500;

/** The main workspace, then every worktree linked to its repo in branch order, each against `baseSha` and all inside one budget. */
export function collectCheckpoint(workspace: string, user: AgentUser | null, baseSha: string, limits: ChangeLimits): CheckpointSet {
  const objects = `${workspace}/.git/objects`;
  const home = canonical(workspace);
  const linked = linkedWorktrees(workspace, user)
    .filter((worktree) => canonical(worktree.path) !== home)
    .sort((a, b) => (a.branch < b.branch ? -1 : a.branch > b.branch ? 1 : 0));
  const nested = linked.map((worktree) => relative(home, canonical(worktree.path))).filter((path) => path !== "" && !path.startsWith(".."));

  const main = collectWorkTree({ workTree: workspace, objects, user, baseSha, limits, excluded: nested });
  let left = remaining(limits, main);
  const worktrees: CheckpointSet["worktrees"] = [];
  const skipped: CheckpointSet["skipped"] = [];
  for (const worktree of linked) {
    const skip = (reason: string) => skipped.push({ branch: worktree.branch, reason: reason.slice(0, REASON_MAX) });
    if (worktree.prunable !== null) {
      skip(`prunable: ${worktree.prunable || "git would prune it"}`);
      continue;
    }
    if (!existsSync(worktree.path)) {
      skip("missing: its directory is gone");
      continue;
    }
    let set: ChangeSet;
    try {
      set = collectWorkTree({ workTree: worktree.path, objects, user, baseSha, limits: left, excluded: [] });
    } catch (error) {
      skip(error instanceof ChangeSetRefused ? `refused: ${error.message}` : `unreadable: ${error instanceof Error ? error.message : String(error)}`);
      continue;
    }
    if (set.truncated) {
      skip("over the budget: the change sets together pass the checkpoint's limits");
      continue;
    }
    worktrees.push({ branch: worktree.branch, path: worktree.path, set });
    left = remaining(left, set);
  }
  return { main, worktrees, skipped };
}

function remaining(limits: ChangeLimits, set: ChangeSet): ChangeLimits {
  const bytes = set.files.reduce((sum, file) => sum + ("deleted" in file ? 0 : Buffer.byteLength(file.contentBase64, "base64")), 0);
  return { maxFiles: limits.maxFiles - set.files.length, maxBytes: limits.maxBytes - bytes, maxFileBytes: limits.maxFileBytes };
}

function canonical(path: string): string {
  try {
    return realpathSync(path);
  } catch {
    return path;
  }
}

/** Every worktree `git worktree list` names but the first, which is the repo's main worktree. */
function linkedWorktrees(workspace: string, user: AgentUser | null): LinkedWorktree[] {
  const out = gitAsAgent(workspace, user)(["worktree", "list", "--porcelain", "-z"]).toString("utf8");
  const records: Map<string, string>[] = [];
  let record: Map<string, string> | null = null;
  for (const field of out.split("\0")) {
    if (field === "") {
      record = null;
      continue;
    }
    const space = field.indexOf(" ");
    const [key, value] = space === -1 ? [field, ""] : [field.slice(0, space), field.slice(space + 1)];
    if (key === "worktree" || record === null) records.push((record = new Map()));
    record.set(key, value);
  }
  return records
    .slice(1)
    .filter((entry) => entry.has("worktree") && !entry.has("bare"))
    .map((entry) => {
      const path = entry.get("worktree")!;
      const ref = entry.get("branch");
      return {
        path,
        branch: ref === undefined ? `detached-${createHash("sha256").update(path).digest("hex").slice(0, 12)}` : ref.replace(/^refs\/heads\//, ""),
        prunable: entry.has("prunable") ? (entry.get("prunable") ?? "") : null,
      };
    });
}
