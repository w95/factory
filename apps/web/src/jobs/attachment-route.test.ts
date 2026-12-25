import { type JobId, principalOf, RepoFullName } from "@factory/core";
import { claimJob, createDatabase, type Database, jobAttachment, jobAttachmentList, seedRepo } from "@factory/db";
import { migrate } from "@factory/db/migrate";
import { describeDb, freshDatabase, NO_LIMIT, type TestDatabase } from "@factory/testing";
import { afterAll, beforeAll, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { attachmentPath } from "./attachment-form";
import { attachmentResponse, type AttachmentRouteDeps } from "./attachment-route";

const repo = RepoFullName.parse("acme/web");
const OWNER = principalOf({ id: "owner1", githubLogin: "octocat" }, "owner");

describeDb("the attachment route", () => {
  let database: TestDatabase;
  let pg: Database;
  let job: JobId;
  let shas: Record<string, string>;

  const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 4, 2]);
  const markup = new TextEncoder().encode("<script>alert(1)</script>");

  beforeAll(async () => {
    database = await freshDatabase({ setup: migrate });
    pg = createDatabase(database.url, 2);
    await seedRepo(pg.db, repo);
    const attachments = [
      { name: "mock.png", mediaType: "image/png", data: png },
      { name: "page.html", mediaType: "text/plain", data: markup },
    ] as const;
    job = (await claimJob(pg.db, { source: "dashboard", externalId: randomUUID(), task: "Match the mock", repo, claimedBy: "owner", attachments: [...attachments] }, NO_LIMIT)).job;
    shas = Object.fromEntries((await jobAttachmentList(pg.db, job)).map((file) => [file.name, file.sha256]));
  });
  afterAll(async () => {
    await pg?.end();
    await database?.drop();
  });

  const deps = (signedIn = true): AttachmentRouteDeps => ({ principal: async () => (signedIn ? OWNER : null), stored: (id, sha256) => jobAttachment(pg.db, id, sha256) });
  const get = (id: string, sha: string, headers: Record<string, string> = {}, signedIn = true) => attachmentResponse(new Request(`https://factory.test${attachmentPath(id, sha)}`, { headers }), { id: encodeURIComponent(id), sha }, deps(signedIn));

  test("an image is served inline with its own type, and the response can load or run nothing", async () => {
    const response = await get(job, shas["mock.png"]!);
    expect(response.status).toBe(200);
    expect(new Uint8Array(await response.arrayBuffer())).toEqual(png);
    expect(Object.fromEntries(response.headers)).toMatchObject({
      "content-type": "image/png",
      "content-length": "10",
      "content-disposition": 'inline; filename="mock.png"',
      "content-security-policy": "default-src 'none'; sandbox",
      "x-content-type-options": "nosniff",
      "cache-control": "private, max-age=31536000, immutable",
    });
    const again = await get(job, shas["mock.png"]!, { "if-none-match": response.headers.get("etag")! });
    expect(again.status).toBe(304);
  });

  test("a text file is a download of plain text, so markup a person attached never renders on the dashboard's origin", async () => {
    const response = await get(job, shas["page.html"]!);
    expect(response.headers.get("content-type")).toBe("text/plain; charset=utf-8");
    expect(response.headers.get("content-disposition")).toBe('attachment; filename="page.html"');
    expect(await response.text()).toBe("<script>alert(1)</script>");
  });

  test("the route refuses a visitor who is not signed in, a malformed address, and a file the job does not name", async () => {
    expect((await get(job, shas["mock.png"]!, {}, false)).status).toBe(401);
    expect((await get(job, "not-a-sha")).status).toBe(400);
    expect((await get("not a job", shas["mock.png"]!)).status).toBe(400);
    expect((await get(job, "f".repeat(64))).status).toBe(404);
    const other = (await claimJob(pg.db, { source: "dashboard", externalId: randomUUID(), task: "Another job", repo, claimedBy: "owner" }, NO_LIMIT)).job;
    expect((await get(other, shas["mock.png"]!)).status, "another job's file").toBe(404);
  });
});
