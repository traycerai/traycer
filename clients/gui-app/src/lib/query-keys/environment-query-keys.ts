export const environmentQueryKeys = {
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
  /** The person's own GitHub link, which belongs to no environment. */
  githubPersonLink: (viewerId: string) =>
    ["environment", "github-person-link", viewerId] as const,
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
