import { describe, expect, it } from "vitest";
import {
  skillListSchema,
  type ListedSkill as AnsweredSkill,
} from "@/lib/skill-store/skill-store-answers";
import type { WaitingLine } from "../skill-list-model";
import { reviewAfterDecision, reviewSteps } from "../skill-open-selection";
import {
  listedSkill,
  minutesAgo,
  waitingChange,
  type ListedSkill,
} from "./skill-store-test-support";

function skillWaiting(skillId: string, minutes: number): ListedSkill {
  return listedSkill({
    skillId,
    waiting: [
      waitingChange({ version: `${skillId}-w`, at: minutesAgo(minutes) }),
    ],
  });
}

/** Three skills, one change each, as the app reads them: alpha's has waited longest. */
function threeSkills(): readonly AnsweredSkill[] {
  return skillListSchema.parse({
    reviewer: true,
    skills: [
      skillWaiting("alpha", 90),
      skillWaiting("beta", 60),
      skillWaiting("gamma", 30),
    ],
  }).skills;
}

/** Needs approval's lines for `skills`, longest waiting first. */
function linesOf(skills: readonly AnsweredSkill[]): readonly WaitingLine[] {
  return skills
    .flatMap((skill) =>
      skill.waiting.map((change): WaitingLine => ({
        skill,
        change,
        opens: "skill",
      })),
    )
    .sort((a, b) => a.change.at - b.change.at);
}

describe("reviewSteps", () => {
  it.each([
    {
      description: "a review that Needs approval does not list",
      open: { kind: "review", skillId: "delta", version: "delta-w" },
    },
    {
      description: "a selection that is not a review",
      open: { kind: "skill", skillId: "alpha" },
    },
  ] as const)("has no place for $description", ({ open }) => {
    expect(reviewSteps(open, linesOf(threeSkills()))).toBeNull();
  });
});

describe("reviewAfterDecision", () => {
  it("passes over a change still listed whose skill the list no longer holds", () => {
    const [alpha, beta, gamma] = threeSkills();

    expect(
      reviewAfterDecision(
        { kind: "review", skillId: "alpha", version: "alpha-w" },
        alpha.waiting[0],
        linesOf([alpha, beta, gamma]),
        [alpha, gamma],
      ),
    ).toEqual({ kind: "review", skillId: "gamma", version: "gamma-w" });
  });

  it("closes rather than guess a place when the change last shown is not the open one", () => {
    const skills = threeSkills();

    expect(
      reviewAfterDecision(
        { kind: "review", skillId: "alpha", version: "alpha-w" },
        skills[1].waiting[0],
        linesOf(skills),
        skills,
      ),
    ).toBeNull();
  });
});
