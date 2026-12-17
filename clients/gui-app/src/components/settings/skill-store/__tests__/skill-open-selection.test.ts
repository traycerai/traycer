import { describe, expect, it } from "vitest";
import {
  skillListSchema,
  type ListedSkill as AnsweredSkill,
} from "@/lib/skill-store/skill-store-answers";
import { listRows, pickList, waitingLinesFor } from "../skill-list-model";
import { reviewSteps } from "../skill-open-selection";
import {
  SHIPPED,
  TEAM_ENVIRONMENT,
  TEAM_OWNER,
  TEAM_PICK,
  WHOLE_ENVIRONMENT,
  skillOn,
  withWaiting,
} from "./skill-list-world";
import type { ListedSkill } from "./skill-store-test-support";

/** The environment's skills as the app reads them, once parsed. */
function answered(skills: readonly ListedSkill[]): readonly AnsweredSkill[] {
  return skillListSchema.parse({ reviewer: true, skills }).skills;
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
    const lines = waitingLinesFor(
      TEAM_PICK,
      rows,
      pickList(TEAM_PICK, rows, false),
      stillListed,
    );

    expect(reviewSteps({ skill: beta, change: beta.waiting[0] }, lines)).toEqual(
      {
        position: 2,
        count: 3,
        previous: { kind: "review", skillId: "alpha", version: "alpha-w" },
        next: { kind: "review", skillId: "gamma", version: "gamma-w" },
      },
    );
  });
});
