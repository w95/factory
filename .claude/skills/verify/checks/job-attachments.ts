import { $ } from "bun";
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { openDashboard } from "../scripts/drive";

const task = `verify job-attachments ${new Date().toISOString()}`;
const db = join(import.meta.dir, "../scripts/db.sh");
const sandboxRoot = join(import.meta.dir, "../../../../.verify/current/sandbox");

const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==", "base64");
const spec = Buffer.from("# Spec\nThe header is blue.\n");
const sha256 = (bytes: Buffer) => createHash("sha256").update(bytes).digest("hex");

const dashboard = await openDashboard("job-attachments");
const { page, note, capture } = dashboard;
try {
  await page.goto("/");
  await page.getByRole("textbox", { name: "Task" }).fill(task);
  const picker = page.locator('input[type="file"]');
  await picker.setInputFiles([{ name: "big.pdf", mimeType: "application/pdf", buffer: Buffer.concat([Buffer.from("%PDF-1.7\n"), Buffer.alloc(4 * 1024 * 1024)]) }]);
  await page.getByText("big.pdf is larger than 4.0 MB.").waitFor();
  await capture("01-refused", "main");
  await picker.setInputFiles([
    { name: "Home mock.jpeg", mimeType: "image/jpeg", buffer: png },
    { name: "spec.md", mimeType: "text/markdown", buffer: spec },
    { name: "extra.txt", mimeType: "text/plain", buffer: Buffer.from("extra") },
  ]);
  const chips = page.getByRole("list", { name: "Attached files" }).getByRole("listitem");
  if ((await chips.count()) !== 3) throw new Error(`expected 3 chips, saw ${await chips.count()}`);
  await page.getByRole("button", { name: "Remove extra.txt" }).click();
  if ((await chips.count()) !== 2) throw new Error("the removed file is still listed");
  await capture("02-attached", "main");
  await page.getByRole("button", { name: "Start job" }).click();
  await page.waitForURL(/\/jobs\/[^/]+$/);
  const job = decodeURIComponent(new URL(page.url()).pathname.split("/").at(-1) ?? "");

  const claimed = JSON.parse((await $`${db} rows ${`select payload->'attachments' from events where job = '${job}' and type = 'job.claimed'`}`.text()).trim());
  const expected = [
    { name: "Home-mock.jpeg.png", media_type: "image/png", bytes: png.length, sha256: sha256(png) },
    { name: "spec.md", media_type: "text/plain", bytes: spec.length, sha256: sha256(spec) },
  ];
  const line = (file: (typeof expected)[number]) => `${file.name}|${file.media_type}|${file.bytes}|${file.sha256}`;
  if (JSON.stringify(claimed.map(line)) !== JSON.stringify(expected.map(line))) throw new Error(`job.claimed names ${JSON.stringify(claimed)}`);
  const stored = (await $`${db} rows ${`select sha256 || ':' || octet_length(data) from job_attachments where job = '${job}' order by 1`}`.text()).trim().split("\n").sort();
  const wanted = expected.map((file) => `${file.sha256}:${file.bytes}`).sort();
  if (JSON.stringify(stored) !== JSON.stringify(wanted)) throw new Error(`job_attachments holds ${JSON.stringify(stored)}`);
  note({ step: "claimed", job, claimed, stored });

  await page.getByRole("button", { name: /Attachments/ }).click();
  const row = page.getByRole("region", { name: "Attachments" });
  await row.getByRole("link", { name: /Home-mock\.jpeg\.png/ }).waitFor();
  await capture("03-job-page", "main");
  for (const file of expected) {
    const href = await row.getByRole("link", { name: new RegExp(file.name.replaceAll(".", "\\.")) }).getAttribute("href");
    const response = await page.request.get(href!);
    const body = await response.body();
    const headers = response.headers();
    if (response.status() !== 200 || sha256(body) !== file.sha256) throw new Error(`${href} answered ${response.status()} with other bytes`);
    const disposition = file.media_type === "image/png" ? "inline" : "attachment";
    if (!headers["content-disposition"]?.startsWith(disposition) || headers["content-security-policy"] !== "default-src 'none'; sandbox" || headers["x-content-type-options"] !== "nosniff") throw new Error(`${href} headers: ${JSON.stringify(headers)}`);
    note({ step: "served", href, type: headers["content-type"], disposition: headers["content-disposition"] });
  }
  const missing = await page.request.get(`/api/jobs/${encodeURIComponent(job)}/attachments/${"f".repeat(64)}`);
  if (missing.status() !== 404) throw new Error(`an unknown hash answered ${missing.status()}`);

  await page.getByRole("list", { name: "Activity log" }).getByText("Turn 1 started").waitFor({ timeout: 60_000 });
  const dir = join(sandboxRoot, "factory/attachments");
  for (const file of expected) {
    const path = join(dir, file.name);
    if (!existsSync(path) || sha256(readFileSync(path)) !== file.sha256) throw new Error(`${path} is missing or differs`);
  }
  const turn = (await $`${db} rows ${`select id from turns where job = '${job}'`}`.text()).trim();
  const input = JSON.parse(readFileSync(join(sandboxRoot, "factory/turns", turn, "input.json"), "utf8")) as { prompt: string };
  for (const file of expected) if (!input.prompt.includes(`/sandbox/factory/attachments/${file.name} (${file.media_type}`)) throw new Error(`the prompt does not list ${file.name}`);
  note({ step: "sandbox", dir, promptTail: input.prompt.slice(input.prompt.indexOf("The person who filed")) });

  await page.getByRole("list", { name: "Activity log" }).getByText(/Turn 1 ended/).waitFor({ timeout: 600_000 });
  const repeats = (await $`${db} cursors ${job}`.text()).trim();
  if (repeats !== "") throw new Error(`stream versions repeat for ${job}:\n${repeats}`);
  const rebuild = await $`${db} rebuild-check`.nothrow().text();
  note({ step: "rebuild-check", rebuild: rebuild.trim().slice(0, 400) });
  console.log(JSON.stringify({ ok: true, job, evidence: dashboard.evidence }));
} finally {
  await dashboard.close();
}
