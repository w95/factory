import { expect, test } from "bun:test";
import { join } from "node:path";
import { parseRecipe, recipeEgress } from "@factory/core";

test("the factory's own recipe lets a sandbox reach Google Fonts", async () => {
  const parsed = parseRecipe(await Bun.file(join(import.meta.dir, "..", ".factory", "setup.json")).text());
  expect(parsed.ok).toBe(true);
  if (!parsed.ok) return;
  expect(recipeEgress(parsed.recipe)).toEqual(expect.arrayContaining(["fonts.googleapis.com", "fonts.gstatic.com"]));
});
