import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { QueryClientProvider, type QueryClient } from "@tanstack/react-query";
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { HostClient } from "@traycer-clients/shared/host-client/host-client";
import { mockLocalHostEntry } from "@traycer-clients/shared/host-client/mock/mock-host-directory";
import { MockHostMessenger } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import { createRequestContextFixture } from "@traycer-clients/shared/test-fixtures/request-context";
import { hostRpcRegistry, type HostRpcRegistry } from "@/lib/host";
import { createHostQueryInvalidator } from "@/lib/host/query-invalidator";
import { createAppQueryClient } from "@/lib/query-client";
import type { ChatProjection } from "@/stores/epics/open-epic/types";
import type { OpenEpicState } from "@/stores/epics/open-epic/store";
import { openLookupSession } from "@/lib/chats/__tests__/chat-lookup-fixture";
import type { OpenedStoreForTest } from "@/stores/epics/open-epic/test-support/open-store-for-test";

const world = vi.hoisted(
  (): {
    projection:
      | (Pick<OpenEpicState, "chats"> &
          Partial<
            Pick<
              OpenEpicState,
              "chatRecordListFailed" | "chatRecordListWithoutAgents"
            >
          >)
      | null;
    handle: OpenedStoreForTest | null;
  } => ({
    projection: null,
    handle: null,
  }),
);

vi.mock("@/lib/commands/sources/open/use-active-epic-projection", () => ({
  useActiveEpicProjection: () => world.projection,
  useActiveEpicHandle: () => world.handle,
}));
vi.mock("@/hooks/host/use-addressable-host-id", () => ({
  useAddressableHostId: () => HOST_ID,
}));
vi.mock("@/lib/host", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/host")>()),
  useHostClient: () => null,
}));

import { useLatestConversationWorkspaceSeed } from "@/hooks/worktree/use-latest-conversation-workspace-seed";

const HOST_ID = mockLocalHostEntry.hostId;
const EPIC_ID = "epic-1";

function projectionOf(hostId: string | null): Pick<OpenEpicState, "chats"> {
  const chat: ChatProjection = {
    id: "chat-1",
    title: "chat-1",
    parentId: null,
    createdAt: 1,
    updatedAt: 1,
    userId: null,
    ownedByViewer: true,
    hostId,
    isTitleEditedByUser: false,
    docResident: false,
    pendingMove: false,
    archivedAt: null,
    settings: null,
  };
  return { chats: { allIds: [chat.id], byId: { [chat.id]: chat } } };
}

const BINDING = {
  binding: {
    entries: [
      {
        workspacePath: "/repo",
        mode: "worktree" as const,
        repoIdentifier: null,
        worktreePath: "/repo/.worktrees/a",
        branch: "feature",
        isPrimary: true,
        isImported: false,
        setupState: "succeeded" as const,
        setupTerminalSessionId: null,
        setupExitCode: null,
        setupFailedAt: null,
        createdAt: 1,
        ownedSubmodules: [],
      },
    ],
  },
  missingWorktreePaths: [],
};

interface ControllableHost {
  readonly client: HostClient<HostRpcRegistry>;
  readonly queryClient: QueryClient;
  readonly reads: Array<{ resolve: () => void; fail: () => void }>;
  readonly Wrapper: (props: { readonly children: ReactNode }) => ReactNode;
}

/** A host whose `worktree.getBinding` answers when the test says so. */
function controllableHost(): ControllableHost {
  const queryClient = createAppQueryClient();
  const reads: Array<{ resolve: () => void; fail: () => void }> = [];
  let requestSeq = 0;
  const spine = new HostClient<HostRpcRegistry>({
    registry: hostRpcRegistry,
    invalidator: createHostQueryInvalidator(queryClient),
    findHostById: (hostId) =>
      hostId === mockLocalHostEntry.hostId ? mockLocalHostEntry : null,
    messenger: new MockHostMessenger<HostRpcRegistry>({
      registry: hostRpcRegistry,
      requestId: () => {
        requestSeq += 1;
        return `req-${String(requestSeq)}`;
      },
      handlers: {
        "worktree.getBinding": () =>
          new Promise((resolve, reject) => {
            reads.push({
              resolve: () => {
                resolve(BINDING);
              },
              fail: () => {
                reject(new Error("binding unavailable"));
              },
            });
          }),
      },
    }),
  });
  spine.setRequestContext(
    createRequestContextFixture({ origin: "renderer", bearerToken: "tok-1" }),
  );
  const client = spine.createRequester(mockLocalHostEntry);
  const Wrapper = (props: { readonly children: ReactNode }): ReactNode => (
    <QueryClientProvider client={queryClient}>
      {props.children}
    </QueryClientProvider>
  );
  return { client, queryClient, reads, Wrapper };
}

function mountSeed(host: ControllableHost) {
  return renderHook(
    () =>
      useLatestConversationWorkspaceSeed(EPIC_ID, {
        hostId: HOST_ID,
        hostClient: host.client,
      }),
    { wrapper: host.Wrapper },
  );
}

beforeEach(() => {
  world.projection = projectionOf(null);
});

afterEach(() => {
  cleanup();
  world.handle?.dispose();
  world.handle = null;
});

describe("useLatestConversationWorkspaceSeed's pending", () => {
  it("settles an optional folder seed when the whole inventory read fails", () => {
    world.handle = openLookupSession();
    world.projection = {
      ...projectionOf(null),
      chatRecordListWithoutAgents: true,
    };
    const host = controllableHost();
    const { result, rerender } = mountSeed(host);
    expect(result.current).toEqual({ seed: null, pending: true });
    world.projection = {
      ...projectionOf(HOST_ID),
      chatRecordListWithoutAgents: true,
      chatRecordListFailed: true,
    };
    rerender();
    expect(result.current).toEqual({ seed: null, pending: false });
    expect(host.reads).toHaveLength(0);
  });
  it("is true while the binding of a readable owner loads, and false, with the seed, once it lands", async () => {
    const host = controllableHost();
    const { result } = mountSeed(host);

    await waitFor(() => {
      expect(host.reads).toHaveLength(1);
    });
    expect(result.current.pending).toBe(true);
    expect(result.current.seed).toBeNull();

    act(() => {
      host.reads[0].resolve();
    });

    await waitFor(() => {
      expect(result.current.pending).toBe(false);
    });
    expect(result.current.seed?.sourceOwnerId).toBe("chat-1");
  });

  it("is false once the binding read fails, so it never reads as loading forever", async () => {
    // No retry: the app client's one retry waits on a real delay, and what
    // is asserted is the settled failure, not the retry policy.
    const host = controllableHost();
    host.queryClient.setDefaultOptions({ queries: { retry: false } });
    const { result } = mountSeed(host);
    await waitFor(() => {
      expect(host.reads).toHaveLength(1);
    });
    expect(result.current.pending).toBe(true);

    act(() => {
      host.reads[0].fail();
    });

    await waitFor(() => {
      expect(result.current.pending).toBe(false);
    });
    expect(host.reads).toHaveLength(1);
    expect(result.current.seed).toBeNull();
  });

  describe("is false, and nothing is read, when the owner cannot be read", () => {
    it("because the epic has no conversation", () => {
      world.projection = { chats: { allIds: [], byId: {} } };
      const host = controllableHost();
      const { result } = mountSeed(host);

      expect(result.current).toEqual({ seed: null, pending: false });
      expect(host.reads).toHaveLength(0);
    });

    it("because the latest conversation lives on another host", () => {
      world.projection = projectionOf("host-elsewhere");
      const host = controllableHost();
      const { result } = mountSeed(host);

      expect(result.current).toEqual({ seed: null, pending: false });
      expect(host.reads).toHaveLength(0);
    });

    it("because there is no epic", () => {
      const host = controllableHost();
      const { result } = renderHook(
        () =>
          useLatestConversationWorkspaceSeed(null, {
            hostId: HOST_ID,
            hostClient: host.client,
          }),
        { wrapper: host.Wrapper },
      );

      expect(result.current).toEqual({ seed: null, pending: false });
      expect(host.reads).toHaveLength(0);
    });
  });
});
