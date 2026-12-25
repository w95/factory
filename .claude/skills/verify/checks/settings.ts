import { $ } from "bun";
import { realpathSync } from "node:fs";
import { join } from "node:path";
import { composerPreset, type Dashboard, openDashboard } from "../scripts/drive";
import { freshSeat, freshSettings } from "../scripts/fresh-state";

const REPO_ROOT = join(import.meta.dir, "../../../..");
const RUN_DIR = realpathSync(process.env.VERIFY_RUN_DIR ?? join(REPO_ROOT, ".verify/current"));
const db = join(import.meta.dir, "../scripts/db.sh");
const signInScript = join(import.meta.dir, "../scripts/sign-in.ts");
const HUBOT_STATE = join(RUN_DIR, "hubot.json");

const rows = async (query: string) => (await $`${db} rows ${query}`.text()).trim();
const settingsRow = () => rows("select default_harness || '|' || coalesce(default_model, '-') || '|' || max_running || '|' || compute_usd_per_hour from settings");
const settingsFacts = async () => Number(await rows("select count(*) from events where stream = 'settings:workspace'"));

async function signIn(who: string, out: string, invite: string): Promise<{ ok: boolean; output: string }> {
  const env = join(RUN_DIR, "env");
  const result = await $`env -i HOME=${process.env.HOME ?? ""} PATH=${process.env.PATH ?? ""} sh -c ${'set -a; . "$0"; set +a; exec bun --no-env-file "$@"'} ${env} ${signInScript} ${out} ${who} ${invite}`.nothrow().quiet();
  return { ok: result.exitCode === 0, output: `${result.stdout.toString()}${result.stderr.toString()}`.trim() };
}

/** Starts from a fresh /settings, so no earlier save's message is read as this one's. */
async function save(owner: Dashboard, values: { harness?: string; model?: string; maxRunning?: string; rate?: string; sandbox?: string; noBrowserLimits?: boolean }): Promise<string> {
  const { page } = owner;
  await page.goto("/settings");
  // The rate is a text field with no browser limit, so only the cap's needs lifting.
  if (values.noBrowserLimits) await page.getByRole("spinbutton", { name: "Max running jobs" }).evaluate((input) => input.removeAttribute("min"));
  const form = page.getByRole("form", { name: "Settings" });
  if (values.harness !== undefined) await form.getByRole("combobox", { name: "Default harness" }).selectOption(values.harness);
  if (values.model !== undefined) await form.getByRole("combobox", { name: "Default model" }).selectOption(values.model);
  if (values.maxRunning !== undefined) await form.getByRole("spinbutton", { name: "Max running jobs" }).fill(values.maxRunning);
  if (values.rate !== undefined) await form.getByRole("textbox", { name: "Compute rate (USD an hour)" }).fill(values.rate);
  if (values.sandbox !== undefined) await form.getByRole("combobox", { name: "Sandbox size" }).selectOption(values.sandbox);
  await form.getByRole("button", { name: "Save" }).click();
  const outcome = form.locator("[data-save-bar] [role=status]:not(svg)").filter({ hasNotText: /unsaved changes|^Saving/i });
  await outcome.waitFor();
  return outcome.innerText();
}

await Promise.all([freshSeat("hubot"), freshSettings()]);
const owner = await openDashboard("settings");
const failures: string[] = [];
const expect = (ok: boolean, what: string, fact: Record<string, unknown> = {}) => {
  owner.note({ check: what, ok, ...fact });
  if (!ok) failures.push(what);
};
let member: Dashboard | undefined;
try {
  const { page } = owner;
  const before = await settingsRow();
  expect(before === "claude|-|3|0.158", "the check starts from the row up.sh's db:migrate seeds: 3 running jobs and the default rate", { before });
  const factsBefore = await settingsFacts();

  await page.goto("/");
  expect((await page.getByRole("complementary", { name: "Sidebar" }).getByRole("link", { name: "Settings" }).count()) === 1, "the owner's header links to Settings");
  await page.getByRole("complementary", { name: "Sidebar" }).getByRole("link", { name: "Settings" }).click();
  await page.waitForURL(/\/settings$/);
  await owner.capture("01-settings-defaults", "main");

  const saved = await save(owner, { model: "claude-sonnet-5-5", maxRunning: "2" });
  expect(saved === "Saved.", "saving a new model and cap says Saved.", { saved });
  const shown = await page.getByRole("combobox", { name: "Default model" }).inputValue();
  expect(shown === "claude-sonnet-5-5", "after the save the form still shows the saved model", { shown });
  const cap = await page.getByRole("spinbutton", { name: "Max running jobs" }).inputValue();
  expect(cap === "2", "after the save the form still shows the saved cap", { cap });
  await owner.capture("02-settings-saved", "main");
  expect((await settingsRow()) === "claude|claude-sonnet-5-5|2|0.158", "the row holds the new model and cap", { row: await settingsRow() });
  const fact = await rows("select payload->'changes' from events where stream = 'settings:workspace' order by seq desc limit 1");
  expect((await settingsFacts()) === factsBefore + 1, "the save appended one settings.changed");
  expect(
    Bun.deepEquals(JSON.parse(fact), { default_model: { from: null, to: "claude-sonnet-5-5" }, max_running: { from: 3, to: 2 } }),
    "settings.changed names only the changed settings, as from and to",
    { fact },
  );

  const unchanged = await save(owner, {});
  expect(unchanged === "Nothing changed.", "a save with nothing changed says so", { unchanged });
  expect((await settingsFacts()) === factsBefore + 1, "a save with nothing changed appends nothing");

  const refused = await save(owner, { maxRunning: "0", noBrowserLimits: true });
  expect(refused === "At least one job must be able to run.", "a cap of 0 is refused by the server with a reason", { refused });
  await owner.capture("03-settings-refused", "main");
  expect((await settingsRow()) === "claude|claude-sonnet-5-5|2|0.158", "the refused save left the row as it was");

  const rated = await save(owner, { rate: "0.316" });
  expect(rated === "Saved.", "saving a new compute rate says Saved.", { rated });
  await owner.capture("03b-settings-rate-saved", "main");
  expect((await settingsRow()) === "claude|claude-sonnet-5-5|2|0.316", "the row holds the new rate", { row: await settingsRow() });
  const rateFact = await rows("select payload->'changes' from events where stream = 'settings:workspace' order by seq desc limit 1");
  expect(Bun.deepEquals(JSON.parse(rateFact), { compute_usd_per_hour: { from: 0.158, to: 0.316 } }), "settings.changed names only the rate", { rateFact });
  await page.goto("/spend");
  const estimate = await page.locator('[title*="sandbox is awake, the compute rate on the Settings page"]').first().getAttribute("title");
  expect(estimate?.includes("$0.316/h") === true, "/spend prices compute at the saved rate", { estimate });
  await owner.capture("03c-spend-at-new-rate", "main");
  const negative = await save(owner, { rate: "-1", noBrowserLimits: true });
  expect(negative === "The compute rate cannot be negative.", "a negative rate is refused by the server with a reason", { negative });

  await page.goto("/");
  const [harness, model] = await composerPreset(page);
  expect(harness === "claude" && model === "claude-sonnet-5-5", "the New job form starts on the workspace default", { harness, model });
  await owner.capture("04-new-job-preset", "main");

  await page.goto("/activity");
  const activity = page.getByRole("list", { name: "Activity" });
  const line = (await activity.innerText()).split("\n");
  expect(line.some((row) => row.startsWith("octocat changed the settings")), "activity shows octocat changed the settings");
  expect(line.some((row) => row.includes("Default model: Harness default → Sonnet 5.5; Max running jobs: 3 → 2")), "the activity row says what changed");
  expect(line.some((row) => row.includes("Compute rate: $0.158/h → $0.316/h")), "the rate change has its own activity row");
  await owner.capture("05-activity", "main");

  await page.goto("/settings/members");
  await page.getByRole("textbox", { name: "GitHub login" }).fill("hubot");
  await page.getByRole("button", { name: "Invite", exact: true }).click();
  const link = await page.getByTestId("invite-link").inputValue();
  const joined = await signIn("hubot", HUBOT_STATE, new URL(link).pathname.split("/").at(-1) ?? "");
  expect(joined.ok, "hubot joins as a member through an invite", { output: joined.output });

  member = await openDashboard("settings-hubot", { as: "hubot" });
  await member.page.goto("/");
  expect((await member.page.getByRole("complementary", { name: "Sidebar" }).getByRole("link", { name: "Settings" }).count()) === 0, "a member's header has no Settings link");
  const response = await member.page.goto("/settings");
  expect(response?.status() === 404, "/settings answers 404 to a member", { status: response?.status() });
  await member.capture("06-member-settings-404");

  await page.goto("/settings");
  const shownRate = await page.getByRole("textbox", { name: "Compute rate (USD an hour)" }).inputValue();
  expect(shownRate === "0.316", "the rate reads with a decimal point whatever the browser's locale", { shownRate });
  const saveButton = page.getByRole("form", { name: "Settings" }).getByRole("button", { name: "Save" });
  const background = String(await saveButton.evaluate("(button) => getComputedStyle(button).backgroundColor"));
  expect(background !== "rgb(0, 87, 255)", "with nothing changed, Save is not the solid blue primary", { background });
  const sized = await save(owner, { sandbox: "4c-8g" });
  expect(sized === "Saved.", "saving a larger sandbox size says Saved.", { sized });
  const plans = () => rows("select sandbox_plan from settings");
  expect((await plans()) === "4c-8g", "the row holds the new sandbox size", { row: await plans() });
  const sizeFact = await rows("select payload->'changes' from events where stream = 'settings:workspace' order by seq desc limit 1");
  expect(Bun.deepEquals(JSON.parse(sizeFact), { sandbox_plan: { from: "2c-4g", to: "4c-8g" } }), "settings.changed names only sandbox_plan", { fact: sizeFact });
  const shownSize = await page.getByRole("combobox", { name: "Sandbox size" }).inputValue();
  expect(shownSize === "4c-8g", "after the save the form still shows the saved size", { shownSize });
  await owner.capture("05-sandbox-size-saved", "main");
  await save(owner, { model: "", maxRunning: "3", rate: "0,158", sandbox: "2c-4g" });
  expect((await plans()) === "2c-4g", "the check puts the default sandbox size back", { row: await plans() });
  expect((await settingsRow()) === "claude|-|3|0.158", "a rate typed with a decimal comma saves as the same price, and the check puts the defaults back", { row: await settingsRow() });

  await page.goto("/settings/members");
  const seat = page.getByRole("region", { name: "People with access" }).locator('li[data-login="hubot"]');
  await seat.getByRole("button", { name: "Actions for hubot" }).click();
  await page.getByRole("menuitem", { name: "Remove" }).click();
  await page.getByRole("alertdialog").getByRole("button", { name: "Remove" }).click();
  await page.getByRole("region", { name: "People with access" }).locator('li[data-login="hubot"][data-state="removed"]').waitFor();

  const rebuild = await $`${db} rebuild-check`.nothrow().quiet();
  await Bun.write(join(owner.evidence, "rebuild-check.txt"), `${rebuild.stdout}${rebuild.stderr}`);
  expect(rebuild.exitCode === 0, "db.sh rebuild-check is clean");
  await Bun.write(join(owner.evidence, "db-settings.txt"), await $`${db} sql ${"select * from settings"}`.text());
  await Bun.write(join(owner.evidence, "db-settings-events.txt"), await $`${db} sql ${"select seq, stream, stream_version, type, idempotency_key, payload from events where stream = 'settings:workspace' order by seq"}`.text());

  if (failures.length) throw new Error(`failed:\n${failures.join("\n")}`);
  console.log(JSON.stringify({ ok: true, evidence: [owner.evidence, member.evidence] }));
} finally {
  await member?.close();
  await owner.close();
  await freshSeat("hubot");
  await freshSettings();
}
