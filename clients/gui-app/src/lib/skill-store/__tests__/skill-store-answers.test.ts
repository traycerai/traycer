import { describe, expect, it } from "vitest";
import {
  deletedSkillsSchema,
  skillIsCustomized,
  skillListSchema,
  skillSourceOf,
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

  it("parses mode_set answers and rejects retired frozen/unfrozen outcomes", () => {
    expect(
      skillWrittenSchema.parse({
        outcome: "mode_set",
        mode: "frozen",
        held: [{ environmentName: "Acme" }],
        released: [],
      }),
    ).toEqual({
      outcome: "mode_set",
      mode: "frozen",
      held: [{ environmentName: "Acme" }],
      released: [],
    });
    expect(
      skillWrittenSchema.safeParse({
        outcome: "frozen",
        held: [],
      }).success,
    ).toBe(false);
    expect(
      skillWrittenSchema.safeParse({
        outcome: "unfrozen",
        released: [],
      }).success,
    ).toBe(false);
  });
});

describe("the three-value mode and update source", () => {
  it("keeps explicit mode and repo source metadata, defaulting source to null and repo customized to false", () => {
    const parsed = skillListSchema.parse({
      skills: [
        wireSkill({
          skillId: "repo-untouched",
          inUse: IN_USE,
          frozen: true,
          mode: "frozen",
          source: { kind: "repo", label: "acme/skills" },
        }),
        wireSkill({
          skillId: "repo-customized",
          inUse: IN_USE,
          frozen: true,
          mode: "frozen",
          source: { kind: "repo", label: "acme/skills", customized: true },
        }),
        wireSkill({
          skillId: "repo-full",
          inUse: IN_USE,
          frozen: true,
          mode: "frozen",
          source: {
            kind: "repo",
            label: "acme/skills",
            customized: true,
            refKind: "pinned",
            ref: "4f2a9c1000000000000000000000000000000000",
            subpath: "team-sub",
            commitSha: "4f2a9c1000000000000000000000000000000000",
            settled: "v1",
          },
        }),
        wireSkill({
          skillId: "plain-skill",
          inUse: IN_USE,
          frozen: false,
          mode: "self_evolving",
        }),
      ],
    });

    const [untouchedRepo, customizedRepo, fullRepo, plain] = parsed.skills;
    expect(untouchedRepo.mode).toBe("frozen");
    expect(untouchedRepo.source).toEqual({
      kind: "repo",
      label: "acme/skills",
      refKind: "branch",
      ref: null,
      subpath: "",
      commitSha: null,
      settled: null,
      customized: false,
    });
    expect(skillSourceOf(untouchedRepo)).toEqual({
      kind: "repo",
      label: "acme/skills",
    });
    expect(skillIsCustomized(untouchedRepo)).toBe(false);
    expect(customizedRepo.source).toEqual({
      kind: "repo",
      label: "acme/skills",
      refKind: "branch",
      ref: null,
      subpath: "",
      commitSha: null,
      settled: null,
      customized: true,
    });
    expect(skillSourceOf(customizedRepo)).toEqual({
      kind: "repo",
      label: "acme/skills",
    });
    expect(skillIsCustomized(customizedRepo)).toBe(true);
    expect(fullRepo.source).toEqual({
      kind: "repo",
      label: "acme/skills",
      refKind: "pinned",
      ref: "4f2a9c1000000000000000000000000000000000",
      subpath: "team-sub",
      commitSha: "4f2a9c1000000000000000000000000000000000",
      settled: "v1",
      customized: true,
    });
    expect(skillIsCustomized(fullRepo)).toBe(true);
    expect(plain.mode).toBe("self_evolving");
    expect(plain.source).toBeNull();
    expect(skillSourceOf(plain)).toBeNull();
    expect(skillIsCustomized(plain)).toBe(false);
  });

  it("infers mode from frozen, builtIn and inUse when an older server omits mode", () => {
    const parsed = skillListSchema.parse({
      skills: [
        wireSkill({
          skillId: "ordinary-frozen",
          inUse: IN_USE,
          frozen: true,
        }),
        wireSkill({
          skillId: "ordinary-self",
          inUse: IN_USE,
          frozen: false,
        }),
        wireSkill({
          skillId: "built-in-following",
          builtIn: { name: "bundled", settled: "app-1" },
          inUse: null,
          frozen: true,
        }),
        wireSkill({
          skillId: "built-in-self",
          builtIn: { name: "bundled-self", settled: "app-1" },
          inUse: null,
          frozen: false,
        }),
        wireSkill({
          skillId: "built-in-customized-frozen",
          builtIn: { name: "bundled-custom", settled: "app-1" },
          inUse: IN_USE,
          frozen: true,
        }),
      ],
    });

    expect(parsed.skills.map((skill) => [skill.skillId, skill.mode])).toEqual([
      ["ordinary-frozen", "frozen"],
      ["ordinary-self", "self_evolving"],
      ["built-in-following", "follows"],
      ["built-in-self", "self_evolving"],
      ["built-in-customized-frozen", "frozen"],
    ]);
  });

  it("returns built_in for built-ins, null for derived copies, and reports skillIsCustomized for built-in vs derived copies", () => {
    const parsed = skillListSchema.parse({
      skills: [
        wireSkill({
          skillId: "built-in-untouched",
          builtIn: { name: "bundled", settled: "app-1" },
          inUse: null,
          mode: "follows",
        }),
        wireSkill({
          skillId: "built-in-customized",
          builtIn: { name: "bundled-custom", settled: "app-1" },
          inUse: IN_USE,
          mode: "frozen",
        }),
        wireSkill({
          skillId: "derived-copy",
          followsBuiltIn: "bundled",
          inUse: IN_USE,
          mode: "frozen",
        }),
      ],
    });

    expect(skillSourceOf(parsed.skills[0])).toEqual({ kind: "built_in" });
    expect(skillIsCustomized(parsed.skills[0])).toBe(false);
    expect(skillSourceOf(parsed.skills[1])).toEqual({ kind: "built_in" });
    expect(skillIsCustomized(parsed.skills[1])).toBe(true);
    expect(skillSourceOf(parsed.skills[2])).toBeNull();
    expect(skillIsCustomized(parsed.skills[2])).toBe(false);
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
