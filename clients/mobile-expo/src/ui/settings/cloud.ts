import {
  callEnvironmentCloud,
  type EnvironmentCloudMethod,
  type EnvironmentCloudResponse,
} from "@/lib/environment/environment-cloud-calls";
import type { HostRpcRegistry } from "@traycer/protocol/host/registry";
import type { RequestOfMethod } from "@traycer/protocol/host-transport/remote/rpc-types";
import { rpc } from "./controls";
import type { SettingsFrame } from "./frame";

/**
 * One environment call to the account service on the person's own sign-in, as
 * the reference app makes it. After a write the connected computer is told to
 * read again; nothing waits for it.
 */
export function cloudCall<Method extends EnvironmentCloudMethod>(
  { account, remote }: Pick<SettingsFrame, "account" | "remote">,
  method: Method,
  request: RequestOfMethod<HostRpcRegistry, Method>,
): Promise<EnvironmentCloudResponse<Method>> {
  if (account === null) return Promise.reject(new Error("Sign in again."));
  return callEnvironmentCloud(account.cloud, method, request, {
    onAnswer: () => undefined,
    handOver: (environmentId) => {
      if (remote === null) return;
      rpc(remote, "environment.readNow", { environmentId }).catch(
        () => undefined,
      );
    },
  });
}
