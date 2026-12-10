import type { HostRpcRegistry } from "@traycer/protocol/host/registry";
import type {
  HostTransportEndpoint,
  RequestOfMethod,
  ResponseOfMethod,
} from "@traycer-clients/shared/host-transport/host-messenger";
import { isAgentSession } from "../agent-worktree-create";
import { runByDesktop } from "../host/update-contender";
import { CLI_ERROR_CODES, CliError } from "../runner/errors";
import { resolveHostAuth, type HostAuth } from "./host-auth";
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
 * Null selects the existing file road, only before any request is sent.
 * `signIn`: the sign-in to ask the host under, or null for the stored one.
 *
 * A machine whose sign-in is managed holds no person's: its running host takes
 * the save through the managed door, agent commands included, and this never
 * answers null, so nothing is written to the file. No host running, a host
 * whose door does not take the method, or its refusal is the command's error.
 * A marker that cannot be read is refused the same way, never the file.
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
 * Hands a save authn accepted in `environmentId` to this computer's running
 * host, under `signIn`, and returns once that host has read it, so the next
 * terminal or agent it starts has the save. From any session, Desktop's and
 * an agent's included: the host serves its own copy of the environment, which
 * no shared file stands in for. With no host running, an older host, a host
 * that cannot read now, or any failure or timeout of the call, it returns as
 * if nothing were asked: the save stands and the host's bell brings it.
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

/**
 * The variables the running host has in force, asked under `signIn` (null: a
 * managed machine's door), or null when no host answers
 * (`readFromRunningHost`).
 */
export async function listEnvViaRunningHost(
  signIn: HostAuth | null,
): Promise<ResponseOfMethod<HostRpcRegistry, "config.env.list"> | null> {
  if (signIn === null)
    return readViaManagedHost(() => callHostRpc("config.env.list", {}));
  return readFromRunningHost(() =>
    askRunningHost("config.env.list", {}, signIn),
  );
}

/**
 * The shell selection the running host has in force, asked under `signIn`
 * (null: a managed machine's door), or null when no host answers
 * (`readFromRunningHost`).
 */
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
  signIn: HostAuth | null,
): Promise<ResponseOfMethod<HostRpcRegistry, Method> | null> {
  // Desktop's local fallback and agent commands still edit the shared file,
  // unless authn could not say where this computer is placed: the host knows.
  if (
    (isAgentSession(process.env) || runByDesktop()) &&
    (signIn === null || !placementUnread.has(signIn))
  )
    return null;
  const auth = signIn ?? (await resolveHostAuth("optional"));
  if (auth === null) return null;
  return askHostAtEndpoint(method, params, auth);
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
