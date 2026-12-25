"use server";

import { WorkspaceSettings } from "@factory/core";
import { changeSettings, jobsWaitingForSlot, kickJobs, loadSettings } from "@factory/db";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { requireCan } from "../../../principal";
import { db, tasks } from "../../../services";
import { harnessConnected, unconnectedDefault } from "../../../jobs/start-job";

export type SettingsField = keyof WorkspaceSettings;
/** `stale`: another tab or person saved since this form loaded, so this save would undo theirs. `field` names the input a refusal is about. */
export type SettingsState = { kind: "idle" } | { kind: "saved" } | { kind: "unchanged" } | { kind: "stale" } | { kind: "error"; message: string; field?: SettingsField };

const RequestId = z.uuid();
const Revision = z.string().regex(/^\d+$/).transform(Number);

const numberOf = (value: FormDataEntryValue | null) => (typeof value === "string" && value.trim() !== "" ? Number(value) : Number.NaN);
/** A rate typed with a decimal comma, as a German keyboard does, reads as the same price. */
const priceOf = (value: FormDataEntryValue | null) => numberOf(typeof value === "string" && /^\s*\d*,\d*\s*$/.test(value) ? value.replace(",", ".") : value);

const settingsOf = (form: FormData) =>
  WorkspaceSettings.safeParse({ defaultHarness: form.get("defaultHarness"), defaultModel: form.get("defaultModel") || null, maxRunning: numberOf(form.get("maxRunning")), computeUsdPerHour: priceOf(form.get("computeUsdPerHour")), sandboxPlan: form.get("sandboxPlan") });

// The save already stands; a lost kick only leaves a waiting job for the reconcile cron.
async function kickWaiting(maxRunning: number, requestId: string): Promise<void> {
  try {
    await kickJobs(await tasks(), await jobsWaitingForSlot(db().db, maxRunning), { cause: "intent", id: requestId });
  } catch (error) {
    console.error(JSON.stringify({ level: "warn", component: "web", msg: "could not kick the jobs waiting for a slot", error: String(error) }));
  }
}

export async function saveSettings(_previous: SettingsState, form: FormData): Promise<SettingsState> {
  const owner = await requireCan("change_settings");
  const requestId = RequestId.safeParse(form.get("requestId"));
  const basedOn = Revision.safeParse(form.get("revision"));
  if (!requestId.success || !basedOn.success) return { kind: "error", message: "The settings form is incomplete. Reload the page." };
  const next = settingsOf(form);
  if (!next.success) {
    const issue = next.error.issues[0];
    return { kind: "error", message: issue?.message ?? "Those settings are not valid.", field: issue?.path[0] as SettingsField | undefined };
  }
  const { defaultHarness } = next.data;
  if (defaultHarness !== (await loadSettings(db().db)).defaultHarness && !(await harnessConnected(db().db, defaultHarness))) return { kind: "error", message: unconnectedDefault(defaultHarness), field: "defaultHarness" };
  const result = await changeSettings(db().db, { next: next.data, by: owner.actor, requestId: requestId.data, basedOn: basedOn.data });
  if (result === "stale") return { kind: "stale" };
  if (result === "unchanged") return { kind: "unchanged" };
  revalidatePath("/", "layout");
  await kickWaiting(next.data.maxRunning, requestId.data);
  return { kind: "saved" };
}
