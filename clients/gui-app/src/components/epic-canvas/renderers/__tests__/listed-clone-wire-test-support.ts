import { HostClient } from "@traycer-clients/shared/host-client/host-client";
import type { HostDirectoryEntry } from "@traycer-clients/shared/host-client/host-directory";
import { MINIMUM_HOST_VERSION } from "@traycer-clients/shared/host-client/minimum-host-version";
import { MockHostMessenger } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import { HostRpcError } from "@traycer-clients/shared/host-transport/host-messenger";
import { createAuthenticatedUserFixture } from "@traycer-clients/shared/test-fixtures/authenticated-user";
import { createRequestContextFixture } from "@traycer-clients/shared/test-fixtures/request-context";
import {
  hostRpcRegistry,
  type HostRpcRegistry,
} from "@traycer/protocol/host/index";
import { guiHarnessOptionSchema } from "@traycer/protocol/host/agent/gui/unary-schemas";
import type { CreateChatRequestV16 } from "@traycer/protocol/host/epic/unary-schemas";
import { hostRpcSchedulingPolicy } from "@/lib/host-rpc-policy/host-method-policy-table";

/** A real target requester with the source deliberately offline. */
export function listedCloneComputer(hostId: string, viewer: string) {
  const entry: HostDirectoryEntry = {
    hostId,
    label: hostId,
    kind: "local",
    websocketUrl: "ws://127.0.0.1:0/target",
    version: MINIMUM_HOST_VERSION,
    transportDialability: "dialable",
  };
  const directory = {
    onChange: () => ({ dispose() {} }),
    getLocalHostId: () => null,
    list: () => Promise.resolve([entry]),
    findById: (id: string) => (id === hostId ? entry : null),
    refresh: () => Promise.resolve([entry]),
    refreshForEra: () => Promise.resolve([entry]),
    invalidateInFlightRefresh: () => undefined,
  };
  const requests: CreateChatRequestV16[] = [];
  const retried = Promise.withResolvers<void>();
  const messenger = new MockHostMessenger<HostRpcRegistry>({
    registry: hostRpcRegistry,
    requestId: () => "listed-clone",
    handlers: {
      "epic.createChat": (request) => {
        requests.push(request);
        if (request.forkSource !== null && request.forkSource !== undefined)
          throw new HostRpcError({
            code: "E_FORK_CHECKPOINT_UNAVAILABLE",
            message: "no checkpoint",
            requestId: "fork",
            method: "epic.createChat",
            fatalDetails: null,
          });
        retried.resolve();
        return { chatId: "listed-clone" };
      },
      "agent.gui.listHarnesses": () => ({
        harnesses: [
          guiHarnessOptionSchema.parse({
            id: "traycer",
            label: "Traycer",
            available: true,
            error: null,
            modes: ["gui"],
            requiresApiKey: false,
            supportedPermissionModes: ["supervised"],
          }),
        ],
      }),
    },
  });
  const spine = new HostClient<HostRpcRegistry>({
    registry: hostRpcRegistry,
    messenger,
    schedulingPolicy: hostRpcSchedulingPolicy,
    invalidator: { invalidateHostScope: () => undefined },
    findHostById: directory.findById,
  });
  const base = createAuthenticatedUserFixture(undefined);
  spine.setRequestContext(
    createRequestContextFixture({
      origin: "renderer",
      bearerToken: "token",
      user: { ...base, user: { ...base.user, id: viewer } },
    }),
  );
  return {
    spine,
    directory,
    requester: spine.createRequester(entry),
    requests,
    retried: retried.promise,
  };
}
