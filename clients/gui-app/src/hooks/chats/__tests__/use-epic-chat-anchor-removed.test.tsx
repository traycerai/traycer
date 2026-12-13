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
import { cloudChatListQueryKey } from "@/lib/chats/cloud-chat-list-cache";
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
/** When set, the next list request is answered only when the test settles it. */
let heldAnswer: PromiseWithResolvers<{ chats: CloudChatSummaryV14[] }> | null =
  null;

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
  chatId: string,
): CloudChatSummaryV14 {
  return {
    identity: { taskId, chatId, ownerUserId: TEAMMATE },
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

function mountHook(epicId: string) {
  return renderHook(() => useEpicChatAnchorRemoved(epicId, TEAMMATE, CHAT_ID), {
    wrapper: Providers,
  });
}

/** Every committed render's answer, for a chat the test can switch. */
function mountRecording(chatId: string) {
  const seen: boolean[] = [];
  const view = renderHook(
    (props: { readonly chatId: string }) => {
      const answer = useEpicChatAnchorRemoved(EPIC_ID, TEAMMATE, props.chatId);
      seen.push(answer);
      return answer;
    },
    { wrapper: Providers, initialProps: { chatId } },
  );
  return { view, seen };
}

/** A list answer for the signed-in viewer that omits the chat. */
function dropRefs(): void {
  act(() => {
    handle.store.getState().applyChatRecordRefs([], null, true, viewerId());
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
  heldAnswer = null;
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
        if (heldAnswer !== null) {
          const held = heldAnswer;
          heldAnswer = null;
          return held.promise;
        }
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
    expect(mountHook(EPIC_ID).result.current).toBe(true);
    cleanup();

    const other = renderHook(
      () => useEpicChatAnchorRemoved(EPIC_ID, "someone-else", CHAT_ID),
      { wrapper: Providers },
    );
    expect(other.result.current).toBe(false);
    cleanup();

    answerRefs(undefined);
    expect(mountHook(EPIC_ID).result.current).toBe(true);
  });
});

describe("a chat only the cloud list holds", () => {
  it("shows from a 1.4 row that states it", async () => {
    hostList = [cloudRow(REMOVED_AT, EPIC_ID, CHAT_ID)];

    const view = mountHook(EPIC_ID);

    await waitFor(() => {
      expect(view.result.current).toBe(true);
    });
  });

  it("says nothing for a row that does not state it, or for another task's row", async () => {
    hostList = [
      cloudRow(undefined, EPIC_ID, CHAT_ID),
      cloudRow(REMOVED_AT, "other-task", CHAT_ID),
    ];

    const view = mountHook(EPIC_ID);
    await waitFor(() => {
      expect(listRequests).toBeGreaterThan(0);
    });

    expect(view.result.current).toBe(false);
  });

  it("clears once a newer answer no longer lists the chat", async () => {
    hostList = [cloudRow(REMOVED_AT, EPIC_ID, CHAT_ID)];
    const view = mountHook(EPIC_ID);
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

  it("reads the list again when the host's list turns 1.4", async () => {
    recordNegotiatedHostManifest(HOST_ID, AT_1_3);
    hostList = [cloudRow(undefined, EPIC_ID, CHAT_ID)];
    const view = mountHook(EPIC_ID);
    await waitFor(() => {
      expect(listRequests).toBe(1);
    });

    hostList = [cloudRow(REMOVED_AT, EPIC_ID, CHAT_ID)];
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
    hostList = [cloudRow(REMOVED_AT, EPIC_ID, CHAT_ID)];
  });

  async function mountBoth() {
    answerRefs(REMOVED_AT);
    const view = mountHook(EPIC_ID);
    await waitFor(() => {
      expect(listRequests).toBe(1);
    });
    expect(view.result.current).toBe(true);
    return view;
  }

  it.each([
    {
      loss: "a snapshot without the chat",
      lose: (): void => {
        dropRefs();
      },
    },
    {
      loss: "a stream removal",
      lose: (): void => {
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
      },
    },
  ])(
    "follows the cloud list once the references lose the chat to $loss: kept while it states it, gone with a fresh read that no longer lists it",
    async ({ lose }) => {
      const view = await mountBoth();
      const reader = mountListReader();

      lose();
      expect(view.result.current).toBe(true);

      hostList = [];
      await act(async () => {
        await reader.result.current.refetch();
      });

      await waitFor(() => {
        expect(view.result.current).toBe(false);
      });
    },
  );

  it("goes on an account switch, once the new account's list no longer lists the chat", async () => {
    const view = await mountBoth();
    hostList = [];

    act(() => {
      signInAs("viewer-b");
    });

    await waitFor(() => {
      expect(view.result.current).toBe(false);
    });
  });

  it("is false under a session for another task, for both sources", () => {
    answerRefs(REMOVED_AT);

    const view = mountHook("another-task");

    expect(view.result.current).toBe(false);
    expect(listRequests).toBe(0);
  });
});

describe("a chat only the cloud list holds, whatever the clock reads", () => {
  it("shows a positive that a later read brings, though both reads end at one instant", async () => {
    hostList = [];
    const view = mountHook(EPIC_ID);
    const reader = mountListReader();
    await waitFor(() => {
      expect(listRequests).toBe(1);
    });
    expect(view.result.current).toBe(false);

    hostList = [cloudRow(REMOVED_AT, EPIC_ID, CHAT_ID)];
    await act(async () => {
      await reader.result.current.refetch();
    });

    await waitFor(() => {
      expect(view.result.current).toBe(true);
    });
  });
});

describe("a hook switched to another chat or viewer", () => {
  it("answers false in the first committed render for a chat listed without the stamp", async () => {
    hostList = [
      cloudRow(REMOVED_AT, EPIC_ID, "thread-a"),
      cloudRow(undefined, EPIC_ID, "thread-b"),
    ];
    const { view, seen } = mountRecording("thread-a");
    await waitFor(() => {
      expect(view.result.current).toBe(true);
    });
    const before = seen.length;

    view.rerender({ chatId: "thread-b" });

    expect(seen[before]).toBe(false);
    expect(seen.slice(before)).not.toContain(true);
  });

  it("answers false in the first committed render for another viewer whose cache is empty", async () => {
    hostList = [cloudRow(REMOVED_AT, EPIC_ID, "thread-a")];
    const { view, seen } = mountRecording("thread-a");
    await waitFor(() => {
      expect(view.result.current).toBe(true);
    });
    const before = seen.length;
    hostList = [];

    act(() => {
      signInAs("viewer-b");
    });

    expect(seen[before]).toBe(false);
    expect(seen.slice(before)).not.toContain(true);
  });
});

describe("a reference present without the field", () => {
  it("takes the stamp from a current 1.4 cloud row that states it", async () => {
    hostList = [cloudRow(REMOVED_AT, EPIC_ID, CHAT_ID)];
    answerRefs(undefined);

    const view = mountHook(EPIC_ID);

    await waitFor(() => {
      expect(view.result.current).toBe(true);
    });
  });

  it("says nothing while the cloud row does not state it either", async () => {
    hostList = [cloudRow(undefined, EPIC_ID, CHAT_ID)];
    answerRefs(undefined);

    const view = mountHook(EPIC_ID);
    await waitFor(() => {
      expect(listRequests).toBe(1);
    });

    expect(view.result.current).toBe(false);
  });
});

describe("a tile closed while the cloud list changes", () => {
  it("reads the current answer when it opens again after the list stopped stating the chat", async () => {
    hostList = [cloudRow(REMOVED_AT, EPIC_ID, CHAT_ID)];
    const first = mountHook(EPIC_ID);
    const reader = mountListReader();
    await waitFor(() => {
      expect(first.result.current).toBe(true);
    });
    first.unmount();

    // While it is closed another reader sees the chat unlisted, then a
    // computer that lists it without stating anything.
    hostList = [];
    await act(async () => {
      await reader.result.current.refetch();
    });
    recordNegotiatedHostManifest(HOST_ID, AT_1_3);
    hostList = [cloudRow(undefined, EPIC_ID, CHAT_ID)];
    await act(async () => {
      await reader.result.current.refetch();
    });
    const second = mountHook(EPIC_ID);

    expect(second.result.current).toBe(false);
    await waitFor(() => {
      expect(second.result.current).toBe(false);
    });
  });

  it("reads the current answer when it opens again after the list began to state the chat", async () => {
    hostList = [cloudRow(undefined, EPIC_ID, CHAT_ID)];
    const first = mountHook(EPIC_ID);
    const reader = mountListReader();
    await waitFor(() => {
      expect(listRequests).toBe(1);
    });
    expect(first.result.current).toBe(false);
    first.unmount();

    hostList = [cloudRow(REMOVED_AT, EPIC_ID, CHAT_ID)];
    await act(async () => {
      await reader.result.current.refetch();
    });
    const second = mountHook(EPIC_ID);

    await waitFor(() => {
      expect(second.result.current).toBe(true);
    });
  });
});

describe("a read at 1.3 still in flight when the host's list turns 1.4", () => {
  it("is decided by the 1.4 answer, which has a slot of its own, and not by the late 1.3 one", async () => {
    recordNegotiatedHostManifest(HOST_ID, AT_1_3);
    const slotNow = (): readonly unknown[] =>
      cloudChatListQueryKey({
        hostId: HOST_ID,
        viewerUserId: "viewer-a",
        taskId: EPIC_ID,
      });
    const slotAt13 = slotNow();
    heldAnswer = Promise.withResolvers();
    const late13 = heldAnswer;
    const view = mountHook(EPIC_ID);
    await waitFor(() => {
      expect(listRequests).toBe(1);
    });

    hostList = [cloudRow(REMOVED_AT, EPIC_ID, CHAT_ID)];
    act(() => {
      recordNegotiatedHostManifest(HOST_ID, AT_1_4);
    });
    expect(slotNow()).not.toEqual(slotAt13);
    await waitFor(() => {
      expect(view.result.current).toBe(true);
    });

    // The 1.3 answer, released late, lists the chat without stating anything.
    late13.resolve({ chats: [cloudRow(undefined, EPIC_ID, CHAT_ID)] });
    await act(async () => {
      await late13.promise;
    });

    expect(view.result.current).toBe(true);
    expect(listRequests).toBe(2);
  });
});
