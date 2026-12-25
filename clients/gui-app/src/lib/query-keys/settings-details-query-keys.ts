import type { DetailsSubject } from "@/lib/settings-details-entry";

export const settingsDetailsQueryKeys = {
  all: () => ["settings-details"] as const,
  entry: (
    hostId: string | null,
    subject: DetailsSubject,
    viewerUserId: string,
  ) => ["settings-details", hostId, subject, viewerUserId] as const,
  export: (subject: DetailsSubject) =>
    ["settings-details-export", subject] as const,
  secretCapabilities: (environmentId: string, viewerUserId: string) =>
    ["settings-secrets-capabilities", environmentId, viewerUserId] as const,
  secretAccessListsOf: (environmentId: string) =>
    ["settings-secrets-access-list", environmentId] as const,
  secretAccessList: (environmentId: string, viewerUserId: string) =>
    ["settings-secrets-access-list", environmentId, viewerUserId] as const,
};

export const settingsDetailsMutationKeys = {
  secretCreate: () => ["environment.secrets.create"] as const,
  secretValueCreate: () => ["environment.secrets.values.create"] as const,
  secretAccessSave: () => ["environment.secrets.access.put"] as const,
  secretDestroy: () => ["environment.secrets.destroy"] as const,
  secretsRemove: () => ["environment.secrets.remove"] as const,
  // Details' Retry of a removal: the versions read, then Remove again.
  secretRemovalRetry: () =>
    ["environment.secrets.destroy", "removal-retry"] as const,
  secretReplaceValue: () => ["environment.secrets.replaceValue"] as const,
  secretUndo: () => ["environment.secrets.undo"] as const,
  secretVersionsRead: () => ["environment.secrets.versions"] as const,
  secretVerify: () => ["environment.secrets.verify"] as const,
  // The Add dialog's Verify, of a value typed but not saved.
  secretVerifyCandidate: () =>
    ["environment.secrets.verify", "candidate"] as const,
};
