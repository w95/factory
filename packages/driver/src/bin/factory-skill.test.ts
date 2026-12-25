import { FACTORY_SKILL_PATH, RECIPE_PATH } from "@factory/core";
import { expect, test } from "bun:test";
import { mkdtempSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { factorySkillPath, installFactorySkill } from "./factory-skill";

const freshRoot = () => mkdtempSync(join(tmpdir(), "factory-skill-"));

test("the skill lands at the path every turn's preamble names", () => {
  expect(factorySkillPath("/opt/factory")).toBe(FACTORY_SKILL_PATH);
});

test("a sandbox with no factory skill gets the skill and the Claude plugin manifest, readable by everyone", () => {
  const root = freshRoot();
  installFactorySkill(root);
  const skill = readFileSync(factorySkillPath(root), "utf8");
  expect(skill.startsWith("---\nname: factory\ndescription: ")).toBe(true);
  for (const rule of ["Call `report_stage` each time your stage changes", "`waiting`, one concrete question, and 2 or 3 options", "## Prove it works before request_pr", "`agent-browser screenshot <path>`", "load the `poteto-mode` skill", "Never raise a memory limit yourself", "Anything under `.github/`.", `\`${RECIPE_PATH}\``]) {
    expect(skill).toContain(rule);
  }
  expect(statSync(factorySkillPath(root)).mode & 0o777).toBe(0o644);
  expect(JSON.parse(readFileSync(join(root, "skills", ".claude-plugin", "plugin.json"), "utf8"))).toMatchObject({ name: "factory" });
});

test("a stale or edited skill is replaced, and a current one is left as it is", () => {
  const root = freshRoot();
  installFactorySkill(root);
  const current = readFileSync(factorySkillPath(root), "utf8");
  writeFileSync(factorySkillPath(root), "stale");
  installFactorySkill(root);
  expect(readFileSync(factorySkillPath(root), "utf8")).toBe(current);
  const before = statSync(factorySkillPath(root)).ino;
  installFactorySkill(root);
  expect(statSync(factorySkillPath(root)).ino).toBe(before);
});
