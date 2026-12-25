import { CHECKPOINT, checkpointBranch, checkpointTitle, RepoFullName, worktreeCheckpointBranch } from "@factory/core";
import { FakeGitHub } from "@factory/testing";
import { beforeEach, describe, expect, test } from "bun:test";
import { gitHubApp } from "./app";
import { type ChangeSet, changeSetDigest } from "./changes";
import { type CheckpointPush, checkpoints } from "./checkpoint";
import { GitHubError } from "./http";

const repo = RepoFullName.parse("ski043/marshal-factory-demo");
const b64 = (text: string | Buffer) => Buffer.from(text).toString("base64");
const SECRET = "sk-model-token-0123456789";

let github: FakeGitHub;
let baseSha: string;
let saver: ReturnType<typeof checkpoints>;

beforeEach(() => {
  github = new FakeGitHub();
  baseSha = github.seedRepo(repo, { "README.md": "hello\n", "old.txt": "remove me\n" });
  saver = checkpoints(gitHubApp({ appId: github.appId, privateKey: github.privateKey }, { fetch: github.fetch }), github.fetch, { secrets: [{ name: "model token", value: SECRET }] });
});

const writesOf = () => github.writes().map((call) => `${call.method} ${call.path.replace(`/repos/${repo}`, "")}`);
const changes = (files: ChangeSet["files"], extra: Partial<ChangeSet> = {}): ChangeSet => ({ baseSha, files, truncated: false, markers: [], ...extra });
const work = () => changes([{ path: "README.md", mode: "100644", contentBase64: b64("HELLO\n") }, { path: "old.txt", deleted: true }]);
const input = (set: ChangeSet, over: Partial<CheckpointPush> = {}): CheckpointPush => ({ repo, jobKey: "FAC-5", baseSha, branch: checkpointBranch("FAC-5"), title: checkpointTitle("FAC-5"), changes: set, ...over });

describe("push", () => {
  test("a first checkpoint is one commit on the base alone, with the job and the set's digest in its trailers", async () => {
    const result = await saver.push(input(work()));

    if (result.kind !== "pushed") throw new Error(`expected a push, got ${JSON.stringify(result)}`);
    expect(result).toMatchObject({ commit: "created", files: 2 });
    expect(github.refs.get(`${repo}#factory/FAC-5-wip`)).toBe(result.sha);
    const commit = github.commits.get(result.sha);
    expect(commit?.parents).toEqual([baseSha]);
    expect(commit?.tree).toBe(result.treeSha);
    expect(commit?.message).toBe(`wip: checkpoint of FAC-5 [skip ci]\n\nFactory-Checkpoint: FAC-5\nFactory-Changes: ${changeSetDigest(work())}`);
    expect(github.filesAt(result.sha)).toEqual({ "README.md": { mode: "100644", content: "HELLO\n" } });
    expect(github.refs.get(`${repo}#main`), "main is never touched").toBe(baseSha);
    expect(writesOf()).toEqual(["POST /git/trees", "POST /git/commits", "POST /git/refs"]);
  });

  test("the same set again writes nothing; a new set replaces the head with another commit on the base, forcing the ref", async () => {
    const first = await saver.push(input(work()));
    const writes = writesOf().length;

    const again = await saver.push(input(changes([...work().files].reverse())));
    expect(again).toEqual({ ...first, commit: "unchanged" } as typeof again);
    expect(writesOf().length, "an unchanged checkpoint makes no write").toBe(writes);

    const more = changes([...work().files, { path: "notes.md", mode: "100644", contentBase64: b64("half done\n") }]);
    const next = await saver.push(input(more));
    if (next.kind !== "pushed" || first.kind !== "pushed") throw new Error("expected pushes");
    expect(next.commit).toBe("created");
    expect(github.commits.get(next.sha)?.parents, "a checkpoint never stacks on the last one").toEqual([baseSha]);
    expect(github.refs.get(`${repo}#factory/FAC-5-wip`)).toBe(next.sha);
    expect(writesOf().slice(writes)).toEqual(["POST /git/trees", "POST /git/commits", "PATCH /git/refs/heads/factory/FAC-5-wip"]);
  });

  test("a head on an older base is replaced by a commit on the new base", async () => {
    const first = await saver.push(input(work()));
    const newBase = github.pushAsHuman(repo, "main", { "CHANGELOG.md": "main moved\n" });
    const rebased = { ...work(), baseSha: newBase };

    const next = await saver.push(input(rebased, { baseSha: newBase }));

    if (next.kind !== "pushed" || first.kind !== "pushed") throw new Error("expected pushes");
    expect(next.commit).toBe("created");
    expect(github.commits.get(next.sha)?.parents).toEqual([newBase]);
  });

  test("conflict markers are saved: a merge in progress is work", async () => {
    const marked = changes([{ path: "app.ts", mode: "100644", contentBase64: b64("<<<<<<< HEAD\na\n=======\nb\n>>>>>>> main\n") }], { markers: ["app.ts"] });
    expect(await saver.push(input(marked))).toMatchObject({ kind: "pushed", commit: "created" });
  });

  test("a truncated, empty, secret-holding or .github set is refused before any GitHub call", async () => {
    const cases: [ChangeSet, string][] = [
      [changes([], { truncated: true }), "truncated"],
      [changes([]), "empty"],
      [changes([{ path: "config.env", mode: "100644", contentBase64: b64(`TOKEN=${SECRET}\n`) }]), "secret_in_changes"],
      [changes([{ path: ".github/workflows/ci.yml", mode: "100644", contentBase64: b64("on: push\n") }]), "github_files"],
    ];
    for (const [set, reason] of cases) expect(await saver.push(input(set))).toMatchObject({ kind: "refused", reason });
    expect(github.calls).toEqual([]);
  });

  test("a branch whose head is not this App's checkpoint for this job is left alone", async () => {
    github.pushAsHuman(repo, "factory/FAC-5-wip", { "mine.txt": "a person's work\n" }, { viaWebEditor: true });
    const human = github.refs.get(`${repo}#factory/FAC-5-wip`);
    expect(await saver.push(input(work()))).toMatchObject({ kind: "refused", reason: "head_unknown" });
    expect(github.refs.get(`${repo}#factory/FAC-5-wip`)).toBe(human);

    await saver.push(input(work(), { jobKey: "FAC-6", branch: checkpointBranch("FAC-6") }));
    github.refs.set(`${repo}#factory/FAC-5-wip`, github.refs.get(`${repo}#factory/FAC-6-wip`)!);
    expect(await saver.push(input(work())), "another job's checkpoint").toMatchObject({ kind: "refused", reason: "head_unknown" });

    github.pushAsHuman(repo, "factory/FAC-7-wip", {}, { message: `forged\n\nFactory-Checkpoint: FAC-7\nFactory-Changes: ${changeSetDigest(work())}` });
    expect(await saver.push(input(work(), { jobKey: "FAC-7", branch: checkpointBranch("FAC-7") })), "a trailer anyone can type").toMatchObject({ kind: "refused", reason: "head_unknown" });
    expect(writesOf().filter((call) => call.includes("FAC-5") || call.includes("FAC-7"))).toEqual([]);
  });

  test(`more than ${CHECKPOINT.maxBlobUploads} new blobs are refused before any upload`, async () => {
    const binaries = Array.from({ length: CHECKPOINT.maxBlobUploads + 1 }, (_, i) => ({ path: `bin/${i}.bin`, mode: "100644" as const, contentBase64: b64(Buffer.from([0, i, 1, 2])) }));
    expect(await saver.push(input(changes(binaries)))).toMatchObject({ kind: "refused", reason: "too_many_blobs" });
    expect(writesOf()).toEqual([]);
    expect(await saver.push(input(changes(binaries.slice(1))))).toMatchObject({ kind: "pushed" });
  });

  test("a rate limit fails the checkpoint at once instead of waiting it out", async () => {
    github.tokenThrottles.push({ status: 403, retryAfterSeconds: 60 });
    const started = Date.now();
    const failed = saver.push(input(work()));
    await expect(failed).rejects.toBeInstanceOf(GitHubError);
    expect(Date.now() - started).toBeLessThan(5_000);
  });
});

describe("remove", () => {
  test("deletes only this job's App-made checkpoint branches and keeps the rest", async () => {
    await saver.push(input(work()));
    await saver.push(input(work(), { branch: worktreeCheckpointBranch("FAC-5", "feature/login") }));
    await saver.push(input(work(), { jobKey: "FAC-5-wip-x", branch: checkpointBranch("FAC-5-wip-x") }));
    await saver.push(input(work(), { jobKey: "FAC-50", branch: checkpointBranch("FAC-50") }));
    github.pushAsHuman(repo, "factory/FAC-5-wip-notes", { "notes.md": "mine\n" }, { viaWebEditor: true });
    github.pushAsHuman(repo, "factory/FAC-5-wipe", { "x.md": "x\n" }, { viaWebEditor: true });

    const removed = await saver.remove(repo, "FAC-5");

    expect(removed.deleted).toEqual(["factory/FAC-5-wip", "factory/FAC-5-wip-feature-login"]);
    expect(removed.kept).toEqual([
      { branch: "factory/FAC-5-wip-notes", reason: expect.stringContaining("no checkpoint this App made for FAC-5") },
      { branch: "factory/FAC-5-wip-x-wip", reason: expect.stringContaining("no checkpoint this App made for FAC-5") },
    ]);
    for (const branch of ["factory/FAC-5-wip-notes", "factory/FAC-5-wip-x-wip", "factory/FAC-50-wip", "factory/FAC-5-wipe", "main"]) expect(github.refs.has(`${repo}#${branch}`), branch).toBe(true);
    expect(github.refs.has(`${repo}#factory/FAC-5-wip`)).toBe(false);

    const again = await saver.remove(repo, "FAC-5");
    expect(again).toEqual({ deleted: [], kept: removed.kept });
  });

  test("a branch deleted between the listing and the delete counts as deleted", async () => {
    await saver.push(input(work()));
    const racing = async (url: string, init: RequestInit) => {
      if (init.method === "DELETE") github.refs.delete(`${repo}#factory/FAC-5-wip`);
      return github.fetch(url, init);
    };
    const raced = checkpoints(gitHubApp({ appId: github.appId, privateKey: github.privateKey }, { fetch: github.fetch }), racing);
    expect(await raced.remove(repo, "FAC-5")).toEqual({ deleted: ["factory/FAC-5-wip"], kept: [] });
  });

  test("a job with no checkpoint branches deletes nothing", async () => {
    expect(await saver.remove(repo, "FAC-9")).toEqual({ deleted: [], kept: [] });
    expect(writesOf()).toEqual([]);
  });
});
