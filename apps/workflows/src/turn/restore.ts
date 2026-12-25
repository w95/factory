import type { MigratedWorktree, SandboxMigrate, WorkspaceRestore } from "@factory/core";
import { posix } from "node:path";

export type WorktreePlace = "inside" | "outside_workspace" | "failed";

const CONTROL = /[\u0000-\u001f\u007f]/;

/**
 * Where a saved worktree would be recreated. The record's name and path come from the old sandbox, which the agent
 * controlled: a path is kept only when, normalised, it lies under the workspace root and outside the checkout's own
 * directory and git dir. Neither value reaches the shell when it is refused here.
 */
export function worktreePlace(root: string, key: string, w: Pick<MigratedWorktree, "name" | "path">): WorktreePlace {
  if (CONTROL.test(w.name) || CONTROL.test(w.path) || w.name.startsWith("-")) return "failed";
  if (!w.path.startsWith("/")) return "outside_workspace";
  const home = posix.normalize(root).replace(/\/+$/, "");
  const path = posix.normalize(w.path).replace(/\/+$/, "");
  if (!path.startsWith(`${home}/`)) return "outside_workspace";
  const checkout = `${home}/${key}`;
  if (path === checkout || path === `${checkout}/.git` || path.startsWith(`${checkout}/.git/`) || path === `${home}/.${key}.clone`) return "failed";
  return "inside";
}

export interface RestorePlan {
  migrate: SandboxMigrate;
  /** By index in `migrate.worktrees`. */
  places: WorktreePlace[];
}

export const restorePlanOf = (root: string, key: string, migrate: SandboxMigrate): RestorePlan => ({ migrate, places: migrate.worktrees.map((w) => worktreePlace(root, key, w)) });

/** Every commit the restore needs in the checkout: the base, the main checkpoint, and each worktree's that will be tried. */
export const neededShas = ({ migrate, places }: RestorePlan): string[] => [
  ...new Set([migrate.base_sha, ...(migrate.main ? [migrate.main.sha] : []), ...migrate.worktrees.filter((_, i) => places[i] === "inside").map((w) => w.sha)]),
];

/** Reads the shell's `main <outcome>` and `wt <index> <outcome>` lines into the fact; a worktree with no line was not restored. */
export function restoreOf({ migrate, places }: RestorePlan, lines: readonly string[]): WorkspaceRestore {
  const said = new Map<string, string>();
  for (const line of lines) {
    const [kind, a, b] = line.trim().split(" ");
    if (kind === "main" && a) said.set("main", a);
    if (kind === "wt" && a && b) said.set(`wt ${a}`, b);
  }
  const main = said.get("main");
  return {
    main: main === "restored" || main === "nothing_saved" ? main : "failed",
    worktrees: migrate.worktrees.map(({ name, path }, i) => {
      const place = places[i];
      if (place === "outside_workspace") return { name, path, restored: false, why: "outside_workspace" };
      if (place === "inside" && said.get(`wt ${i}`) === "restored") return { name, path, restored: true };
      return { name, path, restored: false, why: "failed" };
    }),
  };
}

/** A restore with nothing to restore from: a scratch workspace has no origin to fetch the checkpoint from. */
export const unrestorable = (plan: RestorePlan): WorkspaceRestore => restoreOf(plan, []);
