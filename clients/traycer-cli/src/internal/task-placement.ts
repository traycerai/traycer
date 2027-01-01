import {
  DirectoryIssue,
  type HostLookup,
} from "@traycer-clients/shared/host-client/ordered-directory";
import type { RegistryAuthority } from "@traycer-clients/shared/host-client/host-registration";
import { createCliLogger } from "../logger";
import { resolveHostSelector } from "@traycer/protocol/common/resolve-host-selector";
import { randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import {
  hostRpcRegistry,
  hostStreamRpcRegistry,
  type HostRpcRegistry,
} from "@traycer/protocol/host/registry";

import type { AuthenticatedUser } from "@traycer/protocol/auth";
import {
  readLeaseBearer,
  type BearerLease,
} from "@traycer-clients/shared/auth/bearer-source";
import type { EnvironmentCloud } from "@traycer-clients/shared/environment/environment-cloud";
import {
  type RemoteHostDirectoryEntry,
  hostRegistryUrl,
  HOST_LIST_FETCH_TIMEOUT_MS,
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
  callManagedHostRpcAsActor,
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
  readonly authority: RegistryAuthority;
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
  const { cloud, synchronize, bindLease, sendTask, ended } =
    createTaskEnvironmentCloud(signed.auth, auth.token);
  return {
    authnBaseUrl: signed.auth.authnBaseUrl,
    user: signed.user,
    environment: cloud,
    authority: {
      signal: ended,
      userId: auth.userId,
      coverage: "coherent",
      // The combined GET includes team rows only for accepted members.
      canAccess: () => !ended.aborted,
    },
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

export type TaskHost = Extract<HostLookup, { kind: "present" }>;

export interface TaskDirectory {
  lookup(id: string): HostLookup;
  readonly names: ReadonlyArray<readonly [string, string | null]>;
}

export async function readTaskHosts(cloud: TaskCloud): Promise<TaskDirectory> {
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
): Promise<TaskDirectory> {
  const deadline = AbortSignal.timeout(HOST_LIST_FETCH_TIMEOUT_MS);
  const stop = signal ? AbortSignal.any([signal, deadline]) : deadline;
  let sentBearer: string | null = null;
  const current = () =>
    !stop.aborted &&
    cloud.environment.onOriginSignIn() &&
    (sentBearer === null || cloud.bearer() === sentBearer);
  const issue = new DirectoryIssue(
    hostRegistryUrl(cloud.authnBaseUrl),
    {
      authority: cloud.authority,
      current,
      info: (line) => createCliLogger(config.environment).info(line, {}),
    },
    false,
  );
  try {
    for (;;) {
      const answer = await cloud.sendTask({
        signal: stop,
        bearer: null,
        send: (token) => {
          sentBearer = token;
          return fetchRegisteredHostsUnpinnedWithSignal(
            cloud.authnBaseUrl,
            token,
            stop,
            "cli-placement:user-action",
            "ordered",
          );
        },
        isUnauthorized: (result) =>
          result.kind === "unauthorized" && result.status === 401,
      });
      const token = await checkedTaskBearer(cloud);
      if (stop.aborted) throw signInUnavailable();
      if (answer.kind === "unauthorized") {
        if (answer.status === 403) throw new TaskDirectoryRefusal();
        throw signInChanged();
      }
      if (answer.kind !== "ok") throw signInUnavailable();
      if (token !== sentBearer) continue;
      const rows = answer.response.hosts;
      const result = await issue.accept(rows);
      if (
        result.kind === "failed" ||
        result.kind === "discarded" ||
        !issue.current()
      )
        throw signInUnavailable();
      // An unconfirmed rename can rule out a unique match, never grant one.
      return {
        lookup: result.lookup,
        names: rows.map(({ hostId, displayName }) => [hostId, displayName]),
      };
    }
  } catch (error) {
    if (error instanceof CliError) throw error;
    throw signInUnavailable();
  } finally {
    issue.finish();
  }
}

export function selectTaskHost(
  hosts: TaskDirectory,
  requested: string,
): TaskHost {
  const exact = hosts.lookup(requested);
  if (exact.kind === "present") return exact;
  const candidates: {
    hostId: string;
    displayName: string | null;
    admission: TaskHost;
  }[] = [];
  let uncertain = exact.kind !== "absent";
  for (const [hostId, name] of hosts.names) {
    const found = hosts.lookup(hostId);
    if (found.kind === "present")
      candidates.push({
        hostId,
        displayName: found.row.displayName,
        admission: found,
      });
    else if (
      name === null ||
      name === requested ||
      (found.kind === "withheld" && found.display?.displayName === requested)
    )
      uncertain = true;
  }
  const selected = resolveHostSelector(candidates, requested);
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
  if (selected.kind === "missing" || uncertain) {
    throw cliError({
      code: CLI_ERROR_CODES.NOT_FOUND,
      message: "traycer: the requested computer isn't in your computer list.",
      details: null,
      exitCode: 1,
    });
  }
  return selected.host.admission;
}

export async function waitForTaskHost(
  cloud: TaskCloud,
  hostId: string,
): Promise<TaskHost> {
  const deadline = Date.now() + HOST_CONNECT_WAIT_MS;
  const signal = AbortSignal.timeout(HOST_CONNECT_WAIT_MS);
  while (Date.now() < deadline) {
    try {
      const host = (await readTaskHostsWithin(cloud, signal)).lookup(hostId);
      if (
        host.kind === "present" &&
        host.row.status.connectivity === "connectable"
      )
        return host;
    } catch (error) {
      if (!(
        error instanceof CliError && error.code === CLI_ERROR_CODES.AUTH_NETWORK
      ))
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

/**
 * This machine's host on its managed sign-in, sending only while that sign-in
 * acts for `actorUserId`: the account the managed door confirmed, which
 * creates and sends as itself.
 */
export function managedLocalTaskPlacement(
  endpoint: HostTransportEndpoint,
  actorUserId: string,
): TaskPlacement {
  return {
    hostId: endpoint.hostId,
    sentFromHostId: endpoint.hostId,
    teamId: null,
    createdBy: actorUserId,
    request: (method, params, dispatch) =>
      callManagedHostRpcAsActor(
        method,
        params,
        endpoint,
        actorUserId,
        dispatch,
      ),
    close: () => undefined,
  };
}

export async function openTaskPlacement(
  cloud: TaskCloud,
  admission: TaskHost,
): Promise<TaskPlacement> {
  const { row } = admission;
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
  if (admission.status() !== "current") throw unreachableTaskHost();
  if (local?.hostId === row.hostId) {
    const target = localTaskPlacement(local, auth, teamId, createdBy);
    return {
      ...target,
      request: async (method, params, dispatch) => {
        if (admission.status() !== "current")
          throw markWroteNoRequest(unreachableTaskHost());
        return target.request(method, params, dispatch);
      },
    };
  }

  const entry = hostListItemToDirectoryEntry(row, config.relayBaseUrl);
  const lifetime = new AbortController();
  const signIn = await acquireCliSignIn(auth, lifetime.signal);
  try {
    cloud.bindLease(signIn.lease);
    await checkedTaskBearer(cloud);
    if (admission.status() !== "current") throw unreachableTaskHost();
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
  const transport = createRemoteHostTransport({
    hostId: row.hostId,
    userId,
    relayAttachUrl: config.relayBaseUrl,
    authnBaseUrl: auth.authnBaseUrl,
    hostPublicKey: entry.publicKey,
    hostPqPublicKey: entry.pqPublicKey,
    registration: {
      registry: hostRegistryUrl(cloud.authnBaseUrl),
      authority: cloud.authority,
      admission,
    },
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
        let hosts: TaskDirectory;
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
        const current = hosts.lookup(row.hostId);
        if (!stillWaiting()) return;
        liveEntry =
          current.kind !== "present"
            ? null
            : hostListItemToDirectoryEntry(current.row, config.relayBaseUrl);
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
        throw markWroteNoRequest(signInChanged());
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
      try {
        return await (dispatch.responseTimeoutMs === null
          ? transport.messenger.request(method, params, options)
          : transport.messenger.requestWithResponseTimeout(
              method,
              params,
              dispatch.responseTimeoutMs,
              options,
            ));
      } catch (error) {
        if (signInLost || cloud.authority.signal.aborted) {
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
