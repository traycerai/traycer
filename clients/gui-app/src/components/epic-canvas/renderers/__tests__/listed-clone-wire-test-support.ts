import type { IHostMessenger } from "@traycer-clients/shared/host-transport/host-messenger";
import { isRecord } from "@/lib/editor/prosemirror-json";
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
import type { CreateChatRequestV18 } from "@traycer/protocol/host/epic/unary-schemas";
import { hostRpcSchedulingPolicy } from "@/lib/host-rpc-policy/host-method-policy-table";
import { openStoreForTest } from "@/stores/epics/open-epic/test-support/open-store-for-test";
import {
  answeringWorkspaceContext,
  createLaneSessionDriver,
  emptyWorkspaceContext,
  laneTask,
} from "@/stores/epics/open-epic/test-support/lane-session-fixture";

export function listedCloneSession(epicId: string) {
  const title = "Ownership epic";
  const permissionRole = "editor";
  const lane = createLaneSessionDriver({
    unaries: answeringWorkspaceContext(
      emptyWorkspaceContext({ epicId, title, permissionRole }),
    ),
    onLanesOpened: null,
  });
  const session = openStoreForTest({
    epicId,
    userId: null,
    factories: lane.factories,
    writeCommand: null,
  });
  lane.serve(laneTask({ title, permissionRole }));
  return session;
}

/** The one computer the app lists, which answers `viewer` through `messenger`. */
export function listedComputer(
  hostId: string,
  viewer: string,
  messenger: IHostMessenger<HostRpcRegistry>,
) {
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
    awaitsFirstListing: () => false,
    getLocalHostId: () => null,
    getLocalEntry: () => null,
    knownHostIds: () => [entry.hostId],
    list: () => Promise.resolve([entry]),
    findById: (id: string) => (id === hostId ? entry : null),
    refresh: () => Promise.resolve([entry]),
    refreshForEra: () => Promise.resolve([entry]),
    invalidateInFlightRefresh: () => undefined,
  };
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
  return { hostId, spine, directory, requester: spine.createRequester(entry) };
}

/** A real target requester with the source deliberately offline. */
export function listedCloneComputer(hostId: string, viewer: string) {
  const requests: CreateChatRequestV18[] = [];
  const retried = Promise.withResolvers<void>();
  let retryTransport: IHostMessenger<HostRpcRegistry> | null = null;
  let holdCatalog: (() => Promise<void>) | null = null;
  const mock = new MockHostMessenger<HostRpcRegistry>({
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
      "agent.gui.listHarnesses": async () => {
        await holdCatalog?.();
        return {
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
            guiHarnessOptionSchema.parse({
              id: "qwen",
              label: "Qwen",
              available: true,
              error: null,
              modes: ["gui"],
              requiresApiKey: false,
              supportedPermissionModes: ["supervised"],
            }),
            guiHarnessOptionSchema.parse({
              id: "codex",
              label: "Codex",
              available: true,
              error: null,
              modes: ["gui"],
              requiresApiKey: false,
              supportedPermissionModes: ["supervised"],
            }),
          ],
        };
      },
    },
  });
  const transportFor = (method: string, params: unknown) =>
    method === "epic.createChat" &&
    isRecord(params) &&
    (params.forkSource === null || params.forkSource === undefined)
      ? (retryTransport ?? mock)
      : mock;
  const messenger: IHostMessenger<HostRpcRegistry> = {
    request: (method, params, options) =>
      transportFor(method, params).request(method, params, options),
    requestWithResponseTimeout: (method, params, timeout, options) =>
      transportFor(method, params).requestWithResponseTimeout(
        method,
        params,
        timeout,
        options,
      ),
  };
  return {
    ...listedComputer(hostId, viewer, messenger),
    requests,
    useRetryTransport: (transport: IHostMessenger<HostRpcRegistry>) => {
      retryTransport = transport;
    },
    holdCatalog: () => {
      const asked = Promise.withResolvers<void>();
      const held = Promise.withResolvers<void>();
      holdCatalog = () => {
        asked.resolve();
        return held.promise;
      };
      return { asked: asked.promise, release: () => held.resolve() };
    },
    retried: retried.promise,
  };
}
