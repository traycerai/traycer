import type { z } from "zod";
import {
  GITHUB_ACCOUNT_LIST_CAPABILITY,
  GITHUB_CONNECT_CAPABILITY,
  type GithubSignIn,
} from "@traycer/protocol/environment/connector-installs";
import {
  githubAccountConnectBodySchema,
  githubAccountConnectResponseReaderSchema,
  githubAccountListReaderSchema,
  githubAccountsCloseResponseReaderSchema,
  githubRepositoryNamesReaderSchema,
  githubRepositoryReachReaderSchema,
  githubSignInUnlinkResponseReaderSchema,
  githubSignInVersionBodySchema,
  githubUnlinkLossReaderSchema,
  type GithubAccountConnectBody,
  type GithubAccountConnectResponse,
  type GithubAccountList,
  type GithubRepositoryNames,
  type GithubRepositoryReach,
  type GithubUnlinkLoss,
} from "@traycer/protocol/environment/github-accounts";
import {
  EnvironmentCloudError,
  environmentPath,
  errorBodyCode,
  isSuccess,
  parseSettings,
  postSettingsWithCapabilities,
  readSettings,
  settingsRefusal,
  SETTINGS_REFUSED_MESSAGE,
  type EnvironmentAnswer,
  type EnvironmentCloud,
  type EnvironmentErrorKind,
} from "./environment-cloud";

/** What this app says it can do wherever GitHub's accounts are read or changed. */
export const GITHUB_CAPABILITIES: readonly string[] = [
  GITHUB_CONNECT_CAPABILITY,
  GITHUB_ACCOUNT_LIST_CAPABILITY,
];

/** Why GitHub's accounts refused: `githubAccountRefusalSchema`, or a later code. */
export class GithubAccountRefused extends EnvironmentCloudError {
  constructor(
    kind: EnvironmentErrorKind,
    readonly code: string,
  ) {
    super(kind, SETTINGS_REFUSED_MESSAGE);
    this.name = "GithubAccountRefused";
  }
}

function githubPath(environmentId: string, rest: string): string {
  return `${environmentPath(environmentId)}/connector-installs/github/${rest}`;
}

function answered<T>(
  cloud: EnvironmentCloud,
  answer: EnvironmentAnswer,
  schema: z.ZodType<T>,
): T {
  if (!cloud.onOriginSignIn())
    throw new EnvironmentCloudError("no_response", SETTINGS_REFUSED_MESSAGE);
  if (!isSuccess(answer)) {
    const code = errorBodyCode(answer.body);
    if (code !== null)
      throw new GithubAccountRefused(settingsRefusal(answer).kind, code);
  }
  return parseSettings(answer, schema);
}

async function read<T>(
  cloud: EnvironmentCloud,
  path: string,
  schema: z.ZodType<T>,
  signal: AbortSignal | null,
): Promise<T> {
  return answered(
    cloud,
    await readSettings(cloud, path, GITHUB_CAPABILITIES, signal),
    schema,
  );
}

async function write<Body, T>(
  cloud: EnvironmentCloud,
  path: string,
  body: Body,
  bodySchema: z.ZodType<Body>,
  schema: z.ZodType<T>,
): Promise<T> {
  const input = bodySchema.safeParse(body);
  if (!input.success)
    throw new EnvironmentCloudError("invalid", SETTINGS_REFUSED_MESSAGE);
  return answered(
    cloud,
    await postSettingsWithCapabilities(
      cloud,
      path,
      input.data,
      GITHUB_CAPABILITIES,
    ),
    schema,
  );
}

/** The accounts the viewer's own GitHub user reaches. */
export function readGithubAccounts(
  cloud: EnvironmentCloud,
  environmentId: string,
  signal: AbortSignal,
): Promise<GithubAccountList> {
  return read(
    cloud,
    githubPath(environmentId, "accounts"),
    githubAccountListReaderSchema,
    signal,
  );
}

export function readGithubRepositoryNames(
  cloud: EnvironmentCloud,
  environmentId: string,
  installationId: string,
  signal: AbortSignal,
): Promise<GithubRepositoryNames> {
  return read(
    cloud,
    githubPath(
      environmentId,
      `accounts/${encodeURIComponent(installationId)}/repositories`,
    ),
    githubRepositoryNamesReaderSchema,
    signal,
  );
}

/** Whether the environment's bots reach the repository on GitHub. */
export function readGithubRepositoryReach(
  cloud: EnvironmentCloud,
  environmentId: string,
  repository: { readonly owner: string; readonly name: string },
  signal: AbortSignal,
): Promise<GithubRepositoryReach> {
  const { owner, name } = repository;
  return read(
    cloud,
    githubPath(
      environmentId,
      `reach/${encodeURIComponent(owner)}/${encodeURIComponent(name)}`,
    ),
    githubRepositoryReachReaderSchema,
    signal,
  );
}

/** What this environment loses once the viewer unlinks their GitHub user. */
export function readGithubUnlinkLoss(
  cloud: EnvironmentCloud,
  environmentId: string,
): Promise<GithubUnlinkLoss> {
  return read(
    cloud,
    githubPath(environmentId, "sign-in/loss"),
    githubUnlinkLossReaderSchema,
    null,
  );
}

export function connectGithubAccount(
  cloud: EnvironmentCloud,
  environmentId: string,
  body: GithubAccountConnectBody,
): Promise<GithubAccountConnectResponse> {
  return write(
    cloud,
    githubPath(environmentId, "accounts/connect"),
    body,
    githubAccountConnectBodySchema,
    githubAccountConnectResponseReaderSchema,
  );
}

/** Forgets a GitHub user that was signed in for the list and used nowhere. */
export async function closeGithubAccounts(
  cloud: EnvironmentCloud,
  environmentId: string,
  version: GithubSignIn["version"],
): Promise<void> {
  await write(
    cloud,
    githubPath(environmentId, "accounts/close"),
    { version },
    githubSignInVersionBodySchema,
    githubAccountsCloseResponseReaderSchema,
  );
}

/** Ends the viewer's GitHub user in this environment, and in no other. */
export async function unlinkGithubSignIn(
  cloud: EnvironmentCloud,
  environmentId: string,
  version: GithubSignIn["version"],
): Promise<void> {
  await write(
    cloud,
    githubPath(environmentId, "sign-in/unlink"),
    { version },
    githubSignInVersionBodySchema,
    githubSignInUnlinkResponseReaderSchema,
  );
}
