/**
 * The older-host document arm as the comm graph reads it: a host that still
 * carries a chat's run settings in the epic document. The listed row's harness
 * decides which of the two a node believes.
 */
const bindingMock = vi.hoisted(
  (): { current: { readonly hostClient: unknown } | null } => ({
    current: null,
  }),
);

vi.mock("@/lib/host", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/host")>()),
  useHostBinding: () => bindingMock.current,
}));

import { act, cleanup, renderHook } from "@testing-library/react";
import { QueryClientProvider } from "@tanstack/react-query";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ReactNode } from "react";
import * as Y from "yjs";
import type { SnapshotMetaEpic } from "@traycer/protocol/host/epic/snapshot-meta";
import type { ChatRunSettings } from "@traycer/protocol/persistence/epic/foundation";
import { createTypedMap } from "@traycer/protocol/utils/yjs-utils";
import type { EpicStreamCallbacks } from "@traycer-clients/shared/host-transport/epic-stream-client";
import { HostClient } from "@traycer-clients/shared/host-client/host-client";
import { mockLocalHostEntry } from "@traycer-clients/shared/host-client/mock/mock-host-directory";
import { MockHostMessenger } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import {
  recordNegotiatedHostManifest,
  resetNegotiatedManifests,
} from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import { createRequestContextFixture } from "@traycer-clients/shared/test-fixtures/request-context";
import { hostRpcRegistry, type HostRpcRegistry } from "@/lib/host";
import { createHostQueryInvalidator } from "@/lib/host/query-invalidator";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useCommGraphAgents } from "@/components/epic-canvas/comm-graph/use-comm-graph-agents";
import { hostQueryKeys } from "@/lib/query-keys";
import { createAppQueryClient } from "@/lib/query-client";
import { EpicSessionContext } from "@/lib/registries/epic-session-registry";
import { chatListRow } from "@/lib/registries/test-support/record-list-rows";
import { type EpicStreamClientFactory } from "@/stores/epics/open-epic/store";
import {
  openStoreForTest,
  type OpenedStoreForTest,
} from "@/stores/epics/open-epic/test-support/open-store-for-test";

const EPIC_ID = "epic-test";
const HOST = "host-1";
const CHAT_ID = "doc-chat";

const SETTINGS: ChatRunSettings = {
  ultracode: false,
  harnessId: "claude",
  model: "opus",
  permissionMode: "full_access",
  reasoningEffort: null,
  serviceTier: null,
  agentMode: "regular",
  profileId: null,
};

function sessionMeta(): SnapshotMetaEpic {
  return {
    schemaVersion: "1.0",
    epicLight: {
      id: EPIC_ID,
      title: "Epic test",
      initialUserPrompt: "",
      ticketCount: 0,
      specCount: 0,
      storyCount: 0,
      reviewCount: 0,
      status: "open",
      createdAt: 0,
      updatedAt: 0,
      createdBy: "u",
      version: "1",
    },
    permissionRole: "editor",
    repos: [],
    workspaces: [],
    repoMapping: [],
    workspaceFolders: [],
    unresolvedRepos: [],
    hostStateVectorBase64: btoa(
      String.fromCharCode(...Y.encodeStateVector(new Y.Doc())),
    ),
  };
}

/** A session whose document holds one chat that carries run settings. */
function sessionWithDocChat(): OpenedStoreForTest {
  const captured: { value: EpicStreamCallbacks | null } = { value: null };
  const factory: EpicStreamClientFactory = (_id, callbacks) => {
    captured.value = callbacks;
    return {
      applyUpdate: () => undefined,
      awareness: () => undefined,
      applyArtifactRoomUpdate: () => undefined,
      artifactRoomAwareness: () => undefined,
      retryMigration: () => undefined,
      close: () => undefined,
    };
  };
  const handle = openStoreForTest({
    epicId: EPIC_ID,
    userId: null,
    factories: { streamClientFactory: factory, laneSelection: null },
    writeCommand: null,
  });
  if (captured.value === null) throw new Error("factory not invoked");
  const donor = new Y.Doc();
  const chat = new Y.Map<unknown>();
  chat.set("id", CHAT_ID);
  chat.set("title", "Doc chat");
  chat.set("parentId", null);
  chat.set("createdAt", 1);
  chat.set("updatedAt", 1);
  chat.set("isTitleEditedByUser", false);
  chat.set("hostId", HOST);
  chat.set("settings", createTypedMap(SETTINGS));
  const chats = new Y.Map<unknown>();
  chats.set(CHAT_ID, chat);
  donor.getMap("epic").set("chats", chats);
  captured.value.onSnapshot(sessionMeta(), Y.encodeStateAsUpdate(donor));
  return handle;
}

let session: OpenedStoreForTest | null = null;

const queryClient = createAppQueryClient();

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  queryClient.clear();
  bindingMock.current = null;
  resetNegotiatedManifests();
  useAuthStore.setState(useAuthStore.getInitialState(), true);
  session?.dispose();
  session = null;
});

/** A host that answers no run settings for any chat, as one does for a chat it will not serve. */
function bindHostAnsweringNoSettings(
  shouldFail: () => boolean,
): HostClient<HostRpcRegistry> {
  const spine = new HostClient<HostRpcRegistry>({
    registry: hostRpcRegistry,
    invalidator: createHostQueryInvalidator(queryClient),
    findHostById: (id) =>
      id === HOST ? { ...mockLocalHostEntry, hostId: HOST } : null,
    messenger: new MockHostMessenger<HostRpcRegistry>({
      registry: hostRpcRegistry,
      requestId: () => "req-1",
      handlers: {
        "epic.getChatRunSettingsBatch": (params) => {
          if (shouldFail()) throw new Error("host unavailable");
          return {
            entries: params.chatIds.map((chatId) => ({
              chatId,
              settings: null,
            })),
          };
        },
      },
    }),
  });
  spine.setRequestContext(
    createRequestContextFixture({
      origin: "renderer",
      bearerToken: "tok",
      identity: {
        userId: "viewer-1",
        username: "viewer-1",
        providerHandle: null,
      },
    }),
  );
  recordNegotiatedHostManifest(HOST, {
    "epic.getChatRunSettingsBatch": { major: 1, minor: 0 },
  });
  useAuthStore.setState({
    contextMetadata: { userId: "viewer-1", username: "viewer-1" },
  });
  bindingMock.current = {
    hostClient: {
      createRequesterForHostId: (hostId: string) =>
        spine.createRequesterForHostId(hostId),
    },
  };
  return spine;
}

function renderAgents(handle: OpenedStoreForTest, readsModels: boolean) {
  const wrapper = (props: { readonly children: ReactNode }) => (
    <QueryClientProvider client={queryClient}>
      <EpicSessionContext value={handle}>{props.children}</EpicSessionContext>
    </QueryClientProvider>
  );
  return renderHook(() => useCommGraphAgents(readsModels), { wrapper });
}

describe("useCommGraphAgents over an older host's document", () => {
  it("reads the harness and model off a document chat's run settings", () => {
    session = sessionWithDocChat();

    const { result } = renderAgents(session, false);

    const node = result.current.nodes.find((entry) => entry.id === CHAT_ID);
    expect(node?.harnessId).toBe("claude");
    expect(node?.model).toBe("opus");
  });

  it.each([
    { summary: "codex", harnessId: "codex" },
    { summary: "future-harness", harnessId: null },
  ])(
    "leaves the document's model unknown when the listed record names $summary",
    async ({ summary, harnessId }) => {
      session = sessionWithDocChat();
      const { result } = renderAgents(session, false);
      const handle = session;

      await act(async () => {
        handle.store.getState().applyChatRecords(
          [
            {
              ...chatListRow(CHAT_ID, "Doc chat", 0),
              originHostId: HOST,
              docResident: true,
              runSettingsSummary: summary,
            },
          ],
          null,
        );
        await handle.flush();
      });

      const node = result.current.nodes.find((entry) => entry.id === CHAT_ID);
      expect(node?.harnessId).toBe(harnessId);
      expect(node?.model).toBeNull();
    },
  );

  it("keeps the document's model when a listed record for the chat names no harness", async () => {
    session = sessionWithDocChat();
    const { result } = renderAgents(session, false);
    const handle = session;

    await act(async () => {
      handle.store.getState().applyChatRecords(
        [
          {
            ...chatListRow(CHAT_ID, "Doc chat", 0),
            originHostId: HOST,
            docResident: true,
            runSettingsSummary: null,
          },
        ],
        null,
      );
      await handle.flush();
    });

    const node = result.current.nodes.find((entry) => entry.id === CHAT_ID);
    expect(node?.harnessId).toBeNull();
    expect(node?.model).toBe("opus");
  });

  it.each(["invalidation", "credentials"] as const)(
    "keeps an authoritative null when a refresh fails after %s",
    async (refresh) => {
      session = sessionWithDocChat();
      let fail = false;
      const host = bindHostAnsweringNoSettings(() => fail);
      vi.useFakeTimers();
      const { result } = renderAgents(session, true);
      expect(
        result.current.nodes.find((entry) => entry.id === CHAT_ID)?.model,
      ).toBe("opus");

      await act(async () => {
        await vi.advanceTimersByTimeAsync(1);
      });
      expect(
        result.current.nodes.find((entry) => entry.id === CHAT_ID)?.model,
      ).toBeNull();
      expect(
        result.current.nodes.find((entry) => entry.id === CHAT_ID)?.harnessId,
      ).toBe("claude");

      fail = true;
      const queryKey = hostQueryKeys.methodScope(
        HOST,
        "epic.getChatRunSettingsBatch",
      );
      await act(async () => {
        if (refresh === "credentials") {
          for (const userId of ["other-1", "viewer-1"]) {
            host.setRequestContext(
              createRequestContextFixture({
                origin: "renderer",
                bearerToken: `tok-${userId}`,
                identity: { userId, username: userId, providerHandle: null },
              }),
            );
          }
        } else {
          await queryClient.invalidateQueries({ queryKey });
        }
        await vi.advanceTimersByTimeAsync(1);
      });
      const [query] = queryClient.getQueryCache().findAll({ queryKey });
      expect([query.state.status, query.state.fetchStatus]).toEqual([
        "error",
        "idle",
      ]);
      expect(
        result.current.nodes.find((entry) => entry.id === CHAT_ID)?.model,
      ).toBeNull();
    },
  );
});
