import { describe, expect, it } from "vitest";
import {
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

describe("the list answer", () => {
  it("keeps the list's reviewer and Traycer's skills, on and off", () => {
    const skill = { name: "traycer-review", description: "d", files: [] };
    const traycerSkills = [
      { ...skill, off: null },
      { ...skill, name: "traycer-debate", off: { by: "Dana", at: 1 } },
      { ...skill, name: "traycer-execute", off: { by: null, at: null } },
    ];

    const parsed = skillListSchema.parse({
      reviewer: true,
      newSkillsFrozen: false,
      traycerSkills,
      skills: [],
    });

    expect(parsed.reviewer).toBe(true);
    expect(parsed.traycerSkills).toEqual(traycerSkills);
  });

  it("reads an answer from a server that names no reviewer and none of Traycer's skills", () => {
    const parsed = skillListSchema.parse({ skills: [] });

    expect(parsed.reviewer).toBe(false);
    expect(parsed.traycerSkills).toEqual([]);
  });

  it("refuses a skill with nothing in use and nothing waiting", () => {
    expect(skillListSchema.safeParse({ skills: [wireSkill({})] }).success).toBe(
      false,
    );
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

describe("the write answer", () => {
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

  it("infers mode from frozen when an older server omits mode", () => {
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
      ],
    });

    expect(parsed.skills.map((skill) => [skill.skillId, skill.mode])).toEqual([
      ["ordinary-frozen", "frozen"],
      ["ordinary-self", "self_evolving"],
    ]);
  });
});

describe("skillName", () => {
  it("is the copy in use's name when one is in use", () => {
    expect(nameOfOnly(wireSkill({ inUse: IN_USE }))).toBe("in-use-name");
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
