import {
  composeRequestAbort,
  untilAborted,
} from "@traycer-clients/shared/auth/request-abort";
import { applyHostKeyPinsGuarded } from "@traycer-clients/shared/host-client/host-key-pin";
import { guardHostDispatch } from "@traycer/protocol/host-transport/dispatch-lifetime";
import { resolveHostSelector } from "@traycer/protocol/common/resolve-host-selector";
import { randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import {
  hostRpcRegistry,
  hostStreamRpcRegistry,
  type HostRpcRegistry,
  type HostStreamRpcRegistry,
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
  fetchRegisteredHostsUnpinned,
  fetchRegisteredHostsUnpinnedWithSignal,
  hostListItemToDirectoryEntry,
} from "@traycer-clients/shared/host-client/remote-fetcher";
import { NO_TRANSPORT_EVIDENCE } from "@traycer-clients/shared/host-selection/transport-evidence";
import {
  HostTransportFailureError,
  mayHaveReachedHost,
  type HostTransportEndpoint,
  type RequestOfMethod,
  type ResponseOfMethod,
} from "@traycer-clients/shared/host-transport/host-messenger";
import {
  type IRemoteSession,
  createRemoteHostTransport,
  retireAllRemoteSessions,
} from "@traycer-clients/shared/host-transport/remote/index";
import type { RelayPassMintOutcome } from "@traycer-clients/shared/host-transport/remote/grant-client";
import { opensReleasedWay } from "@traycer-clients/shared/host-transport/released-sign-on";
import { confirmRowWithin } from "@traycer-clients/shared/host-transport/row-confirmation";
import { createCliStreamWebSocketFactory } from "./cli-websocket";
import { CLI_CLIENT_IDENTITY } from "../cli-version";
import { config } from "../config";
import { CliError, cliError, CLI_ERROR_CODES } from "../runner/errors";
import {
  createTaskEnvironmentCloud,
  type TaskBearerSender,
} from "./cli-environment-cloud";
import { acquireCliSignIn } from "./cli-host-tokens";
import type { HostAuth } from "./host-auth";
import {
  callHostRpcAtResolvedEndpoint,
  hostRpcToCliError,
  hostRpcWroteNoRequest,
  isTransportFailureWithoutRefusal,
  markWroteNoRequest,
  resolveEndpoint,
  type HostRpcDispatch,
} from "./host-rpc";
import { storedTaskSignInAsAuthnTakesIt } from "./sign-in-environments";

export const HOST_CONNECT_WAIT_MS = 45_000;
const HOST_POLL_MS = 1_000;

export interface TaskCloud {
  readonly authnBaseUrl: string;
  readonly user: AuthenticatedUser;
  readonly environment: EnvironmentCloud;
  readonly sendTask: TaskBearerSender;
  bearer(): string;
  synchronize(): Promise<"valid" | "transient" | "lost">;
  bindLease(lease: BearerLease): void;
}

export async function readTaskCloud(auth: HostAuth): Promise<TaskCloud> {
  const initial = createTaskEnvironmentCloud(auth, auth.token);
  const state = await initial.synchronize();
  if (state === "lost") throw signInChanged();
  if (state === "transient") throw signInUnavailable();
  const token = initial.cloud.bearer.getBearerToken();
  if (token === null || token.length === 0) throw signInChanged();
  const signed = await storedTaskSignInAsAuthnTakesIt(
    { ...auth, token },
    signInChanged,
    auth.token,
  );
  if (signed.user.user.id !== auth.userId) throw signInChanged();
  const { cloud, synchronize, bindLease, sendTask } =
    createTaskEnvironmentCloud(signed.auth, auth.token);
  return {
    authnBaseUrl: signed.auth.authnBaseUrl,
    user: signed.user,
    environment: cloud,
    sendTask,
    synchronize,
    bindLease,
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
  return cloud.bearer();
}

function signInUnavailable() {
  return cliError({
    code: CLI_ERROR_CODES.AUTH_NETWORK,
    message: "traycer: couldn't read your computers. Try again.",
    details: null,
    exitCode: 1,
  });
}

export function signInChanged() {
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

class TaskDirectoryRefusal extends CliError {
  constructor() {
    const failure = signInChanged();
    super({
      code: failure.code,
      message: failure.message,
      details: failure.details,
      exitCode: failure.exitCode,
    });
  }
}

async function readTaskHostsWithin(
  cloud: TaskCloud,
  signal: AbortSignal | null,
): Promise<readonly HostListItem[]> {
  let sentBearer: string | null = null;
  const answer = await cloud
    .sendTask({
      signal,
      bearer: null,
      send: (token) => {
        sentBearer = token;
        return signal === null
          ? fetchRegisteredHostsUnpinned(cloud.authnBaseUrl, token)
          : fetchRegisteredHostsUnpinnedWithSignal(
              cloud.authnBaseUrl,
              token,
              signal,
            );
      },
      isUnauthorized: (result) =>
        result.kind === "unauthorized" && result.status === 401,
    })
    .catch((error: unknown) => {
      if (signal?.aborted) throw signInUnavailable();
      throw error;
    });
  if (signal?.aborted) throw signInUnavailable();
  await checkedTaskBearer(cloud);
  const current = (): boolean => {
    try {
      return (
        !signal?.aborted && sentBearer !== null && cloud.bearer() === sentBearer
      );
    } catch {
      return false;
    }
  };
  if (!current()) {
    if (signal?.aborted) throw signInUnavailable();
    await checkedTaskBearer(cloud);
    throw signInUnavailable();
  }
  if (answer.kind === "unauthorized") {
    if (answer.status === 403) throw new TaskDirectoryRefusal();
    throw signInChanged();
  }
  if (answer.kind === "network-error") {
    throw cliError({
      code: CLI_ERROR_CODES.AUTH_NETWORK,
      message: "traycer: couldn't read your computers. Try again.",
      details: null,
      exitCode: 1,
    });
  }
  const admitted = await applyHostKeyPinsGuarded(
    answer.response.hosts,
    current,
  );
  if (!current()) {
    if (signal?.aborted) throw signInUnavailable();
    await checkedTaskBearer(cloud);
    throw signInUnavailable();
  }
  admitted.notify();
  return admitted.hosts;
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

/** A sandbox can be replaced during model selection or connection setup. */
export type TaskHost = HostListItem & {
  readonly confirmSandboxWake?: (signal: AbortSignal | null) => Promise<void>;
};

async function verifyTaskWake(
  confirm: NonNullable<TaskHost["confirmSandboxWake"]>,
  signal: AbortSignal | null,
): Promise<void> {
  try {
    await confirm(signal);
    signal?.throwIfAborted();
  } catch (error) {
    throw markWroteNoRequest(error);
  }
}

type TaskSession = IRemoteSession<HostRpcRegistry, HostStreamRpcRegistry>;

// Wait only for the dial this request joined. A failed first open must not
// silently carry a create onto the session's automatic reconnect.
async function waitForTaskAttachment(
  session: TaskSession,
  signal: AbortSignal,
): Promise<void> {
  signal.throwIfAborted();
  if (session.isClosed()) throw unreachableTaskHost();
  if (session.isHostAttached()) return;
  const ready = Promise.withResolvers<void>();
  const stop = () => ready.reject(unreachableTaskHost());
  const attached = session.subscribeHostAttached(ready.resolve);
  const closed = session.onClosed(stop);
  signal.addEventListener("abort", stop, { once: true });
  try {
    await ready.promise;
  } finally {
    signal.removeEventListener("abort", stop);
    closed();
    attached();
  }
}

async function guardAttachedWake(
  session: TaskSession,
  confirm: NonNullable<TaskHost["confirmSandboxWake"]>,
  dispatch: AbortSignal,
  dialFailed: AbortSignal,
): Promise<() => void> {
  const signal = AbortSignal.any([
    dispatch,
    dialFailed,
    AbortSignal.timeout(HOST_CONNECT_WAIT_MS),
  ]);
  // Even a masked resume is a new attachment. Keep the edge listener
  // through the transport's last check before it seals the first frame.
  let changed = false;
  const unsubscribe = session.subscribeHostAttached(() => {
    changed = true;
  });
  const current = () =>
    !changed && !dialFailed.aborted && session.isHostAttached();
  try {
    if (!session.isHostAttached()) {
      await verifyTaskWake(confirm, signal);
      await waitForTaskAttachment(session, signal);
      changed = false;
    }
    if (!current()) throw unreachableTaskHost();
    await verifyTaskWake(confirm, signal);
    if (!current()) throw unreachableTaskHost();
    guardHostDispatch(dispatch, current);
    return unsubscribe;
  } catch (error) {
    unsubscribe();
    throw markWroteNoRequest(error);
  }
}

export async function openTaskPlacement(
  cloud: TaskCloud,
  row: TaskHost,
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
  const { confirmSandboxWake } = row;
  if (local?.hostId === row.hostId) {
    const placement = localTaskPlacement(local, auth, teamId, createdBy);
    if (confirmSandboxWake === undefined) return placement;
    return {
      ...placement,
      request: async (method, params, dispatch) => {
        await verifyTaskWake(confirmSandboxWake, dispatch.signal ?? null);
        return placement.request(method, params, {
          ...dispatch,
          // The handshake can outlive this wake. Check under the actual
          // attempt's authority. Only requestAtEndpoint knows whether an
          // earlier attempt already wrote a request.
          beforeLocalRequest: async (signal) => {
            const read = composeRequestAbort(signal, HOST_CONNECT_WAIT_MS);
            try {
              await untilAborted(confirmSandboxWake(read.signal), read.signal);
              read.signal.throwIfAborted();
            } finally {
              read.clear();
            }
          },
        });
      },
    };
  }

  const entry = hostListItemToDirectoryEntry(row, config.relayBaseUrl);
  const lifetime = new AbortController();
  const signIn = await acquireCliSignIn(auth, lifetime.signal);
  try {
    cloud.bindLease(signIn.lease);
    await checkedTaskBearer(cloud);
  } catch (error) {
    lifetime.abort();
    signIn.dispose();
    throw error;
  }
  let signInLost = false;
  const hasSignIn = (): boolean => {
    const present =
      !lifetime.signal.aborted && readLeaseBearer(signIn.lease) !== null;
    if (!present) lifetime.abort();
    return present;
  };
  let liveEntry: RemoteHostDirectoryEntry | null = entry;
  let dial = new AbortController();
  const failedDial = () => {
    const failed = dial;
    dial = new AbortController();
    failed.abort();
  };
  const transport = createRemoteHostTransport({
    hostId: row.hostId,
    userId,
    relayAttachUrl: config.relayBaseUrl,
    authnBaseUrl: auth.authnBaseUrl,
    hostPublicKey: entry.publicKey,
    hostPqPublicKey: entry.pqPublicKey,
    mintSignal: lifetime.signal,
    sendGrant: async (token, send, sequence, stillAsked) => {
      try {
        return await cloud.sendTask<RelayPassMintOutcome>({
          signal: lifetime.signal,
          bearer: token,
          send,
          isUnauthorized: (outcome) => outcome.kind === "sign-in-rejected",
          stillCurrent: stillAsked,
          recovery: async (run) => {
            const result = await sequence.spend(async (stillWanted) => {
              const outcome = await run(stillWanted);
              if (outcome === "refreshed") return "rotated";
              if (outcome === "adopted") return "adopted";
              if (outcome === "rejected") return "rejected";
              return "network-error";
            }, stillAsked);
            if (result === "rotated") return "refreshed";
            if (result === "adopted") return "adopted";
            if (result === "rejected") return "rejected";
            if (result === "spent") return "spent";
            return "unreachable";
          },
        });
      } catch (error) {
        if (
          error instanceof CliError &&
          error.code === CLI_ERROR_CODES.AUTH_REJECTED
        ) {
          signInLost = true;
          lifetime.abort();
        }
        return {
          kind: "unreachable",
          provision: {
            kind: "unavailable",
            detail: "the relay grant could not be obtained",
            context: "",
          },
        };
      }
    },
    bearer: () => (hasSignIn() ? signIn.lease : null),
    cloudAuthorized: hasSignIn,
    beforeGrant: async (stillAsked) => {
      if (!stillAsked() || lifetime.signal.aborted) return false;
      const state = await cloud.synchronize();
      if (!stillAsked() || lifetime.signal.aborted) return false;
      if (state === "lost") {
        signInLost = true;
        lifetime.abort();
        return false;
      }
      if (state === "transient") return false;
      return hasSignIn();
    },
    hostTokens: signIn.tokens.remoteSource,
    opensReleasedWay: () =>
      liveEntry !== null && opensReleasedWay(liveEntry, userId),
    confirmRowBeforeSignIn: (attach) =>
      confirmRowWithin(async (stillWaiting, ended) => {
        const confirmation = new AbortController();
        void ended.then(() => confirmation.abort());
        const signal = AbortSignal.any([lifetime.signal, confirmation.signal]);
        let hosts: readonly HostListItem[];
        try {
          hosts = await readTaskHostsWithin(cloud, signal);
        } catch (error) {
          if (
            stillWaiting() &&
            error instanceof CliError &&
            !(error instanceof TaskDirectoryRefusal) &&
            error.code === CLI_ERROR_CODES.AUTH_REJECTED
          ) {
            signInLost = true;
            lifetime.abort();
          }
          throw error;
        }
        const current = hosts.find((host) => host.hostId === row.hostId);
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
    evidence:
      confirmSandboxWake === undefined
        ? NO_TRANSPORT_EVIDENCE
        : {
            ...NO_TRANSPORT_EVIDENCE,
            reportDialRefusal: failedDial,
            reportDialIndeterminate: failedDial,
            reportDialHostAbsent: failedDial,
            reportDialTimeout: failedDial,
          },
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
        throw markWroteNoRequest(signInChanged());
      }
      const abortSignal = AbortSignal.any([
        lifetime.signal,
        dispatch.signal ?? AbortSignal.timeout(HOST_CONNECT_WAIT_MS),
      ]);
      let releaseWake: (() => void) | undefined;
      const options = {
        authority: { endpoint: entry, bearer: signIn.lease, abortSignal },
        idempotencyKey: dispatch.idempotencyKey,
        replayMustBeKeyed: false,
        requiredHostMethodVersion: dispatch.requiredHostMethodVersion,
      };
      try {
        if (confirmSandboxWake !== undefined)
          releaseWake = await guardAttachedWake(
            transport.session,
            confirmSandboxWake,
            abortSignal,
            dial.signal,
          );
        return await (dispatch.responseTimeoutMs === null
          ? transport.messenger.request(method, params, options)
          : transport.messenger.requestWithResponseTimeout(
              method,
              params,
              dispatch.responseTimeoutMs,
              options,
            ));
      } catch (error) {
        if (signInLost) {
          const changed = signInChanged();
          if (
            hostRpcWroteNoRequest(error) ||
            (error instanceof HostTransportFailureError &&
              !mayHaveReachedHost(error))
          )
            throw markWroteNoRequest(changed);
          throw changed;
        }
        throw error;
      } finally {
        releaseWake?.();
      }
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
