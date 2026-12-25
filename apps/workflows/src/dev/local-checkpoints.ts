import { checkpointBranch } from "@factory/core";
import { ChangeSet, changeSetDigest, type Checkpoints } from "@factory/github";
import { createHash } from "node:crypto";
import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";

const shaOf = (kind: string, digest: string) => createHash("sha1").update(`${kind}:${digest}`).digest("hex");

/**
 * Stands in for GitHub on the local factory, whose workspace has no remote: each branch keeps the digest of the set it
 * was last given, in `file`, because every local task run is its own process. The shas are derived from that digest.
 * Nothing leaves the machine.
 */
export function localFileCheckpoints(file: string): Checkpoints {
  const read = () => new Map<string, string>(existsSync(file) ? (JSON.parse(readFileSync(file, "utf8")) as [string, string][]) : []);
  const write = (heads: ReadonlyMap<string, string>) => {
    const draft = `${file}.${process.pid}`;
    writeFileSync(draft, JSON.stringify([...heads]));
    renameSync(draft, file);
  };
  return {
    async push({ branch, changes }) {
      const set = ChangeSet.parse(changes);
      if (set.files.length === 0) return { kind: "refused", reason: "empty", detail: "the workspace equals its base" };
      if (set.truncated) return { kind: "refused", reason: "truncated", detail: "the change set passed its size limits" };
      const digest = changeSetDigest(set);
      const heads = read();
      const commit = heads.get(branch) === digest ? "unchanged" : "created";
      heads.set(branch, digest);
      write(heads);
      return { kind: "pushed", sha: shaOf("commit", digest), treeSha: shaOf("tree", digest), files: set.files.length, commit };
    },
    async remove(_repo, jobKey) {
      const main = checkpointBranch(jobKey);
      const heads = read();
      const deleted = [...heads.keys()].filter((branch) => branch === main || branch.startsWith(`${main}-`));
      for (const branch of deleted) heads.delete(branch);
      write(heads);
      return { deleted, kept: [] };
    },
  };
}
