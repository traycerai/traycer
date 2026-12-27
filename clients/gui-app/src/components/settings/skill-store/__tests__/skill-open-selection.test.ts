import { describe, expect, it } from "vitest";
import {
  skillListSchema,
  type ListedSkill as AnsweredSkill,
} from "@/lib/skill-store/skill-store-answers";
import { waitingRows, type WaitingRow } from "../skill-list-model";
import { reviewPositionOf, reviewSteps } from "../skill-open-selection";
import {
  TEAM_ENVIRONMENT,
  TEAM_OWNER,
  WHOLE_ENVIRONMENT,
  skillOn,
  withWaiting,
} from "./skill-list-world";
import {
  minutesAgo,
  waitingChange,
  type ListedSkill,
} from "./skill-store-test-support";

/** The environment's skills as the app reads them, once parsed. */
function answered(skills: readonly ListedSkill[]): readonly AnsweredSkill[] {
  return skillListSchema.parse({
    reviewer: true,
    newSkillsMode: "self_evolving",
    skills,
  }).skills;
}

/** Needs approval's rows for the team's environment, of these already-read skills. */
function needsApproval(
  skills: readonly AnsweredSkill[],
): readonly WaitingRow[] {
  return waitingRows(TEAM_ENVIRONMENT, skills);
}

describe("reviewSteps", () => {
  it("places a change that has just left the list among the ones still listed, by Needs approval's order", () => {
    const [alpha, beta, gamma] = answered([
      withWaiting(
        skillOn(TEAM_OWNER, "alpha", [WHOLE_ENVIRONMENT]),
        "alpha-w",
        30,
      ),
      withWaiting(
        skillOn(TEAM_OWNER, "beta", [WHOLE_ENVIRONMENT]),
        "beta-w",
        60,
      ),
      withWaiting(
        skillOn(TEAM_OWNER, "gamma", [WHOLE_ENVIRONMENT]),
        "gamma-w",
        90,
      ),
    ]);
    // Beta has just been decided, so the list no longer holds it.
    const stillListed = [alpha, gamma];
    const waitingRows = needsApproval(stillListed);

    expect(
      reviewSteps(
        reviewPositionOf(beta, beta.waiting[0].at),
        waitingRows,
        null,
      ),
    ).toEqual({
      position: 2,
      count: 3,
      previous: {
        kind: "review",
        skillId: "alpha",
        version: "alpha-w",
        fromSkill: false,
        through: null,
      },
      next: {
        kind: "review",
        skillId: "gamma",
        version: "gamma-w",
        fromSkill: false,
        through: null,
      },
    });
  });

  it("counts a skill with multiple competing changes as one step, ordered by its newest change, which it opens", () => {
    const [alpha, beta] = answered([
      {
        ...skillOn(TEAM_OWNER, "alpha", [WHOLE_ENVIRONMENT]),
        waiting: [
          waitingChange({ version: "alpha-older", at: minutesAgo(90) }),
          waitingChange({ version: "alpha-newer", at: minutesAgo(10) }),
        ],
      },
      withWaiting(
        skillOn(TEAM_OWNER, "beta", [WHOLE_ENVIRONMENT]),
        "beta-w",
        45,
      ),
    ]);
    const waitingRows = needsApproval([alpha, beta]);

    expect(
      reviewSteps(
        reviewPositionOf(beta, beta.waiting[0].at),
        waitingRows,
        null,
      ),
    ).toEqual({
      position: 2,
      count: 2,
      previous: {
        kind: "review",
        skillId: "alpha",
        version: "alpha-newer",
        fromSkill: false,
        through: null,
      },
      next: null,
    });
  });

  it("never double-counts or steps to the same skill when its newer sibling change departs", () => {
    const [a, b, c] = answered([
      {
        ...skillOn(TEAM_OWNER, "a", [WHOLE_ENVIRONMENT]),
        waiting: [waitingChange({ version: "a-w2", name: "a", at: 250 })],
      },
      {
        ...skillOn(TEAM_OWNER, "b", [WHOLE_ENVIRONMENT]),
        waiting: [waitingChange({ version: "b-w1", name: "b", at: 200 })],
      },
      {
        ...skillOn(TEAM_OWNER, "c", [WHOLE_ENVIRONMENT]),
        waiting: [waitingChange({ version: "c-w1", name: "c", at: 300 })],
      },
    ]);
    const waitingRows = needsApproval([a, b, c]);

    // Opened when a newer change waited on it, which has gone since.
    expect(reviewSteps({ skill: a, latestAt: 400 }, waitingRows, null)).toEqual(
      {
        position: 2,
        count: 3,
        previous: {
          kind: "review",
          skillId: "c",
          version: "c-w1",
          fromSkill: false,
          through: null,
        },
        next: {
          kind: "review",
          skillId: "b",
          version: "b-w1",
          fromSkill: false,
          through: null,
        },
      },
    );

    expect(
      reviewSteps({ skill: a, latestAt: 400 }, needsApproval([a]), null),
    ).toBeNull();
  });
});
