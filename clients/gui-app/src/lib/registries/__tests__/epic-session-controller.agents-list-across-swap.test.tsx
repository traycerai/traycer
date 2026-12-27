/**
 * A task whose serving host changes (computer to pool, pool to computer) swaps
 * its mounted session for a successor, and the successor's chat rows come only
 * from its own first list read, which starts after it is mounted. The agents
 * list the sidebar reads must not go empty in between: the successor holds the
 * rows the outgoing session showed, opens them against its own host, keeps
 * those its first answer does not name, and drops them all on a failed read
 * before any answer. The controller, the registry, both stores and their
 * runtime workers are real; only the lane transport is driven.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { POOL_HOST_ID } from "@traycer-clients/shared/host-client/host-directory";
import { mockLocalHostEntry } from "@traycer-clients/shared/host-client/mock/mock-host-directory";
import { useChatRowOpenRef } from "@/components/epic-canvas/sidebar/use-chat-row-open-ref";
import { HostDirectoryReadingContext } from "@/hooks/host/use-host-directory-reading";
import { taskChatPlaceNow } from "@/lib/canvas/tile-open/chat-open-gate";
import { beginPendingChatCreation } from "@/lib/chats/pending-chat-creations";
import { __resetEpicParkingForTests } from "@/lib/epics/epic-parking";
import {
  useEpicNodeHostId,
  useEpicNodeOwnerUserId,
} from "@/lib/epic-selectors";
import {
  mountTestSelectionAuthority,
  type SelectionAuthorityFixture,
} from "@/lib/host/test-support/selection-authority-fixture";
import { resetFakeDurableStreamTransports } from "@/lib/host/test-support/fake-durable-stream-transport";
import {
  __setEpicRuntimeWorkerFactoryForTests,
  getEpicRuntimeWorkerFactoryOverride,
} from "@/lib/registries/epic-runtime-worker-factory-slot";
import { getEpicSessionController } from "@/lib/registries/epic-session-controller";
import { __getOpenEpicRegistryForTests } from "@/lib/registries/epic-session-registry";
import {
  defaultTestEpicSessionEnvironment,
  installTestEpicSessionEnvironment,
  openTestEpicTab,
} from "@/lib/registries/test-support/epic-session-controller-test-support";
import {
  assertTestFixture,
  COMPLETE_TEST_LANE_MANIFEST,
  installPoolTaskTransportSpy,
} from "@/lib/registries/test-support/epic-session-pool-test-support";
import { chatListRow } from "@/lib/registries/test-support/epic-session-swap-test-support";
import { FollowMountedEpicSession } from "@/lib/registries/test-support/follow-mounted-epic-session";
import { seedLanes } from "@/lib/registries/test-support/pool-task-tab-fixture";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { isProvisionalRecordRow } from "@/stores/epics/open-epic/record-stand-ins";
import type {
  OpenEpicState,
  OpenEpicStoreHandle,
} from "@/stores/epics/open-epic/store";
import { useSelectionAuthorityStore } from "@/stores/host/selection-authority-store";
import { useTabsStore } from "@/stores/tabs/store";
import type { RuntimeWorkerLike } from "@/stores/epics/open-epic/runtime/worker/spawn-epic-runtime-worker";

const USER_ID = "user-a";
const COMPUTER_HOST_ID = "host-b";
const CHAT_A = "chat-a";
const CHAT_B = "chat-b";
const CHAT_PENDING = "chat-pending";
const TAB_NAME = "Synthetic task";

interface Direction {
  readonly name: string;
  /** The host serving the task once `mount` has run. */
  readonly from: string;
  /** The host serving it once `move` has run. */
  readonly to: string;
  readonly mount: () => SelectionAuthorityFixture;
  readonly move: (authority: SelectionAuthorityFixture) => void;
}

const COMPUTER_ENTRY = {
  hostId: COMPUTER_HOST_ID,
  kind: "remote" as const,
  teamOwned: false,
  route: "relay" as const,
};

const DIRECTIONS: readonly Direction[] = [
  {
    name: "computer to pool",
    from: COMPUTER_HOST_ID,
    to: POOL_HOST_ID,
    mount: () =>
      mountTestSelectionAuthority({
        hosts: [COMPUTER_ENTRY],
        readyComputers: [COMPUTER_HOST_ID],
      }),
    move: (authority) => {
      authority.goCold(COMPUTER_HOST_ID);
    },
  },
  {
    name: "pool to computer",
    from: POOL_HOST_ID,
    to: COMPUTER_HOST_ID,
    mount: () =>
      mountTestSelectionAuthority({
        hosts: [COMPUTER_ENTRY],
      }),
    move: (authority) => {
      authority.connectComputer(COMPUTER_HOST_ID);
      authority.finishReturnDamping();
    },
  },
];

/** The ids the mounted handle showed each time something notified. */
interface AgentsSample {
  readonly handle: OpenEpicStoreHandle | null;
  readonly chats: readonly string[];
}

const stopObserving: (() => void)[] = [];

function signedInAs(userId: string): void {
  useAuthStore
    .getState()
    .setSignedIn(
      { userId, userName: userId, email: `${userId}@example.com` },
      { userId, username: userId },
      [],
    );
}

/**
 * Samples the mounted handle's chat ids on every registry
 * notification and on every notification of the handle mounted at that moment.
 */
function observeAgents(epicId: string): AgentsSample[] {
  const registry = __getOpenEpicRegistryForTests();
  const samples: AgentsSample[] = [];
  let watched: OpenEpicStoreHandle | null = null;
  let unwatch = (): void => undefined;
  const sample = (): void => {
    const handle = registry.peek(epicId);
    if (handle === null) {
      samples.push({ handle: null, chats: [] });
      return;
    }
    const state = handle.store.getState();
    samples.push({
      handle,
      chats: [...state.chats.allIds],
    });
  };
  const follow = (): void => {
    const handle = registry.peek(epicId);
    if (handle !== watched) {
      unwatch();
      watched = handle;
      unwatch =
        handle === null ? () => undefined : handle.store.subscribe(sample);
    }
    sample();
  };
  const stopRegistry = registry.subscribe(follow);
  follow();
  stopObserving.push(() => {
    stopRegistry();
    unwatch();
  });
  return samples;
}

function sorted(ids: readonly string[]): string[] {
  return ids.slice().sort();
}

interface Swapped {
  readonly epicId: string;
  readonly tabId: string;
  readonly outgoing: OpenEpicStoreHandle;
  readonly successor: OpenEpicStoreHandle;
  readonly samples: readonly AgentsSample[];
}

/**
 * Mounts the task on `direction.from`, shows chats A and B on that session (and a pending creation when `withPending`), then moves the
 * serving host to `direction.to` and returns once the registry reports the
 * successor. No list answer is given to the successor.
 */
async function swapAcross(
  direction: Direction,
  withPending: boolean,
): Promise<Swapped> {
  const slug = `${direction.from}-${direction.to}-${withPending ? "creating" : "second"}`;
  const epicId = `epic-agents-across-swap-${slug}`;
  const tabId = `tab-agents-across-swap-${slug}`;
  const controller = getEpicSessionController();
  const registry = __getOpenEpicRegistryForTests();
  const spy = installPoolTaskTransportSpy(COMPLETE_TEST_LANE_MANIFEST);
  signedInAs(USER_ID);
  const authority = direction.mount();
  expect(authority.snapshot().servingPeer?.kind).toBe(
    direction.from === POOL_HOST_ID ? "pool" : "computer",
  );
  openTestEpicTab(tabId, epicId, TAB_NAME);
  controller.attachSurface(epicId, tabId);
  await waitFor(() => expect(spy.sessions).toHaveLength(1));
  seedLanes(spy.sessions.at(0), `${slug}-epoch-1`, TAB_NAME);
  await waitFor(() => expect(registry.peek(epicId)).not.toBeNull());
  const outgoing = registry.peek(epicId);
  assertTestFixture(outgoing, "expected the mounted outgoing session");

  act(() => {
    const state = outgoing.store.getState();
    state.applyChatRecords(
      [chatListRow(CHAT_A, "A", 1), chatListRow(CHAT_B, "B", 1)],
      null,
    );
    if (withPending) {
      beginPendingChatCreation(epicId, {
        chatId: CHAT_PENDING,
        hostId: direction.from,
        parentChatId: null,
        title: "",
        ownerUserId: USER_ID,
      });
    }
  });
  const shownChats = withPending
    ? [CHAT_A, CHAT_B, CHAT_PENDING]
    : [CHAT_A, CHAT_B];
  await waitFor(() => {
    const state = outgoing.store.getState();
    expect(sorted(state.chats.allIds)).toEqual(sorted(shownChats));
  });

  const samples = observeAgents(epicId);
  direction.move(authority);
  expect(authority.snapshot().servingPeer?.kind).toBe(
    direction.to === POOL_HOST_ID ? "pool" : "computer",
  );
  await waitFor(() => expect(spy.sessions).toHaveLength(2));
  seedLanes(spy.sessions.at(1), `${slug}-epoch-2`, TAB_NAME);
  await waitFor(() => expect(registry.peek(epicId)).not.toBe(outgoing));
  const successor = registry.peek(epicId);
  assertTestFixture(successor, "expected the mounted successor session");
  expect(controller.readTabSnapshot(epicId, tabId).sessionHostId).toBe(
    direction.to,
  );
  return { epicId, tabId, outgoing, successor, samples };
}

/** Every sample, from before the swap until now, holds `chats`. */
function expectNeverEmpty(swapped: Swapped, chats: readonly string[]): void {
  expect(swapped.samples.some((s) => s.handle === swapped.outgoing)).toBe(true);
  expect(swapped.samples.some((s) => s.handle === swapped.successor)).toBe(
    true,
  );
  for (const sample of swapped.samples) {
    expect(sample.chats).toEqual(expect.arrayContaining([...chats]));
  }
}

describe("the agents list across an in-place session swap", () => {
  let previousWorkerFactory: (() => RuntimeWorkerLike) | null = null;

  beforeEach(() => {
    window.localStorage.clear();
    useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
    useTabsStore.setState(useTabsStore.getInitialState(), true);
    __getOpenEpicRegistryForTests().disposeAll();
    __resetEpicParkingForTests();
    resetFakeDurableStreamTransports();
    installTestEpicSessionEnvironment(defaultTestEpicSessionEnvironment());
    previousWorkerFactory = getEpicRuntimeWorkerFactoryOverride();
  });

  afterEach(() => {
    for (const stop of stopObserving.splice(0)) stop();
    cleanup();
    __getOpenEpicRegistryForTests().disposeAll();
    useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
    useTabsStore.setState(useTabsStore.getInitialState(), true);
    __resetEpicParkingForTests();
    useSelectionAuthorityStore.getState().reset();
    useAuthStore.getState().setSignedOut();
    __setEpicRuntimeWorkerFactoryForTests(previousWorkerFactory);
    vi.restoreAllMocks();
  });

  describe.each(DIRECTIONS)("$name", (direction) => {
    it("shows chats A and B in every frame of a second window's swap", async () => {
      const swapped = await swapAcross(direction, false);

      expect(sorted(swapped.successor.store.getState().chats.allIds)).toEqual([
        CHAT_A,
        CHAT_B,
      ]);
      expectNeverEmpty(swapped, [CHAT_A, CHAT_B]);
    });

    it("keeps a provisional chat row's host and reads its published copy through the successor's host", async () => {
      const swapped = await swapAcross(direction, false);
      const controller = getEpicSessionController();
      const row = swapped.successor.store.getState().chats.byId[CHAT_A];
      expect(row.hostId).toBe("test-host");
      const queryClient = new QueryClient();
      const useReadOpenRef = () => {
        const ownerHostId = useEpicNodeHostId(CHAT_A);
        const ownerUserId = useEpicNodeOwnerUserId(CHAT_A);
        return useChatRowOpenRef({
          epicId: swapped.epicId,
          nodeId: CHAT_A,
          nodeName: "A",
          ownerHostId,
          ownerUserId,
          sessionHostId: controller.readTabSnapshot(
            swapped.epicId,
            swapped.tabId,
          ).sessionHostId,
        });
      };

      const live = renderHook(useReadOpenRef, {
        wrapper: (props: { readonly children: ReactNode }) => (
          <QueryClientProvider client={queryClient}>
            <FollowMountedEpicSession epicId={swapped.epicId}>
              {props.children}
            </FollowMountedEpicSession>
          </QueryClientProvider>
        ),
      });
      expect(live.result.current().node).toMatchObject({
        type: "chat",
        hostId: "test-host",
      });
      live.unmount();

      const directory = {
        entries: [{ ...mockLocalHostEntry, hostId: COMPUTER_HOST_ID }],
        loading: false,
      };
      const published = renderHook(useReadOpenRef, {
        wrapper: (props: { readonly children: ReactNode }) => (
          <QueryClientProvider client={queryClient}>
            <HostDirectoryReadingContext value={directory}>
              <FollowMountedEpicSession epicId={swapped.epicId}>
                {props.children}
              </FollowMountedEpicSession>
            </HostDirectoryReadingContext>
          </QueryClientProvider>
        ),
      });
      const asked = published.result.current();
      expect(taskChatPlaceNow(swapped.epicId, asked)?.tile).toMatchObject({
        type: "published-chat",
        ownerHostId: "test-host",
        hostId: direction.to,
      });
      published.unmount();
    });

    it("keeps the provisional row of a chat the first list answer omits, beside the chat it serves", async () => {
      const swapped = await swapAcross(direction, false);

      act(() => {
        swapped.successor.store
          .getState()
          .applyChatRecords([chatListRow(CHAT_A, "A served", 2)], null);
      });
      await waitFor(() =>
        expect(
          swapped.successor.store.getState().chats.byId[CHAT_A].title,
        ).toBe("A served"),
      );
      const state = swapped.successor.store.getState();
      expect(state.chats.byId[CHAT_A].hostId).not.toBeNull();
      expect(state.chats.allIds).toEqual([CHAT_A, CHAT_B]);
      expect(isProvisionalRecordRow(state, CHAT_B)).toBe(true);
    });

    it("drops the provisional rows when the list read failed", async () => {
      const swapped = await swapAcross(direction, false);

      act(() => {
        swapped.successor.store.getState().setChatRecordListFailed(true);
      });
      await waitFor(() =>
        expect(swapped.successor.store.getState().chats.allIds).toEqual([]),
      );
    });

    it("holds a chat as provisional until its list answer serves it", async () => {
      const swapped = await swapAcross(direction, false);
      const successorState = (): OpenEpicState =>
        swapped.successor.store.getState();

      expect(isProvisionalRecordRow(successorState(), CHAT_A)).toBe(true);

      act(() => {
        successorState().applyChatRecords(
          [chatListRow(CHAT_A, "A served", 2)],
          null,
        );
      });
      await waitFor(() =>
        expect(successorState().chats.byId[CHAT_A].title).toBe("A served"),
      );
      expect(isProvisionalRecordRow(successorState(), CHAT_A)).toBe(false);
    });

    it("keeps a chat the answer omits out of the publication-target coverage", async () => {
      const swapped = await swapAcross(direction, false);
      const successorState = (): OpenEpicState =>
        swapped.successor.store.getState();
      await waitFor(() =>
        expect(successorState().chats.allIds).toContain(CHAT_B),
      );

      act(() => {
        successorState().recordChatPublicationRedirectRevision(
          "revision-1",
          true,
          1,
          [CHAT_A],
        );
        successorState().applyChatRecords([chatListRow(CHAT_A, "A", 2)], null);
      });
      await waitFor(() =>
        expect(isProvisionalRecordRow(successorState(), CHAT_A)).toBe(false),
      );

      const { chatPublicationTargetCoverage, chats } = successorState();
      expect(chatPublicationTargetCoverage).toEqual([CHAT_A]);
      expect(chats.allIds).toEqual([CHAT_A, CHAT_B]);
    });
  });

  it("shows the creating window's pending chat once, beside A and B, once its ordered carry has published", async () => {
    const swapped = await swapAcross(DIRECTIONS[0], true);
    const successorState = (): OpenEpicState =>
      swapped.successor.store.getState();

    await waitFor(() =>
      expect(successorState().chats.allIds).toContain(CHAT_PENDING),
    );
    expect(sorted(successorState().chats.allIds)).toEqual(
      sorted([CHAT_A, CHAT_B, CHAT_PENDING]),
    );
    // The carried pending stand-in keeps the host it was started on.
    expect(successorState().chats.byId[CHAT_PENDING].hostId).toBe(
      COMPUTER_HOST_ID,
    );
    const { recordStandIns } = successorState();
    expect(recordStandIns.pendingChatIds).toContain(CHAT_PENDING);
    expect(
      Object.hasOwn(recordStandIns.provisionalChatSourceHosts, CHAT_PENDING),
    ).toBe(false);
    expectNeverEmpty(swapped, [CHAT_A, CHAT_B]);
    for (const sample of swapped.samples) {
      expect(new Set(sample.chats).size).toBe(sample.chats.length);
    }
  });
});
