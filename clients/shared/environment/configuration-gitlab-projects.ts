import {
  gitlabLinkResponseReaderSchema,
  gitlabProjectChoicesResponseReaderSchema,
  gitlabProjectSearchResponseReaderSchema,
  gitlabProjectsChangedReaderSchema,
  gitlabProjectsLeftResponseReaderSchema,
  gitlabProjectsResponseReaderSchema,
  gitlabProjectsSaveResponseReaderSchema,
  type GitlabFoundProject,
  type GitlabLinkResponse,
  type GitlabProjectChoicesResponse,
  type GitlabProjectSearchBody,
  type GitlabProjectsChanged,
  type GitlabProjectsLeftResponse,
  type GitlabProjectsResponse,
  type GitlabProjectsSaveBody,
  type GitlabProjectsSaveResponse,
} from "@traycer/protocol/environment/gitlab-projects";
import {
  EnvironmentCloudError,
  environmentPath,
  errorBodyCode,
  parseSettings,
  postSettingsRead,
  sendSettings,
  SETTINGS_REFUSED_MESSAGE,
  settingsRefusal,
  type EnvironmentAnswer,
  type EnvironmentCloud,
} from "./environment-cloud";

/**
 * `revision_conflict`: the connection changed, or the list the save names is
 * no longer the offered one. `connector_sign_in_required`: the connection
 * needs a new Connect before its projects can be read or changed.
 */
type GitlabProjectsRefusalCode =
  | "revision_conflict"
  | "connector_sign_in_required";

/** A refusal its caller answers itself instead of showing a failure. */
export class GitlabProjectsRefusal extends EnvironmentCloudError {
  constructor(
    readonly code: GitlabProjectsRefusalCode,
    /** The list as somebody else left it, from a server that sends it. */
    readonly changed: GitlabProjectsChanged | null,
  ) {
    super("invalid", SETTINGS_REFUSED_MESSAGE);
    this.name = "GitlabProjectsRefusal";
  }
}

function gitlabPath(environmentId: string): string {
  return `${environmentPath(environmentId)}/connector-services/gitlab`;
}

function projectsPath(environmentId: string): string {
  return `${gitlabPath(environmentId)}/projects`;
}

function refuse(
  answer: EnvironmentAnswer,
  codes: readonly GitlabProjectsRefusalCode[],
): void {
  if (answer.status !== 409) return;
  const code = errorBodyCode(answer.body);
  const known = codes.find((candidate) => candidate === code);
  if (known === undefined) return;
  const changed = gitlabProjectsChangedReaderSchema.safeParse(answer.body);
  throw new GitlabProjectsRefusal(known, changed.success ? changed.data : null);
}

/** How many projects are on. Null from a server that has no such read. */
export async function readGitlabProjects(
  cloud: EnvironmentCloud,
  environmentId: string,
): Promise<GitlabProjectsResponse | null> {
  const answer = await sendSettings(
    cloud,
    "GET",
    projectsPath(environmentId),
    null,
  );
  if (answer.status === 404) return null;
  return parseSettings(answer, gitlabProjectsResponseReaderSchema);
}

/** The projects a save may name, with the ones that are on ticked. */
export async function readGitlabProjectChoices(
  cloud: EnvironmentCloud,
  environmentId: string,
): Promise<GitlabProjectChoicesResponse> {
  const answer = await sendSettings(
    cloud,
    "GET",
    `${projectsPath(environmentId)}/choices`,
    null,
  );
  refuse(answer, ["connector_sign_in_required"]);
  return parseSettings(answer, gitlabProjectChoicesResponseReaderSchema);
}

/**
 * Projects that the list leaves out and whose path contains the text. Null when
 * this list can't be searched: the server has no search, answers something
 * unknown or no longer knows the list.
 */
export async function searchGitlabProjects(
  cloud: EnvironmentCloud,
  environmentId: string,
  body: GitlabProjectSearchBody,
  signal: AbortSignal,
): Promise<readonly GitlabFoundProject[] | null> {
  const answer = await postSettingsRead(
    cloud,
    `${projectsPath(environmentId)}/choices/search`,
    body,
    signal,
  );
  // 409: the list this names is over, so no other search of it finds anything.
  if (answer.status === 404 || answer.status === 409) return null;
  if (answer.status !== 200) throw settingsRefusal(answer);
  const found = gitlabProjectSearchResponseReaderSchema.safeParse(answer.body);
  return found.success ? found.data.projects : null;
}

/**
 * Answers the count the save leaves on, or which projects are still in use when
 * it has to be agreed to first. The handle goes back as it was read
 * and the server checks the body, so a list a later server offers can still
 * be saved.
 */
export async function saveGitlabProjects(
  cloud: EnvironmentCloud,
  environmentId: string,
  save: GitlabProjectsSaveBody,
): Promise<GitlabProjectsSaveResponse> {
  const answer = await sendSettings(
    cloud,
    "POST",
    projectsPath(environmentId),
    save,
  );
  if (!cloud.onOriginSignIn())
    throw new EnvironmentCloudError("no_response", SETTINGS_REFUSED_MESSAGE);
  refuse(answer, ["revision_conflict", "connector_sign_in_required"]);
  return parseSettings(answer, gitlabProjectsSaveResponseReaderSchema);
}

/**
 * `retry` asks GitLab again for a refused or a stopped project, `drop` takes a
 * refused one off. Both answer the projects as they are then.
 */
export async function changeGitlabProject(
  cloud: EnvironmentCloud,
  environmentId: string,
  action: "retry" | "drop",
  id: string,
): Promise<GitlabProjectsResponse> {
  const answer = await sendSettings(
    cloud,
    "POST",
    `${projectsPath(environmentId)}/${action}`,
    { id },
  );
  refuse(answer, ["connector_sign_in_required"]);
  return parseSettings(answer, gitlabProjectsResponseReaderSchema);
}

/** One page, from 1, of the projects the connection has no room for. */
export async function readGitlabProjectsLeft(
  cloud: EnvironmentCloud,
  environmentId: string,
  page: number,
  search: string | null,
): Promise<GitlabProjectsLeftResponse> {
  const query = new URLSearchParams({ page: String(page) });
  if (search !== null) query.set("search", search);
  const answer = await sendSettings(
    cloud,
    "GET",
    `${projectsPath(environmentId)}/left?${query.toString()}`,
    null,
  );
  return parseSettings(answer, gitlabProjectsLeftResponseReaderSchema);
}

/** The caller's own linked GitLab username. Null without a link, and from a
 * server that has no such read. */
export async function readGitlabLink(
  cloud: EnvironmentCloud,
  environmentId: string,
): Promise<GitlabLinkResponse | null> {
  const answer = await sendSettings(
    cloud,
    "GET",
    `${gitlabPath(environmentId)}/link`,
    null,
  );
  if (answer.status === 404) return null;
  const link = parseSettings(answer, gitlabLinkResponseReaderSchema);
  return link.linked ? link : null;
}

export async function removeGitlabLink(
  cloud: EnvironmentCloud,
  environmentId: string,
): Promise<void> {
  const answer = await sendSettings(
    cloud,
    "DELETE",
    `${gitlabPath(environmentId)}/link`,
    null,
  );
  parseSettings(answer, gitlabLinkResponseReaderSchema);
}
