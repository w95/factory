import { actorOf, DEFAULT_SETTINGS, JobId, jobPath, MESSAGE_TEXT_MAX, principalOf, RepoFullName, type RunStatus, type TaskStarter } from "@factory/core";
import { changeSettings, claimJob, createDatabase, jobAttachment, readStream, type Database, saveConnection, schema, sealingKeysFrom, seedRepo } from "@factory/db";
import { migrate } from "@factory/db/migrate";
import { describeDb, freshDatabase, NO_LIMIT, started, type TestDatabase } from "@factory/testing";
import { afterAll, beforeAll, beforeEach, describe, expect, mock, test } from "bun:test";
import { eq } from "drizzle-orm";
import { randomBytes, randomUUID } from "node:crypto";
import { composeReview, type Draft } from "../components/job/review/message";
import * as services from "../services";

const keys = sealingKeysFrom({ FACTORY_ENCRYPTION_KEY: randomBytes(32).toString("base64") });
let database: Database | undefined;

const idle: TaskStarter = { start: async () => ({ runId: "trn-1" }), status: async (): Promise<RunStatus> => "running", cancel: async () => "canceled" as const };

mock.module("../principal", () => ({ requirePrincipal: async () => principalOf({ id: "owner1", githubLogin: "octocat" }, "owner") }));
mock.module("../services", () => ({
  ...services,
  db: () => {
    if (!database) throw new Error("the action reached the database");
    return database;
  },
  tasks: async () => idle,
}));

const demo = RepoFullName.parse("ski043/marshal-factory-demo");

const { answerQuestion, controlJob, createJob } = await import("./actions");

const jobForm = (harness: string, model = "", repo: string = demo) => {
  const form = new FormData();
  form.set("submissionId", randomUUID());
  form.set("repo", repo);
  form.set("task", "Create hello.txt");
  form.set("harness", harness);
  form.set("model", model);
  return form;
};

const outcomeOf = async (pending: Promise<unknown>) => {
  try {
    return { state: await pending };
  } catch (thrown) {
    const digest = (thrown as { digest?: string }).digest ?? "";
    if (!digest.startsWith("NEXT_REDIRECT")) throw thrown;
    return { redirect: digest.split(";")[2] };
  }
};

describeDb("the New job form's createJob action", () => {
  let pg: TestDatabase;

  beforeAll(async () => {
    pg = await freshDatabase({ setup: migrate });
    database = createDatabase(pg.url, 2);
    await seedRepo(database.db, demo);
  });
  beforeEach(async () => {
    await database!.db.delete(schema.connections);
    await database!.db.delete(schema.jobs);
  });
  afterAll(async () => {
    await database?.end();
    await pg?.drop();
  });

  const jobs = async () => database!.db.select({ harness: schema.jobs.harness, model: schema.jobs.model }).from(schema.jobs);

  test("createJob stores the MCP servers checked in the composer, none when all are unchecked, and no pick when the composer showed none", async () => {
    const picks = async (fill: (form: FormData) => void) => {
      await database!.db.delete(schema.jobs);
      const form = jobForm("codex");
      fill(form);
      const outcome = await outcomeOf(createJob({ error: null }, form));
      const [row] = await database!.db.select({ mcpServers: schema.jobs.mcpServers }).from(schema.jobs);
      return "state" in outcome ? outcome.state : row?.mcpServers;
    };
    await saveConnection(database!.db, keys, "codex", { method: "api_key", apiKey: "sk-test-mcp-pick-0000000000" }, actorOf("owner1"));
    expect(await picks(() => {})).toBeNull();
    expect(await picks((form) => (form.set("mcpPick", "1"), form.append("mcp", "linear"), form.append("mcp", "docs")))).toEqual(["docs", "linear"] as never);
    expect(await picks((form) => form.set("mcpPick", "1"))).toEqual([]);
    expect(await picks((form) => (form.set("mcpPick", "1"), form.append("mcp", "Not A Name")))).toMatchObject({ error: expect.any(String) });
  });

  test("createJob stores the attached files under names and types read from their bytes, and refuses a file no agent can read", async () => {
    const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2]);
    const form = jobForm("claude");
    form.append("attachments", new File([png], "Home page mock.jpeg", { type: "image/jpeg" }));
    form.append("attachments", new File(["# Spec\n"], "spec.md", { type: "text/markdown" }));
    form.append("attachments", new File([], ""));
    expect(await outcomeOf(createJob({ error: null }, form))).toMatchObject({ redirect: expect.stringMatching(/^\/jobs\//) });
    const [row] = await database!.db.select({ id: schema.jobs.id, attachments: schema.jobs.attachments }).from(schema.jobs);
    expect(row?.attachments.map((file) => [file.name, file.media_type, file.bytes])).toEqual([
      ["Home-page-mock.jpeg.png", "image/png", 10],
      ["spec.md", "text/plain", 7],
    ]);
    expect((await jobAttachment(database!.db, JobId.parse(row!.id), row!.attachments[0]!.sha256))?.data).toEqual(png);

    const refused = async (...files: File[]) => {
      const bad = jobForm("claude");
      for (const file of files) bad.append("attachments", file);
      return outcomeOf(createJob({ error: null }, bad));
    };
    expect(await refused(new File([new Uint8Array([0x50, 0x4b, 0x03, 0x04, 0])], "brief.docx"))).toEqual({ state: { error: "brief.docx is not a file an agent can read. Attach PNG, JPEG, GIF and WebP images, PDFs and plain text files." } });
    expect(await refused(new File([new Uint8Array(4 * 1024 * 1024 + 1)], "big.png"))).toEqual({ state: { error: "big.png is larger than 4.0 MB." } });
    expect(await refused(...Array.from({ length: 6 }, (_, i) => new File(["x"], `${i}.txt`)))).toEqual({ state: { error: "Attach 5 files or fewer." } });
    expect(await database!.db.select({ id: schema.jobs.id }).from(schema.jobs), "a refused form claims no job").toHaveLength(1);
  });

  test("createJob refuses a repository that is not registered, one that is disabled, and a form without one", async () => {
    const disabled = RepoFullName.parse("acme/archived");
    await database!.db.insert(schema.repos).values({ fullName: disabled, enabled: false });
    expect(await outcomeOf(createJob({ error: null }, jobForm("claude", "", "acme/unknown")))).toEqual({ state: { error: "acme/unknown is not a registered, enabled repository. Pick one from the list." } });
    expect(await outcomeOf(createJob({ error: null }, jobForm("claude", "", disabled)))).toEqual({ state: { error: "acme/archived is not a registered, enabled repository. Pick one from the list." } });
    const noRepo = jobForm("claude");
    noRepo.delete("repo");
    expect(await outcomeOf(createJob({ error: null }, noRepo))).toEqual({ state: { error: "Pick a repository." } });
    expect(await jobs(), "nothing was claimed").toEqual([]);

    expect(await outcomeOf(createJob({ error: null }, jobForm("claude")))).toMatchObject({ redirect: expect.stringMatching(/^\/jobs\//) });
    expect(await database!.db.select({ repo: schema.jobs.repo }).from(schema.jobs)).toEqual([{ repo: demo }]);
  });

  test("createJob says so when the form's job was pruned, instead of blaming the repository", async () => {
    const form = jobForm("claude");
    const first = await outcomeOf(createJob({ error: null }, form));
    const [row] = await database!.db.select().from(schema.jobs);
    expect(first.redirect).toBe(jobPath(row!.id));
    await database!.db.insert(schema.prunedJobs).values({ id: row!.id, source: row!.source, repo: demo, title: row!.title, harness: row!.harness, stage: "failed", attempts: 1, claimedAt: row!.claimedAt, finishedAt: new Date(), archivedAt: new Date(), awake: [] });
    await database!.db.delete(schema.jobs).where(eq(schema.jobs.id, row!.id));
    expect(await outcomeOf(createJob({ error: null }, form))).toEqual({ state: { error: "This form already started a job, and that job's history has since been deleted. Reload the page to file a new job." } });
  });

  test("createJob refuses a model the harness does not list, and a harness with no connection", async () => {
    await saveConnection(database!.db, keys, "codex", { method: "api_key", apiKey: "sk-test-p4-5-000000000000" }, actorOf("owner1"));
    expect(await outcomeOf(createJob({ error: null }, jobForm("codex", "grok-4.6")))).toEqual({ state: { error: "That harness does not offer this model. Pick one from the list." } });
    expect(await outcomeOf(createJob({ error: null }, jobForm("grok")))).toEqual({ state: { error: "Grok Build is not connected. Connect it on the Connect page first." } });
    expect(await outcomeOf(createJob({ error: null }, jobForm("gemini")))).toEqual({ state: { error: "Pick a harness." } });
    expect(await jobs(), "nothing was claimed").toEqual([]);

    expect(await outcomeOf(createJob({ error: null }, jobForm("codex", "gpt-6.2-sol")))).toMatchObject({ redirect: expect.stringMatching(/^\/jobs\//) });
    expect(await outcomeOf(createJob({ error: null }, jobForm("claude")))).toMatchObject({ redirect: expect.stringMatching(/^\/jobs\//) });
    expect((await jobs()).sort((a, b) => a.harness.localeCompare(b.harness))).toEqual([
      { harness: "claude", model: null },
      { harness: "codex", model: "gpt-6.2-sol" },
    ]);
  });

  test("a form that names no harness files the job on the workspace default harness and model", async () => {
    await changeSettings(database!.db, { next: { ...DEFAULT_SETTINGS, defaultHarness: "codex", defaultModel: "gpt-6.2-sol" }, by: actorOf("owner1"), requestId: randomUUID() });
    const form = jobForm("");
    form.delete("harness");
    expect(await outcomeOf(createJob({ error: null }, form))).toMatchObject({ redirect: expect.stringMatching(/^\/jobs\//) });
    expect(await jobs()).toEqual([{ harness: "codex", model: "gpt-6.2-sol" }]);
  });
});

describeDb("the job page's controlJob action", () => {
  let pg: TestDatabase;

  beforeAll(async () => {
    pg = await freshDatabase({ setup: migrate });
    database = createDatabase(pg.url, 2);
    await seedRepo(database.db, demo);
  });
  afterAll(async () => {
    await database?.end();
    await pg?.drop();
  });

  test("a review near the limit counted with LF is accepted when the form posts it with CRLF, and recorded with LF", async () => {
    const claimed = started(await claimJob(database!.db, { source: "dashboard", externalId: randomUUID(), task: "Create hello.txt", repo: demo, claimedBy: "owner" }, NO_LIMIT));
    const drafts: Draft[] = Array.from({ length: 100 }, (_, i) => ({ id: `d${i}`, anchor: { path: "src/app.ts", side: "new", line: i + 1 }, code: `line ${i + 1}`, body: "Rename this.\nThen test it." }));
    const { text, left } = composeReview("Tighten the retry.\nKeep the API.", drafts);
    expect(left, "the message is cut to fit, so it sits near the limit").toBeGreaterThan(0);
    const posted = text.replace(/\n/g, "\r\n");
    expect(posted.length, "CRLF alone would push it over").toBeGreaterThan(MESSAGE_TEXT_MAX);

    const form = new FormData();
    form.set("job", claimed.job);
    form.set("action", "message");
    form.set("requestId", randomUUID());
    form.set("text", posted);
    expect(await controlJob({ kind: "idle" }, form)).toMatchObject({ kind: "recorded" });

    const steers = (await readStream(database!.db, `job:${claimed.job}`)).filter((e) => e.type === "control.requested");
    expect(steers.map((e) => (e.payload as { text: string }).text)).toEqual([text]);
  });
});

describe("the answerQuestion action's sandbox size", () => {
  const SANDBOX_QUESTION = "q:turn_frozen:sandbox";
  const answerForm = (fields: Record<string, string>) => {
    const form = new FormData();
    form.set("job", "dashboard:00000000-0000-4000-8000-0000000000f1");
    form.set("requestId", randomUUID());
    for (const [name, value] of Object.entries(fields)) form.set(name, value);
    return form;
  };
  const refused = (fields: Record<string, string>) => answerQuestion({ kind: "idle" }, answerForm(fields));

  test("refuses a size that is not a plan name, before it reaches the database", async () => {
    expect(await refused({ question: SANDBOX_QUESTION, option: "0", sandboxPlan: "3c-6g" })).toEqual({ kind: "error", message: "Pick a sandbox size.", field: "sandboxPlan" });
  });

  test("refuses a size sent with an agent's question or with no option; recordAnswer refuses it with a choice that takes none", async () => {
    const message = "A sandbox size goes only with an upgrade.";
    expect(await refused({ question: "q:turn_frozen:3", option: "0", sandboxPlan: "4c-8g" })).toEqual({ kind: "error", message, field: "sandboxPlan" });
    expect(await refused({ question: SANDBOX_QUESTION, text: "hm", sandboxPlan: "4c-8g" })).toEqual({ kind: "error", message, field: "sandboxPlan" });
  });

  test("takes the fourth option an agent's request offers, and leaves which label an index means to recordAnswer", async () => {
    expect(await refused({ question: SANDBOX_QUESTION, option: "4" }), "no sandbox question lists five options").toMatchObject({ kind: "error" });
    const unreached = { kind: "error", message: "The answer could not reach the database. Try again in a minute." } as const;
    for (const option of ["1", "3"]) expect(await refused({ question: SANDBOX_QUESTION, option, sandboxPlan: "4c-8g" }), `option ${option} reaches recordAnswer`).toEqual(unreached);
  });
});
