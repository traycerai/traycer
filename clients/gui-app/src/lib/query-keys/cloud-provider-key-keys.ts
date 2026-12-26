/** Public key metadata is partitioned by the displayed sign-in and configuration. */
export const cloudProviderKeyKeys = {
  records: (
    viewerId: string,
    identityGeneration: number,
    environmentId: string,
  ) =>
    [
      "cloud-provider-keys",
      viewerId,
      identityGeneration,
      environmentId,
    ] as const,
  /** Whether the key is one of `environmentId`'s {@link cloudProviderKeyKeys.records}. */
  isRecordsOf: (queryKey: readonly unknown[], environmentId: string): boolean =>
    queryKey[0] === "cloud-provider-keys" && queryKey[3] === environmentId,
  signInRead: (records: readonly unknown[], opening: string) =>
    ["cloud-provider-sign-in-read", records, opening] as const,
  change: (
    viewerId: string,
    identityGeneration: number,
    environmentId: string,
    providerId: string,
  ) =>
    [
      "cloud-provider-key-change",
      viewerId,
      identityGeneration,
      environmentId,
      providerId,
    ] as const,
};
