import type { HostRpcRegistry } from "@traycer/protocol/host/registry";
import type {
  HostTransportEndpoint,
  RequestOfMethod,
  ResponseOfMethod,
} from "@traycer-clients/shared/host-transport/host-messenger";
import { isAgentSession } from "../agent-worktree-create";
import { runByDesktop } from "../host/update-contender";
import { CLI_ERROR_CODES, CliError } from "../runner/errors";
import type { HostAuth } from "./host-auth";
import { signedOutCliError } from "./host-door-words";
import {
  callHostRpc,
  callHostRpcAtResolvedEndpoint,
  hostRpcToCliError,
  isOlderManagedDoorRefusal,
  PLAIN_DISPATCH,
  resolveEndpoint,
} from "./host-rpc";
import { currentCliAuthMode, managedUnavailable } from "./managed-host-auth";

type ConfigWriteMethod =
  | "config.shell.set"
  | "config.shell.reset"
  | "config.shell.add"
  | "config.shell.remove"
  | "config.shell.revertArgs"
  | "config.env.set"
  | "config.env.delete";

/**
 * A null result permits file fallback only before dispatch. A null sign-in
 * is accepted only on managed machines, which must write through their host
 * even for agents. There, a missing host, unsupported method or refusal fails
 * the command. An unreadable managed marker also forbids file fallback.
 */
export async function writeConfigViaRunningHost<
  Method extends ConfigWriteMethod,
>(
  method: Method,
  params: RequestOfMethod<HostRpcRegistry, Method>,
  signIn: HostAuth | null,
): Promise<ResponseOfMethod<HostRpcRegistry, Method> | null> {
  const mode = currentCliAuthMode();
  if (mode === "unreadable") throw managedUnavailable(false);
  if (mode === "managed") {
    try {
      return await callHostRpc(method, params);
    } catch (error) {
      throw hostRpcToCliError(error);
    }
  }
  if (signIn === null) throw signedOutCliError();
  return askRunningHost(method, params, signIn);
}

/**
 * A read on a machine whose sign-in is managed, through the managed door.
 * Null when no host is running or an older host's door does not take the
 * read, so the reader goes on to the shared file as it did before.
 */
async function readViaManagedHost<T>(
  read: () => Promise<T>,
): Promise<T | null> {
  try {
    return await read();
  } catch (error) {
    if (
      isOlderManagedDoorRefusal(error) ||
      (error instanceof CliError &&
        error.code === CLI_ERROR_CODES.HOST_NOT_RUNNING)
    )
      return null;
    throw hostRpcToCliError(error);
  }
}

/**
 * After authn accepts a save, wait for the host to refresh its own copy
 * for the next spawn, even from Desktop or an agent. The shared file cannot
 * supply it. Failure or timeout leaves the save intact for the host’s bell.
 */
export async function handSaveToRunningHost(
  signIn: HostAuth,
  environmentId: string,
): Promise<void> {
  try {
    await askHostAtEndpoint("environment.readNow", { environmentId }, signIn);
  } catch {
    // The save is made; the host learns of it from its bell.
  }
}

/** Null sign-in uses the managed door. A null result permits fallback. */
export async function listEnvViaRunningHost(
  signIn: HostAuth | null,
): Promise<ResponseOfMethod<HostRpcRegistry, "config.env.list"> | null> {
  if (signIn === null)
    return readViaManagedHost(() => callHostRpc("config.env.list", {}));
  return readFromRunningHost(() =>
    askRunningHost("config.env.list", {}, signIn),
  );
}

/** Null sign-in uses the managed door. A null result permits fallback. */
export async function getShellViaRunningHost(
  signIn: HostAuth | null,
): Promise<ResponseOfMethod<HostRpcRegistry, "config.shell.get"> | null> {
  if (signIn === null)
    return readViaManagedHost(() => callHostRpc("config.shell.get", {}));
  return readFromRunningHost(() =>
    askRunningHost("config.shell.get", {}, signIn),
  );
}

/**
 * A read changes nothing, so a host that gave no answer, whether the
 * connection failed before the request went out or the answer was lost, is
 * no host, and null sends the reader to the shared file. Anything the host
 * answered, a refusal included, is the command's error.
 */
async function readFromRunningHost<T>(
  read: () => Promise<T | null>,
): Promise<T | null> {
  try {
    return await read();
  } catch (error) {
    if (
      error instanceof CliError &&
      (error.code === CLI_ERROR_CODES.HOST_UNREACHABLE ||
        error.code === CLI_ERROR_CODES.HOST_REQUEST_OUTCOME_UNKNOWN)
    )
      return null;
    throw error;
  }
}

/** Sign-ins asked under because authn could not say where this computer is placed. */
const placementUnread = new WeakSet<HostAuth>();

/**
 * `signIn`, marked for a save that authn could not place: a running host,
 * which knows its own placement, saves it on a Local computer and refuses it
 * in an environment, also for Desktop and an agent session.
 */
export function askedWhilePlacementUnread(signIn: HostAuth): HostAuth {
  placementUnread.add(signIn);
  return signIn;
}

type ConfigReadMethod = "config.env.list" | "config.shell.get";

async function askRunningHost<
  Method extends ConfigWriteMethod | ConfigReadMethod,
>(
  method: Method,
  params: RequestOfMethod<HostRpcRegistry, Method>,
  signIn: HostAuth,
): Promise<ResponseOfMethod<HostRpcRegistry, Method> | null> {
  // Desktop's local fallback and agent commands still edit the shared file,
  // unless authn could not say where this computer is placed: the host knows.
  if (
    (isAgentSession(process.env) || runByDesktop()) &&
    !placementUnread.has(signIn)
  )
    return null;
  return askHostAtEndpoint(method, params, signIn);
}

/** The running host's answer under `auth`, or null when no host is running. */
async function askHostAtEndpoint<
  Method extends ConfigWriteMethod | ConfigReadMethod | "environment.readNow",
>(
  method: Method,
  params: RequestOfMethod<HostRpcRegistry, Method>,
  auth: HostAuth,
): Promise<ResponseOfMethod<HostRpcRegistry, Method> | null> {
  let endpoint: HostTransportEndpoint;
  try {
    endpoint = await resolveEndpoint();
  } catch (error) {
    if (
      error instanceof CliError &&
      error.code === CLI_ERROR_CODES.HOST_NOT_RUNNING
    )
      return null;
    throw error;
  }
  try {
    return await callHostRpcAtResolvedEndpoint(
      method,
      params,
      endpoint,
      auth,
      PLAIN_DISPATCH,
    );
  } catch (error) {
    // A refusal or lost answer cannot authorize a second write to the file,
    // nor stand in for the host's answer.
    throw hostRpcToCliError(error);
  }
}
