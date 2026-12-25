import type { QueryClient, QueryFilters } from "@tanstack/react-query";
import {
  closeGithubAccounts,
  connectGithubAccount,
  GithubAccountRefused,
  unlinkGithubSignIn,
} from "@traycer-clients/shared/environment/configuration-github-accounts";
import {
  prepareConnectorReturn,
  requireConnectorReturnCapability,
  startConnectorReturn,
} from "@traycer-clients/shared/environment/configuration-connector-returns";
import {
  EnvironmentCloudError,
  type EnvironmentCloud,
} from "@traycer-clients/shared/environment/environment-cloud";
import {
  deriveCodeChallenge,
  generateCodeVerifier,
} from "@traycer-clients/shared/auth/pkce";
import type {
  GithubConnectorAccount,
  GithubConnectorSummary,
  GithubSignIn,
} from "@traycer/protocol/environment/connector-installs";
import { runConnectorOperation } from "@/components/settings/environment/connector-return-operation";
import {
  githubConnectedFor,
  githubSelection,
  readService,
} from "@/components/settings/environment/connector-selection";
import {
  closeGithubAccountList,
  dropGithubConnect,
  githubConnect,
  githubConnectAskers,
  githubListAskers,
  noteGithubConnect,
  type GithubAccountToConnect,
  type GithubListAsker,
} from "@/stores/settings/github-accounts-store";
import { environmentQueryKeys } from "@/lib/query-keys";
import { invalidateConfigurationReads } from "./environment-host-list-key";
import { connectorServicesScopeKey } from "./use-connector-services";
import { invalidateBotConnectorSettings } from "./use-direct-connector-action";

/** The sign-in and environment a GitHub operation belongs to, view or no view. */
export interface GithubOperationScope {
  readonly client: QueryClient;
  readonly cloud: EnvironmentCloud;
  readonly environmentId: string;
  readonly viewerId: string;
}

async function reread(client: QueryClient, scope: QueryFilters): Promise<void> {
  await client.cancelQueries(scope);
  await client.invalidateQueries(scope);
}

/** Reads GitHub's row again, and with `changed` everything that rests on it. */
export async function rereadGithub(
  { client, environmentId, viewerId }: GithubOperationScope,
  changed: boolean,
): Promise<void> {
  invalidateConfigurationReads(client, environmentId, [
    "environment.configuration.mcpServers.list",
    "environment.configuration.items",
  ]);
  if (changed) {
    void invalidateBotConnectorSettings(client);
    void reread(client, { queryKey: ["auth", "sandbox-grants"] });
    void reread(client, {
      queryKey: environmentQueryKeys.githubAccounts(environmentId, viewerId),
    });
  }
  await reread(client, {
    queryKey: connectorServicesScopeKey(environmentId, viewerId),
  });
}

function refusedCode(error: unknown): string {
  if (error instanceof GithubAccountRefused) return error.code;
  return error instanceof EnvironmentCloudError ? error.kind : "unknown";
}

/** Tells who waited for `account` that it is connected. */
export function tellGithubConnected(
  askers: readonly GithubListAsker[],
  account: GithubConnectorAccount,
): void {
  const { linkId, ownershipGeneration, revision, installKey } = account;
  if (installKey === null) return;
  for (const tell of askers)
    tell({
      kind: "connected",
      linkId,
      ownershipGeneration,
      revision,
      installKey,
    });
}

/** The account as the server has it connected now. Null while it hasn't. */
async function connectedNow(
  { cloud, environmentId }: GithubOperationScope,
  account: GithubAccountToConnect,
): Promise<GithubConnectorAccount | null> {
  const row = await readService(cloud, environmentId, "github").catch(
    () => undefined,
  );
  return row !== undefined && "github" in row
    ? githubConnectedFor(row.github.accounts, account)
    : null;
}

/**
 * Connects an account without a browser. It goes on when the view that asked
 * closes: how it stands is kept beside the row, not in the view. `others` are
 * told with everybody who waits for this account already.
 */
export function connectGithubAccountDirectly(
  scope: GithubOperationScope,
  account: GithubAccountToConnect,
  version: GithubSignIn["version"],
  others: readonly GithubListAsker[],
): Promise<void> {
  const { client, cloud, environmentId } = scope;
  const { installationId } = account;
  const before = githubConnect(environmentId, installationId);
  const askers = [
    ...new Set([
      ...githubListAskers(environmentId),
      ...(before === null ? [] : githubConnectAskers(before)),
      ...others,
    ]),
  ];
  const note = (code: string | null): void =>
    noteGithubConnect(environmentId, cloud, { ...account, code, askers });
  note(null);
  closeGithubAccountList(environmentId, cloud);
  return runConnectorOperation(client, async () => {
    try {
      const { githubLink } = await connectGithubAccount(cloud, environmentId, {
        installationId,
        version,
      });
      await rereadGithub(scope, true);
      dropGithubConnect(environmentId, cloud, installationId);
      for (const tell of askers) tell({ kind: "connected", ...githubLink });
    } catch (error) {
      if (!cloud.onOriginSignIn()) return;
      // Without an answer, the account may have been connected all the same.
      const [connected] = await Promise.all([
        error instanceof GithubAccountRefused
          ? null
          : connectedNow(scope, account),
        rereadGithub(scope, false),
      ]);
      if (!cloud.onOriginSignIn()) return;
      if (connected === null) {
        note(refusedCode(error));
        return;
      }
      await rereadGithub(scope, true);
      dropGithubConnect(environmentId, cloud, installationId);
      tellGithubConnected(askers, connected);
    }
  });
}

/** Closes the list, and forgets a sign-in made only to see it. */
export function cancelGithubAccountList(
  scope: GithubOperationScope,
  signIn: GithubSignIn | undefined,
): void {
  const { client, cloud, environmentId } = scope;
  closeGithubAccountList(environmentId, cloud);
  if (signIn === undefined || signIn.status === "linked") return;
  void runConnectorOperation(client, async () => {
    // The server ends an unused sign-in by itself when this doesn't reach it.
    await closeGithubAccounts(cloud, environmentId, signIn.version).catch(
      () => undefined,
    );
    if (cloud.onOriginSignIn()) await rereadGithub(scope, false);
  });
}

export async function unlinkGithubUser(
  scope: GithubOperationScope,
  version: GithubSignIn["version"],
): Promise<void> {
  await orReread(scope, () =>
    unlinkGithubSignIn(scope.cloud, scope.environmentId, version),
  );
  await rereadGithub(scope, true);
}

/**
 * Reads the row again when a request about its GitHub user fails: the user or
 * its version may have moved, and the next press must name the present one.
 */
export async function orReread<T>(
  scope: GithubOperationScope,
  request: () => Promise<T>,
): Promise<T> {
  try {
    return await request();
  } catch (error) {
    if (scope.cloud.onOriginSignIn()) await rereadGithub(scope, false);
    throw error;
  }
}

/**
 * Sends the browser through GitHub's "which user" page to an account's
 * settings, which open for one GitHub user only. The server ends the attempt
 * once the browser is there, so none is kept here.
 */
export async function lookAtGithubAccount(
  { cloud, environmentId }: GithubOperationScope,
  row: GithubConnectorSummary,
  account: {
    readonly accountLogin: string | null;
    readonly linkId: string | null;
  },
  openLaunch: (nonce: string, current: () => boolean) => Promise<boolean>,
): Promise<void> {
  const { accountLogin, linkId } = account;
  const selection = githubSelection(
    row,
    await readService(cloud, environmentId, "github"),
    {
      trip: "look",
      ...(accountLogin !== null && { accountLogin }),
      ...(linkId !== null && { linkId }),
    },
  );
  const admission = await requireConnectorReturnCapability(
    cloud,
    environmentId,
    "github",
    true,
    "github",
  );
  const verifier = generateCodeVerifier();
  const attemptId = crypto.randomUUID();
  await prepareConnectorReturn(admission, {
    attemptId,
    challenge: await deriveCodeChallenge(verifier),
    scheme: null,
    purpose: "install",
    selection,
  });
  const { result } = await startConnectorReturn(admission, {
    attemptId,
    verifier,
  });
  if (
    result.kind !== "authorize" ||
    !(await openLaunch(result.launchNonce, () => cloud.onOriginSignIn()))
  )
    throw new Error("GitHub's page did not open.");
}
