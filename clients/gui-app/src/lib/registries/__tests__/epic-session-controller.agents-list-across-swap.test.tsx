/**
 * A task whose serving host changes (computer to pool, pool to computer) swaps
 * its mounted session for a successor, and the successor's chat and
 * terminal-agent rows come only from its own first list read, which starts
 * after it is mounted. The agents list the sidebar reads must not go empty in
 * between: the successor holds the rows the outgoing session showed until its
 * first answer, opens them against its own host, and drops them on that answer
 * or on a failed read. The controller, the registry, both stores and their
 * runtime workers are real; only the lane transport is driven.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { TuiAgentRecordSummaryV13 } from "@traycer/protocol/host/epic/tui-agent-records";
import { POOL_HOST_ID } from "@traycer-clients/shared/host-client/host-directory";
import { useRenameCanvasTab } from "@/components/epic-canvas/canvas/use-rename-canvas-tab";
import { agentReparentRoute } from "@/components/epic-canvas/dnd/sidebar-agent-reparent-route";
import { terminalAgentUsesDocRename } from "@/hooks/epic/use-terminal-agent-doc-rename";
import { useChatRowOpenRef } from "@/components/epic-canvas/sidebar/use-chat-row-open-ref";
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
import {
  chatListRow,
  tuiAgentListRow,
} from "@/lib/registries/test-support/epic-session-swap-test-support";
import { FollowMountedEpicSession } from "@/lib/registries/test-support/follow-mounted-epic-session";
import { seedLanes } from "@/lib/registries/test-support/pool-task-tab-fixture";
import type { EpicArtifactRef } from "@/stores/epics/canvas/types";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import type {
  OpenEpicState,
  OpenEpicStoreHandle,
} from "@/stores/epics/open-epic/store";
import { useSelectionAuthorityStore } from "@/stores/host/selection-authority-store";
import { useTabsStore } from "@/stores/tabs/store";
import type { RuntimeWorkerLike } from "@/stores/epics/open-epic/runtime/worker/spawn-epic-runtime-worker";

const renamed = vi.hoisted(() => ({ terminalAgentIds: [] as string[] }));

vi.mock("@/hooks/epic/use-epic-tui-agent-mutations", () => ({
  useEpicRenameTuiAgent: () => ({
    mutateAsync: (variables: { readonly tuiAgentId: string }) => {
      renamed.terminalAgentIds.push(variables.tuiAgentId);
      return Promise.resolve();
    },
  }),
}));
vi.mock("@/hooks/epic/use-epic-chat-mutations", () => ({
  useEpicRenameChat: () => ({ mutateAsync: () => Promise.resolve() }),
}));
vi.mock("@/hooks/epic/use-epic-node-mutations", () => ({
  useEpicRenameArtifact: () => ({ mutateAsync: () => Promise.resolve() }),
}));

const USER_ID = "user-a";
const TERMINAL_HOST_ID = tuiAgentListRow("probe", "").hostId;
const COMPUTER_HOST_ID = "host-b";
const CHAT_A = "chat-a";
const CHAT_B = "chat-b";
const AGENT_T = "tui-t";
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
        savedPick: COMPUTER_HOST_ID,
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
        savedPick: COMPUTER_HOST_ID,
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
  readonly tuiAgents: readonly string[];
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
 * Samples the mounted handle's chat and terminal-agent ids on every registry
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
      samples.push({ handle: null, chats: [], tuiAgents: [] });
      return;
    }
    const state = handle.store.getState();
    samples.push({
      handle,
      chats: [...state.chats.allIds],
      tuiAgents: [...state.tuiAgents.allIds],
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

function docResidentTerminalRow(): TuiAgentRecordSummaryV13 {
  const row = tuiAgentListRow(AGENT_T, "T");
  if (row.origin !== "registry") throw new Error("expected a registry row");
  return { ...row, docResident: true, origin: "doc" };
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
 * Mounts the task on `direction.from`, shows chats A and B and terminal agent T
 * on that session (and a pending creation when `withPending`), then moves the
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
    state.applyTuiAgentRecords([docResidentTerminalRow()], null);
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
    expect(state.tuiAgents.allIds).toEqual([AGENT_T]);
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

/** Every sample, from before the swap until now, holds `chats` and `tuiAgents`. */
function expectNeverEmpty(
  swapped: Swapped,
  chats: readonly string[],
  tuiAgents: readonly string[],
): void {
  expect(swapped.samples.some((s) => s.handle === swapped.outgoing)).toBe(true);
  expect(swapped.samples.some((s) => s.handle === swapped.successor)).toBe(
    true,
  );
  for (const sample of swapped.samples) {
    expect(sample.chats).toEqual(expect.arrayContaining([...chats]));
    expect(sample.tuiAgents).toEqual(expect.arrayContaining([...tuiAgents]));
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
    it("shows chats A and B and terminal agent T in every frame of a second window's swap", async () => {
      const swapped = await swapAcross(direction, false);

      expect(sorted(swapped.successor.store.getState().chats.allIds)).toEqual([
        CHAT_A,
        CHAT_B,
      ]);
      expectNeverEmpty(swapped, [CHAT_A, CHAT_B], [AGENT_T]);
    });

    it("holds terminal agent T in the successor until its first terminal list answer", async () => {
      const swapped = await swapAcross(direction, false);

      expect(swapped.successor.store.getState().tuiAgents.allIds).toEqual([
        AGENT_T,
      ]);
      expect(
        swapped.successor.store.getState().tuiAgents.byId[AGENT_T].title,
      ).toBe("T");
      expectNeverEmpty(swapped, [], [AGENT_T]);

      act(() => {
        swapped.successor.store.getState().applyTuiAgentRecords([], null);
      });
      await waitFor(() =>
        expect(swapped.successor.store.getState().tuiAgents.allIds).toEqual([]),
      );
    });

    it("opens a provisional chat row against the successor's host", async () => {
      const swapped = await swapAcross(direction, false);
      const controller = getEpicSessionController();
      const row = swapped.successor.store.getState().chats.byId[CHAT_A];
      expect(row.hostId).toBeNull();
      const queryClient = new QueryClient();

      const { result } = renderHook(
        () => {
          const ownerHostId = useEpicNodeHostId(CHAT_A);
          const ownerUserId = useEpicNodeOwnerUserId(CHAT_A);
          return useChatRowOpenRef({
            epicId: swapped.epicId,
            nodeId: CHAT_A,
            nodeName: "A",
            openableType: "chat",
            ownerHostId,
            ownerUserId,
            sessionHostId: controller.readTabSnapshot(
              swapped.epicId,
              swapped.tabId,
            ).sessionHostId,
          });
        },
        {
          wrapper: (props: { readonly children: ReactNode }) => (
            <QueryClientProvider client={queryClient}>
              <FollowMountedEpicSession epicId={swapped.epicId}>
                {props.children}
              </FollowMountedEpicSession>
            </QueryClientProvider>
          ),
        },
      );

      expect(result.current().hostId).toBe(direction.to);
    });

    it("drops the provisional rows of a plane on its first list answer and keeps the other plane's", async () => {
      const swapped = await swapAcross(direction, false);

      act(() => {
        swapped.successor.store
          .getState()
          .applyChatRecords([chatListRow(CHAT_A, "A served", 2)], null);
      });
      await waitFor(() =>
        expect(swapped.successor.store.getState().chats.allIds).toEqual([
          CHAT_A,
        ]),
      );
      const served = swapped.successor.store.getState().chats.byId[CHAT_A];
      expect(served.title).toBe("A served");
      expect(served.hostId).not.toBeNull();
      expect(swapped.successor.store.getState().tuiAgents.allIds).toEqual([
        AGENT_T,
      ]);
    });

    it("drops the provisional rows of a plane whose list read failed", async () => {
      const swapped = await swapAcross(direction, false);

      act(() => {
        swapped.successor.store.getState().setChatRecordListFailed(true);
      });
      await waitFor(() =>
        expect(swapped.successor.store.getState().chats.allIds).toEqual([]),
      );
      expect(swapped.successor.store.getState().tuiAgents.allIds).toEqual([
        AGENT_T,
      ]);

      act(() => {
        swapped.successor.store.getState().markTuiAgentRecordListFailed();
      });
      await waitFor(() =>
        expect(swapped.successor.store.getState().tuiAgents.allIds).toEqual([]),
      );
    });

    it("refuses a rename and a reparent of a provisional terminal agent, then allows them once its list answer serves it", async () => {
      const swapped = await swapAcross(direction, false);
      const successorState = (): OpenEpicState =>
        swapped.successor.store.getState();
      await waitFor(() =>
        expect(successorState().tuiAgents.allIds).toEqual([AGENT_T]),
      );
      const renameArtifact = vi
        .spyOn(successorState(), "renameArtifact")
        .mockResolvedValue(false);
      const tab: EpicArtifactRef = {
        id: AGENT_T,
        instanceId: "instance-t",
        type: "terminal-agent",
        name: "T",
        hostId: TERMINAL_HOST_ID,
      };
      const node = {
        id: AGENT_T,
        family: "agent" as const,
        type: "terminal-agent" as const,
        parentId: null,
      };
      const queryClient = new QueryClient();
      const { result } = renderHook(
        () => useRenameCanvasTab(swapped.epicId, swapped.tabId),
        {
          wrapper: (props: { readonly children: ReactNode }) => (
            <QueryClientProvider client={queryClient}>
              <FollowMountedEpicSession epicId={swapped.epicId}>
                {props.children}
              </FollowMountedEpicSession>
            </QueryClientProvider>
          ),
        },
      );

      expect(successorState().tuiAgents.byId[AGENT_T].docResident).toBe(true);
      expect(
        terminalAgentUsesDocRename(successorState(), AGENT_T, TERMINAL_HOST_ID),
      ).toBe(false);
      expect(agentReparentRoute(successorState(), node, TERMINAL_HOST_ID)).toBe(
        "unavailable",
      );
      await act(async () => {
        result.current(tab, "Renamed");
        await Promise.resolve();
      });
      expect(renameArtifact).not.toHaveBeenCalled();
      expect(renamed.terminalAgentIds).toEqual([]);

      act(() => {
        successorState().applyTuiAgentRecords(
          [{ ...docResidentTerminalRow(), title: "T served", revision: 2 }],
          null,
        );
      });
      await waitFor(() =>
        expect(successorState().tuiAgents.byId[AGENT_T].title).toBe("T served"),
      );
      expect(
        terminalAgentUsesDocRename(successorState(), AGENT_T, TERMINAL_HOST_ID),
      ).toBe(true);
      expect(agentReparentRoute(successorState(), node, TERMINAL_HOST_ID)).toBe(
        "doc",
      );
      await act(async () => {
        result.current(tab, "Renamed");
        await Promise.resolve();
      });
      expect(renameArtifact).toHaveBeenCalledWith(AGENT_T, "Renamed");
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
        expect(successorState().chats.allIds).toEqual([CHAT_A]),
      );

      const { chatPublicationTargetCoverage, chats } = successorState();
      expect(chatPublicationTargetCoverage).toEqual([CHAT_A]);
      expect([
        ...new Set([...chats.allIds, ...chatPublicationTargetCoverage]),
      ]).toEqual([CHAT_A]);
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
    // The carried stand-in, not a provisional copy, whose host is null.
    expect(successorState().chats.byId[CHAT_PENDING].hostId).toBe(
      COMPUTER_HOST_ID,
    );
    const { recordStandIns } = successorState();
    expect(recordStandIns.pendingChatIds).toContain(CHAT_PENDING);
    expect(
      Object.hasOwn(recordStandIns.provisionalChatSourceHosts, CHAT_PENDING),
    ).toBe(false);
    expectNeverEmpty(swapped, [CHAT_A, CHAT_B], [AGENT_T]);
    for (const sample of swapped.samples) {
      expect(new Set(sample.chats).size).toBe(sample.chats.length);
    }
  });
});
