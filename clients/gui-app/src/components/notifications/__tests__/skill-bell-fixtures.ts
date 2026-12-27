import { useAuthStore } from "@/stores/auth/auth-store";
import {
  useSkillChangeLinesStore,
  type SkillChangeLine,
} from "@/stores/notifications/skill-change-lines-store";
import {
  useSkillReviewRequestsStore,
  type SkillReviewRequest,
} from "@/stores/notifications/skill-review-requests-store";

/** The skills part of what a bell counts. */
export interface SkillBellMix {
  /** Changes waiting for the person's decision: each needs them. */
  readonly decisions: number;
  /** Environments with a changed-without-approval line: each is unread activity, counted in no number. */
  readonly notices: number;
}

export const SKILL_BELL_USER_ID = "skill-bell-user";

/** For a surface whose own setup signs nobody in: the skill stores answer only for a signed-in person. */
export function signInAsSkillBellUser(): void {
  useAuthStore.getState().setSignedIn(
    {
      userId: SKILL_BELL_USER_ID,
      userName: "Ada Lovelace",
      email: "ada@example.com",
    },
    { userId: SKILL_BELL_USER_ID, username: "Ada Lovelace" },
    [],
  );
}

/** A change on a team's skill waiting for the signed-in reviewer: the bell's skill request. */
export function waitingSkillRequest(
  skillId: string,
  name: string,
): SkillReviewRequest {
  const change = {
    version: `${skillId}-w`,
    environment: { kind: "team" as const, name: "Acme", environmentId: null },
    gone: false,
    name,
    description: null,
    by: {
      person: null,
      avatarUrl: null,
      bot: { chatId: "chat-scribe", name: "Scribe", appearance: null },
      source: null,
      agent: null,
    },
    reason: "",
    at: 1_000,
    places: [],
    changes: { text: true, places: false },
    sourceCommitSha: null,
  };
  return {
    configurationId: "env-team",
    environmentId: "env-team",
    environmentName: "Acme",
    skill: {
      skillId,
      owner: { kind: "team", name: "Acme", environmentId: null },
      mode: "self_evolving",
      agentsPropose: false,
      agentsStoppedBy: null,
      moreWaits: false,
      pullRequests: [],
      source: null,
      reviewer: true,
      usedInstead: null,
      shared: `${skillId}-v1`,
      inUse: {
        version: `${skillId}-v1`,
        name,
        description: null,
        places: [{ kind: "environment" }],
        on: true,
        mayTurn: true,
        changedAt: 1_000,
        by: null,
      },
      waiting: [change],
    },
    change,
  };
}

/** An environment's changed-without-approval line, its newest counted change made at `at`. */
export function changedWithoutApprovalLine(
  index: number,
  at: number,
): SkillChangeLine {
  return {
    configurationId: `env-${index}`,
    environmentId: `env-${index}`,
    environmentName: `Team ${index}`,
    text: `Skill ${index} changed`,
    at,
    // As a line about several skills has it: pressed, it opens History.
    skill: null,
  };
}

/**
 * Publishes the requests and lines the window's reader would, for `userId`,
 * with no seen moment read yet, so every request is unread.
 */
export function seedSkillBell(userId: string, mix: SkillBellMix): void {
  useSkillReviewRequestsStore.setState({
    userId,
    requests: Array.from({ length: mix.decisions }, (_unused, index) =>
      waitingSkillRequest(`skill-${index}`, `Skill ${index}`),
    ),
    seenUpTo: new Map(),
  });
  useSkillChangeLinesStore.setState({
    userId,
    lines: Array.from({ length: mix.notices }, (_unused, index) =>
      changedWithoutApprovalLine(index, 1_000),
    ),
  });
}

export function resetSkillBell(): void {
  useSkillReviewRequestsStore.setState(
    useSkillReviewRequestsStore.getInitialState(),
    true,
  );
  useSkillChangeLinesStore.setState(
    useSkillChangeLinesStore.getInitialState(),
    true,
  );
}
