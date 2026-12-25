import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { DEFAULT_REPO_POLICY, type RepoPolicy } from "@factory/core";
import { afterAll, afterEach, beforeEach, expect, mock, test } from "bun:test";
import * as navigation from "next/navigation";
import type { SecretState } from "../../app/(dashboard)/repos/actions";
import type { RepoPolicyState } from "../../app/(dashboard)/repos/policy-action";

GlobalRegistrator.register();
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
// happy-dom's requestSubmit throws on a form whose submit button React rendered, so dispatch what a browser would.
HTMLFormElement.prototype.requestSubmit = function (this: HTMLFormElement, submitter?: HTMLElement | null) {
  this.dispatchEvent(new SubmitEvent("submit", { bubbles: true, cancelable: true, submitter: submitter ?? null }));
};

let policySent: FormData[] = [];
let secretSent: FormData[] = [];
let heldSecret: { release: (state: SecretState) => void } | null = null;
let heldPolicy: { release: () => void } | null = null;
// The fake router answers only while this file's tests run; other test files keep the real one.
let faking = false;
let holdPolicy = false;
/** The next policy save's fate: its answer lost after it committed, or refused as stale. */
let nextPolicy: "lost" | "stale" | null = null;

mock.module("next/navigation", () => ({ ...navigation, useRouter: () => (faking ? { refresh: () => {} } : navigation.useRouter()) }));
/** Saves as the server does: the cap as a number, whatever its spelling, at the next revision. */
const savePolicy = async (_previous: RepoPolicyState, form: FormData): Promise<RepoPolicyState> => {
  policySent.push(form);
  if (holdPolicy) {
    const { promise, resolve } = Promise.withResolvers<void>();
    heldPolicy = { release: resolve };
    await promise;
  }
  const fate = nextPolicy;
  nextPolicy = null;
  if (fate === "lost") throw new TypeError("Failed to fetch");
  if (fate === "stale") return { kind: "stale" };
  const cap = String(form.get("maxRunning") ?? "").trim();
  const policy: RepoPolicy = { ...DEFAULT_REPO_POLICY, autonomy: form.get("autonomy") as RepoPolicy["autonomy"], maxRunning: cap === "" ? null : Number(cap) };
  return { kind: "saved", policy, revision: Number(form.get("revision")) + 1 };
};
const saveSecret = (_previous: SecretState, form: FormData): Promise<SecretState> => {
  secretSent.push(form);
  const { promise, resolve } = Promise.withResolvers<SecretState>();
  heldSecret = { release: resolve };
  return promise;
};

const { act, cleanup, fireEvent, render } = await import("@testing-library/react");
const { RepoPolicyForm } = await import("./repo-policy-form");
const { SecretForm } = await import("./secret-form");

beforeEach(() => {
  faking = true;
  policySent = [];
  secretSent = [];
  heldSecret = null;
  heldPolicy = null;
  holdPolicy = false;
  nextPolicy = null;
});
afterEach(async () => {
  await act(async () => heldSecret?.release({ kind: "idle" }));
  await act(async () => heldPolicy?.release());
  cleanup();
  faking = false;
});
afterAll(() => GlobalRegistrator.unregister());

const REPO = "acme/web";
const policyForm = (policy: RepoPolicy, revision: number) => <RepoPolicyForm repo={REPO} policy={policy} revision={revision} connected={["claude"]} save={savePolicy} />;
const maxRunning = () => document.querySelector<HTMLInputElement>('input[name="maxRunning"]')!;
const submitPolicy = () => act(async () => fireEvent.submit(document.querySelector('form[aria-label="Policy of acme/web"]')!));

test("a refresh under unsaved policy edits keeps the revision the fields were loaded from, so the save can be refused as stale", async () => {
  const view = render(policyForm(DEFAULT_REPO_POLICY, 1));
  await act(async () => fireEvent.input(maxRunning(), { target: { value: "9" } }));
  // Another tab turned auto-merge off, and a secret save on this page re-read it.
  view.rerender(policyForm({ ...DEFAULT_REPO_POLICY, autonomy: "off" }, 2));
  expect(maxRunning().value, "the edit survives the refresh").toBe("9");
  await submitPolicy();
  expect(policySent.map((form) => [form.get("revision"), form.get("autonomy")])).toEqual([["1", "auto"]]);
});

test("a refresh while the policy form is clean fills it from the new policy and its revision", async () => {
  const view = render(policyForm(DEFAULT_REPO_POLICY, 1));
  view.rerender(policyForm({ ...DEFAULT_REPO_POLICY, autonomy: "off", maxRunning: 4 }, 2));
  expect(maxRunning().value).toBe("4");
  await submitPolicy();
  expect(policySent.map((form) => [form.get("revision"), form.get("autonomy")])).toEqual([["2", "off"]]);
});

test("after its own save the policy form adopts the revision and policy the save returned, so a cap typed as 03 saves twice without a stale refusal", async () => {
  render(policyForm(DEFAULT_REPO_POLICY, 1));
  await act(async () => fireEvent.input(maxRunning(), { target: { value: "03" } }));
  await submitPolicy();
  expect(maxRunning().value, "the field shows the saved cap").toBe("3");
  // No refresh needed: the save's own answer carries the revision it wrote.
  await act(async () => fireEvent.input(maxRunning(), { target: { value: "04" } }));
  await submitPolicy();
  expect(policySent.map((form) => [form.get("revision"), form.get("maxRunning")])).toEqual([
    ["1", "03"],
    ["2", "04"],
  ]);
});

test("the policy fields are read-only while a save runs, so the saved policy never wipes an edit made meanwhile", async () => {
  holdPolicy = true;
  render(policyForm(DEFAULT_REPO_POLICY, 1));
  await act(async () => fireEvent.input(maxRunning(), { target: { value: "5" } }));
  await submitPolicy();
  expect(maxRunning().readOnly, "the cap is read-only during the save").toBe(true);
  const autonomy = document.querySelector<HTMLSelectElement>('select[name="autonomy"]')!;
  expect(autonomy.closest("[inert]"), "the selects and the Bugbot toggle sit in inert fields").not.toBeNull();
  await act(async () => heldPolicy?.release());
  heldPolicy = null;
  expect(maxRunning().readOnly).toBe(false);
  expect(maxRunning().value).toBe("5");
});

test("a refresh whose policy the fields already show takes its revision even though the form had unsaved edits", async () => {
  const view = render(policyForm(DEFAULT_REPO_POLICY, 1));
  await act(async () => fireEvent.input(maxRunning(), { target: { value: "7" } }));
  // Another tab saved the very same cap.
  view.rerender(policyForm({ ...DEFAULT_REPO_POLICY, maxRunning: 7 }, 2));
  expect(document.body.textContent, "the form is clean again").not.toContain("Unsaved changes");
  await act(async () => fireEvent.input(maxRunning(), { target: { value: "8" } }));
  await submitPolicy();
  expect(policySent.map((form) => [form.get("revision"), form.get("maxRunning")])).toEqual([["2", "8"]]);
});

test("a retry after a lost answer reuses the request id for the same values, and takes a new one once the values change", async () => {
  render(policyForm(DEFAULT_REPO_POLICY, 1));
  await act(async () => fireEvent.input(maxRunning(), { target: { value: "5" } }));
  nextPolicy = "lost";
  await submitPolicy();
  nextPolicy = "lost";
  await submitPolicy();
  // The save may have committed 5, so a retry carrying 6 must not be taken for its repeat.
  await act(async () => fireEvent.input(maxRunning(), { target: { value: "6" } }));
  await submitPolicy();
  const ids = policySent.map((form) => form.get("requestId"));
  expect(policySent.map((form) => form.get("maxRunning"))).toEqual(["5", "5", "6"]);
  expect(ids[1], "the same values retry as a repeat").toBe(ids[0]!);
  expect(ids[2], "changed values are a new request").not.toBe(ids[0]!);
  expect(maxRunning().value).toBe("6");
});

test("Reload after a stale refusal keeps the edits over the policy another tab saved, and saves at its revision", async () => {
  const view = render(policyForm(DEFAULT_REPO_POLICY, 1));
  await act(async () => fireEvent.input(maxRunning(), { target: { value: "9" } }));
  nextPolicy = "stale";
  await submitPolicy();
  expect(document.body.textContent).toContain("your edits stay");
  const reload = [...document.querySelectorAll("button")].find((button) => button.textContent === "Reload")!;
  await act(async () => fireEvent.click(reload));
  // The refresh brings the other tab's save: auto-merge off.
  view.rerender(policyForm({ ...DEFAULT_REPO_POLICY, autonomy: "off" }, 2));
  expect(maxRunning().value, "the typed cap stays").toBe("9");
  expect(document.querySelector<HTMLSelectElement>('select[name="autonomy"]')!.value, "an untouched field shows the other tab's save").toBe("off");
  expect(document.body.textContent).not.toContain("changed in another tab");
  expect(document.body.textContent).toContain("Unsaved changes");
  await submitPolicy();
  expect(policySent.map((form) => [form.get("revision"), form.get("autonomy"), form.get("maxRunning")])).toEqual([
    ["1", "auto", "9"],
    ["2", "off", "9"],
  ]);
});

test("a secret's inputs are read-only while its save runs, so nothing typed then is lost, and empty after it", async () => {
  render(<SecretForm repo={REPO} name="API_TOKEN" save={saveSecret} />);
  const value = document.querySelector<HTMLInputElement>('input[name="value"]')!;
  await act(async () => fireEvent.input(value, { target: { value: "sk-first-000000" } }));
  await act(async () => fireEvent.submit(value.form!));
  expect(secretSent.map((form) => form.get("value"))).toEqual(["sk-first-000000"]);
  expect(value.readOnly, "read-only while the save runs").toBe(true);
  await act(async () => heldSecret?.release({ kind: "saved", message: "API_TOKEN saved for acme/web." }));
  heldSecret = null;
  expect(value.readOnly).toBe(false);
  expect(value.value, "a save empties the value").toBe("");
  expect(document.body.textContent).toContain("API_TOKEN saved for acme/web.");
});
