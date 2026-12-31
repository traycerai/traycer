import { z } from "zod";
import { listConfigurationConnectors } from "@traycer-clients/shared/environment/configuration-connectors";
import {
  environmentPath,
  errorBodyCode,
  parseSettings,
  readSettings,
  type EnvironmentCloud,
} from "@traycer-clients/shared/environment/environment-cloud";
import type { SandboxSetupRepository } from "@/components/sandbox-setup/sandbox-setup-account";

const installationsSchema = z.object({
  installations: z.array(
    z.object({
      installationId: z.string().min(1),
      accountLogin: z.string().min(1),
      suspended: z.boolean(),
    }),
  ),
});

const repositoriesSchema = z.object({
  repositories: z.array(
    z.object({ fullName: z.string().regex(/^[^/]+\/[^/]+$/) }),
  ),
  nextPage: z.int().positive().nullable(),
});

export interface GithubRepositoryCursor {
  /** The installations still to read, the one being read first. */
  readonly installations: readonly string[];
  readonly page: number;
}

export interface GithubRepositoryPage {
  /** False while the viewer has no GitHub account linked. */
  readonly linked: boolean;
  /** Spelled as GitHub spells them. */
  readonly repositories: readonly SandboxSetupRepository[];
  readonly next: GithubRepositoryCursor | null;
}

/**
 * One page of the repositories the viewer's own GitHub link reaches in the
 * GitHub accounts connected to this environment. A null `cursor` is the first
 * page. Nothing outside this function knows where the list comes from.
 */
export async function readGithubRepositoryPage(
  cloud: EnvironmentCloud,
  environmentId: string,
  cursor: GithubRepositoryCursor | null,
  signal: AbortSignal,
): Promise<GithubRepositoryPage> {
  const installations =
    cursor === null
      ? await connectedInstallations(cloud, environmentId, signal)
      : cursor.installations;
  if (installations === null)
    return { linked: false, repositories: [], next: null };
  if (installations.length === 0)
    return { linked: true, repositories: [], next: null };
  const [installation, ...later] = installations;
  const { repositories, nextPage } = parseSettings(
    await readSettings(
      cloud,
      `${installationsPath(environmentId)}/${encodeURIComponent(installation)}/repositories?page=${cursor?.page ?? 1}`,
      [],
      signal,
    ),
    repositoriesSchema,
  );
  return {
    linked: true,
    repositories: repositories.map(({ fullName }) => {
      const [owner, repo] = fullName.split("/");
      return { owner, repo };
    }),
    next: nextCursor(installations, later, nextPage),
  };
}

function nextCursor(
  installations: readonly string[],
  later: readonly string[],
  nextPage: number | null,
): GithubRepositoryCursor | null {
  if (nextPage !== null) return { installations, page: nextPage };
  return later.length === 0 ? null : { installations: later, page: 1 };
}

function installationsPath(environmentId: string): string {
  return `${environmentPath(environmentId)}/secrets/github/installations`;
}

/** Null while the viewer has no GitHub account linked. */
async function connectedInstallations(
  cloud: EnvironmentCloud,
  environmentId: string,
  signal: AbortSignal,
): Promise<readonly string[] | null> {
  const [answer, { connectors }] = await Promise.all([
    readSettings(cloud, installationsPath(environmentId), [], signal),
    listConfigurationConnectors(cloud, environmentId),
  ]);
  if (
    answer.status === 403 &&
    errorBodyCode(answer.body) === "github_link_inactive"
  )
    return null;
  const connected = new Set(
    connectors.flatMap((connector) =>
      "github" in connector
        ? connector.github.accounts.flatMap(({ accountLogin, status }) =>
            accountLogin === null || status !== "connected"
              ? []
              : [accountLogin.toLowerCase()],
          )
        : [],
    ),
  );
  return parseSettings(answer, installationsSchema)
    .installations.filter(
      ({ accountLogin, suspended }) =>
        !suspended && connected.has(accountLogin.toLowerCase()),
    )
    .map(({ installationId }) => installationId);
}
