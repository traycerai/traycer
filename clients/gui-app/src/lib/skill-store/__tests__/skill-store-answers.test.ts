import { describe, expect, it } from "vitest";
import { skillListSchema, skillName } from "../skill-store-answers";

const AUTHOR = { person: "Dana", bot: null };

function wireSkill(fields: Record<string, unknown>): Record<string, unknown> {
  return {
    skillId: "s1",
    owner: { kind: "team", name: "Acme" },
    frozen: false,
    reviewer: true,
    shared: null,
    inUse: null,
    waiting: [],
    ...fields,
  };
}

function nameOfOnly(skill: Record<string, unknown>): string {
  const [listed] = skillListSchema.parse({ skills: [skill] }).skills;
  return skillName(listed);
}

describe("skillName", () => {
  it("is the copy in use's name when one is in use", () => {
    const inUse = {
      version: "v1",
      name: "in-use-name",
      description: null,
      places: [{ kind: "environment" }],
      changedAt: 1,
      usedInstead: null,
    };

    expect(nameOfOnly(wireSkill({ inUse }))).toBe("in-use-name");
  });

  it("is the built-in's name for its copy with nothing in use", () => {
    const builtIn = { name: "built-in-name", settled: "app-1" };

    expect(nameOfOnly(wireSkill({ builtIn }))).toBe("built-in-name");
  });

  it("is the first waiting change's name for a new skill that only waits", () => {
    const change = (version: string, name: string, at: number) => ({
      version,
      environment: { kind: "team", name: "Acme" },
      gone: false,
      name,
      by: AUTHOR,
      reason: "r",
      at,
    });

    expect(
      nameOfOnly(
        wireSkill({
          waiting: [change("w1", "oldest", 1), change("w2", "newer", 2)],
        }),
      ),
    ).toBe("oldest");
  });
});
