import { describe, expect, it } from "vitest";
import {
  skillListSchema,
  type ListedSkill as AnsweredSkill,
} from "@/lib/skill-store/skill-store-answers";
import { listRows, pickList, waitingRowsFor } from "../skill-list-model";
import { reviewPositionOf, reviewSteps } from "../skill-open-selection";
import {
  SHIPPED,
  TEAM_ENVIRONMENT,
  TEAM_OWNER,
  TEAM_PICK,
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

describe("reviewSteps", () => {
  it("places a change that has just left the list among the ones still listed, by Needs approval's order", () => {
    const [alpha, beta, gamma] = answered([
      withWaiting(
        skillOn(TEAM_OWNER, "alpha", [WHOLE_ENVIRONMENT]),
        "alpha-w",
        90,
      ),
      withWaiting(
        skillOn(TEAM_OWNER, "beta", [WHOLE_ENVIRONMENT]),
        "beta-w",
        60,
      ),
      withWaiting(
        skillOn(TEAM_OWNER, "gamma", [WHOLE_ENVIRONMENT]),
        "gamma-w",
        30,
      ),
    ]);
    // Beta has just been decided, so the list no longer holds it.
    const stillListed = [alpha, gamma];
    const rows = listRows(TEAM_ENVIRONMENT, stillListed, SHIPPED, []);
    const waitingRows = waitingRowsFor(
      TEAM_PICK,
      rows,
      pickList(TEAM_PICK, rows, false),
      stillListed,
    );

    expect(
      reviewSteps(reviewPositionOf(beta, beta.waiting[0].at), waitingRows),
    ).toEqual({
      position: 2,
      count: 3,
      previous: { kind: "review", skillId: "alpha", version: "alpha-w" },
      next: { kind: "review", skillId: "gamma", version: "gamma-w" },
    });
  });

  it("counts a skill with multiple competing changes as one step ordered by its oldest wait and opens its newest change", () => {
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
    const listed = [alpha, beta];
    const rows = listRows(TEAM_ENVIRONMENT, listed, SHIPPED, []);
    const waitingRows = waitingRowsFor(
      TEAM_PICK,
      rows,
      pickList(TEAM_PICK, rows, false),
      listed,
    );

    expect(
      reviewSteps(reviewPositionOf(beta, beta.waiting[0].at), waitingRows),
    ).toEqual({
      position: 2,
      count: 2,
      previous: { kind: "review", skillId: "alpha", version: "alpha-newer" },
      next: null,
    });
  });

  it("never double-counts or steps to the same skill when its older sibling change departs", () => {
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
    const listed = [a, b, c];
    const rows = listRows(TEAM_ENVIRONMENT, listed, SHIPPED, []);
    const waitingRows = waitingRowsFor(
      TEAM_PICK,
      rows,
      pickList(TEAM_PICK, rows, false),
      listed,
    );

    expect(reviewSteps({ skill: a, oldestAt: 100 }, waitingRows)).toEqual({
      position: 2,
      count: 3,
      previous: { kind: "review", skillId: "b", version: "b-w1" },
      next: { kind: "review", skillId: "c", version: "c-w1" },
    });

    const onlyARows = listRows(TEAM_ENVIRONMENT, [a], SHIPPED, []);
    const onlyAWaiting = waitingRowsFor(
      TEAM_PICK,
      onlyARows,
      pickList(TEAM_PICK, onlyARows, false),
      [a],
    );
    expect(reviewSteps({ skill: a, oldestAt: 100 }, onlyAWaiting)).toBeNull();
  });
});
