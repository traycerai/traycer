import { useEffect, useRef, useSyncExternalStore, type ReactNode } from "react";
import { act, cleanup, render, waitFor } from "@testing-library/react";
import {
  notifyManager,
  QueryClient,
  QueryClientProvider,
} from "@tanstack/react-query";
import { toast } from "sonner";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { CloudChatSummary } from "@traycer/protocol/host/epic/cloud-chat";
import type { ReferencedAgent } from "@traycer/protocol/host/agent/reference";
import {
  recordNegotiatedHostMethods,
  resetNegotiatedManifests,
} from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import {
  recordNegotiatedStreamMethodVersions,
  resetNegotiatedStreamVersions,
} from "@traycer-clients/shared/host-transport/negotiated-stream-version-registry";
import { CHAT_SUBSCRIBE_OPEN_EXPECTATION_MINOR } from "@traycer/protocol/host/agent/gui/subscribe";
import {
  AgentFocusRequestEffects,
  useRouteFocusRequest,
} from "@/components/epic-canvas/hooks/use-agent-focus-request";
import { chatProjection } from "@/components/chat/__tests__/agent-reference-chip-support";
import {
  type EpicRouteFocusIntent,
  useEpicRouteSynchronization,
} from "@/components/epic-canvas/hooks/use-epic-route-synchronization";
import {
  __resetChatOpenExpectationsForTests,
  readChatOpenExpectation,
} from "@/lib/chats/chat-open-expectations";
import { EpicSessionContext } from "@/lib/registries/epic-session-registry";
import { resetNestedFocusNavigationIntentsForTests } from "@/lib/nested-focus-navigation-intent";
import { useAuthStore } from "@/stores/auth/auth-store";
import {
  makeSelectActiveEpicArtifactId,
  useEpicCanvasStore,
} from "@/stores/epics/canvas/store";
import { collectPanes } from "@/stores/epics/canvas/tile-tree";
import {
  makeOpenableNodeRef,
  type EpicCanvasTileRef,
} from "@/stores/epics/canvas/types";
import type {
  EpicStreamClientFactory,
  OpenEpicStoreHandle,
} from "@/stores/epics/open-epic/store";
import { openStoreForTest } from "@/stores/epics/open-epic/test-support/open-store-for-test";

/**
 * The route's focus sync with the question it waits on both real: a route that
 * names an agent by its public id (`focusAgentPublicId`) is asked about by
 * `AgentFocusRequestEffects`, mounted beside the sync as the route's session
 * body mounts it, and the sync opens, waits or refuses by what it published.
 * Only the host's answer, and the surfaces around the canvas, are supplied.
 * A bare id's own cases are `route-focus-opens-requested-artifact.test.tsx`.
 */

interface TestRecord {
  readonly id: string;
  readonly parentId: string | null;
  readonly name: string;
  readonly type: "spec" | "chat";
  readonly hostId: string;
}

const HOST_ID = "host-1";
const SIBLING_HOST_ID = "host-sibling";
const EPIC_ID = "route-focus-epic";
const OTHER_TASK_ID = "route-focus-elsewhere";
const TAB_ID = "route-focus-tab";
const OTHER_TAB_ID = "route-focus-other-tab";
const PUBLIC_ID = "agt-public-1";
const CHAT_ID = "chat-storage-1";
const OWNER_KEY = "owner-key-1";
const BYSTANDER_ID = "artifact-bystander";

const recordsStore = vi.hoisted(() => {
  let records: ReadonlyArray<TestRecord> = [];
  const listeners = new Set<() => void>();
  return {
    get: () => records,
    set(next: ReadonlyArray<TestRecord>): void {
      records = next;
      for (const listener of listeners) listener();
    },
    subscribe: (listener: () => void): (() => void) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
});

const hostMocks = vi.hoisted(() => {
  const request =
    vi.fn<(method: string, params: unknown) => Promise<unknown>>();
  return {
    request,
    client: {
      getActiveHostId: () => "host-1",
      getRequestContextUserId: () => "user-test",
      onChange: () => () => undefined,
      request,
      requestWithSignal: request,
    },
    navigate: vi.fn(() => Promise.resolve() as Promise<unknown>),
  };
});

// The session's host client: only the host's answer is supplied.
vi.mock("@/hooks/epic/use-epic-session-host-client", () => ({
  useEpicSessionHostClient: () => hostMocks.client,
}));

vi.mock("@tanstack/react-router", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@tanstack/react-router")>();
  return {
    ...actual,
    useNavigate: () => hostMocks.navigate,
    useRouter: () => ({
      history: {},
      navigate: hostMocks.navigate,
      state: {
        location: { pathname: `/epics/${EPIC_ID}/${TAB_ID}`, search: {} },
      },
    }),
  };
});

vi.mock("@/lib/persistent-history", () => ({
  getHistoryController: () => null,
}));

vi.mock("@/components/epic-canvas/hooks/use-canvas-host-id", () => ({
  useCanvasHostId: () => "host-1",
}));

vi.mock("@/hooks/host/use-reactive-host-readiness", () => ({
  useReactiveHostReadiness: () => ({
    hostId: "host-1",
    isReady: true,
    hasRpcEndpoint: true,
    canExecute: true,
    requestContextUserId: "user-test",
  }),
}));

vi.mock("@/lib/host", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/host")>();
  return { ...actual, useHostClient: () => null };
});

vi.mock("@/hooks/chats/use-cloud-chat-queries", async (importOriginal) => {
  const actual =
    await importOriginal<
      typeof import("@/hooks/chats/use-cloud-chat-queries")
    >();
  return {
    ...actual,
    useCloudChatList: () => ({
      data: { chats: [] as ReadonlyArray<CloudChatSummary> },
      isEnabled: true,
      isSuccess: true,
      isError: false,
      isPending: false,
      isFetching: false,
      error: null,
    }),
  };
});

vi.mock("@/lib/epic-selectors", () => ({
  epicNodeRecency: () => ({}),
  useEpicArtifactRecords: (): ReadonlyArray<TestRecord> =>
    useSyncExternalStore(recordsStore.subscribe, recordsStore.get),
  useEpicChatRecordListAuthoritative: () => true,
  useEpicLastFocusedArtifactId: () => null,
  useEpicSnapshotLoaded: () => true,
}));

const noopStreamClientFactory: EpicStreamClientFactory = () => ({
  applyUpdate: () => undefined,
  awareness: () => undefined,
  applyArtifactRoomUpdate: () => undefined,
  artifactRoomAwareness: () => undefined,
  retryMigration: () => undefined,
  close: () => undefined,
});

function agentAnswer(taskId: string): ReferencedAgent {
  return {
    identity: { taskId, chatId: CHAT_ID, ownerUserId: OWNER_KEY },
    ownerHostId: HOST_ID,
    publicId: PUBLIC_ID,
    title: "Fix the build",
  };
}

/** Answers the question at once, or holds it until the returned function is called. */
function holdAnswer(agent: ReferencedAgent): () => void {
  let release: () => void = () => undefined;
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  hostMocks.request.mockImplementation(async () => {
    await held;
    return { result: { match: "agent", agent } };
  });
  return release;
}

function answerNow(agent: ReferencedAgent): void {
  hostMocks.request.mockImplementation(() =>
    Promise.resolve({ result: { match: "agent", agent } }),
  );
}

function openTiles(): ReadonlyArray<EpicCanvasTileRef> {
  const canvas = useEpicCanvasStore.getState().canvasByTabId[TAB_ID];
  if (canvas === undefined) return [];
  return collectPanes(canvas.root).flatMap((pane) =>
    pane.tabInstanceIds.flatMap((instanceId) => {
      const tile = canvas.tilesByInstanceId[instanceId];
      return tile === undefined ? [] : [tile];
    }),
  );
}

/**
 * Waits until the host's answer is in the query cache, then flushes the
 * notification TanStack schedules to the observers, so the route has handled
 * the answer before a test asserts that it opened nothing.
 */
async function answerHandled(): Promise<void> {
  await waitFor(() => {
    const queries = queryClient.getQueryCache().getAll();
    expect(queries.length).toBeGreaterThan(0);
    expect(queries.every((query) => query.state.status === "success")).toBe(
      true,
    );
  });
  await act(async () => {
    await new Promise<void>((resolve) => {
      notifyManager.schedule(resolve);
    });
  });
}

function activeArtifactId(): string | null {
  return makeSelectActiveEpicArtifactId(TAB_ID)(useEpicCanvasStore.getState());
}

const INTENT: EpicRouteFocusIntent = {
  epicId: EPIC_ID,
  tabId: TAB_ID,
  focusedAt: 1,
  focusArtifactId: undefined,
  focusAgentPublicId: PUBLIC_ID,
  focusThreadId: undefined,
  focusPaneId: undefined,
  focusTileInstanceId: undefined,
};

/**
 * Whether the route also mounts {@link TileLeavesOnReuse}: set by the one test
 * that closes the reused tile between the verdict and the open.
 */
const tileLeaves = { armed: false };

/**
 * Takes the chat's tile out of the route's tab, to another tab, in the commit
 * that first shows the request as reusing it. A child's effects run before its
 * parent's, so this lands after the verdict is published and before the route's
 * own opening effect reads the canvas.
 */
function TileLeavesOnReuse(props: {
  readonly intent: EpicRouteFocusIntent;
}): null {
  const { intent } = props;
  const request = useRouteFocusRequest({
    epicId: intent.epicId,
    tabId: intent.tabId,
    focusArtifactId: intent.focusArtifactId,
    focusAgentPublicId: intent.focusAgentPublicId,
    focusedAt: intent.focusedAt,
    activeArtifactId: null,
    activeArtifactRef: null,
  });
  const left = useRef(false);
  useEffect(() => {
    if (left.current || !request.agentTargetReusesOpenTile) return;
    left.current = true;
    const store = useEpicCanvasStore.getState();
    store.openTileInTab(OTHER_TAB_ID, chatTile("inst-moved"));
    const canvas = store.canvasByTabId[TAB_ID];
    const pane =
      canvas === undefined
        ? undefined
        : collectPanes(canvas.root).find((candidate) =>
            candidate.tabInstanceIds.includes("inst-in-the-tab"),
          );
    if (pane === undefined) throw new Error("the reused tile is not open");
    store.closeCanvasTab(TAB_ID, pane.id, "inst-in-the-tab");
  }, [request]);
  return null;
}

/** The route's sync, and the component that asks for the agent it names. */
function Route(props: { readonly intent: EpicRouteFocusIntent }): ReactNode {
  useEpicRouteSynchronization(props.intent);
  return props.intent.focusAgentPublicId !== undefined &&
    props.intent.focusArtifactId === undefined ? (
    <>
      <AgentFocusRequestEffects
        epicId={props.intent.epicId}
        tabId={props.intent.tabId}
        publicId={props.intent.focusAgentPublicId}
        focusedAt={props.intent.focusedAt}
      />
      {tileLeaves.armed ? <TileLeavesOnReuse intent={props.intent} /> : null}
    </>
  ) : null;
}

function chatTile(instanceId: string): EpicCanvasTileRef {
  return makeOpenableNodeRef({
    id: CHAT_ID,
    instanceId,
    type: "chat",
    name: "Fix the build",
    hostId: HOST_ID,
  });
}

/** The tiles open in the tab `tabId`, by instance. */
function instancesIn(tabId: string): string[] {
  return Object.keys(
    useEpicCanvasStore.getState().canvasByTabId[tabId]?.tilesByInstanceId ?? {},
  );
}

let queryClient: QueryClient;
const toastError = vi.spyOn(toast, "error");

function mount(intent: EpicRouteFocusIntent): void {
  mountWith(intent, () => undefined);
}

/** `prepare` sets up the open task's store before the route mounts. */
function mountWith(
  intent: EpicRouteFocusIntent,
  prepare: (handle: OpenEpicStoreHandle) => void,
): void {
  const handle = openStoreForTest({
    epicId: EPIC_ID,
    userId: null,
    factories: {
      streamClientFactory: noopStreamClientFactory,
      laneSelection: null,
    },
    writeCommand: null,
  });
  prepare(handle);
  render(
    <QueryClientProvider client={queryClient}>
      <EpicSessionContext value={handle}>
        <Route intent={intent} />
      </EpicSessionContext>
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  tileLeaves.armed = false;
  useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
  useEpicCanvasStore.getState().openEpicTabWithId(TAB_ID, EPIC_ID, "Route");
  recordsStore.set([]);
  hostMocks.navigate.mockClear();
  toastError.mockClear();
  queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  resetNestedFocusNavigationIntentsForTests();
  __resetChatOpenExpectationsForTests();
  recordNegotiatedHostMethods(HOST_ID, ["agent.resolveReference"]);
  // The line a subscribe on the chat's host negotiates, from its stream
  // handshake: an open that states the expectation is decided on it.
  recordNegotiatedStreamMethodVersions(
    HOST_ID,
    new Map([
      [
        "chat.subscribe",
        { major: 1, minor: CHAT_SUBSCRIBE_OPEN_EXPECTATION_MINOR },
      ],
    ]),
  );
  useAuthStore
    .getState()
    .setSignedIn(
      { userId: "user-test", userName: "U", email: "u@example.com" },
      { userId: "user-test", username: "U" },
      [],
    );
});

afterEach(() => {
  cleanup();
  hostMocks.request.mockReset();
  resetNegotiatedManifests();
  resetNegotiatedStreamVersions();
  __resetChatOpenExpectationsForTests();
  useAuthStore.getState().setSignedOut();
  useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
});

describe("a route that names an agent by its public id", () => {
  it("opens one tile at the answered agent's address and files the expectation the tile states", async () => {
    answerNow(agentAnswer(EPIC_ID));

    mount(INTENT);

    await waitFor(() => {
      expect(openTiles().map((tile) => tile.id)).toEqual([CHAT_ID]);
    });
    expect(openTiles()[0]).toMatchObject({ type: "chat", hostId: HOST_ID });
    expect(activeArtifactId()).toBe(CHAT_ID);
    expect(
      readChatOpenExpectation({
        epicId: EPIC_ID,
        chatId: CHAT_ID,
        hostId: HOST_ID,
      }),
    ).toMatchObject({
      expected: { ownerUserId: OWNER_KEY, publicId: PUBLIC_ID },
    });
  });

  it.each([
    ["the exact spelling", PUBLIC_ID],
    ["the spelling in capitals", PUBLIC_ID.toUpperCase()],
    ["a mixed spelling", "Agt-Public-1"],
  ])(
    "opens the answered agent's tile and files the expectation for the carried public id in %s",
    async (_spelling, carried) => {
      answerNow(agentAnswer(EPIC_ID));

      mount({ ...INTENT, focusAgentPublicId: carried });

      await waitFor(() => {
        expect(openTiles().map((tile) => tile.id)).toEqual([CHAT_ID]);
      });
      expect(activeArtifactId()).toBe(CHAT_ID);
      expect(
        readChatOpenExpectation({
          epicId: EPIC_ID,
          chatId: CHAT_ID,
          hostId: HOST_ID,
        }),
      ).toMatchObject({
        expected: { ownerUserId: OWNER_KEY, publicId: PUBLIC_ID },
      });
      expect(toastError).not.toHaveBeenCalled();
    },
  );

  it("saves the opened tab without the owner: what the canvas persists names the chat and never its owner", async () => {
    answerNow(agentAnswer(EPIC_ID));

    mount(INTENT);
    await waitFor(() => {
      expect(openTiles().map((tile) => tile.id)).toEqual([CHAT_ID]);
    });

    const state = useEpicCanvasStore.getState();
    const partialize = useEpicCanvasStore.persist.getOptions().partialize;
    if (partialize === undefined) throw new Error("the canvas persists state");
    const saved = JSON.stringify(partialize(state));
    expect(saved).toContain(CHAT_ID);
    expect(saved).not.toContain(OWNER_KEY);
  });

  it("waits while the question is out, so the landing opens nothing else first, then opens once on the answer", async () => {
    recordsStore.set([
      {
        id: BYSTANDER_ID,
        parentId: null,
        name: "Bystander",
        type: "spec",
        hostId: HOST_ID,
      },
    ]);
    const release = holdAnswer(agentAnswer(EPIC_ID));

    mount(INTENT);
    await waitFor(() => {
      expect(hostMocks.request).toHaveBeenCalledTimes(1);
    });
    await act(async () => {
      await Promise.resolve();
    });

    expect(openTiles()).toEqual([]);

    await act(async () => {
      release();
      await Promise.resolve();
    });

    await waitFor(() => {
      expect(openTiles().map((tile) => tile.id)).toEqual([CHAT_ID]);
    });
    expect(hostMocks.request).toHaveBeenCalledTimes(1);
    expect(hostMocks.request).toHaveBeenCalledWith(
      "agent.resolveReference",
      { taskId: EPIC_ID, text: PUBLIC_ID },
      expect.anything(),
    );
  });

  it("opens and navigates to nothing when the active tab already is the agent at that address", async () => {
    // The viewer's own list holds the agent, so the sweep that closes tiles
    // with no record leaves its tile alone while the question is out.
    recordsStore.set([
      {
        id: CHAT_ID,
        parentId: null,
        name: "Fix the build",
        type: "chat",
        hostId: HOST_ID,
      },
    ]);
    useEpicCanvasStore.getState().openTileInTab(
      TAB_ID,
      makeOpenableNodeRef({
        id: CHAT_ID,
        instanceId: "inst-same",
        type: "chat",
        name: "Fix the build",
        hostId: HOST_ID,
      }),
    );
    answerNow(agentAnswer(EPIC_ID));

    mount(INTENT);
    await waitFor(() => {
      expect(hostMocks.request).toHaveBeenCalledTimes(1);
    });
    await answerHandled();

    expect(openTiles().map((tile) => tile.instanceId)).toEqual(["inst-same"]);
    // The landing would replace the route's entry to name a tile that is
    // already the active one.
    expect(hostMocks.navigate).not.toHaveBeenCalled();
  });

  it("refuses an answer naming another task with a notice, and lets the landing proceed", async () => {
    recordsStore.set([
      {
        id: BYSTANDER_ID,
        parentId: null,
        name: "Bystander",
        type: "spec",
        hostId: HOST_ID,
      },
    ]);
    answerNow(agentAnswer(OTHER_TASK_ID));

    mount(INTENT);

    await waitFor(() => {
      expect(toastError).toHaveBeenCalledWith(
        "This agent could not be identified",
        expect.anything(),
      );
    });
    await waitFor(() => {
      expect(openTiles().map((tile) => tile.id)).toEqual([BYSTANDER_ID]);
    });
    expect(
      readChatOpenExpectation({
        epicId: EPIC_ID,
        chatId: CHAT_ID,
        hostId: HOST_ID,
      }),
    ).toBeNull();
  });

  describe("with the agent's chat listed by the task and its tile open in the route's tab, beside another tile", () => {
    /** The tab holds the chat's tile, then the bystander's, which is the one active; a second tab of the task is open behind it. */
    function seedTabsHoldingTheChat(): void {
      recordsStore.set([
        {
          id: CHAT_ID,
          parentId: null,
          name: "Fix the build",
          type: "chat",
          hostId: HOST_ID,
        },
        {
          id: BYSTANDER_ID,
          parentId: null,
          name: "Bystander",
          type: "spec",
          hostId: HOST_ID,
        },
      ]);
      const store = useEpicCanvasStore.getState();
      store.openEpicTabWithId(OTHER_TAB_ID, EPIC_ID, "Other");
      store.openTileInTab(TAB_ID, chatTile("inst-in-the-tab"));
      store.openTileInTab(
        TAB_ID,
        makeOpenableNodeRef({
          id: BYSTANDER_ID,
          instanceId: "inst-bystander",
          type: "spec",
          name: "Bystander",
          hostId: HOST_ID,
        }),
      );
      store.setActiveTab(TAB_ID);
    }

    function listTheChat(handle: OpenEpicStoreHandle): void {
      handle.store.setState({
        chats: {
          allIds: [CHAT_ID],
          byId: {
            [CHAT_ID]: {
              ...chatProjection(CHAT_ID, "Fix the build"),
              userId: OWNER_KEY,
              hostId: HOST_ID,
            },
          },
        },
      });
    }

    const expectationOfTheChat = () =>
      readChatOpenExpectation({
        epicId: EPIC_ID,
        chatId: CHAT_ID,
        hostId: HOST_ID,
      });

    it("focuses that tile as it is: no new tile, no expectation", async () => {
      seedTabsHoldingTheChat();
      answerNow(agentAnswer(EPIC_ID));

      mountWith(INTENT, listTheChat);

      await waitFor(() => {
        expect(activeArtifactId()).toBe(CHAT_ID);
      });
      expect(instancesIn(TAB_ID).sort()).toEqual([
        "inst-bystander",
        "inst-in-the-tab",
      ]);
      expect(instancesIn(OTHER_TAB_ID)).toEqual([]);
      expect(expectationOfTheChat()).toBeNull();
    });

    it("opens a new tile with the expectation filed when that tile leaves the tab after the answer reused it and before the route opens it, and never opens one unexpected", async () => {
      seedTabsHoldingTheChat();
      tileLeaves.armed = true;
      // Whatever the canvas holds at any moment: a chat tile in the route's
      // tab is never there without its expectation, unless it is the tile
      // the tab held from the start.
      const unexpected: string[] = [];
      const stopWatching = useEpicCanvasStore.subscribe((state) => {
        for (const instanceId of Object.keys(
          state.canvasByTabId[TAB_ID]?.tilesByInstanceId ?? {},
        )) {
          if (
            instanceId !== "inst-in-the-tab" &&
            instanceId !== "inst-bystander" &&
            expectationOfTheChat() === null
          ) {
            unexpected.push(instanceId);
          }
        }
      });
      answerNow(agentAnswer(EPIC_ID));

      mountWith(INTENT, listTheChat);

      await waitFor(() => {
        expect(activeArtifactId()).toBe(CHAT_ID);
      });
      stopWatching();
      expect(unexpected).toEqual([]);
      expect(instancesIn(OTHER_TAB_ID)).toEqual(["inst-moved"]);
      const placed = instancesIn(TAB_ID).filter(
        (instanceId) => instanceId !== "inst-bystander",
      );
      expect(placed).toHaveLength(1);
      expect(placed).not.toContain("inst-in-the-tab");
      expect(expectationOfTheChat()).toMatchObject({
        expected: { ownerUserId: OWNER_KEY, publicId: PUBLIC_ID },
      });
      expect(toastError).not.toHaveBeenCalled();
    });
  });

  it("does not count an active tab with the same chat id on another host as the agent, and opens the address", async () => {
    useEpicCanvasStore.getState().openTileInTab(
      TAB_ID,
      makeOpenableNodeRef({
        id: CHAT_ID,
        instanceId: "inst-sibling",
        type: "chat",
        name: "Same id, another host",
        hostId: SIBLING_HOST_ID,
      }),
    );
    answerNow(agentAnswer(EPIC_ID));

    mount(INTENT);

    await waitFor(() => {
      expect(openTiles().map((tile) => tile.hostId)).toContain(HOST_ID);
    });
  });
});
