import { describe, expect, it } from "vitest";
import {
  deletedSkillsSchema,
  skillListSchema,
  skillWrittenSchema,
  skillName,
} from "../skill-store-answers";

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

function wireChange(
  version: string,
  name: string,
  at: number,
  by: Record<string, unknown>,
): Record<string, unknown> {
  return {
    version,
    environment: { kind: "team", name: "Acme" },
    gone: false,
    name,
    by,
    reason: "r",
    at,
  };
}

const IN_USE = {
  version: "v1",
  name: "in-use-name",
  description: null,
  places: [{ kind: "environment" }],
  changedAt: 1,
};

function nameOfOnly(skill: Record<string, unknown>): string {
  const [listed] = skillListSchema.parse({
    newSkillsFrozen: false,
    skills: [skill],
  }).skills;
  return skillName(listed);
}

describe("the list answer's built-in fields", () => {
  it("keeps the list's reviewer, a built-in's name and settled version, and a Traycer author", () => {
    const parsed = skillListSchema.parse({
      reviewer: true,
      newSkillsFrozen: false,
      skills: [
        wireSkill({
          inUse: { ...IN_USE, name: "bundled" },
          builtIn: { name: "bundled", settled: "app-1" },
          waiting: [
            wireChange("w1", "bundled", 2, {
              person: null,
              bot: null,
              traycer: true,
            }),
          ],
        }),
      ],
    });

    const [skill] = parsed.skills;
    expect(parsed.reviewer).toBe(true);
    expect(skill.builtIn?.name).toBe("bundled");
    expect(skill.builtIn?.settled).toBe("app-1");
    expect(skill.waiting[0]?.by.traycer).toBe(true);
  });

  it("reads an answer from a server that sends none of them as an ordinary list", () => {
    const parsed = skillListSchema.parse({
      newSkillsFrozen: false,
      skills: [
        wireSkill({
          inUse: IN_USE,
          waiting: [wireChange("w1", "x", 2, AUTHOR)],
        }),
      ],
    });

    const [skill] = parsed.skills;
    expect(parsed.reviewer).toBe(false);
    expect(skill.builtIn).toBeNull();
    expect(skill.followsBuiltIn).toBeNull();
    expect(skill.waiting[0]?.by.traycer).toBe(false);
  });

  it("keeps the built-in a copy under another name follows", () => {
    const [skill] = skillListSchema.parse({
      newSkillsFrozen: false,
      skills: [
        wireSkill({
          inUse: IN_USE,
          followsBuiltIn: "built-in-id",
        }),
      ],
    }).skills;

    expect(skill.followsBuiltIn).toBe("built-in-id");
    expect(skill.builtIn).toBeNull();
  });

  it("normalizes an older server's inUse.usedInstead onto the listed skill and omits it from inUse", () => {
    const [skill] = skillListSchema.parse({
      skills: [
        wireSkill({
          inUse: { ...IN_USE, usedInstead: "winner-id" },
        }),
      ],
    }).skills;

    if (skill.inUse === null) throw new Error("expected inUse");
    expect(skill.usedInstead).toBe("winner-id");
    expect("usedInstead" in skill.inUse).toBe(false);
  });

  it("preserves an explicit top-level usedInstead: null even when inUse.usedInstead is set", () => {
    const [skill] = skillListSchema.parse({
      skills: [
        wireSkill({
          usedInstead: null,
          inUse: { ...IN_USE, usedInstead: "stale-id" },
        }),
      ],
    }).skills;

    if (skill.inUse === null) throw new Error("expected inUse");
    expect(skill.usedInstead).toBeNull();
    expect("usedInstead" in skill.inUse).toBe(false);
  });
});

describe("the deleted answer's built-in flag", () => {
  const removed = {
    skillId: "d1",
    name: "gone",
    deleted: { version: "v2", by: AUTHOR, at: 1 },
    restore: "v1",
  };

  it("keeps a removed built-in's flag, and reads it as false when the server leaves it out", () => {
    const parsed = deletedSkillsSchema.parse({
      skills: [
        { ...removed, skillId: "d2", name: "bundled", builtIn: true },
        removed,
      ],
    });

    expect(parsed.skills.map((skill) => skill.builtIn)).toEqual([true, false]);
  });
});

describe("the write answer", () => {
  it("names the environment's copy and the version a change builds on when a built-in was adopted", () => {
    expect(
      skillWrittenSchema.parse({
        outcome: "adopted",
        skillId: "copy-1",
        version: "v1",
      }),
    ).toEqual({ outcome: "adopted", skillId: "copy-1", version: "v1" });
  });
});

describe("skillName", () => {
  it("is the copy in use's name when one is in use", () => {
    expect(nameOfOnly(wireSkill({ inUse: IN_USE }))).toBe("in-use-name");
  });

  it("is the built-in's name for its copy with nothing in use", () => {
    const builtIn = { name: "built-in-name", settled: "app-1" };

    expect(nameOfOnly(wireSkill({ builtIn }))).toBe("built-in-name");
  });

  it("is the first waiting change's name for a new skill that only waits", () => {
    const skill = wireSkill({
      waiting: [
        wireChange("w1", "oldest", 1, AUTHOR),
        wireChange("w2", "newer", 2, AUTHOR),
      ],
    });

    expect(nameOfOnly(skill)).toBe("oldest");
  });
});
