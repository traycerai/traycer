import { resolveHostSelector } from "@traycer/protocol/common/resolve-host-selector";
import { randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import {
  hostRpcRegistry,
  hostStreamRpcRegistry,
  type HostRpcRegistry,
} from "@traycer/protocol/host/registry";
import type { HostListItem } from "@traycer/protocol/host/host-status";
import type { AuthenticatedUser } from "@traycer/protocol/auth";
import { readLeaseBearer } from "@traycer-clients/shared/auth/bearer-source";
import type { EnvironmentCloud } from "@traycer-clients/shared/environment/environment-cloud";
import {
  type RemoteHostDirectoryEntry,
  fetchRegisteredHostsViaHttp,
  hostListItemToDirectoryEntry,
} from "@traycer-clients/shared/host-client/remote-fetcher";
import { NO_TRANSPORT_EVIDENCE } from "@traycer-clients/shared/host-selection/transport-evidence";
import {
  HostRequestAbortedError,
  type HostTransportEndpoint,
  type RequestOfMethod,
  type ResponseOfMethod,
} from "@traycer-clients/shared/host-transport/host-messenger";
import {
  createRemoteHostTransport,
  retireAllRemoteSessions,
} from "@traycer-clients/shared/host-transport/remote/index";
import { opensReleasedWay } from "@traycer-clients/shared/host-transport/released-sign-on";
import { confirmRowWithin } from "@traycer-clients/shared/host-transport/row-confirmation";
import { createCliStreamWebSocketFactory } from "./cli-websocket";
import { CLI_CLIENT_IDENTITY } from "../cli-version";
import { config } from "../config";
import { CliError, cliError, CLI_ERROR_CODES } from "../runner/errors";
import { createCliEnvironmentCloud } from "./cli-environment-cloud";
import { acquireCliSignIn } from "./cli-host-tokens";
import type { HostAuth } from "./host-auth";
import {
  callHostRpcAtResolvedEndpoint,
  hostRpcToCliError,
  isTransportFailureWithoutRefusal,
  resolveEndpoint,
  type HostRpcDispatch,
} from "./host-rpc";
import { storedSignInAsAuthnTakesIt } from "./sign-in-environments";

export const HOST_CONNECT_WAIT_MS = 45_000;
const HOST_POLL_MS = 1_000;

export interface TaskCloud {
  readonly authnBaseUrl: string;
  readonly user: AuthenticatedUser;
  readonly environment: EnvironmentCloud;
  bearer(): string;
  refreshSignIn(): Promise<
    "refreshed" | "not-own" | "rejected" | "unreachable"
  >;
}

export async function readTaskCloud(auth: HostAuth): Promise<TaskCloud> {
  const signed = await storedSignInAsAuthnTakesIt(auth, signInChanged);
  const { cloud, refreshSignIn } = createCliEnvironmentCloud(signed.auth, true);
  return {
    authnBaseUrl: signed.auth.authnBaseUrl,
    user: signed.user,
    environment: cloud,
    refreshSignIn,
    bearer: () => {
      if (!cloud.onOriginSignIn()) throw signInChanged();
      const token = cloud.bearer.getBearerToken();
      if (token === null || token.length === 0) throw signInChanged();
      return token;
    },
  };
}

function signInChanged() {
  return cliError({
    code: CLI_ERROR_CODES.AUTH_REJECTED,
    message: "traycer: sign in again with `traycer login`, then retry.",
    details: null,
    exitCode: 1,
  });
}

export async function readTaskHosts(
  cloud: TaskCloud,
): Promise<readonly HostListItem[]> {
  const sentBearer = cloud.bearer();
  let answer = await fetchRegisteredHostsViaHttp(
    cloud.authnBaseUrl,
    sentBearer,
  );
  const currentBearer = cloud.bearer();
  if (answer.kind === "unauthorized" && answer.status === 401) {
    const refresh =
      currentBearer === sentBearer ? await cloud.refreshSignIn() : "refreshed";
    if (refresh === "unreachable") {
      throw cliError({
        code: CLI_ERROR_CODES.AUTH_NETWORK,
        message: "traycer: couldn't read your computers. Try again.",
        details: null,
        exitCode: 1,
      });
    }
    if (refresh === "refreshed") {
      answer = await fetchRegisteredHostsViaHttp(
        cloud.authnBaseUrl,
        cloud.bearer(),
      );
      cloud.bearer();
    }
  }
  if (answer.kind === "unauthorized") throw signInChanged();
  if (answer.kind === "network-error") {
    throw cliError({
      code: CLI_ERROR_CODES.AUTH_NETWORK,
      message: "traycer: couldn't read your computers. Try again.",
      details: null,
      exitCode: 1,
    });
  }
  return answer.response.hosts;
}

export function selectTaskHost(
  hosts: readonly HostListItem[],
  requested: string,
): HostListItem {
  const selected = resolveHostSelector(hosts, requested);
  if (selected.kind === "missing") {
    throw cliError({
      code: CLI_ERROR_CODES.NOT_FOUND,
      message: "traycer: the requested computer isn't in your computer list.",
      details: null,
      exitCode: 1,
    });
  }
  if (selected.kind === "ambiguous") {
    const ids = selected.hostIds;
    const listedIds = ids.map((id) => JSON.stringify(id)).join(", ");
    throw cliError({
      code: CLI_ERROR_CODES.INVALID_ARGUMENT,
      message: `traycer: more than one computer has that name. Pass one of these IDs to --host: ${listedIds}.`,
      details: { hostIds: ids },
      exitCode: 1,
    });
  }
  return selected.host;
}

export async function waitForTaskHost(
  cloud: TaskCloud,
  hostId: string,
): Promise<HostListItem> {
  const deadline = Date.now() + HOST_CONNECT_WAIT_MS;
  while (Date.now() < deadline) {
    try {
      const row = (await readTaskHosts(cloud)).find(
        (host) => host.hostId === hostId,
      );
      if (row?.status.connectivity === "connectable") return row;
    } catch (error) {
      if (
        !(
          error instanceof CliError &&
          error.code === CLI_ERROR_CODES.AUTH_NETWORK
        )
      )
        throw error;
    }
    await delay(HOST_POLL_MS);
  }
  throw unreachableTaskHost();
}

export function unreachableTaskHost() {
  return cliError({
    code: CLI_ERROR_CODES.HOST_UNREACHABLE,
    message: "traycer: couldn't reach the requested computer.",
    details: null,
    exitCode: 1,
  });
}

type PlacementMethod =
  | "providers.list"
  | "epic.create"
  | "agent.listHarnessModels";

export interface TaskPlacement {
  readonly hostId: string;
  readonly sentFromHostId: string | null;
  readonly teamId: string | null;
  readonly createdBy: string;
  request<Method extends PlacementMethod>(
    method: Method,
    params: RequestOfMethod<HostRpcRegistry, Method>,
    dispatch: HostRpcDispatch,
  ): Promise<ResponseOfMethod<HostRpcRegistry, Method>>;
  close(): void;
}

export async function requestPlacedModelCatalog(
  target: TaskPlacement,
  params: RequestOfMethod<HostRpcRegistry, "agent.listHarnessModels">,
  dispatch: HostRpcDispatch,
): Promise<ResponseOfMethod<HostRpcRegistry, "agent.listHarnessModels">> {
  try {
    return await target.request("agent.listHarnessModels", params, dispatch);
  } catch (error) {
    if (isTransportFailureWithoutRefusal(error)) throw unreachableTaskHost();
    throw hostRpcToCliError(error);
  }
}

export function localTaskPlacement(
  endpoint: HostTransportEndpoint,
  auth: HostAuth,
  teamId: string | null,
  createdBy: string,
): TaskPlacement {
  return {
    hostId: endpoint.hostId,
    sentFromHostId: endpoint.hostId,
    teamId,
    createdBy,
    request: (method, params, dispatch) =>
      callHostRpcAtResolvedEndpoint(method, params, endpoint, auth, dispatch),
    close: () => undefined,
  };
}

export async function openTaskPlacement(
  cloud: TaskCloud,
  row: HostListItem,
): Promise<TaskPlacement> {
  const userId = cloud.user.user.id;
  // The directory includes team rows only for accepted team members.
  const teamId = row.owner?.kind === "team" ? row.owner.id : null;
  const auth = {
    authnBaseUrl: cloud.authnBaseUrl,
    userId,
    token: cloud.bearer(),
  };
  const local = await resolveEndpoint().catch(() => null);
  const createdBy =
    cloud.user.user.email ??
    cloud.user.user.name ??
    cloud.user.user.providerHandle;
  if (local?.hostId === row.hostId)
    return localTaskPlacement(local, auth, teamId, createdBy);

  const entry = hostListItemToDirectoryEntry(row, config.relayBaseUrl);
  const lifetime = new AbortController();
  const signIn = await acquireCliSignIn(auth, lifetime.signal);
  const hasSignIn = (): boolean => {
    try {
      return cloud.bearer() === readLeaseBearer(signIn.lease);
    } catch {
      return false;
    }
  };
  let liveEntry: RemoteHostDirectoryEntry | null = entry;
  const transport = createRemoteHostTransport({
    hostId: row.hostId,
    userId,
    relayAttachUrl: config.relayBaseUrl,
    authnBaseUrl: auth.authnBaseUrl,
    hostPublicKey: entry.publicKey,
    bearer: () => (hasSignIn() ? signIn.lease : null),
    cloudAuthorized: hasSignIn,
    hostTokens: signIn.tokens.remoteSource,
    opensReleasedWay: () =>
      liveEntry !== null && opensReleasedWay(liveEntry, userId),
    confirmRowBeforeSignIn: (attach) =>
      confirmRowWithin(async (stillWaiting) => {
        const current = (await readTaskHosts(cloud)).find(
          (host) => host.hostId === row.hostId,
        );
        if (!stillWaiting()) return;
        liveEntry =
          current === undefined
            ? null
            : hostListItemToDirectoryEntry(current, config.relayBaseUrl);
      }, attach),
    door: null,
    showsNobodySignedIn: false,
    onState: () => undefined,
    auth: null,
    clock: null,
    rpcRegistry: hostRpcRegistry,
    streamRegistry: hostStreamRpcRegistry,
    webSocketFactory: createCliStreamWebSocketFactory(),
    requestId: randomUUID,
    evidence: NO_TRANSPORT_EVIDENCE,
    clientIdentity: CLI_CLIENT_IDENTITY,
    proactiveWakeEligible: false,
  });
  if (transport === null) {
    signIn.dispose();
    throw unreachableTaskHost();
  }
  transport.session.start();
  return {
    hostId: row.hostId,
    sentFromHostId: local?.hostId ?? null,
    teamId,
    createdBy,
    request: (method, params, dispatch) => {
      if (!hasSignIn()) {
        return Promise.reject(
          new HostRequestAbortedError({
            method,
            message: "The sign-in changed before the request was sent.",
            requestId: randomUUID(),
            mayHaveDispatched: false,
          }),
        );
      }
      const abortSignal = AbortSignal.any([
        lifetime.signal,
        dispatch.signal ?? AbortSignal.timeout(HOST_CONNECT_WAIT_MS),
      ]);
      const options = {
        authority: { endpoint: entry, bearer: signIn.lease, abortSignal },
        idempotencyKey: dispatch.idempotencyKey,
        replayMustBeKeyed: false,
        requiredHostMethodVersion: dispatch.requiredHostMethodVersion,
      };
      return dispatch.responseTimeoutMs === null
        ? transport.messenger.request(method, params, options)
        : transport.messenger.requestWithResponseTimeout(
            method,
            params,
            dispatch.responseTimeoutMs,
            options,
          );
    },
    close: () => {
      lifetime.abort();
      transport.session.close();
      // This is the only remote session in the one-shot CLI process.
      retireAllRemoteSessions();
      signIn.dispose();
    },
  };
}
