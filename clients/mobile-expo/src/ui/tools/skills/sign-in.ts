import type { HostRpcRegistry } from "@/lib/host";
import type { HostRuntimeBinding } from "@/providers/host-runtime-provider";
import { authService } from "../../auth/session";

function noComputer(): never {
  throw new Error("The skill store is not read through a computer.");
}

/**
 * All the shared skill hooks need of the reference app's runtime: who is
 * signed in. The store is in the cloud, so its pages start no host client.
 */
export const signInBinding: HostRuntimeBinding<HostRpcRegistry> = {
  auth: authService,
  hostId: null,
  get runtime() {
    return noComputer();
  },
  get hostClient() {
    return noComputer();
  },
  get directory() {
    return noComputer();
  },
};
