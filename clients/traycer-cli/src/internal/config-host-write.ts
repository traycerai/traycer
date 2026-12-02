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
  callHostRpcAtResolvedEndpoint,
  hostRpcToCliError,
  PLAIN_DISPATCH,
  resolveEndpoint,
} from "./host-rpc";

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
 */
export async function writeConfigViaRunningHost<
  Method extends ConfigWriteMethod,
>(
  method: Method,
  params: RequestOfMethod<HostRpcRegistry, Method>,
  signIn: HostAuth | null,
): Promise<ResponseOfMethod<HostRpcRegistry, Method> | null> {
  return askRunningHost(method, params, signIn);
}

/**
 * The variables the running host has in force, or null where the shared file
 * is read instead (no host, Desktop, an agent session), only before any
 * request is sent.
 */
export async function listEnvViaRunningHost(
  signIn: HostAuth | null,
): Promise<ResponseOfMethod<HostRpcRegistry, "config.env.list"> | null> {
  return askRunningHost("config.env.list", {}, signIn);
}

/**
 * The shell selection the running host has in force, or null where the
 * shared file is read instead, only before any request is sent.
 */
export async function getShellViaRunningHost(
  signIn: HostAuth | null,
): Promise<ResponseOfMethod<HostRpcRegistry, "config.shell.get"> | null> {
  return askRunningHost("config.shell.get", {}, signIn);
}

async function askRunningHost<
  Method extends ConfigWriteMethod | "config.env.list" | "config.shell.get",
>(
  method: Method,
  params: RequestOfMethod<HostRpcRegistry, Method>,
  signIn: HostAuth | null,
): Promise<ResponseOfMethod<HostRpcRegistry, Method> | null> {
  // Desktop's local fallback and agent commands still edit the shared file.
  if (isAgentSession(process.env) || runByDesktop()) return null;
  const auth = signIn ?? (await resolveHostAuth());
  if (auth === null) return null;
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
