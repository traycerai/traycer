import {
  isTransientHostRpcFailure,
  toHostRpcError,
  type HostRpcError,
} from "@traycer-clients/shared/host-transport/host-messenger";
import { getNegotiatedHostMethods } from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import type { SchemaVersion } from "@traycer/protocol/framework/index";
import type { HostRpcRegistry } from "@traycer/protocol/host/registry";
import type {
  RequestOfMethod,
  ResponseOfMethod,
} from "@traycer/protocol/host-transport/remote/rpc-types";
import type { ComputerClient } from "../../client";

export type Remote = NonNullable<ComputerClient["remote"]>;
export type HostMethod = keyof HostRpcRegistry & string;
export type Params<M extends HostMethod> = RequestOfMethod<HostRpcRegistry, M>;
export type Answer<M extends HostMethod> = ResponseOfMethod<HostRpcRegistry, M>;

/**
 * The computer's connection, ended or not. A screen still drawn after a
 * disconnect keeps the rows already read through it.
 */
export function linkOf(computer: ComputerClient): Remote {
  if (computer.remote === null)
    throw new Error("The sample is not a computer.");
  return computer.remote;
}

/**
 * The computer the app works through, for `computer` or a chat's own computer.
 * The lists of a task and of the account are always read from this one.
 */
export function homeOf(computer: ComputerClient): ComputerClient {
  return computer.home ?? computer;
}

/** The computer's connection, for a request that must reach it now. */
export function remoteOf(computer: ComputerClient): Remote {
  const remote = linkOf(computer);
  if (remote.signal.aborted) throw new Error("Reconnect to this computer.");
  return remote;
}

/**
 * Who answers a request about the whole account: the computer the app works
 * through, or Traycer cloud when that one does not serve the method.
 */
export function accountPeer(
  computer: ComputerClient,
  method: HostMethod,
): Remote {
  const home = homeOf(computer);
  const remote = linkOf(home);
  const served = getNegotiatedHostMethods(remote.hostId);
  if (served === null || served.has(method)) return remote;
  return home.pool() ?? remote;
}

/** One request to this computer. Aborting `signal` cancels the request itself. */
export function call<M extends HostMethod>(
  remote: Remote,
  method: M,
  params: Params<M>,
  signal: AbortSignal | null,
): Promise<Answer<M>> {
  return send(remote, method, params, signal, null);
}

/**
 * As `call`, refused before it is sent when the computer serves `method` below
 * `version`. For a request an older computer would accept and read wrongly.
 */
export function callFrom<M extends HostMethod>(
  remote: Remote,
  method: M,
  version: SchemaVersion,
  params: Params<M>,
  signal: AbortSignal | null,
): Promise<Answer<M>> {
  return send(remote, method, params, signal, version);
}

async function send<M extends HostMethod>(
  remote: Remote,
  method: M,
  params: Params<M>,
  signal: AbortSignal | null,
  floor: SchemaVersion | null,
): Promise<Answer<M>> {
  if (remote.signal.aborted) throw new Error("Reconnect to this computer.");
  const ended = eitherSignal(remote.signal, signal);
  try {
    const answer = await remote.session.sendUnary(
      method,
      params,
      null,
      ended.signal,
      null,
      undefined,
      false,
      floor === null ? null : { method, version: floor },
    );
    if (ended.signal.aborted) throw new Error("Cancelled.");
    return answer;
  } finally {
    ended.release();
  }
}

/** Hermes has no `AbortSignal.any`. */
function eitherSignal(
  always: AbortSignal,
  signal: AbortSignal | null,
): { readonly signal: AbortSignal; release(): void } {
  if (signal === null) return { signal: always, release: () => undefined };
  const both = new AbortController();
  const end = () => both.abort();
  if (always.aborted || signal.aborted) end();
  always.addEventListener("abort", end, { once: true });
  signal.addEventListener("abort", end, { once: true });
  return {
    signal: both.signal,
    release() {
      always.removeEventListener("abort", end);
      signal.removeEventListener("abort", end);
    },
  };
}

/** Whether the computer never answered, so the same request may be sent again. */
export function mayRetry(error: unknown, method: HostMethod): boolean {
  return isTransientHostRpcFailure(toHostRpcError(error, method));
}

export function errorCode(
  error: unknown,
  method: HostMethod,
): HostRpcError["code"] {
  return toHostRpcError(error, method).code;
}

export function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
