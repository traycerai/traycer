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
  /** Every round of the bell's reads for the person: what a write invalidates. */
  reviewRounds: (userId: string | null) =>
    ["skillStore", userId, "reviewRound"] as const,
  /** The bell's round over these environments' lists; a new set of environments is a new round. */
  reviewRound: (userId: string | null, environmentIds: readonly string[]) =>
    [...skillStoreQueryKeys.reviewRounds(userId), environmentIds] as const,
};

export const skillStoreMutationKeys = {
  /** Every write on one skill, whichever control sent it: how the page knows one is on its way. */
  onSkill: (skillId: string | null) => ["skillStore.write", skillId] as const,
  write: (skillId: string, action: string) =>
    [...skillStoreMutationKeys.onSkill(skillId), action] as const,
};
