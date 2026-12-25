import type { SkillActivitySince } from "@/lib/skill-store/skill-activity";
import type { SkillPlacesSearch } from "@/lib/skill-store/skills-pick";

/**
 * Keys for the skill store's reads on the Skills settings page, per person
 * and environment, and for its writes.
 */
export const skillStoreQueryKeys = {
  /** Every read a write can change: the list, Deleted, the repositories and each skill's history. */
  changing: (userId: string | null, environmentId: string | null) =>
    ["skillStore", userId, environmentId, "changing"] as const,
  list: (userId: string | null, environmentId: string | null) =>
    [...skillStoreQueryKeys.changing(userId, environmentId), "list"] as const,
  deleted: (userId: string | null, environmentId: string) =>
    [
      ...skillStoreQueryKeys.changing(userId, environmentId),
      "deleted",
    ] as const,
  repositories: (userId: string | null, environmentId: string | null) =>
    [
      ...skillStoreQueryKeys.changing(userId, environmentId),
      "repositories",
    ] as const,
  history: (userId: string | null, environmentId: string, skillId: string) =>
    [
      ...skillStoreQueryKeys.changing(userId, environmentId),
      "history",
      skillId,
    ] as const,
  /** What changed after the person's seen moment, or over one of Activity's periods. */
  activity: (
    userId: string | null,
    environmentId: string,
    since: SkillActivitySince,
  ) =>
    [
      ...skillStoreQueryKeys.changing(userId, environmentId),
      "activity",
      since.kind === "seen" ? "seen" : since.hours,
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
  /**
   * A version's text changes only while it waits, when a request about where
   * the skill applies is given its source's new text.
   */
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
  places: (userId: string | null, search: SkillPlacesSearch) =>
    [
      "skillStore",
      userId,
      "places",
      search.query,
      search.kind,
      search.environmentId,
      search.taskId,
    ] as const,
  /** What the workers of a bot, or of its thread, changed, for its chat. */
  workerChanges: (userId: string | null, taskId: string, chatId: string) =>
    ["skillStore", userId, "workerChanges", taskId, chatId] as const,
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

/** Whether `queryKey` is one of the person's activity reads, in any environment. */
export function isSkillActivityOf(
  userId: string | null,
  queryKey: readonly unknown[],
): boolean {
  return (
    queryKey[0] === "skillStore" &&
    queryKey[1] === userId &&
    queryKey[3] === "changing" &&
    queryKey[4] === "activity"
  );
}

export const skillStoreMutationKeys = {
  /** Prefix matching any in-flight single-skill write across skills. */
  anyWrite: () => ["skillStore.write"] as const,
  /** Every write on one skill, whichever control sent it: how the page knows one is on its way. */
  onSkill: (skillId: string | null) =>
    [...skillStoreMutationKeys.anyWrite(), skillId] as const,
  write: (skillId: string, action: string) =>
    [...skillStoreMutationKeys.onSkill(skillId), action] as const,
  /** Prefix matching any in-flight bulk Accept/Decline across environments. */
  anyBulkSettle: () => ["skillStore.bulkSettle"] as const,
  /** Bulk Accept or Decline across selected waiting skills in one environment. */
  bulkSettle: (environmentId: string) =>
    [...skillStoreMutationKeys.anyBulkSettle(), environmentId] as const,
  /** Every move of this person's seen moment, in any environment, whichever control sent it. */
  seenBy: (userId: string | null) => ["skillStore.seen", userId] as const,
  /** A move of this person's seen moment by one control, which shows its own as on their way, across a close and reopen. */
  seen: (userId: string | null, from: string) =>
    [...skillStoreMutationKeys.seenBy(userId), from] as const,
  /** A change of one of the environment's settings for its skills, by this person. */
  settings: (userId: string | null, environmentId: string) =>
    ["skillStore.settings", userId, environmentId] as const,
  /** A check or a stop of one repository, whichever control sent it. */
  repository: (userId: string | null, sourceId: string) =>
    ["skillStore.repository", userId, sourceId] as const,
  /** Finding a bot's row for Settings ▸ Skills, from its settings or its menu. */
  openBotSkills: () => ["skillStore.openBotSkills"] as const,
};
