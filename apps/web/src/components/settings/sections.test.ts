import { describe, expect, test } from "bun:test";
import { settingsSectionsFor } from "./sections";

const hrefs = (role: "owner" | "member") => settingsSectionsFor(role).map((section) => section.href);

describe("settingsSectionsFor", () => {
  test("the owner gets every section, General first", () => {
    expect(hrefs("owner")).toEqual(["/settings", "/settings/harnesses", "/settings/mcp", "/settings/members", "/settings/integrations", "/settings/account"]);
  });

  test("a member gets only Account", () => {
    expect(hrefs("member")).toEqual(["/settings/account"]);
  });
});
