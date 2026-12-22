import { McpServerName } from "@factory/core";
import { createDatabase, type Database, listMcpServers, schema, sealingKeysFrom } from "@factory/db";
import { migrate } from "@factory/db/migrate";
import { describeDb, freshDatabase, type TestDatabase } from "@factory/testing";
import { afterAll, beforeAll, beforeEach, expect, mock, test } from "bun:test";
import { randomBytes } from "node:crypto";
import { redirect } from "next/navigation";
import * as services from "../../../../services";

const keys = sealingKeysFrom({ FACTORY_ENCRYPTION_KEY: randomBytes(32).toString("base64") });
let signedIn: { id: string } | null = null;
let database: Database | undefined;

mock.module("../../../../principal", () => ({
  requireCan: async () => signedIn ?? redirect("/sign-in"),
}));
mock.module("../../../../services", () => ({
  ...services,
  db: () => {
    if (!database) throw new Error("the action reached the database");
    return database;
  },
  sealingKey: () => keys,
  loopbackMcpAllowed: () => false,
}));

const { removeServer, saveServer, setServerEnabled } = await import("./actions");

const serverForm = (over: Record<string, string> = {}) => {
  const form = new FormData();
  for (const [name, value] of Object.entries({ name: "linear", url: "https://mcp.linear.test/mcp", headerName: "Authorization", headerValue: "Bearer lin_api_3f9a1c77", tools: "search_issues", ...over })) form.set(name, value);
  return form;
};
const named = (server: string, enabled?: boolean) => {
  const form = new FormData();
  form.set("server", server);
  if (enabled !== undefined) form.set("enabled", String(enabled));
  return form;
};

const redirectOf = async (pending: Promise<unknown>): Promise<string> => {
  const error = (await pending.then(
    () => null,
    (thrown: unknown) => thrown,
  )) as { digest?: string } | null;
  expect(error?.digest).toStartWith("NEXT_REDIRECT");
  return error!.digest!.split(";")[2]!;
};

describeDb("the MCP servers page's actions", () => {
  let pg: TestDatabase;

  beforeAll(async () => {
    pg = await freshDatabase({ setup: migrate });
    database = createDatabase(pg.url, 1);
  });
  beforeEach(async () => {
    signedIn = { id: "owner1" };
    await database!.db.delete(schema.mcpServers);
  });
  afterAll(async () => {
    await database?.end();
    await pg?.drop();
  });

  test("nobody but a person who may change settings reaches the database", async () => {
    signedIn = null;
    expect(await redirectOf(saveServer({ error: null }, serverForm()))).toBe("/sign-in");
    expect(await redirectOf(setServerEnabled(named("linear", false)))).toBe("/sign-in");
    expect(await redirectOf(removeServer(named("linear")))).toBe("/sign-in");
    signedIn = { id: "owner1" };
    expect(await listMcpServers(database!.db)).toEqual([]);
  });

  test("a server is saved sealed, turned off and on, and removed", async () => {
    expect(await redirectOf(saveServer({ error: null }, serverForm()))).toBe("/settings/mcp?result=saved&server=linear");
    expect(await listMcpServers(database!.db)).toEqual([
      { name: McpServerName.parse("linear"), url: "https://mcp.linear.test/mcp", headerName: "Authorization", allowedTools: ["search_issues"], enabled: true, updatedAt: expect.any(Date) },
    ]);
    const [row] = await database!.db.select().from(schema.mcpServers);
    expect(JSON.stringify(row)).not.toContain("lin_api_3f9a1c77");
    expect(row?.updatedBy).toBe("user:owner1" as never);
    expect(await redirectOf(setServerEnabled(named("linear", false)))).toBe("/settings/mcp?result=turned_off&server=linear");
    expect((await listMcpServers(database!.db))[0]?.enabled).toBe(false);
    expect(await redirectOf(setServerEnabled(named("linear", true)))).toBe("/settings/mcp?result=turned_on&server=linear");
    expect(await redirectOf(removeServer(named("linear")))).toBe("/settings/mcp?result=removed&server=linear");
    expect(await redirectOf(removeServer(named("linear")))).toBe("/settings/mcp?result=not_found&server=linear");
    expect(await listMcpServers(database!.db)).toEqual([]);
  });

  test("what the gateway would not forward to is refused with the reason, and nothing is written", async () => {
    expect(await saveServer({ error: null }, serverForm({ url: "http://mcp.linear.test/mcp" }))).toEqual({ error: "URL: expected an https URL." });
    expect(await saveServer({ error: null }, serverForm({ url: "http://127.0.0.1:9000/mcp" }))).toEqual({ error: "URL: expected an https URL." });
    expect(await saveServer({ error: null }, serverForm({ name: "factory" }))).toEqual({ error: "Name: this name is taken by the factory's own server." });
    expect((await saveServer({ error: null }, serverForm({ headerValue: "" }))).error).toStartWith("A credential needs both");
    expect((await saveServer({ error: null }, serverForm({ headerName: "Host" }))).error).toStartWith("Credential header:");
    expect(await redirectOf(setServerEnabled(named("Not A Name", true)))).toBe("/settings/mcp");
    expect(await listMcpServers(database!.db)).toEqual([]);
  });
});
