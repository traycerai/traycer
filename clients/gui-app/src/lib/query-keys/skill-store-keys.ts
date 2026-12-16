import type { SkillPlacesKind } from "@/lib/skill-store/skills-pick";

/**
 * Keys for the skill store's reads on the Skills settings page, per person
 * and environment, and for its writes.
 */
export const skillStoreQueryKeys = {
  /** Every read a write can change: the list, Deleted and each skill's history. */
  changing: (userId: string | null, environmentId: string | null) =>
    ["skillStore", userId, environmentId, "changing"] as const,
  list: (userId: string | null, environmentId: string | null) =>
    [...skillStoreQueryKeys.changing(userId, environmentId), "list"] as const,
  deleted: (userId: string | null, environmentId: string) =>
    [
      ...skillStoreQueryKeys.changing(userId, environmentId),
      "deleted",
    ] as const,
  history: (userId: string | null, environmentId: string, skillId: string) =>
    [
      ...skillStoreQueryKeys.changing(userId, environmentId),
      "history",
      skillId,
    ] as const,
  /**
   * The list read that confirms one Review press (`reviewId`, the intent's
   * id). Outside `changing`, so no write's refresh drops it.
   */
  reviewConfirmation: (
    userId: string | null,
    environmentId: string,
    reviewId: number,
  ) =>
    [
      "skillStore",
      userId,
      environmentId,
      "reviewConfirmation",
      reviewId,
    ] as const,
  /** A version never changes once made. */
  version: (
    userId: string | null,
    environmentId: string,
    skillId: string,
    version: string | null,
  ) =>
    ["skillStore", userId, environmentId, "version", skillId, version] as const,
  /** Content never changes under one fingerprint, whichever version names it. */
  fileText: (userId: string | null, sha256: string | null) =>
    ["skillStore", userId, "fileText", sha256] as const,
  /**
   * The search for the places skills apply to, its pages kept together.
   * `environmentId` is the one it keeps to, or null for every environment.
   */
  places: (
    userId: string | null,
    query: string,
    kind: SkillPlacesKind,
    environmentId: string | null,
    taskId: string | null,
  ) =>
    [
      "skillStore",
      userId,
      "places",
      query,
      kind,
      environmentId,
      taskId,
    ] as const,
  /**
   * The bell's configurations for one sign-in: the raw directory of Personal
   * and the person's teams, each team set its own read.
   */
  directory: (
    userId: string | null,
    signIn: number,
    teamIds: readonly string[],
  ) => ["skillStore", userId, "directory", signIn, teamIds] as const,
  /** Every round of the bell's reads for the person: what a write invalidates. */
  reviewRounds: (userId: string | null) =>
    ["skillStore", userId, "reviewRound"] as const,
  /**
   * The bell's round over these environments' lists for one sign-in; a new
   * sign-in or set of environments is a new round.
   */
  reviewRound: (
    userId: string | null,
    signIn: number,
    environmentIds: readonly string[],
  ) =>
    [
      ...skillStoreQueryKeys.reviewRounds(userId),
      signIn,
      environmentIds,
    ] as const,
};

/** Whether `queryKey` is one of the person's lists, in any environment. */
export function isSkillListOf(
  userId: string | null,
  queryKey: readonly unknown[],
): boolean {
  return (
    queryKey[0] === "skillStore" &&
    queryKey[1] === userId &&
    queryKey[3] === "changing" &&
    queryKey[4] === "list"
  );
}

export const skillStoreMutationKeys = {
  /** Every write on one skill, whichever control sent it: how the page knows one is on its way. */
  onSkill: (skillId: string | null) => ["skillStore.write", skillId] as const,
  write: (skillId: string, action: string) =>
    [...skillStoreMutationKeys.onSkill(skillId), action] as const,
  /** A bot's settings finding its row for Settings ▸ Skills. */
  browseBot: (taskId: string, chatId: string) =>
    ["skillStore.browseBot", taskId, chatId] as const,
};
