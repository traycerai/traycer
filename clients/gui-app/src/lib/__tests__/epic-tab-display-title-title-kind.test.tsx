import type { ReactNode } from "react";
import { QueryClientProvider, type QueryClient } from "@tanstack/react-query";
import { cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { HostClient } from "@traycer-clients/shared/host-client/host-client";
import { mockLocalHostEntry } from "@traycer-clients/shared/host-client/mock/mock-host-directory";
import { MockHostMessenger } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import { createRequestContextFixture } from "@traycer-clients/shared/test-fixtures/request-context";
import {
  NO_CHAT_TITLE_OWNER,
  useEpicTabDisplayTitle,
} from "@/lib/epic-selectors";
import { hostRpcRegistry, type HostRpcRegistry } from "@/lib/host";
import { createHostQueryInvalidator } from "@/lib/host/query-invalidator";
import { createAppQueryClient } from "@/lib/query-client";
import {
  EpicSessionContext,
  EpicSessionHostClientContext,
} from "@/lib/registries/epic-session-registry";
import { useAuthStore } from "@/stores/auth/auth-store";
import type { EpicStreamClientFactory } from "@/stores/epics/open-epic/store";
import {
  openStoreForTest,
  type OpenedStoreForTest,
} from "@/stores/epics/open-epic/test-support/open-store-for-test";
import type { ChatProjection } from "@/stores/epics/open-epic/types";

// Neither arm is under test, and each reaches a plane this suite does not
// stand up (the terminal authority, the managed-command store).
vi.mock("@/hooks/terminal/use-terminal-display-title", () => ({
  useTerminalDisplayTitle: () => null,
}));
vi.mock("@/stores/managed-commands/managed-commands-for-chat", () => ({
  useManagedCommandOnHost: () => null,
}));
vi.mock("@/hooks/environment/use-environment-arms", () => ({
  useEnvironmentArmChats: () => [],
}));

const EPIC_ID = "epic-tab-title-kind";
const CHAT_ID = "chat-tab";
const VIEWER_ID = "viewer-1";

const fakeStreamClientFactory: EpicStreamClientFactory = () => ({
  applyUpdate: () => undefined,
  awareness: () => undefined,
  applyArtifactRoomUpdate: () => undefined,
  artifactRoomAwareness: () => undefined,
  retryMigration: () => undefined,
  close: () => undefined,
});

function projectedChat(overrides: Partial<ChatProjection>): ChatProjection {
  return {
    id: CHAT_ID,
    title: "",
    parentId: null,
    createdAt: 0,
    updatedAt: 0,
    userId: VIEWER_ID,
    ownedByViewer: true,
    hostId: mockLocalHostEntry.hostId,
    isTitleEditedByUser: false,
    docResident: false,
    pendingMove: false,
    archivedAt: null,
    settings: null,
    ...overrides,
  };
}

function chatsOf(rows: readonly ChatProjection[]) {
  return {
    allIds: rows.map((row) => row.id),
    byId: Object.fromEntries(rows.map((row) => [row.id, row])),
  };
}

interface Fixture {
  readonly handle: OpenedStoreForTest;
  readonly queryClient: QueryClient;
  readonly Wrapper: (props: { readonly children: ReactNode }) => ReactNode;
}

function createFixture(): Fixture {
  const queryClient = createAppQueryClient();
  const spine = new HostClient<HostRpcRegistry>({
    registry: hostRpcRegistry,
    invalidator: createHostQueryInvalidator(queryClient),
    findHostById: (hostId) =>
      hostId === mockLocalHostEntry.hostId ? mockLocalHostEntry : null,
    messenger: new MockHostMessenger<HostRpcRegistry>({
      registry: hostRpcRegistry,
      requestId: () => "title-kind-1",
      handlers: {
        "epic.listCloudChats": () => Promise.resolve({ chats: [] }),
      },
    }),
  });
  spine.setRequestContext(
    createRequestContextFixture({ origin: "renderer", bearerToken: "tok-1" }),
  );
  const client = spine.createRequester(mockLocalHostEntry);
  const handle = openStoreForTest({
    epicId: EPIC_ID,
    userId: VIEWER_ID,
    factories: {
      streamClientFactory: fakeStreamClientFactory,
      laneSelection: null,
    },
    writeCommand: null,
  });
  const Wrapper = (props: { readonly children: ReactNode }): ReactNode => (
    <QueryClientProvider client={queryClient}>
      <EpicSessionContext.Provider value={handle}>
        <EpicSessionHostClientContext.Provider value={client}>
          {props.children}
        </EpicSessionHostClientContext.Provider>
      </EpicSessionContext.Provider>
    </QueryClientProvider>
  );
  return { handle, queryClient, Wrapper };
}

interface TabNode {
  readonly id: string;
  readonly name: string;
  readonly type: "chat" | "spec";
  readonly titleOwner: typeof NO_CHAT_TITLE_OWNER;
  readonly hostId: string;
}

function tabOf(name: string, type: "chat" | "spec"): TabNode {
  return {
    id: CHAT_ID,
    name,
    type,
    titleOwner: NO_CHAT_TITLE_OWNER,
    hostId: mockLocalHostEntry.hostId,
  };
}

describe("useEpicTabDisplayTitle maps a saved untitled name to its kind's", () => {
  const fixtures: Fixture[] = [];

  beforeEach(() => {
    useAuthStore.setState({
      status: "signed-in",
      contextMetadata: { userId: VIEWER_ID, username: VIEWER_ID },
    });
  });

  afterEach(() => {
    cleanup();
    for (const fixture of fixtures) {
      fixture.handle.dispose();
      fixture.queryClient.clear();
    }
    fixtures.length = 0;
    useAuthStore.setState(useAuthStore.getInitialState(), true);
  });

  function titleOf(chats: readonly ChatProjection[], tab: TabNode): string {
    const fixture = createFixture();
    fixtures.push(fixture);
    fixture.handle.store.setState({ chats: chatsOf(chats) });
    const rendered = renderHook(
      () => useEpicTabDisplayTitle(tab, EPIC_ID, null),
      { wrapper: fixture.Wrapper },
    );
    return rendered.result.current.display;
  }

  it("reads a bot tab saved as Untitled agent as New bot", () => {
    expect(titleOf([projectedChat({})], tabOf("Untitled agent", "chat"))).toBe(
      "New bot",
    );
  });

  it("reads a thread tab saved as Untitled agent as New thread", () => {
    expect(
      titleOf(
        [projectedChat({ chatKind: "thread" })],
        tabOf("Untitled agent", "chat"),
      ),
    ).toBe("New thread");
  });

  it("keeps Untitled agent for a child agent's tab", () => {
    expect(
      titleOf(
        [
          projectedChat({ id: "parent-chat", title: "Parent" }),
          projectedChat({ parentId: "parent-chat" }),
        ],
        tabOf("Untitled agent", "chat"),
      ),
    ).toBe("Untitled agent");
  });

  it.each(["New bot", "New thread", "Untitled chat"])(
    "maps the other saved untitled name %s to the chat's kind",
    (saved) => {
      expect(titleOf([projectedChat({})], tabOf(saved, "chat"))).toBe(
        "New bot",
      );
    },
  );

  it("leaves a real saved title alone", () => {
    expect(titleOf([projectedChat({})], tabOf("Release notes", "chat"))).toBe(
      "Release notes",
    );
  });

  it("leaves a saved untitled name alone on a tab that is not a chat", () => {
    expect(titleOf([projectedChat({})], tabOf("Untitled agent", "spec"))).toBe(
      "Untitled agent",
    );
  });

  it("keeps Untitled agent for a chat the task holds no row for", () => {
    expect(titleOf([], tabOf("Untitled agent", "chat"))).toBe("Untitled agent");
  });
});
