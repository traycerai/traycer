import type {
  SandboxSetupRepository,
  SandboxSetupTarget,
} from "@/components/sandbox-setup/sandbox-setup-account";

export const sandboxSetupQueryKeys = {
  environment: (userId: string | null, environmentId: string | null) =>
    ["sandbox-setup", userId, environmentId] as const,
  settings: (
    auth: object | null,
    userId: string | null,
    target: SandboxSetupTarget | null,
  ) =>
    [
      ...sandboxSetupQueryKeys.environment(
        userId,
        target?.environmentId ?? null,
      ),
      auth,
      "settings",
      target?.os ?? null,
    ] as const,
  builds: (
    auth: object | null,
    userId: string | null,
    environmentId: string | null,
  ) =>
    [
      ...sandboxSetupQueryKeys.environment(userId, environmentId),
      auth,
      "builds",
    ] as const,
  version: (
    auth: object | null,
    userId: string | null,
    environmentId: string,
    versionId: string | null,
  ) =>
    [
      ...sandboxSetupQueryKeys.environment(userId, environmentId),
      auth,
      "version",
      versionId,
    ] as const,
  offer: (
    auth: object | null,
    userId: string | null,
    input: {
      readonly target: SandboxSetupTarget;
      readonly repository: SandboxSetupRepository;
      readonly findContinuable: boolean;
    },
  ) =>
    [
      ...sandboxSetupQueryKeys.environment(userId, input.target.environmentId),
      auth,
      "offer",
      input,
    ] as const,
  action: (environmentId: string, action: string) =>
    ["mutation", "sandbox-setup", environmentId, action] as const,
  targetAction: (
    environmentId: string,
    userId: string | null,
    action: "start" | "version",
    target: readonly (string | number | null)[],
  ) =>
    [
      "mutation",
      "sandbox-setup",
      environmentId,
      action,
      userId,
      ...target,
    ] as const,
};
