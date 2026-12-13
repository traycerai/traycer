import type { ReactNode } from "react";
import {
  notifyManager,
  QueryClient,
  QueryClientProvider,
} from "@tanstack/react-query";
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { HostClient } from "@traycer-clients/shared/host-client/host-client";
import { HostRpcError } from "@traycer-clients/shared/host-transport/host-messenger";
import { MockHostMessenger } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import { mockLocalHostEntry } from "@traycer-clients/shared/host-client/mock/mock-host-directory";
import {
  recordNegotiatedHostManifest,
  resetNegotiatedManifests,
} from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import { createRequestContextFixture } from "@traycer-clients/shared/test-fixtures/request-context";
import type { CloudChatSummaryV13 } from "@traycer/protocol/host/epic/cloud-chat-kind";
import {
  chatProjection,
  coolAllEpics,
  warmEpic,
} from "@/components/layout/tabs/side-strip/__tests__/warm-epic-fixture";
import { useCloudChatList } from "@/hooks/chats/use-cloud-chat-queries";
import { manifestOf } from "@/lib/bots-in-tasks/test-support/negotiated-methods";
import { useUnlabelledCloudChat } from "@/lib/bots-in-tasks/unlabelled-cloud-chat";
import { hostRpcRegistry, type HostRpcRegistry } from "@/lib/host";
import { createHostQueryInvalidator } from "@/lib/host/query-invalidator";
import {
  __getOpenEpicRegistryForTests,
  EpicSessionContext,
  EpicSessionHostClientContext,
  handleHostIds,
} from "@/lib/registries/epic-session-registry";
import { useAuthStore } from "@/stores/auth/auth-store";

/**
 * Whether the open task's cloud list holds a chat with no label, from the
 * real hook over the real list query: the host answers `epic.listCloudChats`,
 * the manifest says at which minor.
 */

const EPIC_ID = "epic-unlabelled-hook";
const HOST_ID = mockLocalHostEntry.hostId;
const OWNER = "teammate-user";
const LABELLED = "labelled-chat";
const UNLABELLED = "unlabelled-chat";

const STATES_KINDS = manifestOf(["epic.listCloudChats"], {
  "epic.listCloudChats": { major: 1, minor: 3 },
});
const NOT_STATING_KINDS = manifestOf(["epic.listCloudChats"], {
  "epic.listCloudChats": { major: 1, minor: 2 },
});

function row(chatId: string, extra: Partial<CloudChatSummaryV13>) {
  const summary: CloudChatSummaryV13 = {
    identity: { taskId: EPIC_ID, chatId, ownerUserId: OWNER },
    ownerHostId: "their-host",
    createdAt: 1,
    visibility: "task",
    title: chatId,
    isTitleEditedByUser: false,
    parentChatId: null,
    isArchived: false,
    runSettingsSummary: null,
    metadataUpdatedAt: 2,
    headSha256: null,
    publishedAt: null,
    throughRecordSeq: null,
    isOwnedByViewer: false,
    ...extra,
  };
  return summary;
}

let queryClient: QueryClient;
let client: HostClient<HostRpcRegistry>;
/** The moment `Date.now()` reads: the suite sets the fetch and version-change times itself. */
let clock = 0;
/** How many times the host was asked for the task's list. */
let listRequests = 0;
/** Whether the host holds every list request after the first answer, to refuse it when the test says. */
let refuseAfterFirst = false;
/** The refusals the test has not yet given: one for each request the host holds. */
let pendingRefusals: Array<(error: HostRpcError) => void> = [];

function Providers(props: { readonly children: ReactNode }): ReactNode {
  const handle = __getOpenEpicRegistryForTests().peek(EPIC_ID);
  if (handle === null) throw new Error(`${EPIC_ID} is not warm`);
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

function unlabelledAnswer(chatId: string) {
  return renderHook(
    () =>
      useUnlabelledCloudChat({
        epicId: EPIC_ID,
        ownerUserId: OWNER,
        chatId,
      }),
    { wrapper: Providers },
  );
}

beforeEach(() => {
  clock = 1000;
  listRequests = 0;
  refuseAfterFirst = false;
  pendingRefusals = [];
  vi.spyOn(Date, "now").mockImplementation(() => clock);
  // The query tells its observers in a microtask, so a flush of microtasks is a flush of it.
  notifyManager.setScheduler(queueMicrotask);
  queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  useAuthStore.setState({
    status: "signed-in",
    contextMetadata: { userId: "viewer-1", username: "viewer-1" },
  });
  const messenger = new MockHostMessenger<HostRpcRegistry>({
    registry: hostRpcRegistry,
    requestId: () => "unlabelled-hook",
    handlers: {
      "epic.listCloudChats": () => {
        listRequests += 1;
        // Held until the test refuses it, so the list shows as fetching meanwhile.
        if (refuseAfterFirst && listRequests > 1) {
          return new Promise<never>((_resolve, reject) => {
            pendingRefusals.push(reject);
          });
        }
        return {
          chats: [row(LABELLED, { chatKind: "bot" }), row(UNLABELLED, {})],
        };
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
  const handle = __getOpenEpicRegistryForTests().peek(EPIC_ID);
  if (handle === null) throw new Error(`${EPIC_ID} is not warm`);
  handleHostIds.set(handle, HOST_ID);
});

afterEach(() => {
  cleanup();
  coolAllEpics();
  queryClient.clear();
  // The computer is forgotten, so the next test reads it for the first time.
  resetNegotiatedManifests();
  vi.mocked(Date.now).mockRestore();
  notifyManager.setScheduler((callback) => setTimeout(callback, 0));
});

/** The hook mounted at the current time, whose list then answers a millisecond later. */
function mountThenFetchAfter(chatId: string) {
  const mounted = unlabelledAnswer(chatId);
  clock += 1;
  return mounted;
}

/** A reader of the list that is not the hook, as the side list is. */
function mountListReader() {
  return renderHook(
    () => useCloudChatList({ client, taskId: EPIC_ID, enabled: true }),
    { wrapper: Providers },
  );
}

describe("useUnlabelledCloudChat", () => {
  it("is true for a teammate's chat with no label, and false for a labelled one, from a host that states kinds", async () => {
    recordNegotiatedHostManifest(HOST_ID, STATES_KINDS);

    const unlabelled = mountThenFetchAfter(UNLABELLED);
    const labelled = unlabelledAnswer(LABELLED);

    await waitFor(() => {
      expect(unlabelled.result.current).toBe(true);
    });
    expect(labelled.result.current).toBe(false);
  });

  it("is false for a chat the list does not hold", async () => {
    recordNegotiatedHostManifest(HOST_ID, STATES_KINDS);

    const unlabelled = mountThenFetchAfter(UNLABELLED);
    const missing = unlabelledAnswer("not-in-the-list");

    await waitFor(() => {
      expect(unlabelled.result.current).toBe(true);
    });
    expect(missing.result.current).toBe(false);
  });

  it("is false from a host whose list states no kinds", async () => {
    recordNegotiatedHostManifest(HOST_ID, NOT_STATING_KINDS);
    const reader = mountListReader();
    await waitFor(() => {
      expect(reader.result.current.data).toBeDefined();
    });

    const unlabelled = unlabelledAnswer(UNLABELLED);

    expect(unlabelled.result.current).toBe(false);
    expect(listRequests).toBe(1);
  });

  it("is false for rows fetched in the same millisecond the host's kinds were first read", async () => {
    recordNegotiatedHostManifest(HOST_ID, STATES_KINDS);

    const unlabelled = unlabelledAnswer(UNLABELLED);

    // The list answers at the very time the host was read, and the hook asks again.
    await waitFor(() => {
      expect(listRequests).toBe(2);
    });
    await waitFor(() => {
      expect(queryClient.isFetching()).toBe(0);
    });
    expect(unlabelled.result.current).toBe(false);
  });

  it("is true for rows fetched a millisecond after the host's kinds were first read", async () => {
    recordNegotiatedHostManifest(HOST_ID, STATES_KINDS);

    const unlabelled = mountThenFetchAfter(UNLABELLED);

    await waitFor(() => {
      expect(unlabelled.result.current).toBe(true);
    });
    expect(listRequests).toBe(1);
  });

  it("is false for rows cached before the hook first mounted, then fetches the list again by itself and is true", async () => {
    recordNegotiatedHostManifest(HOST_ID, STATES_KINDS);
    const reader = mountListReader();
    await waitFor(() => {
      expect(reader.result.current.data).toBeDefined();
    });
    expect(listRequests).toBe(1);
    clock = 2000;

    const unlabelled = mountThenFetchAfter(UNLABELLED);

    expect(unlabelled.result.current).toBe(false);
    await waitFor(() => {
      expect(listRequests).toBe(2);
    });
    await waitFor(() => {
      expect(unlabelled.result.current).toBe(true);
    });
  });

  it("stays false for rows fetched before the host began to state kinds, until the list is fetched again", async () => {
    recordNegotiatedHostManifest(HOST_ID, NOT_STATING_KINDS);
    const reader = mountListReader();
    await waitFor(() => {
      expect(reader.result.current.data).toBeDefined();
    });
    const unlabelled = unlabelledAnswer(UNLABELLED);
    expect(unlabelled.result.current).toBe(false);
    // The host's list now states kinds: a later negotiation, after the fetch.
    clock = 2000;
    act(() => {
      recordNegotiatedHostManifest(HOST_ID, STATES_KINDS);
    });
    clock = 2001;

    expect(unlabelled.result.current).toBe(false);
    await waitFor(() => {
      expect(listRequests).toBe(2);
    });
    await waitFor(() => {
      expect(unlabelled.result.current).toBe(true);
    });
  });

  describe("when the host refuses the list again", () => {
    const REFUSAL = new HostRpcError({
      code: "E_INVALID_ARGUMENT",
      message: "The host refuses the list",
      requestId: "unlabelled-hook",
      method: "epic.listCloudChats",
      fatalDetails: null,
    });

    /** Lets the query, the re-render and the effects run, with no timer. */
    async function flushMicrotasks(): Promise<void> {
      for (let turn = 0; turn < 5; turn += 1) {
        await act(async () => {
          await Promise.resolve();
        });
      }
    }

    /** Refuses the oldest held request, and lets what follows run. */
    async function refuseOne(): Promise<void> {
      await act(async () => {
        pendingRefusals.shift()?.(REFUSAL);
      });
      await flushMicrotasks();
    }

    /** Cached rows, older than the moment the hook first reads the host. */
    async function mountOverStaleCachedRows() {
      refuseAfterFirst = true;
      recordNegotiatedHostManifest(HOST_ID, STATES_KINDS);
      const reader = mountListReader();
      await waitFor(() => {
        expect(reader.result.current.data).toBeDefined();
      });
      clock = 2000;
      const mounted = mountThenFetchAfter(UNLABELLED);
      await flushMicrotasks();
      return mounted;
    }

    it("asks once more for the stale rows, not again and again, and stays false", async () => {
      const unlabelled = await mountOverStaleCachedRows();
      expect(listRequests).toBe(2);
      expect(pendingRefusals).toHaveLength(1);

      await refuseOne();

      expect(listRequests).toBe(2);
      expect(pendingRefusals).toHaveLength(0);
      clock += 1;
      await flushMicrotasks();
      expect(listRequests).toBe(2);
      expect(unlabelled.result.current).toBe(false);
    });

    it("may ask once more after what the host states changes, and then stops again", async () => {
      const unlabelled = await mountOverStaleCachedRows();
      await refuseOne();
      expect(listRequests).toBe(2);

      // The list stops stating kinds, and later states them again: a new moment.
      act(() => {
        recordNegotiatedHostManifest(HOST_ID, NOT_STATING_KINDS);
      });
      clock = 4000;
      act(() => {
        recordNegotiatedHostManifest(HOST_ID, STATES_KINDS);
      });
      clock = 4001;
      await flushMicrotasks();

      // The list is keyed by the version it is asked at: each move reads its
      // own slot once, the lower version's and then the first one's again.
      expect(listRequests).toBe(4);
      expect(pendingRefusals).toHaveLength(2);
      await refuseOne();
      expect(listRequests).toBe(4);
      await refuseOne();
      // The hook asks once more.
      expect(listRequests).toBe(5);
      await refuseOne();

      expect(listRequests).toBe(5);
      expect(pendingRefusals).toHaveLength(0);
      expect(unlabelled.result.current).toBe(false);
    });
  });
});
