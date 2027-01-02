import type { DiscordAdminLinkCreate } from "@traycer/protocol/environment/connector-discord-pages";

export const environmentQueryKeys = {
  /** Where an environment's sandboxes may connect. */
  networkRules: (environmentId: string, viewerId: string) =>
    ["environment", "network-rules", environmentId, viewerId] as const,
  gitlabProjectChoices: (environmentId: string, viewerId: string) =>
    ["environment", "gitlab-project-choices", environmentId, viewerId] as const,
  gitlabProjectsLeft: (
    environmentId: string,
    viewerId: string,
    search: string | null,
  ) =>
    [
      "environment",
      "gitlab-projects-left",
      environmentId,
      viewerId,
      search,
    ] as const,
  /** The person's own GitLab account in an environment. */
  gitlabLink: (environmentId: string, viewerId: string) =>
    ["environment", "gitlab-link", environmentId, viewerId] as const,
  removalPreviews: (environmentId: string) =>
    ["environment", "members", "removal-preview", environmentId] as const,
  removalPreview: (environmentId: string, userId: string, viewerId: string) =>
    [
      "environment",
      "members",
      "removal-preview",
      environmentId,
      userId,
      viewerId,
    ] as const,
  /** Everything read with the viewer's own GitHub user in an environment. */
  githubAccounts: (environmentId: string, viewerId: string) =>
    ["environment", "github-accounts", environmentId, viewerId] as const,
  githubAccountList: (environmentId: string, viewerId: string) =>
    [
      ...environmentQueryKeys.githubAccounts(environmentId, viewerId),
      "list",
    ] as const,
  githubRepositoryReach: (
    environmentId: string,
    viewerId: string,
    repository: { readonly owner: string; readonly name: string },
  ) =>
    [
      ...environmentQueryKeys.githubAccounts(environmentId, viewerId),
      "reach",
      repository.owner,
      repository.name,
    ] as const,
  githubRepositoryNames: (
    environmentId: string,
    viewerId: string,
    installationId: string,
  ) =>
    [
      ...environmentQueryKeys.githubAccounts(environmentId, viewerId),
      "repositories",
      installationId,
    ] as const,
  /** What to send to a Discord server's admin, for one bot that waits. */
  discordAdminMessage: (viewerId: string, waiting: DiscordAdminLinkCreate) =>
    [
      "environment",
      "discord-admin-message",
      viewerId,
      waiting.environmentId,
      waiting.waitingId,
      waiting.botName,
    ] as const,
  /** The person's own Discord account in one environment. */
  discordAccount: (viewerId: string, environmentId: string | null) =>
    ["environment", "discord-account", viewerId, environmentId] as const,
  personalForMove: (viewerId: string) =>
    ["environment", "move", "personal", viewerId] as const,
  /**
   * authn's listing of `hostId` in `environmentId`, as a save on that host
   * reads it in one editor session.
   */
  settingsSaveHost: (
    environmentId: string,
    hostId: string,
    viewerId: string,
    session: string,
  ) =>
    [
      "environment",
      "settings-save",
      "host",
      environmentId,
      hostId,
      viewerId,
      session,
    ] as const,
  settingsSaveItems: (
    environmentId: string,
    kind: string,
    viewerId: string,
    session: string,
  ) =>
    [
      "environment",
      "settings-save",
      "items",
      environmentId,
      kind,
      viewerId,
      session,
    ] as const,
};
