/**
 * Whether a thread read by owner and chat started from a message since
 * removed, from the real hook over its two sources: the task's chat references
 * and the task's cloud chat list, which the host answers and whose manifest
 * says at which minor.
 */
import type { ReactNode } from "react";
import {
  notifyManager,
  QueryClient,
  QueryClientProvider,
} from "@tanstack/react-query";
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { HostClient } from "@traycer-clients/shared/host-client/host-client";
import { MockHostMessenger } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import { mockLocalHostEntry } from "@traycer-clients/shared/host-client/mock/mock-host-directory";
import {
  recordNegotiatedHostManifest,
  resetNegotiatedManifests,
} from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import { createRequestContextFixture } from "@traycer-clients/shared/test-fixtures/request-context";
import type { CloudChatSummaryV14 } from "@traycer/protocol/host/epic/cloud-chat-kind";
import {
  chatProjection,
  coolAllEpics,
  warmEpic,
} from "@/components/layout/tabs/side-strip/__tests__/warm-epic-fixture";
import { useCloudChatList } from "@/hooks/chats/use-cloud-chat-queries";
import { useEpicChatAnchorRemoved } from "@/hooks/chats/use-epic-chat-anchor-removed";
import { manifestOf } from "@/lib/bots-in-tasks/test-support/negotiated-methods";
import { hostRpcRegistry, type HostRpcRegistry } from "@/lib/host";
import { createHostQueryInvalidator } from "@/lib/host/query-invalidator";
import {
  __getOpenEpicRegistryForTests,
  EpicSessionContext,
  EpicSessionHostClientContext,
  handleHostIds,
} from "@/lib/registries/epic-session-registry";
import { useAuthStore } from "@/stores/auth/auth-store";
import type { OpenEpicStoreHandle } from "@/stores/epics/open-epic/store";

const EPIC_ID = "epic-anchor-removed";
const HOST_ID = mockLocalHostEntry.hostId;
const CHAT_ID = "thread-1";
const TEAMMATE = "teammate-1";
const REMOVED_AT = 1_700_000_000_000;

const AT_1_4 = manifestOf(["epic.listCloudChats"], {
  "epic.listCloudChats": { major: 1, minor: 4 },
});
const AT_1_3 = manifestOf(["epic.listCloudChats"], {
  "epic.listCloudChats": { major: 1, minor: 3 },
});

let queryClient: QueryClient;
let client: HostClient<HostRpcRegistry>;
let handle: OpenEpicStoreHandle;
/** The moment `Date.now()` reads; the hook compares answers against it. */
let clock = 0;
/** What the host's cloud list answers. */
let hostList: CloudChatSummaryV14[] = [];
let listRequests = 0;

function signInAs(userId: string): void {
  useAuthStore.setState({
    status: "signed-in",
    contextMetadata: { userId, username: userId },
    profile: { userId, userName: userId, email: `${userId}@example.com` },
  });
}

function cloudRow(
  anchorRemovedAt: number | undefined,
  taskId: string,
): CloudChatSummaryV14 {
  return {
    identity: { taskId, chatId: CHAT_ID, ownerUserId: TEAMMATE },
    ownerHostId: "their-host",
    createdAt: 1,
    visibility: "task",
    title: "Thread",
    isTitleEditedByUser: false,
    parentChatId: null,
    isArchived: false,
    runSettingsSummary: null,
    metadataUpdatedAt: 2,
    headSha256: null,
    publishedAt: null,
    throughRecordSeq: null,
    isOwnedByViewer: false,
    anchorRemovedAt,
  };
}

function viewerId(): string {
  const viewer = useAuthStore.getState().profile?.userId ?? null;
  if (viewer === null) throw new Error("nobody is signed in");
  return viewer;
}

/** A list answer for the signed-in viewer that carries this chat. */
function answerRefs(anchorRemovedAt: number | undefined): void {
  act(() => {
    handle.store.getState().applyChatRecordRefs(
      [
        {
          chatId: CHAT_ID,
          ownerUserId: TEAMMATE,
          originHostId: "their-host",
          title: "Thread",
          publicId: null,
          pendingMove: false,
          anchorRemovedAt,
        },
      ],
      null,
      true,
      viewerId(),
    );
  });
}

function Providers(props: { readonly children: ReactNode }): ReactNode {
  return (
    <QueryClientProvider client={queryClient}>
      <EpicSessionContext value={handle}>
        <EpicSessionHostClientContext value={client}>
          {props.children}
        </EpicSessionHostClientContext>
      </EpicSessionContext>
    </QueryClientProvider>
  );
}

function mountHook(epicId: string = EPIC_ID) {
  return renderHook(() => useEpicChatAnchorRemoved(epicId, TEAMMATE, CHAT_ID), {
    wrapper: Providers,
  });
}

/** A reader of the list that is not the hook, whose refetch stands for any later answer. */
function mountListReader() {
  return renderHook(
    () => useCloudChatList({ client, taskId: EPIC_ID, enabled: true }),
    { wrapper: Providers },
  );
}

beforeEach(() => {
  clock = 1000;
  listRequests = 0;
  hostList = [];
  vi.spyOn(Date, "now").mockImplementation(() => clock);
  notifyManager.setScheduler(queueMicrotask);
  queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  signInAs("viewer-a");
  const messenger = new MockHostMessenger<HostRpcRegistry>({
    registry: hostRpcRegistry,
    requestId: () => "anchor-removed-hook",
    handlers: {
      "epic.listCloudChats": () => {
        listRequests += 1;
        return { chats: [...hostList] };
      },
    },
  });
  const spine = new HostClient<HostRpcRegistry>({
    registry: hostRpcRegistry,
    invalidator: createHostQueryInvalidator(queryClient),
    findHostById: (hostId) => (hostId === HOST_ID ? mockLocalHostEntry : null),
    messenger,
  });
  spine.setRequestContext(
    createRequestContextFixture({ origin: "renderer", bearerToken: "token" }),
  );
  client = spine.createRequester(mockLocalHostEntry);
  warmEpic(EPIC_ID, [chatProjection("local-chat", {})]);
  const warmed = __getOpenEpicRegistryForTests().peek(EPIC_ID);
  if (warmed === null) throw new Error(`${EPIC_ID} is not warm`);
  handleHostIds.set(warmed, HOST_ID);
  handle = warmed;
  recordNegotiatedHostManifest(HOST_ID, AT_1_4);
});

afterEach(() => {
  cleanup();
  coolAllEpics();
  queryClient.clear();
  resetNegotiatedManifests();
  useAuthStore.getState().setSignedOut();
  vi.mocked(Date.now).mockRestore();
  notifyManager.setScheduler((callback) => setTimeout(callback, 0));
});

describe("the references alone", () => {
  it("is true for the owner's entry that states it, false for another owner's and for an entry that does not", () => {
    answerRefs(REMOVED_AT);
    expect(mountHook().result.current).toBe(true);
    cleanup();

    const other = renderHook(
      () => useEpicChatAnchorRemoved(EPIC_ID, "someone-else", CHAT_ID),
      { wrapper: Providers },
    );
    expect(other.result.current).toBe(false);
    cleanup();

    answerRefs(undefined);
    expect(mountHook().result.current).toBe(true);
  });
});

describe("a chat only the cloud list holds", () => {
  it("shows from a 1.4 row that states it", async () => {
    hostList = [cloudRow(REMOVED_AT, EPIC_ID)];

    const view = mountHook();

    await waitFor(() => {
      expect(view.result.current).toBe(true);
    });
  });

  it("says nothing for a row that does not state it, or for another task's row", async () => {
    hostList = [
      cloudRow(undefined, EPIC_ID),
      cloudRow(REMOVED_AT, "other-task"),
    ];

    const view = mountHook();
    await waitFor(() => {
      expect(listRequests).toBeGreaterThan(0);
    });

    expect(view.result.current).toBe(false);
  });

  it("clears once a newer answer no longer lists the chat", async () => {
    hostList = [cloudRow(REMOVED_AT, EPIC_ID)];
    const view = mountHook();
    const reader = mountListReader();
    await waitFor(() => {
      expect(view.result.current).toBe(true);
    });

    hostList = [];
    clock += 1;
    await act(async () => {
      await reader.result.current.refetch();
    });

    await waitFor(() => {
      expect(view.result.current).toBe(false);
    });
  });

  it("stays across a downgrade to 1.3 while the chat is still listed", async () => {
    hostList = [cloudRow(REMOVED_AT, EPIC_ID)];
    const view = mountHook();
    const reader = mountListReader();
    await waitFor(() => {
      expect(view.result.current).toBe(true);
    });

    // The older host lists the chat and states nothing about it.
    recordNegotiatedHostManifest(HOST_ID, AT_1_3);
    hostList = [cloudRow(undefined, EPIC_ID)];
    clock += 1;
    await act(async () => {
      await reader.result.current.refetch();
    });

    expect(view.result.current).toBe(true);
  });

  it("reads the list again when the host's list turns 1.4", async () => {
    recordNegotiatedHostManifest(HOST_ID, AT_1_3);
    hostList = [cloudRow(undefined, EPIC_ID)];
    const view = mountHook();
    await waitFor(() => {
      expect(listRequests).toBe(1);
    });

    hostList = [cloudRow(REMOVED_AT, EPIC_ID)];
    clock += 1;
    act(() => {
      recordNegotiatedHostManifest(HOST_ID, AT_1_4);
    });

    await waitFor(() => {
      expect(view.result.current).toBe(true);
    });
    expect(listRequests).toBe(2);
  });
});

describe("with both sources populated", () => {
  beforeEach(() => {
    hostList = [cloudRow(REMOVED_AT, EPIC_ID)];
  });

  async function mountBoth() {
    answerRefs(REMOVED_AT);
    const view = mountHook();
    await waitFor(() => {
      expect(listRequests).toBe(1);
    });
    expect(view.result.current).toBe(true);
    // From here the host has lost sight of the chat, as the person has.
    hostList = [];
    clock += 1;
    return view;
  }

  it("goes on a stream removal, and the list is read again", async () => {
    const view = await mountBoth();

    act(() => {
      handle.store.getState().applyChatRecordRefDelta(
        {
          kind: "remove",
          epicId: EPIC_ID,
          chatId: CHAT_ID,
          reason: "deleted",
        },
        viewerId(),
      );
    });

    await waitFor(() => {
      expect(view.result.current).toBe(false);
    });
    expect(listRequests).toBe(2);
  });

  it("goes on a references snapshot that omits the chat, and the list is read again", async () => {
    const view = await mountBoth();

    act(() => {
      handle.store.getState().applyChatRecordRefs([], null, true, viewerId());
    });

    await waitFor(() => {
      expect(view.result.current).toBe(false);
    });
    expect(listRequests).toBe(2);
  });

  it("goes on an account switch, and the new account's list is read", async () => {
    const view = await mountBoth();

    act(() => {
      signInAs("viewer-b");
    });

    await waitFor(() => {
      expect(view.result.current).toBe(false);
    });
    expect(listRequests).toBeGreaterThanOrEqual(2);
  });

  it("is false under a session for another task, for both sources", async () => {
    answerRefs(REMOVED_AT);

    const view = mountHook("another-task");

    expect(view.result.current).toBe(false);
    expect(listRequests).toBe(0);
  });
});
