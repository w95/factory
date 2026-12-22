import { describe, expect, test } from "bun:test";
import { actionItems, goToItems, jobItems, type PaletteItem, paletteGroups } from "./items";
import { boardCard } from "./test-cards";

const hrefs = (items: readonly PaletteItem[]) => items.map((item) => (item.kind === "action" ? item.action : item.href));

describe("goToItems", () => {
  test("the owner gets every sidebar page and each settings section once", () => {
    expect(hrefs(goToItems("owner", false))).toEqual([
      "/",
      "/inbox",
      "/jobs",
      "/activity",
      "/spend",
      "/health",
      "/repos",
      "/settings",
      "/setup",
      "/jobs?view=board",
      "/settings/harnesses",
      "/settings/mcp",
      "/settings/members",
      "/settings/integrations",
      "/settings/account",
    ]);
    expect(hrefs(goToItems("owner", true))).not.toContain("/setup");
  });

  test("board finds the Board view first", () => {
    const groups = paletteGroups("board", { pages: goToItems("owner", true), jobs: [], actions: actionItems({ dark: false, collapsed: false }) });
    expect(groups[0]?.items[0]).toMatchObject({ label: "Board", href: "/jobs?view=board" });
  });

  test("a member gets no owner-only page, and still gets their account", () => {
    for (const setupDone of [false, true]) {
      expect(hrefs(goToItems("member", setupDone))).toEqual(["/", "/inbox", "/jobs", "/activity", "/spend", "/health", "/jobs?view=board", "/settings/account"]);
    }
  });
});

describe("paletteGroups", () => {
  const cards = [
    boardCard({ n: 1, title: "Rename MAX_ITEMS", stage: "merged", minutesAgo: 90 }),
    boardCard({ n: 2, title: "Fix the login redirect", stage: "pr", minutesAgo: 5, repo: "acme/api" }),
    boardCard({ n: 3, title: "Add a health route", stage: "implementing", minutesAgo: 30 }),
  ];
  const sources = { pages: goToItems("owner", true), jobs: jobItems(cards), actions: actionItems({ dark: false, collapsed: false }) };

  test("with no query, recent jobs lead, then pages, then actions", () => {
    const groups = paletteGroups("", sources);
    expect(groups.map((group) => group.label)).toEqual(["Jobs", "Go to", "Actions"]);
    expect(groups[0]?.items.map((item) => item.label)).toEqual(["Fix the login redirect", "Add a health route", "Rename MAX_ITEMS"]);
  });

  test("a job title query puts Jobs first with the best match on top, and opens the job page", () => {
    const [first] = paletteGroups("login", sources);
    expect(first?.label).toBe("Jobs");
    expect(first?.items[0]).toMatchObject({ kind: "job", href: "/jobs/dashboard%3A00000000-0000-4000-8000-000000000002", stage: "pr" });
  });

  test("a job is found by its key or its repo", () => {
    expect(paletteGroups("d-job3", sources)[0]?.items[0]?.label).toBe("Add a health route");
    expect(paletteGroups("acme/api", sources).find((group) => group.label === "Jobs")?.items.map((item) => item.label)).toEqual(["Fix the login redirect"]);
  });

  test("a settings section matches by its parent too", () => {
    const goTo = paletteGroups("settings harn", sources).find((group) => group.label === "Go to");
    expect(goTo?.items[0]).toMatchObject({ href: "/settings/harnesses" });
  });

  test("actions match by keyword and nothing matches nonsense", () => {
    expect(paletteGroups("logout", sources)[0]?.items[0]).toMatchObject({ kind: "action", action: "sign-out" });
    expect(paletteGroups("qqqq", sources)).toEqual([]);
  });

  test("the theme and sidebar actions say what they will do", () => {
    expect(actionItems({ dark: true, collapsed: true }).map((item) => item.label)).toEqual(["New job", "Light mode", "Expand sidebar", "Keyboard shortcuts", "Sign out"]);
  });
});
