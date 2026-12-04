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
import {
  readLeaseBearer,
  type BearerLease,
} from "@traycer-clients/shared/auth/bearer-source";
import type { EnvironmentCloud } from "@traycer-clients/shared/environment/environment-cloud";
import {
  type RemoteHostDirectoryEntry,
  fetchRegisteredHostsViaHttp,
  fetchRegisteredHostsViaHttpWithSignal,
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
  markWroteNoRequest,
  resolveEndpoint,
  type HostRpcDispatch,
} from "./host-rpc";
import { storedSignInAsAuthnTakesItGuarded } from "./sign-in-environments";

export const HOST_CONNECT_WAIT_MS = 45_000;
const HOST_POLL_MS = 1_000;

export interface TaskCloud {
  readonly authnBaseUrl: string;
  readonly user: AuthenticatedUser;
  readonly environment: EnvironmentCloud;
  bearer(): string;
  bearerState():
    | { readonly kind: "valid"; readonly token: string }
    | { readonly kind: "transient" | "lost" };
  synchronize(): Promise<"valid" | "transient" | "lost">;
  accountPresent(): boolean;
  accountStable(): boolean;
  bindLease(lease: BearerLease): void;
  refreshSignIn(
    refused: string,
    signal: AbortSignal,
    stillNeeded: () => boolean,
  ): Promise<
    "refreshed" | "pending" | "adopted" | "not-own" | "rejected" | "unreachable"
  >;
}

export async function readTaskCloud(auth: HostAuth): Promise<TaskCloud> {
  const initial = createCliEnvironmentCloud(auth, true);
  const state = await initial.synchronizeTask();
  if (state === "lost") throw signInChanged();
  if (state === "transient") throw signInUnavailable();
  const bearer = initial.bearerState();
  if (bearer.kind !== "valid") {
    if (bearer.kind === "lost") throw signInChanged();
    throw signInUnavailable();
  }
  const signed = await storedSignInAsAuthnTakesItGuarded(
    { ...auth, token: bearer.token },
    signInChanged,
    (candidate) => {
      const current = initial.candidateState(candidate.token);
      if (candidate.userId !== auth.userId || current === "lost")
        throw signInChanged();
      if (current === "transient") throw signInUnavailable();
    },
  );
  if (signed.user.user.id !== auth.userId) throw signInChanged();
  const {
    cloud,
    refreshSignIn,
    synchronizeTask,
    bindLease,
    accountPresent,
    accountStable,
    bearerState,
  } = createCliEnvironmentCloud(signed.auth, true);
  return {
    authnBaseUrl: signed.auth.authnBaseUrl,
    user: signed.user,
    environment: cloud,
    refreshSignIn,
    synchronize: synchronizeTask,
    bindLease,
    accountPresent,
    accountStable,
    bearerState,
    bearer: () => {
      if (!cloud.onOriginSignIn()) throw signInChanged();
      const token = cloud.bearer.getBearerToken();
      if (token === null || token.length === 0) throw signInChanged();
      return token;
    },
  };
}

export async function checkedTaskBearer(cloud: TaskCloud): Promise<string> {
  const state = await cloud.synchronize();
  if (state === "lost") throw signInChanged();
  if (state === "transient") throw signInUnavailable();
  const bearer = cloud.bearerState();
  if (bearer.kind === "valid") return bearer.token;
  if (bearer.kind === "lost") throw signInChanged();
  throw signInUnavailable();
}

function signInUnavailable() {
  return cliError({
    code: CLI_ERROR_CODES.AUTH_NETWORK,
    message: "traycer: couldn't read your computers. Try again.",
    details: null,
    exitCode: 1,
  });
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
  return readTaskHostsWithin(cloud, null);
}

async function readTaskHostsWithin(
  cloud: TaskCloud,
  signal: AbortSignal | null,
): Promise<readonly HostListItem[]> {
  const fetchHosts = (token: string) =>
    signal === null
      ? fetchRegisteredHostsViaHttp(cloud.authnBaseUrl, token)
      : fetchRegisteredHostsViaHttpWithSignal(
          cloud.authnBaseUrl,
          token,
          signal,
        );
  await checkedTaskBearer(cloud);
  const firstBearer = cloud.bearerState();
  if (firstBearer.kind !== "valid") {
    if (firstBearer.kind === "lost") throw signInChanged();
    throw signInUnavailable();
  }
  const sentBearer = firstBearer.token;
  let answer = await fetchHosts(sentBearer);
  const currentBearer = await checkedTaskBearer(cloud);
  if (answer.kind === "unauthorized" && answer.status === 401) {
    const refresh =
      currentBearer === sentBearer
        ? await cloud.refreshSignIn(
            sentBearer,
            signal ?? new AbortController().signal,
            () => signal?.aborted !== true,
          )
        : "refreshed";
    if (refresh === "not-own") throw signInChanged();
    const verifiedBearer = await checkedTaskBearer(cloud);
    if (
      verifiedBearer !== sentBearer ||
      refresh === "refreshed" ||
      refresh === "adopted"
    ) {
      const finalBearer = cloud.bearerState();
      if (finalBearer.kind !== "valid") {
        if (finalBearer.kind === "lost") throw signInChanged();
        throw signInUnavailable();
      }
      const retriedBearer = finalBearer.token;
      if (retriedBearer === sentBearer) throw signInUnavailable();
      answer = await fetchHosts(retriedBearer);
      const afterRetry = await checkedTaskBearer(cloud);
      if (
        answer.kind === "unauthorized" &&
        answer.status === 401 &&
        afterRetry !== retriedBearer
      )
        answer = { kind: "network-error" };
    } else if (refresh === "unreachable" || refresh === "pending") {
      throw signInUnavailable();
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
  const signal = AbortSignal.timeout(HOST_CONNECT_WAIT_MS);
  while (Date.now() < deadline) {
    try {
      const row = (await readTaskHostsWithin(cloud, signal)).find(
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
    token: await checkedTaskBearer(cloud),
  };
  const local = await resolveEndpoint().catch(() => null);
  const createdBy =
    cloud.user.user.email ??
    cloud.user.user.name ??
    cloud.user.user.providerHandle;
  if (local?.hostId === row.hostId) {
    const placement = localTaskPlacement(local, auth, teamId, createdBy);
    return {
      ...placement,
      request: async (method, params, dispatch) => {
        let token: string;
        try {
          token = await checkedTaskBearer(cloud);
        } catch (error) {
          throw markWroteNoRequest(error);
        }
        return callHostRpcAtResolvedEndpoint(
          method,
          params,
          local,
          {
            ...auth,
            token,
          },
          dispatch,
        );
      },
    };
  }

  const entry = hostListItemToDirectoryEntry(row, config.relayBaseUrl);
  const lifetime = new AbortController();
  const signIn = await acquireCliSignIn(auth, lifetime.signal);
  try {
    await checkedTaskBearer(cloud);
    cloud.bindLease(signIn.lease);
  } catch (error) {
    lifetime.abort();
    signIn.dispose();
    throw error;
  }
  const hasSignIn = (): boolean => {
    const present =
      !lifetime.signal.aborted &&
      cloud.accountPresent() &&
      readLeaseBearer(signIn.lease) !== null;
    if (!present) lifetime.abort();
    return present;
  };
  let liveEntry: RemoteHostDirectoryEntry | null = entry;
  const transport = createRemoteHostTransport({
    hostId: row.hostId,
    userId,
    relayAttachUrl: config.relayBaseUrl,
    authnBaseUrl: auth.authnBaseUrl,
    hostPublicKey: entry.publicKey,
    mintSignal: lifetime.signal,
    grantAuthority: () => hasSignIn() && cloud.accountStable(),
    requireCurrentSignIn: true,
    bearer: () =>
      hasSignIn() && cloud.environment.onOriginSignIn() ? signIn.lease : null,
    cloudAuthorized: hasSignIn,
    beforeGrant: async (stillAsked) => {
      if (!stillAsked() || lifetime.signal.aborted) return false;
      const state = await cloud.synchronize();
      if (!stillAsked() || lifetime.signal.aborted) return false;
      if (state === "lost") {
        lifetime.abort();
        return false;
      }
      if (state === "transient") return false;
      return hasSignIn();
    },
    revalidateGrant: async (refused, hasLiveAsker) => {
      const outcome = await cloud.refreshSignIn(
        refused,
        lifetime.signal,
        hasLiveAsker,
      );
      if (!hasLiveAsker()) return "network-error";
      if (outcome === "not-own") {
        lifetime.abort();
        return "rejected";
      }
      return outcome === "refreshed" || outcome === "pending"
        ? "rotated"
        : outcome === "adopted"
          ? "adopted"
          : outcome === "unreachable"
            ? "network-error"
            : "rejected";
    },
    hostTokens: signIn.tokens.remoteSource,
    opensReleasedWay: () =>
      liveEntry !== null && opensReleasedWay(liveEntry, userId),
    confirmRowBeforeSignIn: (attach) =>
      confirmRowWithin(async (stillWaiting, ended) => {
        const confirmation = new AbortController();
        void ended.then(() => confirmation.abort());
        const state = await cloud.synchronize();
        if (state !== "valid") {
          if (state === "lost" && stillWaiting()) lifetime.abort();
          return;
        }
        if (!stillWaiting()) return;
        const bearer = cloud.bearerState();
        if (bearer.kind !== "valid") {
          if (bearer.kind === "lost" && stillWaiting()) lifetime.abort();
          return;
        }
        const result = await fetchRegisteredHostsViaHttpWithSignal(
          cloud.authnBaseUrl,
          bearer.token,
          AbortSignal.any([lifetime.signal, confirmation.signal]),
        );
        if (!stillWaiting() || result.kind !== "ok") return;
        const current = result.response.hosts.find(
          (host) => host.hostId === row.hostId,
        );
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
    lifetime.abort();
    signIn.dispose();
    throw unreachableTaskHost();
  }
  transport.session.start();
  return {
    hostId: row.hostId,
    sentFromHostId: local?.hostId ?? null,
    teamId,
    createdBy,
    request: async (method, params, dispatch) => {
      const state = await cloud.synchronize();
      if (state === "transient") throw markWroteNoRequest(signInUnavailable());
      if (state === "lost" || !hasSignIn()) {
        lifetime.abort();
        throw new HostRequestAbortedError({
          method,
          message: "The sign-in changed before the request was sent.",
          requestId: randomUUID(),
          mayHaveDispatched: false,
        });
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
