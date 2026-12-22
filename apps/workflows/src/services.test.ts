import { TurnId } from "@factory/core";
import { createDatabase, sealingKeysFrom, storedGitHubApp } from "@factory/db";
import { migrate } from "@factory/db/migrate";
import { describeDb, freshDatabase, type TestDatabase } from "@factory/testing";
import { afterEach, beforeEach, expect, test } from "bun:test";
import { noCrash } from "./turn/crash";
import { jobEgress, llmBaseUrl, prSecrets, withPrDeps, withTurnDeps } from "./services";

describeDb("a task on a database its code has not migrated yet", () => {
  let database: TestDatabase;
  let env: Record<string, string>;

  beforeEach(async () => {
    database = await freshDatabase({});
    env = {
      DATABASE_URL: database.url,
      RENDER_API_KEY: "rnd_test",
      RENDER_WORKSPACE_ID: "tea-test",
      RENDER_SANDBOX_GROUP_ID: "sbg-test",
      FACTORY_WORKFLOW_SLUG: "factory-workflows-test",
      FACTORY_PUBLIC_URL: "https://factory.test",
      FACTORY_ENCRYPTION_KEY: "k".repeat(32),
    };
  });
  afterEach(async () => {
    await database?.drop();
  });

  const migrationsTable = async () => {
    const probe = createDatabase(database.url, 1);
    try {
      return (await probe.pool.query<{ table: string | null }>("select to_regclass('drizzle.__drizzle_migrations')::text as table")).rows[0]?.table ?? null;
    } finally {
      await probe.end();
    }
  };

  test("runTurn waits for web's pre-deploy migration instead of migrating itself", async () => {
    const task = withTurnDeps({ crash: noCrash }, (deps) => storedGitHubApp(deps.db), env);
    await Bun.sleep(2_500);
    expect(await migrationsTable(), "the task has not migrated").toBeNull();
    await migrate(database.url);
    expect(await task).toBeNull();
  }, 30_000);

  test("openPr runs at once on a database that is already migrated", async () => {
    await migrate(database.url);
    const started = performance.now();
    expect(await withPrDeps((deps) => storedGitHubApp(deps.db), env)).toBeNull();
    expect(performance.now() - started).toBeLessThan(2_000);
  });
});

test("job sandboxes reach the model through the factory's proxy, not api.anthropic.com", () => {
  const base = llmBaseUrl("https://factory-web.onrender.com");
  expect(base).toBe("https://factory-web.onrender.com/api/llm");
  expect(jobEgress(base)).toEqual({ type: "allow-list", hosts: ["factory-web.onrender.com", "registry.npmjs.org", "github.com", "codeload.github.com"] });
});

test("prSecrets names each value of the job's provider credential once", () => {
  const keys = sealingKeysFrom({ FACTORY_ENCRYPTION_KEY: "k".repeat(32) });
  const turn = TurnId.parse("turn_aaaaaaaaaaaaaaaaaaaaaaaa");
  const named = (secrets: ReturnType<typeof prSecrets>) => secrets.flatMap((secret) => ("value" in secret ? [[secret.name, secret.value]] : []));
  const values = ["at-0000000000000000000000", "rt-0000000000000000000000", "at-0000000000000000000000"];
  const fromLogin = named(prSecrets(keys, turn, { provider: "grok", values })).filter(([name]) => name === "the Grok Build credential");
  expect(fromLogin.map(([, value]) => value)).toEqual(["at-0000000000000000000000", "rt-0000000000000000000000"]);
  expect(named(prSecrets(keys, turn)).map(([name]) => name), "a Claude job adds nothing").toEqual(["ANTHROPIC_AUTH_TOKEN", "FACTORY_MCP_TOKEN"]);
});
