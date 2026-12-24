import {
  gitlabProjectChoicesResponseReaderSchema,
  gitlabProjectSearchResponseReaderSchema,
  gitlabProjectsResponseReaderSchema,
  gitlabProjectsSaveResponseReaderSchema,
  type GitlabFoundProject,
  type GitlabProjectChoicesResponse,
  type GitlabProjectSearchBody,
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
  constructor(readonly code: GitlabProjectsRefusalCode) {
    super("invalid", SETTINGS_REFUSED_MESSAGE);
    this.name = "GitlabProjectsRefusal";
  }
}

function projectsPath(environmentId: string): string {
  return `${environmentPath(environmentId)}/connector-services/gitlab/projects`;
}

function refuse(
  answer: EnvironmentAnswer,
  codes: readonly GitlabProjectsRefusalCode[],
): void {
  if (answer.status !== 409) return;
  const code = errorBodyCode(answer.body);
  const known = codes.find((candidate) => candidate === code);
  if (known !== undefined) throw new GitlabProjectsRefusal(known);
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
