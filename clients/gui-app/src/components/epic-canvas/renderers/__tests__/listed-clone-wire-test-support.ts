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
import * as Y from "yjs";
import type { ChatRunSettings } from "@traycer/protocol/host/agent/gui/subscribe";
import type { EpicStreamCallbacks } from "@traycer-clients/shared/host-transport/epic-stream-client";
import type { SnapshotMetaEpic } from "@traycer/protocol/host/epic/snapshot-meta";
import { openStoreForTest } from "@/stores/epics/open-epic/test-support/open-store-for-test";

/** A pre-pivot document delivered by the host, not a projected test row. */
export function legacyChatSession(input: {
  readonly epicId: string;
  readonly chatId: string;
  readonly hostId: string;
  readonly owner: string;
  readonly title: string;
  readonly settings: ChatRunSettings;
}) {
  const document = new Y.Doc();
  const chat = new Y.Map<unknown>();
  chat.set("id", input.chatId);
  chat.set("title", input.title);
  chat.set("parentId", null);
  chat.set("createdAt", 0);
  chat.set("updatedAt", 0);
  chat.set("userId", input.owner);
  chat.set("hostId", input.hostId);
  chat.set("chatKind", "bot");
  chat.set("messages", new Y.Array<unknown>());
  chat.set("settings", new Y.Map(Object.entries(input.settings)));
  const chats = new Y.Map<unknown>();
  chats.set(input.chatId, chat);
  document.getMap("epic").set("title", "Legacy task");
  document.getMap("epic").set("artifacts", new Y.Map<unknown>());
  document.getMap("epic").set("chats", chats);
  const callbacks: { current: EpicStreamCallbacks | null } = { current: null };
  const opened = openStoreForTest({
    epicId: input.epicId,
    userId: null,
    writeCommand: null,
    factories: {
      laneSelection: null,
      streamClientFactory: (_id, next) => {
        callbacks.current = next;
        return {
          applyUpdate: () => undefined,
          awareness: () => undefined,
          applyArtifactRoomUpdate: () => undefined,
          artifactRoomAwareness: () => undefined,
          retryMigration: () => undefined,
          close: () => undefined,
        };
      },
    },
  });
  if (callbacks.current === null) throw new Error("expected epic stream");
  const meta: SnapshotMetaEpic = {
    schemaVersion: "1.0",
    epicLight: {
      id: input.epicId,
      title: "Legacy task",
      initialUserPrompt: "",
      ticketCount: 0,
      specCount: 0,
      storyCount: 0,
      reviewCount: 0,
      status: "open",
      createdAt: 0,
      updatedAt: 0,
      createdBy: input.owner,
      version: "1",
    },
    permissionRole: "editor",
    repos: [],
    workspaces: [],
    repoMapping: [],
    workspaceFolders: [],
    unresolvedRepos: [],
    hostStateVectorBase64: "AA==",
  };
  callbacks.current.onSnapshot(meta, Y.encodeStateAsUpdate(document));
  return opened;
}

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
    getLocalEntry: () => null,
    list: () => Promise.resolve([entry]),
    findById: (id: string) => (id === hostId ? entry : null),
    refresh: () => Promise.resolve([entry]),
    refreshForEra: () => Promise.resolve([entry]),
    invalidateInFlightRefresh: () => undefined,
  };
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
