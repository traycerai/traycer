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
      readonly turnOnCount: number;
    },
  ) =>
    [
      ...sandboxSetupQueryKeys.environment(userId, input.target.environmentId),
      auth,
      "offer",
      input,
    ] as const,
  /** Outside `environment`: a setup write does not read GitHub again. */
  githubRepositories: (
    auth: object | null,
    userId: string | null,
    environmentId: string,
  ) =>
    ["sandbox-setup-github-repositories", userId, environmentId, auth] as const,
  action: (environmentId: string | null, action: string) =>
    ["mutation", "sandbox-setup", environmentId, action] as const,
  recordTaskStarted: () =>
    ["mutation", "sandbox-setup", "record-task-started"] as const,
  versionAction: (
    environmentId: string,
    userId: string | null,
    versionId: string | null,
    turnOnCount: number,
  ) =>
    [
      "mutation",
      "sandbox-setup",
      environmentId,
      "version",
      userId,
      versionId,
      turnOnCount,
    ] as const,
};
