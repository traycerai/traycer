import {
  mountLiveSurface,
  type MountedLiveSurface,
} from "@/lib/chats/__tests__/mounted-surface-fixtures";
import {
  type ReactNode,
  useEffect,
  useLayoutEffect,
  useReducer,
  useRef,
} from "react";
import { act, cleanup, render, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { toast } from "sonner";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  HostRpcError,
  HostTransportFailureError,
} from "@traycer-clients/shared/host-transport/host-messenger";
import {
  recordNegotiatedHostManifest,
  recordNegotiatedHostMethods,
  resetNegotiatedManifests,
} from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import {
  recordNegotiatedStreamMethodVersions,
  resetNegotiatedStreamVersions,
} from "@traycer-clients/shared/host-transport/negotiated-stream-version-registry";
import { FakeStreamClient } from "@traycer-clients/shared/host-transport/__testing__/fake-stream-client";
import {
  POOL_HOST_ID,
  type HostDirectoryEntry,
} from "@traycer-clients/shared/host-client/host-directory";
import {
  remoteEntry,
  sandboxFacts,
} from "@traycer-clients/shared/host-client/__tests__/routing-entry-fixtures";
import { CHAT_SUBSCRIBE_OPEN_EXPECTATION_MINOR } from "@traycer/protocol/host/agent/gui/subscribe";
import {
  artifactProjection,
  chatProjection,
} from "@/components/chat/__tests__/agent-reference-chip-support";
import type { ChatProjection } from "@/stores/epics/open-epic/types";
import { ChatServingWitnessContext } from "@/lib/chats/chat-serving-witness";
import { PoolChatServingWitness } from "@/lib/chats/pool-chat-serving-witness";
import type { ReferencedAgent } from "@traycer/protocol/host/agent/reference";
import {
  AgentFocusRequestEffects,
  useRouteFocusRequest,
  type RouteFocusRequest,
} from "@/components/epic-canvas/hooks/use-agent-focus-request";
import {
  __resetChatOpenExpectationsForTests,
  readChatOpenExpectation,
} from "@/lib/chats/chat-open-expectations";
import { EpicSessionContext } from "@/lib/registries/epic-session-registry";
import { useAddHostDialogStore } from "@/stores/settings/add-host-dialog-store";
import { useAuthStore } from "@/stores/auth/auth-store";
import { readChatTileSurfaceOwner } from "@/lib/chats/chat-tile-surface-owner";
import { __getChatSessionRegistryForTests } from "@/lib/registries/chat-session-registry";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { collectPanes } from "@/stores/epics/canvas/tile-tree";
import {
  makeOpenableNodeRef,
  type EpicCanvasTileRef,
} from "@/stores/epics/canvas/types";
import type { OpenEpicStoreHandle } from "@/stores/epics/open-epic/store";
import { openStoreForTest } from "@/stores/epics/open-epic/test-support/open-store-for-test";
import { silentLaneFactories } from "@/stores/epics/open-epic/test-support/lane-session-fixture";
import { chatRecordKey } from "@/stores/epics/open-epic/chat-record-head";
import {
  AGENT_MATCH_UNAVAILABLE_NOTICE,
  AGENT_NOT_LISTED_NOTICE,
} from "@/lib/chats/address-open-notices";
import {
  attachChatLookupTransport,
  CHAT_READ_WAIT_MS,
} from "@/lib/chats/ensure-chats-held";
import {
  createLookupHost,
  LOOKUP_VIEWER,
  lookupFailure,
  lookupRow,
  openLookupSessionFor,
  signInLookupViewer,
  type LookupHost,
  type LookupReply,
} from "@/lib/chats/__tests__/chat-lookup-fixture";

/**
 * A route that names an agent by its public id (`focusAgentPublicId`) asks
 * `agent.resolveReference` itself and publishes what it was told; the route's
 * focus sync reads that through `useRouteFocusRequest`. Both run for real over
 * a real open-epic store, with only the host's answer supplied.
 */

const HOST_ID = "host-1";
const SIBLING_HOST_ID = "host-sibling";
const TASK_ID = "task-open";
const OTHER_TASK_ID = "task-elsewhere";
const TAB_ID = "tab-1";
const OTHER_TAB_ID = "tab-other";
const PUBLIC_ID = "agt-public-1";
const CHAT_ID = "chat-storage-1";
const OWNER_KEY = "owner-key-1";

const mocks = vi.hoisted(() => {
  const request =
    vi.fn<(method: string, params: unknown) => Promise<unknown>>();
  return {
    request,
    // The attach attempt run on the serving peer when its line is not known
    // yet: a test makes it record the peer's handshake and end.
    settleAttempt:
      vi.fn<
        (
          hostId: string,
          signal: AbortSignal,
        ) => Promise<"settled" | "not-shared">
      >(),
    client: {
      getActiveHostId: () => "host-1",
      getRequestContextUserId: () => "user-test",
      onChange: () => () => undefined,
      request,
      requestWithSignal: request,
    },
  };
});

// The chat's own host, as the directory lists it, and whether the build has a
// pool: nothing is asked about a chat's serving peer unless both are set.
const serving = vi.hoisted(
  (): {
    entry: HostDirectoryEntry | null;
    pool: boolean;
    witness: PoolChatServingWitness | null;
  } => ({ entry: null, pool: false, witness: null }),
);

vi.mock("@/lib/host/use-durable-stream-transport", () => ({
  useSharedSessionAttempt: () => mocks.settleAttempt,
}));

vi.mock("@/hooks/host/use-host-directory-entry", () => ({
  useHostDirectoryEntry: (hostId: string) =>
    hostId === "host-1" ? serving.entry : null,
  onChange: () => ({ dispose: () => undefined }),
}));

// The directory the focus request reads the chat's own host from when it asks
// whether the pool ended the chat's stream unserved.
vi.mock("@/lib/host", async (importOriginal) => {
  // One binding for every render, as the runtime's is: the request's read of
  // the witness is rebuilt when the directory it reads changes.
  const binding = {
    directory: {
      hasConcludedDiscovery: () => false,
      hasFailedDiscovery: () => false,
      onChange: () => ({ dispose: () => undefined }),
      findById: (hostId: string) =>
        hostId === "host-1" ? serving.entry : null,
    },
  };
  return {
    ...(await importOriginal<typeof import("@/lib/host")>()),
    useHostBinding: () => (serving.entry === null ? null : binding),
  };
});

vi.mock("@/hooks/environment/use-environment-arms", () => ({
  useEnvironmentArmChats: () => [],
}));

vi.mock(
  "@traycer-clients/shared/host-client/host-rpc-routing",
  async (importOriginal) => {
    const actual =
      await importOriginal<
        typeof import("@traycer-clients/shared/host-client/host-rpc-routing")
      >();
    const { poolEntry } =
      await import("@traycer-clients/shared/host-client/__tests__/routing-entry-fixtures");
    return {
      ...actual,
      readProcessHostRpcTierPlan: () =>
        serving.pool
          ? actual.createHostRpcTierPlan(poolEntry)
          : actual.readProcessHostRpcTierPlan(),
    };
  },
);

// Whether the host the request asks can run it: a test turns it off while the
// request waits.
const readiness = vi.hoisted(() => ({ canExecute: true }));

vi.mock("@/hooks/host/use-reactive-host-readiness", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/hooks/host/use-reactive-host-readiness")
  >()),
  useReactiveHostReadiness: () => ({
    hostId: "host-1",
    isReady: true,
    hasRpcEndpoint: true,
    canExecute: readiness.canExecute,
    requestContextUserId: "user-test",
  }),
}));

vi.mock("@/hooks/epic/use-epic-session-host-client", () => ({
  useEpicSessionHostClient: () => mocks.client,
}));

// The peer the task's canvas is on: a computer, unless a test puts the cloud there.
const canvasHost = vi.hoisted(() => ({ id: "host-1" }));

vi.mock("@/components/epic-canvas/hooks/use-canvas-host-id", () => ({
  useCanvasHostId: () => canvasHost.id,
}));

function agentAnswer(overrides: { readonly taskId: string }): ReferencedAgent {
  return {
    identity: {
      taskId: overrides.taskId,
      chatId: CHAT_ID,
      ownerUserId: OWNER_KEY,
    },
    ownerHostId: HOST_ID,
    publicId: PUBLIC_ID,
    title: "Fix the build",
  };
}

function answerWith(agent: ReferencedAgent | "unchecked" | "pending"): void {
  mocks.request.mockImplementation((method) => {
    if (method !== "agent.resolveReference") {
      return Promise.reject(new Error(`unexpected method: ${method}`));
    }
    if (agent === "pending") return new Promise(() => undefined);
    if (agent === "unchecked") {
      return Promise.reject(
        new HostRpcError({
          code: "AGENT_REFERENCE_UNCHECKED",
          message: "could not be checked",
          requestId: "req-1",
          method: "agent.resolveReference",
          fatalDetails: null,
        }),
      );
    }
    return Promise.resolve({
      result: { match: "agent", agent },
    });
  });
}

interface RouteProps {
  readonly focusArtifactId: string | undefined;
  readonly focusAgentPublicId: string | undefined;
  readonly active: EpicCanvasTileRef | null;
}

let latest: RouteFocusRequest | null = null;
/** Every request the route committed, in order: what was actually published to it. */
const committedRequests: RouteFocusRequest[] = [];

/** The request the route names: a new one is a later focus on the same agent. */
const requestClock = { at: 1 };

/** The host a bound optional request names, or `null` for an unbound one. */
const boundRequest = { hostId: null as string | null };

function latestRequest(): RouteFocusRequest {
  if (latest === null) throw new Error("the route request was never read");
  return latest;
}

/**
 * Changes a fact in the commit where `when` first holds, after the asking
 * component rendered on the facts as they were and before its effects run: the
 * window a verdict decided at render is published in.
 */
const meanwhile: {
  when: (() => boolean) | null;
  change: (() => void) | null;
  /** Made once, in the commit the asking component first renders its answer or its error in. */
  atAnswer: (() => void) | null;
  /** Made once, in the first commit of the asking component where `when` holds. */
  atCommit: {
    readonly when: () => boolean;
    readonly change: () => void;
    fired: boolean;
  } | null;
} = { when: null, change: null, atAnswer: null, atCommit: null };

/**
 * The asking component's own query, with its answer noticed in the commit it
 * renders it in: a change made there lands after the verdict is decided at
 * render and before the component's effects run.
 */
vi.mock("@/hooks/host/use-host-query", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@/hooks/host/use-host-query")>();
  const real = actual.useHostQuery;
  const useNoticingHostQuery: typeof real = (args) => {
    const answer = real(args);
    const noticed = useRef(false);
    useLayoutEffect(() => {
      if (
        !noticed.current &&
        (answer.data !== undefined || answer.error !== null)
      ) {
        noticed.current = true;
        meanwhile.atAnswer?.();
      }
      const at = meanwhile.atCommit;
      if (at !== null && !at.fired && at.when()) {
        at.fired = true;
        at.change();
      }
    });
    return answer;
  };
  return { ...actual, useHostQuery: useNoticingHostQuery };
});

function Meanwhile(): null {
  const [, bump] = useReducer((count: number) => count + 1, 0);
  const fired = useRef(false);
  useEffect(() => {
    const stops = [
      queryClient.getQueryCache().subscribe(bump),
      useEpicCanvasStore.subscribe(bump),
      serving.witness?.subscribe(bump) ?? (() => undefined),
    ];
    return () => {
      for (const stop of stops) stop();
    };
  }, []);
  useLayoutEffect(() => {
    if (fired.current || meanwhile.when === null || meanwhile.change === null) {
      return;
    }
    if (!meanwhile.when()) return;
    fired.current = true;
    meanwhile.change();
  });
  return null;
}

/** The route's focus sync reading the request, and the asking component mounted beside it. */
function Route(props: RouteProps): ReactNode {
  const request = useRouteFocusRequest({
    epicId: TASK_ID,
    tabId: TAB_ID,
    focusArtifactId: props.focusArtifactId,
    focusAgentPublicId: props.focusAgentPublicId,
    focusedAt: requestClock.at,
    activeArtifactId: props.active?.id ?? null,
    activeArtifactRef: props.active,
    boundHostId: boundRequest.hostId,
  });
  useEffect(() => {
    latest = request;
    committedRequests.push(request);
  });
  return props.focusAgentPublicId !== undefined &&
    props.focusArtifactId === undefined ? (
    <>
      <Meanwhile />
      <AgentFocusRequestEffects
        epicId={TASK_ID}
        tabId={TAB_ID}
        publicId={props.focusAgentPublicId}
        focusedAt={requestClock.at}
      />
    </>
  ) : null;
}

function tile(hostId: string): EpicCanvasTileRef {
  return {
    id: CHAT_ID,
    instanceId: "instance-1",
    type: "chat",
    name: "Fix the build",
    hostId,
  };
}

function projectedChat(chatId: string): ChatProjection {
  return {
    ...chatProjection(chatId, "Fix the build"),
    userId: OWNER_KEY,
    hostId: HOST_ID,
  };
}

/** The open task's store listing the one chat `chatId`, as the answer's same agent. */
function listChat(handle: OpenEpicStoreHandle, chatId: string): void {
  handle.store.setState({
    chats: { allIds: [chatId], byId: { [chatId]: projectedChat(chatId) } },
  });
}

/** The tile `instanceId`'s body is mounted live and shows the chat's owner. */
function mountTileSurface(
  instanceId: string,
  ownerTag: string | undefined,
): MountedLiveSurface {
  return mountLiveSurface({
    epicId: TASK_ID,
    chatId: CHAT_ID,
    hostId: HOST_ID,
    instanceId,
    ownerTag,
    shownOwnerUserId: OWNER_KEY,
    viewerUserId: "user-test",
  });
}

/**
 * One epic open in two header tabs: the route's own tab `TAB_ID`, active, whose
 * pane holds an unrelated tile, and `OTHER_TAB_ID`, which holds the chat the
 * request names, opened there with no expectation.
 */
function holdChatInAnotherHeaderTab(): void {
  const store = useEpicCanvasStore.getState();
  store.openEpicTabWithId(TAB_ID, TASK_ID, "Task");
  store.openTileInTab(
    TAB_ID,
    makeOpenableNodeRef({
      id: "chat-unrelated",
      instanceId: "inst-unrelated",
      type: "chat",
      name: "Unrelated",
      hostId: HOST_ID,
    }),
  );
  store.openEpicTabWithId(OTHER_TAB_ID, TASK_ID, "Task");
  store.openTileInTab(
    OTHER_TAB_ID,
    makeOpenableNodeRef({
      id: CHAT_ID,
      instanceId: "inst-elsewhere",
      type: "chat",
      name: "Fix the build",
      hostId: HOST_ID,
    }),
  );
  mountTileSurface("inst-elsewhere", undefined);
}

/** The route's own header tab holds the chat's tile `inst-held`, tagged with `owner` (untagged for `null`). */
function holdChatTile(owner: string | null): void {
  const store = useEpicCanvasStore.getState();
  store.openEpicTabWithId(TAB_ID, TASK_ID, "Task");
  const node = makeOpenableNodeRef({
    id: CHAT_ID,
    instanceId: "inst-held",
    type: "chat",
    name: "Fix the build",
    hostId: HOST_ID,
  });
  store.openTileInTab(
    TAB_ID,
    owner === null ? node : { ...node, ownerUserId: owner },
  );
  if (owner === null || owner === OWNER_KEY) {
    mountTileSurface("inst-held", owner ?? undefined);
  }
}

/** The chat's instances on the route's tab canvas. */
function heldInstances(): string[] {
  const canvas = useEpicCanvasStore.getState().canvasByTabId[TAB_ID];
  return Object.values(canvas?.tilesByInstanceId ?? {}).flatMap((ref) =>
    ref !== undefined && ref.id === CHAT_ID ? [ref.instanceId] : [],
  );
}

let queryClient: QueryClient;
const toastError = vi.spyOn(toast, "error");

/** The label of the action on the latest error toast, or `null` when it has none. */
function lastToastActionLabel(): string | null {
  const action = toastError.mock.calls.at(-1)?.[1]?.action;
  if (typeof action !== "object" || action === null || !("label" in action))
    return null;
  return typeof action.label === "string" ? action.label : null;
}

function mount(props: RouteProps): void {
  mountWith(props, () => undefined);
}

/** `prepare` sets up the open task's store before the route mounts. */
function mountWith(
  props: RouteProps,
  prepare: (handle: OpenEpicStoreHandle) => void,
): { readonly rerender: () => void; readonly unmount: () => void } {
  const handle = openStoreForTest({
    epicId: TASK_ID,
    userId: null,
    factories: silentLaneFactories(),
    writeCommand: null,
  });
  prepare(handle);
  return mountHandle(props, handle);
}

/** The route mounted over the open task's `handle`. */
function mountHandle(
  props: RouteProps,
  handle: OpenEpicStoreHandle,
): { readonly rerender: () => void; readonly unmount: () => void } {
  const tree = (): ReactNode => (
    <QueryClientProvider client={queryClient}>
      <EpicSessionContext value={handle}>
        <ChatServingWitnessContext.Provider value={serving.witness}>
          <Route {...props} />
        </ChatServingWitnessContext.Provider>
      </EpicSessionContext>
    </QueryClientProvider>
  );
  const view = render(tree());
  return {
    rerender: () => {
      view.rerender(tree());
    },
    unmount: () => {
      view.unmount();
    },
  };
}

beforeEach(() => {
  // Before the request starts, so every timer it schedules is one
  // `quietWindow` can run; `waitFor` still advances on its own.
  vi.useFakeTimers({ shouldAdvanceTime: true });
  readiness.canExecute = true;
  latest = null;
  requestClock.at = 1;
  boundRequest.hostId = null;
  mocks.settleAttempt.mockReset();
  // Unless a test says otherwise, the attempt reaches a peer at the line.
  mocks.settleAttempt.mockImplementation((hostId) => {
    recordNegotiatedStreamMethodVersions(
      hostId,
      new Map([
        [
          "chat.subscribe",
          { major: 1, minor: CHAT_SUBSCRIBE_OPEN_EXPECTATION_MINOR },
        ],
      ]),
    );
    return Promise.resolve("settled");
  });
  queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  toastError.mockClear();
  __resetChatOpenExpectationsForTests();
  recordNegotiatedHostMethods(HOST_ID, ["agent.resolveReference"]);
  useAuthStore
    .getState()
    .setSignedIn(
      { userId: "user-test", userName: "U", email: "u@example.com" },
      { userId: "user-test", username: "U" },
      [],
    );
});

afterEach(() => {
  vi.useRealTimers();
  cleanup();
  committedRequests.length = 0;
  meanwhile.when = null;
  meanwhile.change = null;
  meanwhile.atAnswer = null;
  meanwhile.atCommit = null;
  useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
  serving.witness?.dispose();
  serving.witness = null;
  serving.entry = null;
  serving.pool = false;
  canvasHost.id = HOST_ID;
  useAddHostDialogStore.getState().closeDialog();
  mocks.request.mockReset();
  resetNegotiatedManifests();
  resetNegotiatedStreamVersions();
  __resetChatOpenExpectationsForTests();
  useAuthStore.getState().setSignedOut();
});

/**
 * A quiet stretch on a fake clock: whatever a settled attempt or a kept answer
 * would still decide runs inside it, with no real wait.
 */
async function quietWindow(): Promise<void> {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(50);
  });
}

describe("a route that names an agent by its public id", () => {
  it("holds the landing while the question is out, naming the request from the click", async () => {
    answerWith("pending");

    mount({
      focusArtifactId: undefined,
      focusAgentPublicId: PUBLIC_ID,
      active: null,
    });

    await waitFor(() => {
      expect(mocks.request).toHaveBeenCalledTimes(1);
    });
    expect(latestRequest()).toMatchObject({
      asking: true,
      requestKeyId: `agent:${PUBLIC_ID}`,
      requestedArtifactId: undefined,
      agentTarget: null,
    });
  });

  it("opens the address of an agent of this task, and carries the expectation the tile will state: the answer files none", async () => {
    answerWith(agentAnswer({ taskId: TASK_ID }));

    mount({
      focusArtifactId: undefined,
      focusAgentPublicId: PUBLIC_ID,
      active: null,
    });

    await waitFor(() => {
      expect(latestRequest().agentTarget).not.toBeNull();
    });
    expect(latestRequest()).toMatchObject({
      asking: false,
      requestedArtifactId: CHAT_ID,
      agentTarget: {
        id: CHAT_ID,
        type: "chat",
        hostId: HOST_ID,
      },
    });
    expect(latestRequest().agentAnswer).toMatchObject({
      expected: { ownerUserId: OWNER_KEY, publicId: PUBLIC_ID },
      askedText: PUBLIC_ID,
    });
    expect(
      readChatOpenExpectation({
        epicId: TASK_ID,
        chatId: CHAT_ID,
        hostId: HOST_ID,
      }),
    ).toBeNull();
    expect(mocks.request).toHaveBeenCalledTimes(1);
    expect(mocks.request).toHaveBeenCalledWith(
      "agent.resolveReference",
      { taskId: TASK_ID, text: PUBLIC_ID },
      expect.anything(),
    );
  });

  it("opens an agent the task lists, whose tile is already open, as it is: no expectation is filed", async () => {
    useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
    useEpicCanvasStore.getState().openEpicTabWithId(TAB_ID, TASK_ID, "Task");
    useEpicCanvasStore.getState().openTileInTab(
      TAB_ID,
      makeOpenableNodeRef({
        id: CHAT_ID,
        instanceId: "inst-open",
        type: "chat",
        name: "Fix the build",
        hostId: HOST_ID,
      }),
    );
    mountTileSurface("inst-open", undefined);
    answerWith(agentAnswer({ taskId: TASK_ID }));

    mountWith(
      {
        focusArtifactId: undefined,
        focusAgentPublicId: PUBLIC_ID,
        active: null,
      },
      (handle) => {
        handle.store.setState({
          chats: {
            allIds: [CHAT_ID],
            byId: {
              [CHAT_ID]: {
                id: CHAT_ID,
                title: "Fix the build",
                parentId: null,
                createdAt: 0,
                updatedAt: 0,
                userId: OWNER_KEY,
                ownedByViewer: true,
                hostId: HOST_ID,
                isTitleEditedByUser: false,
                docResident: false,
                archivedAt: null,
                settings: null,
                pendingMove: false,
              },
            },
          },
        });
      },
    );

    await waitFor(() => {
      expect(latestRequest().agentTarget).not.toBeNull();
    });
    expect(latestRequest().agentAnswer?.expected).toBeNull();
    expect(
      readChatOpenExpectation({
        epicId: TASK_ID,
        chatId: CHAT_ID,
        hostId: HOST_ID,
      }),
    ).toBeNull();
  });

  it("carries the expectation for an agent the task lists whose tile is open only in another header tab: the open is a new tile in this one", async () => {
    useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
    holdChatInAnotherHeaderTab();
    answerWith(agentAnswer({ taskId: TASK_ID }));

    mountWith(
      {
        focusArtifactId: undefined,
        focusAgentPublicId: PUBLIC_ID,
        active: null,
      },
      (handle) => {
        listChat(handle, CHAT_ID);
      },
    );

    await waitFor(() => {
      expect(latestRequest().agentTarget).not.toBeNull();
    });
    expect(latestRequest().agentAnswer?.expected).toMatchObject({
      ownerUserId: OWNER_KEY,
      publicId: PUBLIC_ID,
    });
    expect(latestRequest().agentAnswer).toMatchObject({
      expected: { ownerUserId: OWNER_KEY, publicId: PUBLIC_ID },
      askedText: PUBLIC_ID,
    });
    expect(
      readChatOpenExpectation({
        epicId: TASK_ID,
        chatId: CHAT_ID,
        hostId: HOST_ID,
      }),
    ).toBeNull();
  });

  it("refuses an answer with no public id for an agent the task lists at that address: a route never opens on the owner alone, the public id it asked about being unconfirmed", async () => {
    answerWith({ ...agentAnswer({ taskId: TASK_ID }), publicId: null });

    mountWith(
      {
        focusArtifactId: undefined,
        focusAgentPublicId: PUBLIC_ID,
        active: null,
      },
      (handle) => {
        handle.store.setState({
          chats: {
            allIds: [CHAT_ID],
            byId: {
              [CHAT_ID]: {
                id: CHAT_ID,
                title: "Fix the build",
                parentId: null,
                createdAt: 0,
                updatedAt: 0,
                userId: OWNER_KEY,
                ownedByViewer: true,
                hostId: HOST_ID,
                isTitleEditedByUser: false,
                docResident: false,
                archivedAt: null,
                settings: null,
                pendingMove: false,
              },
            },
          },
        });
      },
    );

    await waitFor(() => {
      expect(toastError).toHaveBeenCalledWith(
        "No agent you can open matches this reference.",
        expect.anything(),
      );
    });
    expect(latestRequest().agentTarget).toBeNull();
    expect(
      readChatOpenExpectation({
        epicId: TASK_ID,
        chatId: CHAT_ID,
        hostId: HOST_ID,
      }),
    ).toBeNull();
  });

  it("refuses an answer that names another task, with a notice, and stops waiting", async () => {
    answerWith(agentAnswer({ taskId: OTHER_TASK_ID }));

    mount({
      focusArtifactId: undefined,
      focusAgentPublicId: PUBLIC_ID,
      active: null,
    });

    await waitFor(() => {
      expect(toastError).toHaveBeenCalledWith(
        "This reference now points to a different agent.",
        expect.anything(),
      );
    });
    expect(latestRequest()).toMatchObject({
      asking: false,
      requestKeyId: undefined,
      requestedArtifactId: undefined,
      agentTarget: null,
    });
    expect(
      readChatOpenExpectation({
        epicId: TASK_ID,
        chatId: CHAT_ID,
        hostId: HOST_ID,
      }),
    ).toBeNull();
  });

  it.each([
    ["not open", false],
    ["already open", true],
  ])(
    "refuses an answer for another chat of this task whose public id differs from the requested one, with that chat's tile %s: nothing opens, focuses or is expected",
    async (_name, tileOpen) => {
      const OTHER_CHAT_ID = "chat-storage-2";
      const base = agentAnswer({ taskId: TASK_ID });
      answerWith({
        ...base,
        identity: { ...base.identity, chatId: OTHER_CHAT_ID },
        publicId: "agt-public-other",
      });
      if (tileOpen) {
        useEpicCanvasStore
          .getState()
          .openEpicTabWithId(TAB_ID, TASK_ID, "Task");
        useEpicCanvasStore.getState().openTileInTab(
          TAB_ID,
          makeOpenableNodeRef({
            id: OTHER_CHAT_ID,
            instanceId: "inst-open",
            type: "chat",
            name: "Another chat",
            hostId: HOST_ID,
          }),
        );
      }

      mountWith(
        {
          focusArtifactId: undefined,
          focusAgentPublicId: PUBLIC_ID,
          active: null,
        },
        (handle) => {
          handle.store.setState({
            chats: {
              allIds: [OTHER_CHAT_ID],
              byId: {
                [OTHER_CHAT_ID]: {
                  id: OTHER_CHAT_ID,
                  title: "Another chat",
                  parentId: null,
                  createdAt: 0,
                  updatedAt: 0,
                  userId: OWNER_KEY,
                  ownedByViewer: true,
                  hostId: HOST_ID,
                  isTitleEditedByUser: false,
                  docResident: false,
                  archivedAt: null,
                  settings: null,
                  pendingMove: false,
                },
              },
            },
          });
        },
      );

      await waitFor(() => {
        expect(toastError).toHaveBeenCalledWith(
          "This reference now points to a different agent.",
          expect.anything(),
        );
      });
      expect(latestRequest()).toMatchObject({
        asking: false,
        requestedArtifactId: undefined,
        agentTarget: null,
      });
      expect(
        readChatOpenExpectation({
          epicId: TASK_ID,
          chatId: OTHER_CHAT_ID,
          hostId: HOST_ID,
        }),
      ).toBeNull();
    },
  );

  it("refuses with a could-not-check notice when the question cannot be checked", async () => {
    answerWith("unchecked");

    mount({
      focusArtifactId: undefined,
      focusAgentPublicId: PUBLIC_ID,
      active: null,
    });

    await waitFor(() => {
      expect(toastError).toHaveBeenCalledWith(
        "Can’t reach anything to look up this agent right now. Try again when you’re back online.",
        expect.anything(),
      );
    });
    expect(latestRequest().agentTarget).toBeNull();
  });

  it("asks again twice after a transient failure, then refuses with a could-not-check notice and opens nothing", async () => {
    // The retries wait no real time: only their count is under test.
    queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false, retryDelay: 0 } },
    });
    mocks.request.mockImplementation(() =>
      Promise.reject(
        new HostTransportFailureError({
          code: "RPC_ERROR",
          message: "WebSocket frame timed out after 15000ms",
          requestId: "req-transient",
          method: "agent.resolveReference",
          fatalDetails: null,
        }),
      ),
    );

    mount({
      focusArtifactId: undefined,
      focusAgentPublicId: PUBLIC_ID,
      active: null,
    });

    await waitFor(() => {
      expect(toastError).toHaveBeenCalledWith(
        "Can’t reach anything to look up this agent right now. Try again when you’re back online.",
        expect.anything(),
      );
    });
    expect(mocks.request).toHaveBeenCalledTimes(3);
    expect(latestRequest().agentTarget).toBeNull();
    expect(
      readChatOpenExpectation({
        epicId: TASK_ID,
        chatId: CHAT_ID,
        hostId: HOST_ID,
      }),
    ).toBeNull();
  });

  it.each([
    ["the same host", HOST_ID, true],
    ["another host", SIBLING_HOST_ID, false],
  ])(
    "counts an active tab with the same chat id on %s as satisfied: %s",
    async (_name, activeHostId, satisfied) => {
      answerWith(agentAnswer({ taskId: TASK_ID }));

      mount({
        focusArtifactId: undefined,
        focusAgentPublicId: PUBLIC_ID,
        active: tile(activeHostId),
      });

      await waitFor(() => {
        expect(latestRequest().agentTarget).not.toBeNull();
      });
      expect(latestRequest().activeSatisfiesRequest).toBe(satisfied);
    },
  );
});

describe("a bound optional request for a chat of the route's artifact id", () => {
  const terminalTile = (hostId: string): EpicCanvasTileRef => ({
    id: CHAT_ID,
    instanceId: "instance-terminal",
    type: "terminal",
    name: "Shell",
    titleSource: "default",
    hostId,
    cwd: "/repo",
  });

  it.each([
    ["a chat of the id on the bound host", tile(SIBLING_HOST_ID), true],
    ["a chat of the id on another host", tile(HOST_ID), false],
    [
      "a terminal of the id on the bound host",
      terminalTile(SIBLING_HOST_ID),
      false,
    ],
  ])(
    "is answered by the active tile only for %s",
    (_name, active, satisfied) => {
      boundRequest.hostId = SIBLING_HOST_ID;

      mount({
        focusArtifactId: CHAT_ID,
        focusAgentPublicId: undefined,
        active,
      });

      expect(latestRequest().activeSatisfiesRequest).toBe(satisfied);
    },
  );

  it("is answered by a same-id tile of any host or kind when it names no host", () => {
    mount({
      focusArtifactId: CHAT_ID,
      focusAgentPublicId: undefined,
      active: terminalTile(HOST_ID),
    });

    expect(latestRequest().activeSatisfiesRequest).toBe(true);
  });
});

describe("a route whose answer names an owner other than the one that tagged the tile held at the address", () => {
  const route = {
    focusArtifactId: undefined,
    focusAgentPublicId: PUBLIC_ID,
    active: null,
  } as const;

  const listedChat = (handle: OpenEpicStoreHandle): void => {
    listChat(handle, CHAT_ID);
  };
  const unlisted = (): void => undefined;

  const expectationOf = () =>
    readChatOpenExpectation({
      epicId: TASK_ID,
      chatId: CHAT_ID,
      hostId: HOST_ID,
    });

  it.each([
    ["a chat the task lists", listedChat],
    ["a chat the task does not list", unlisted],
  ])(
    "refuses as not checked, focusing nothing, placing nothing and filing no expectation, for %s whose held tile is tagged with another owner",
    async (_name, prepare) => {
      holdChatTile("owner-other");
      answerWith(agentAnswer({ taskId: TASK_ID }));

      mountWith(route, prepare);

      await waitFor(() => {
        expect(toastError).toHaveBeenCalledWith(
          "A different agent with the same ID is already open in this task. Close it to open this one.",
          expect.anything(),
        );
      });
      expect(latestRequest()).toMatchObject({
        asking: false,
        agentTarget: null,
      });
      expect(heldInstances()).toEqual(["inst-held"]);
      expect(expectationOf()).toBeNull();
      expect(toastError).toHaveBeenCalledTimes(1);
    },
  );

  it.each([
    ["a chat the task lists", listedChat],
    ["a chat the task does not list", unlisted],
  ])(
    "refuses as not checked, focusing nothing, placing nothing and filing no expectation, for %s whose tile tagged with another owner is open only in another header tab of the task",
    async (_name, prepare) => {
      const store = useEpicCanvasStore.getState();
      store.openEpicTabWithId("tab-elsewhere", TASK_ID, "Elsewhere");
      store.openTileInTab("tab-elsewhere", {
        ...makeOpenableNodeRef({
          id: CHAT_ID,
          instanceId: "inst-elsewhere",
          type: "chat",
          name: "Fix the build",
          hostId: HOST_ID,
        }),
        ownerUserId: "owner-other",
      });
      store.openEpicTabWithId(TAB_ID, TASK_ID, "Task");
      answerWith(agentAnswer({ taskId: TASK_ID }));

      mountWith(route, prepare);

      await waitFor(() => {
        expect(toastError).toHaveBeenCalledWith(
          "A different agent with the same ID is already open in this task. Close it to open this one.",
          expect.anything(),
        );
      });
      expect(latestRequest()).toMatchObject({
        asking: false,
        agentTarget: null,
      });
      expect(heldInstances()).toEqual([]);
      expect(expectationOf()).toBeNull();
      expect(toastError).toHaveBeenCalledTimes(1);
    },
  );

  it.each([
    ["tagged with the verified owner", OWNER_KEY],
    ["untagged", null],
  ])(
    "focuses the held tile as it always did when it is %s: no expectation, no notice",
    async (_name, tag) => {
      holdChatTile(tag);
      answerWith(agentAnswer({ taskId: TASK_ID }));

      mountWith(route, listedChat);

      await waitFor(() => {
        expect(latestRequest().agentTarget).not.toBeNull();
      });
      expect(latestRequest().agentAnswer?.expected).toBeNull();
      expect(heldInstances()).toEqual(["inst-held"]);
      expect(expectationOf()).toBeNull();
      expect(toastError).not.toHaveBeenCalled();
    },
  );
});

describe("a route whose session peer's handshake may or may not state the resolver", () => {
  const route = {
    focusArtifactId: undefined,
    focusAgentPublicId: PUBLIC_ID,
    active: null,
  } as const;

  it("refuses as not checked, opening nothing and asking nothing, when the handshake states no agent.resolveReference", async () => {
    recordNegotiatedHostMethods(HOST_ID, ["epic.listTasks"]);
    answerWith(agentAnswer({ taskId: TASK_ID }));

    mount(route);

    await waitFor(() => {
      expect(toastError).toHaveBeenCalledWith(
        "This computer can’t look up this agent.",
        expect.anything(),
      );
    });
    expect(latestRequest()).toMatchObject({ asking: false, agentTarget: null });
    await quietWindow();
    expect(mocks.request).not.toHaveBeenCalled();
    expect(heldInstances()).toEqual([]);
    expect(toastError).toHaveBeenCalledTimes(1);
  });

  it("offers a computer, not an old one, when Traycer cloud states no resolver", async () => {
    canvasHost.id = POOL_HOST_ID;
    recordNegotiatedHostMethods(POOL_HOST_ID, ["epic.listTasks"]);
    answerWith(agentAnswer({ taskId: TASK_ID }));

    mount(route);

    await waitFor(() => {
      expect(toastError).toHaveBeenCalledWith(
        "Connect a computer to look up this agent.",
        expect.anything(),
      );
      expect(lastToastActionLabel()).toBe("Connect a computer");
    });
    expect(toastError).not.toHaveBeenCalledWith(
      "This computer can’t look up this agent.",
      expect.anything(),
    );
    expect(mocks.request).not.toHaveBeenCalled();
  });

  it.each(["E_HOST_UNSUPPORTED", "E_COMPUTER_NEEDED"] as const)(
    "offers a computer when Traycer cloud refuses the lookup with %s",
    async (code) => {
      canvasHost.id = POOL_HOST_ID;
      recordNegotiatedHostMethods(POOL_HOST_ID, ["agent.resolveReference"]);
      mocks.request.mockRejectedValue(
        new HostRpcError({
          code,
          message: "refused",
          requestId: "req-1",
          method: "agent.resolveReference",
          fatalDetails: null,
        }),
      );

      mount(route);

      await waitFor(() => {
        expect(toastError).toHaveBeenCalledWith(
          "Connect a computer to look up this agent.",
          expect.anything(),
        );
        expect(lastToastActionLabel()).toBe("Connect a computer");
      });
    },
  );

  it("waits, not asking and saying nothing, while no handshake has arrived; asks once it states the resolver", async () => {
    resetNegotiatedManifests();
    answerWith(agentAnswer({ taskId: TASK_ID }));

    mount(route);
    await quietWindow();

    expect(latestRequest()).toMatchObject({ asking: false, agentTarget: null });
    expect(mocks.request).not.toHaveBeenCalled();
    expect(toastError).not.toHaveBeenCalled();

    act(() => {
      recordNegotiatedHostMethods(HOST_ID, ["agent.resolveReference"]);
    });

    await waitFor(() => {
      expect(mocks.request).toHaveBeenCalledTimes(1);
    });
    await waitFor(() => {
      expect(latestRequest().agentTarget).not.toBeNull();
    });
    expect(toastError).not.toHaveBeenCalled();
  });

  it("refuses as not checked, once, when the handshake that arrives states no resolver: nothing is asked", async () => {
    resetNegotiatedManifests();
    answerWith(agentAnswer({ taskId: TASK_ID }));

    mount(route);
    await quietWindow();
    expect(toastError).not.toHaveBeenCalled();

    act(() => {
      recordNegotiatedHostMethods(HOST_ID, ["epic.listTasks"]);
    });

    await waitFor(() => {
      expect(toastError).toHaveBeenCalledWith(
        "This computer can’t look up this agent.",
        expect.anything(),
      );
    });
    await quietWindow();
    expect(mocks.request).not.toHaveBeenCalled();
    expect(latestRequest()).toMatchObject({ asking: false, agentTarget: null });
    expect(toastError).toHaveBeenCalledTimes(1);
  });
});

describe("a route that names a bare id", () => {
  it("behaves as it always did: the bare id is the request, nothing is asked", async () => {
    answerWith("pending");

    mount({
      focusArtifactId: "bare-chat-1",
      focusAgentPublicId: undefined,
      active: null,
    });
    await act(async () => {
      await Promise.resolve();
    });

    expect(latestRequest()).toEqual({
      agentTarget: null,
      agentAnswer: null,
      requestedArtifactId: "bare-chat-1",
      routeRequestId: "bare-chat-1",
      requestKeyId: "bare-chat-1",
      activeSatisfiesRequest: false,
      asking: false,
      holdsLanding: false,
    });
    expect(mocks.request).not.toHaveBeenCalled();
  });

  it("wins over a public id when a route carries both", async () => {
    answerWith("pending");

    mount({
      focusArtifactId: "bare-chat-1",
      focusAgentPublicId: PUBLIC_ID,
      active: null,
    });
    await act(async () => {
      await Promise.resolve();
    });

    expect(latestRequest()).toMatchObject({
      requestedArtifactId: "bare-chat-1",
      agentTarget: null,
      asking: false,
    });
    expect(mocks.request).not.toHaveBeenCalled();
  });
});

describe("a route that names an agent whose chat is served by another peer", () => {
  const OWNER_AT_LINE = CHAT_SUBSCRIBE_OPEN_EXPECTATION_MINOR;
  const BELOW_LINE = CHAT_SUBSCRIBE_OPEN_EXPECTATION_MINOR - 1;

  /** A team sandbox's chat, the owner host and the pool at the given chat.subscribe minors. */
  function serveFrom(minors: {
    readonly owner: number;
    readonly pool: number;
  }): FakeStreamClient {
    serving.entry = remoteEntry(HOST_ID, sandboxFacts("team-1"));
    serving.pool = true;
    const client = new FakeStreamClient(true);
    serving.witness = new PoolChatServingWitness();
    serving.witness.setStreamClient(client, null);
    // What a chat.subscribe on each peer negotiates, from its stream handshake.
    for (const [hostId, minor] of [
      [HOST_ID, minors.owner],
      [POOL_HOST_ID, minors.pool],
    ] as const) {
      recordNegotiatedStreamMethodVersions(
        hostId,
        new Map([["chat.subscribe", { major: 1, minor }]]),
      );
    }
    return client;
  }

  function state(client: FakeStreamClient, at: "live" | "at-rest"): void {
    act(() => {
      client.sessions[0]?.emit(
        {
          kind: "serving",
          hasBinaryPayload: false,
          serving: { ownerHostId: HOST_ID, state: at, catchingUp: null },
        },
        null,
      );
    });
  }

  const route = {
    focusArtifactId: undefined,
    focusAgentPublicId: PUBLIC_ID,
    active: null,
  } as const;

  const expectationOf = () =>
    readChatOpenExpectation({
      epicId: TASK_ID,
      chatId: CHAT_ID,
      hostId: HOST_ID,
    });

  it("keeps asking until the server's first state names the peer, and decides nothing before", async () => {
    const client = serveFrom({ owner: OWNER_AT_LINE, pool: BELOW_LINE });
    answerWith(agentAnswer({ taskId: TASK_ID }));

    mount(route);
    await waitFor(() => {
      expect(client.sessions).toHaveLength(1);
    });
    await waitFor(() => {
      expect(mocks.request).toHaveBeenCalledTimes(1);
    });

    expect(latestRequest()).toMatchObject({ asking: true, agentTarget: null });
    expect(toastError).not.toHaveBeenCalled();
    expect(expectationOf()).toBeNull();
  });

  /** The pool ends the chat's serving stream before it has said anything: a chat it cannot show. */
  function endUnserved(client: FakeStreamClient, session: number): void {
    act(() => {
      client.sessions[session]?.emitFatalWithCode(
        "CHAT_NOT_VISIBLE",
        "chat is not published yet",
      );
    });
  }

  it("keeps asking, with no notice, while the stream is open and has said nothing", async () => {
    const client = serveFrom({ owner: OWNER_AT_LINE, pool: BELOW_LINE });
    answerWith(agentAnswer({ taskId: TASK_ID }));
    mount(route);
    await waitFor(() => {
      expect(client.sessions).toHaveLength(1);
    });
    await waitFor(() => {
      expect(mocks.request).toHaveBeenCalledTimes(1);
    });

    await quietWindow();

    expect(latestRequest()).toMatchObject({ asking: true, agentTarget: null });
    expect(toastError).not.toHaveBeenCalled();
    expect(expectationOf()).toBeNull();
  });

  it("refuses as not checked, once, when the pool ends the stream unserved before any state: the request does not stay asking", async () => {
    const client = serveFrom({ owner: OWNER_AT_LINE, pool: BELOW_LINE });
    answerWith(agentAnswer({ taskId: TASK_ID }));
    mount(route);
    await waitFor(() => {
      expect(client.sessions).toHaveLength(1);
    });
    await waitFor(() => {
      expect(mocks.request).toHaveBeenCalledTimes(1);
    });
    await waitFor(() => {
      expect(latestRequest()).toMatchObject({ asking: true });
    });
    expect(toastError).not.toHaveBeenCalled();

    endUnserved(client, 0);

    await waitFor(() => {
      expect(toastError).toHaveBeenCalledWith(
        "This agent isn’t in this task’s list yet.",
        expect.anything(),
      );
    });
    expect(latestRequest()).toMatchObject({ asking: false, agentTarget: null });
    await quietWindow();
    expect(toastError).toHaveBeenCalledTimes(1);
    expect(latestRequest()).toMatchObject({ asking: false, agentTarget: null });
    expect(expectationOf()).toBeNull();
    expect(mocks.settleAttempt).not.toHaveBeenCalled();
  });

  describe("after an earlier holder's stream ended unserved, the holder keeping the chat retained", () => {
    const CHAT_KEY = { hostId: HOST_ID, epicId: TASK_ID, chatId: CHAT_ID };

    /** An earlier attempt retained the chat and heard its stream end unserved; it keeps holding. */
    function earlierHolderEndedUnserved(client: FakeStreamClient): () => void {
      const witness = serving.witness;
      if (witness === null) throw new Error("no witness is serving");
      const release = witness.retain(CHAT_KEY);
      expect(client.sessions).toHaveLength(1);
      endUnserved(client, 0);
      expect(witness.endedUnservedFor(CHAT_KEY)).toBe(true);
      return release;
    }

    it("stays asking, with no notice, while its own new stream is open and silent, and refuses once when that stream ends unserved", async () => {
      const client = serveFrom({ owner: OWNER_AT_LINE, pool: BELOW_LINE });
      const release = earlierHolderEndedUnserved(client);
      answerWith(agentAnswer({ taskId: TASK_ID }));

      mount(route);
      await waitFor(() => {
        expect(client.sessions).toHaveLength(2);
      });
      await waitFor(() => {
        expect(mocks.request).toHaveBeenCalledTimes(1);
      });
      await quietWindow();

      expect(latestRequest()).toMatchObject({
        asking: true,
        agentTarget: null,
      });
      expect(toastError).not.toHaveBeenCalled();
      expect(expectationOf()).toBeNull();

      endUnserved(client, 1);

      await waitFor(() => {
        expect(toastError).toHaveBeenCalledWith(
          "This agent isn’t in this task’s list yet.",
          expect.anything(),
        );
      });
      await quietWindow();
      expect(toastError).toHaveBeenCalledTimes(1);
      expect(latestRequest()).toMatchObject({
        asking: false,
        agentTarget: null,
      });
      expect(expectationOf()).toBeNull();
      release();
    });

    it("stays asking, with no notice, with no stream client to open one on, until one is given; then settles from that stream's outcome", async () => {
      const client = serveFrom({ owner: OWNER_AT_LINE, pool: BELOW_LINE });
      const release = earlierHolderEndedUnserved(client);
      serving.witness?.setStreamClient(null, null);
      answerWith(agentAnswer({ taskId: TASK_ID }));

      mount(route);
      await waitFor(() => {
        expect(mocks.request).toHaveBeenCalledTimes(1);
      });
      await quietWindow();

      expect(client.sessions).toHaveLength(1);
      expect(latestRequest()).toMatchObject({
        asking: true,
        agentTarget: null,
      });
      expect(toastError).not.toHaveBeenCalled();

      const next = new FakeStreamClient(true);
      act(() => {
        serving.witness?.setStreamClient(next, null);
      });
      await waitFor(() => {
        expect(next.sessions).toHaveLength(1);
      });
      await quietWindow();
      expect(latestRequest()).toMatchObject({
        asking: true,
        agentTarget: null,
      });
      expect(toastError).not.toHaveBeenCalled();

      endUnserved(next, 0);

      await waitFor(() => {
        expect(toastError).toHaveBeenCalledWith(
          "This agent isn’t in this task’s list yet.",
          expect.anything(),
        );
      });
      await quietWindow();
      expect(toastError).toHaveBeenCalledTimes(1);
      expect(latestRequest()).toMatchObject({
        asking: false,
        agentTarget: null,
      });
      release();
    });
  });

  it("opens a cross-task public-id request when the lookup answers and a 1.48 pool serves the chat", async () => {
    const client = serveFrom({ owner: OWNER_AT_LINE, pool: BELOW_LINE });
    answerWith(agentAnswer({ taskId: TASK_ID }));
    mount(route);
    await waitFor(() => {
      expect(client.sessions).toHaveLength(1);
    });

    state(client, "at-rest");

    await waitFor(() => expect(latestRequest().agentTarget).not.toBeNull());
    expect(latestRequest().agentAnswer).toMatchObject({
      expected: { ownerUserId: OWNER_KEY, publicId: PUBLIC_ID },
    });
    expect(expectationOf()).toBeNull();
    expect(mocks.settleAttempt).not.toHaveBeenCalled();
    expect(toastError).not.toHaveBeenCalled();
  });

  it("says nothing and publishes no refusal when the pool's line reaches the expectation's as the verdict is published: the open goes ahead", async () => {
    const client = serveFrom({ owner: OWNER_AT_LINE, pool: BELOW_LINE });
    answerWith(agentAnswer({ taskId: TASK_ID }));
    meanwhile.when = () =>
      (serving.witness?.servingFor({
        hostId: HOST_ID,
        epicId: TASK_ID,
        chatId: CHAT_ID,
      }) ?? null) !== null;
    meanwhile.change = () => {
      recordNegotiatedStreamMethodVersions(
        POOL_HOST_ID,
        new Map([
          [
            "chat.subscribe",
            { major: 1, minor: CHAT_SUBSCRIBE_OPEN_EXPECTATION_MINOR },
          ],
        ]),
      );
    };
    mount(route);
    await waitFor(() => {
      expect(client.sessions).toHaveLength(1);
    });
    await waitFor(() => {
      expect(mocks.request).toHaveBeenCalledTimes(1);
    });

    state(client, "at-rest");

    await waitFor(() => {
      expect(latestRequest().agentTarget).not.toBeNull();
    });
    expect(toastError).not.toHaveBeenCalled();
  });

  it("says nothing, and opens on the owner with the expectation, when the witness switches from the pool below the line to the owner at it as the refusal is published", async () => {
    const client = serveFrom({ owner: OWNER_AT_LINE, pool: BELOW_LINE });
    answerWith(agentAnswer({ taskId: TASK_ID }));
    meanwhile.atCommit = {
      when: () =>
        (serving.witness?.servingFor({
          hostId: HOST_ID,
          epicId: TASK_ID,
          chatId: CHAT_ID,
        }) ?? null) !== null,
      change: () => {
        client.sessions[0]?.emit(
          {
            kind: "serving",
            hasBinaryPayload: false,
            serving: { ownerHostId: HOST_ID, state: "live", catchingUp: null },
          },
          null,
        );
      },
      fired: false,
    };
    mount(route);
    await waitFor(() => {
      expect(client.sessions).toHaveLength(1);
    });
    await waitFor(() => {
      expect(mocks.request).toHaveBeenCalledTimes(1);
    });

    state(client, "at-rest");

    await waitFor(() => {
      expect(latestRequest().agentTarget).not.toBeNull();
    });
    expect(latestRequest().agentAnswer).toMatchObject({
      expected: { ownerUserId: OWNER_KEY, publicId: PUBLIC_ID },
    });
    expect(toastError).not.toHaveBeenCalled();
  });

  it("opens with the expectation when the same chat is live on its host at the line", async () => {
    const client = serveFrom({ owner: OWNER_AT_LINE, pool: BELOW_LINE });
    answerWith(agentAnswer({ taskId: TASK_ID }));
    mount(route);
    await waitFor(() => {
      expect(client.sessions).toHaveLength(1);
    });

    state(client, "live");

    await waitFor(() => {
      expect(latestRequest().agentTarget).not.toBeNull();
    });
    expect(latestRequest().agentAnswer).toMatchObject({
      expected: { ownerUserId: OWNER_KEY, publicId: PUBLIC_ID },
    });
    expect(expectationOf()).toBeNull();
    expect(toastError).not.toHaveBeenCalled();
  });

  it("reads the pool and not its own host when the host is below the line and the pool at it", async () => {
    const client = serveFrom({ owner: BELOW_LINE, pool: OWNER_AT_LINE });
    answerWith(agentAnswer({ taskId: TASK_ID }));
    mount(route);
    await waitFor(() => {
      expect(client.sessions).toHaveLength(1);
    });

    state(client, "at-rest");

    await waitFor(() => {
      expect(latestRequest().agentTarget).not.toBeNull();
    });
    expect(latestRequest().agentAnswer).toMatchObject({
      expected: { ownerUserId: OWNER_KEY, publicId: PUBLIC_ID },
    });
    expect(expectationOf()).toBeNull();
  });

  it("reads the stream handshake's line, not the unary manifest, which says the computer is at the line", async () => {
    const client = serveFrom({ owner: BELOW_LINE, pool: OWNER_AT_LINE });
    for (const hostId of [HOST_ID, POOL_HOST_ID]) {
      recordNegotiatedHostManifest(hostId, {
        "agent.resolveReference": { major: 1, minor: 0 },
        "chat.subscribe": { major: 1, minor: OWNER_AT_LINE },
      });
    }
    answerWith(agentAnswer({ taskId: TASK_ID }));
    mount(route);
    await waitFor(() => {
      expect(client.sessions).toHaveLength(1);
    });

    state(client, "live");

    await waitFor(() => {
      expect(toastError).toHaveBeenCalledWith(
        "This agent isn’t in this task’s list yet.",
        expect.anything(),
      );
    });
    expect(latestRequest().agentTarget).toBeNull();
  });

  describe("with the peer's chat.subscribe line not known yet", () => {
    /** What the attach attempt on the peer records, where a test says it records anything. */
    function attemptRecords(minor: number | null): void {
      mocks.settleAttempt.mockImplementation((hostId) => {
        if (minor !== null) {
          recordNegotiatedStreamMethodVersions(
            hostId,
            new Map([["chat.subscribe", { major: 1, minor }]]),
          );
        }
        return Promise.resolve("settled");
      });
    }

    async function mountWithLiveComputer(): Promise<void> {
      const client = serveFrom({ owner: OWNER_AT_LINE, pool: BELOW_LINE });
      resetNegotiatedStreamVersions();
      answerWith(agentAnswer({ taskId: TASK_ID }));
      mount(route);
      await waitFor(() => {
        expect(client.sessions).toHaveLength(1);
      });
      state(client, "live");
    }

    it("runs one attempt on the serving peer, and opens with the expectation, filing none, once it records the line", async () => {
      attemptRecords(OWNER_AT_LINE);

      await mountWithLiveComputer();

      await waitFor(() => {
        expect(latestRequest().agentTarget).not.toBeNull();
      });
      expect(mocks.settleAttempt).toHaveBeenCalledTimes(1);
      expect(mocks.settleAttempt.mock.calls[0]?.[0]).toBe(HOST_ID);
      expect(latestRequest().agentAnswer).toMatchObject({
        expected: { ownerUserId: OWNER_KEY, publicId: PUBLIC_ID },
      });
      expect(expectationOf()).toBeNull();
      expect(toastError).not.toHaveBeenCalled();
    });

    it("starts no attempt while the serving peer has not answered which peer serves the chat, then one once it has", async () => {
      attemptRecords(OWNER_AT_LINE);
      const client = serveFrom({ owner: OWNER_AT_LINE, pool: BELOW_LINE });
      resetNegotiatedStreamVersions();
      answerWith(agentAnswer({ taskId: TASK_ID }));
      mount(route);
      await waitFor(() => {
        expect(client.sessions).toHaveLength(1);
      });

      expect(latestRequest()).toMatchObject({
        asking: true,
        agentTarget: null,
      });
      expect(mocks.settleAttempt).not.toHaveBeenCalled();

      state(client, "live");
      await waitFor(() => {
        expect(latestRequest().agentTarget).not.toBeNull();
      });
      expect(mocks.settleAttempt).toHaveBeenCalledTimes(1);
    });

    it("opens nothing, focuses nothing and files no expectation when cloud authorization is lost while the attempt is held, even once it records the line", async () => {
      const gate = Promise.withResolvers<void>();
      mocks.settleAttempt.mockImplementation(async (hostId) => {
        await gate.promise;
        recordNegotiatedStreamMethodVersions(
          hostId,
          new Map([["chat.subscribe", { major: 1, minor: OWNER_AT_LINE }]]),
        );
        return "settled";
      });
      await mountWithLiveComputer();
      await waitFor(() => {
        expect(mocks.settleAttempt).toHaveBeenCalledTimes(1);
      });
      expect(latestRequest()).toMatchObject({
        asking: true,
        agentTarget: null,
      });

      // The identity stays, so the kept answer is still the one this request
      // reads; only the cloud authorization to ask again is gone.
      act(() => {
        useAuthStore.setState({ status: "unverified" });
      });
      await act(async () => {
        gate.resolve();
        await gate.promise;
      });
      // The line is on record now, and the kept answer would decide on it.
      await quietWindow();

      expect(latestRequest()).toMatchObject({
        asking: false,
        agentTarget: null,
      });
      expect(expectationOf()).toBeNull();
      expect(toastError).not.toHaveBeenCalled();
    });

    it("opens nothing, focuses nothing and files no expectation when the host stops being ready to run the request while the attempt is held, even once it records the line", async () => {
      const gate = Promise.withResolvers<void>();
      mocks.settleAttempt.mockImplementation(async (hostId) => {
        await gate.promise;
        recordNegotiatedStreamMethodVersions(
          hostId,
          new Map([["chat.subscribe", { major: 1, minor: OWNER_AT_LINE }]]),
        );
        return "settled";
      });
      const client = serveFrom({ owner: OWNER_AT_LINE, pool: BELOW_LINE });
      resetNegotiatedStreamVersions();
      answerWith(agentAnswer({ taskId: TASK_ID }));
      const view = mountWith(route, () => undefined);
      await waitFor(() => {
        expect(client.sessions).toHaveLength(1);
      });
      state(client, "live");
      await waitFor(() => {
        expect(mocks.settleAttempt).toHaveBeenCalledTimes(1);
      });
      expect(latestRequest()).toMatchObject({
        asking: true,
        agentTarget: null,
      });

      // The viewer, the host, the method support and the cloud authorization
      // all stay: only the host's readiness to run the request goes.
      readiness.canExecute = false;
      act(() => {
        view.rerender();
      });
      await act(async () => {
        gate.resolve();
        await gate.promise;
      });
      await quietWindow();

      expect(latestRequest()).toMatchObject({
        asking: false,
        agentTarget: null,
      });
      expect(expectationOf()).toBeNull();
      expect(toastError).not.toHaveBeenCalled();
    });

    it("keeps asking while the attempt runs, deciding nothing", async () => {
      const gate = Promise.withResolvers<void>();
      mocks.settleAttempt.mockImplementation(async (hostId) => {
        await gate.promise;
        recordNegotiatedStreamMethodVersions(
          hostId,
          new Map([["chat.subscribe", { major: 1, minor: OWNER_AT_LINE }]]),
        );
        return "settled";
      });

      await mountWithLiveComputer();
      await waitFor(() => {
        expect(mocks.settleAttempt).toHaveBeenCalledTimes(1);
      });

      expect(latestRequest()).toMatchObject({
        asking: true,
        agentTarget: null,
      });
      expect(toastError).not.toHaveBeenCalled();
      await act(async () => {
        gate.resolve();
        await gate.promise;
      });
      await waitFor(() => {
        expect(latestRequest().agentTarget).not.toBeNull();
      });
    });

    it("refuses as not checked, once, when the attempt records a line below the expectation's", async () => {
      attemptRecords(BELOW_LINE);

      await mountWithLiveComputer();

      await waitFor(() => {
        expect(toastError).toHaveBeenCalledWith(
          "This agent isn’t in this task’s list yet.",
          expect.anything(),
        );
      });
      expect(mocks.settleAttempt).toHaveBeenCalledTimes(1);
      expect(latestRequest().agentTarget).toBeNull();
      expect(expectationOf()).toBeNull();
    });

    it("refuses as not checked when the attempt ends with no line recorded", async () => {
      attemptRecords(null);

      await mountWithLiveComputer();

      await waitFor(() => {
        expect(toastError).toHaveBeenCalledWith(
          "This agent isn’t in this task’s list yet.",
          expect.anything(),
        );
      });
      expect(mocks.settleAttempt).toHaveBeenCalledTimes(1);
      expect(latestRequest().agentTarget).toBeNull();
      expect(expectationOf()).toBeNull();
    });

    it("aborts the attempt when the request goes away while it runs, and decides nothing after", async () => {
      const gate = Promise.withResolvers<void>();
      let attemptSignal: AbortSignal | null = null;
      mocks.settleAttempt.mockImplementation(async (hostId, signal) => {
        attemptSignal = signal;
        await gate.promise;
        recordNegotiatedStreamMethodVersions(
          hostId,
          new Map([["chat.subscribe", { major: 1, minor: OWNER_AT_LINE }]]),
        );
        return "settled";
      });
      const client = serveFrom({ owner: OWNER_AT_LINE, pool: BELOW_LINE });
      resetNegotiatedStreamVersions();
      answerWith(agentAnswer({ taskId: TASK_ID }));
      const view = mountWith(route, () => undefined);
      await waitFor(() => {
        expect(client.sessions).toHaveLength(1);
      });
      state(client, "live");
      await waitFor(() => {
        expect(mocks.settleAttempt).toHaveBeenCalledTimes(1);
      });

      view.unmount();
      await act(async () => {
        gate.resolve();
        await gate.promise;
      });

      expect((attemptSignal as AbortSignal | null)?.aborted).toBe(true);
      expect(expectationOf()).toBeNull();
      expect(toastError).not.toHaveBeenCalled();
    });

    /**
     * The chat of the answer served by a computer whose line is not known,
     * its state heard: the one place an attempt could start. `prepare` sets the
     * open task's store before the route mounts.
     */
    async function mountSettledUnlined(
      answer: ReferencedAgent,
      prepare: (handle: OpenEpicStoreHandle) => void,
    ): Promise<void> {
      const client = serveFrom({ owner: OWNER_AT_LINE, pool: BELOW_LINE });
      resetNegotiatedStreamVersions();
      answerWith(answer);
      mountWith(route, prepare);
      await waitFor(() => {
        expect(client.sessions).toHaveLength(1);
      });
      state(client, "live");
    }

    it("starts no attempt for an answer whose public id differs from the one carried, whatever the peer states", async () => {
      const otherChatId = "chat-storage-2";
      const base = agentAnswer({ taskId: TASK_ID });

      await mountSettledUnlined(
        {
          ...base,
          identity: { ...base.identity, chatId: otherChatId },
          publicId: "agt-public-other",
        },
        (handle) => {
          handle.store.setState({
            chats: {
              allIds: [otherChatId],
              byId: { [otherChatId]: projectedChat(otherChatId) },
            },
          });
        },
      );

      await waitFor(() => {
        expect(toastError).toHaveBeenCalledWith(
          "This reference now points to a different agent.",
          expect.anything(),
        );
      });
      await act(async () => {
        await Promise.resolve();
      });
      expect(mocks.settleAttempt).not.toHaveBeenCalled();
      expect(latestRequest().agentTarget).toBeNull();
    });

    it("starts no attempt for an answer whose chat id collides with an artifact of the task", async () => {
      await mountSettledUnlined(agentAnswer({ taskId: TASK_ID }), (handle) => {
        handle.store.setState({
          chats: {
            allIds: [CHAT_ID],
            byId: { [CHAT_ID]: projectedChat(CHAT_ID) },
          },
          artifacts: {
            ...handle.store.getState().artifacts,
            allIds: [CHAT_ID],
            byId: { [CHAT_ID]: artifactProjection(CHAT_ID) },
          },
        });
      });

      await waitFor(() => {
        expect(toastError).toHaveBeenCalledWith(
          "This agent could not be identified",
          expect.anything(),
        );
      });
      await act(async () => {
        await Promise.resolve();
      });
      expect(mocks.settleAttempt).not.toHaveBeenCalled();
      expect(expectationOf()).toBeNull();
    });

    it("starts no attempt for an answer whose tile is already open, and focuses it as it is", async () => {
      useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
      useEpicCanvasStore.getState().openEpicTabWithId(TAB_ID, TASK_ID, "Task");
      useEpicCanvasStore.getState().openTileInTab(
        TAB_ID,
        makeOpenableNodeRef({
          id: CHAT_ID,
          instanceId: "inst-open",
          type: "chat",
          name: "Fix the build",
          hostId: HOST_ID,
        }),
      );
      mountTileSurface("inst-open", undefined);

      await mountSettledUnlined(agentAnswer({ taskId: TASK_ID }), (handle) => {
        handle.store.setState({
          chats: {
            allIds: [CHAT_ID],
            byId: { [CHAT_ID]: projectedChat(CHAT_ID) },
          },
        });
      });

      await waitFor(() => {
        expect(latestRequest().agentTarget).not.toBeNull();
      });
      expect(mocks.settleAttempt).not.toHaveBeenCalled();
      expect(expectationOf()).toBeNull();
    });

    it("opens a listed answer whose tile is open only in another header tab when the peer states no line", async () => {
      useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
      holdChatInAnotherHeaderTab();
      mocks.settleAttempt.mockResolvedValue("settled");

      await mountSettledUnlined(agentAnswer({ taskId: TASK_ID }), (handle) => {
        listChat(handle, CHAT_ID);
      });

      await waitFor(() => {
        expect(latestRequest().agentTarget).not.toBeNull();
      });
      expect(mocks.settleAttempt).toHaveBeenCalledTimes(1);
      expect(latestRequest().agentAnswer).toMatchObject({
        expected: null,
        joinConnection: true,
      });
      expect(expectationOf()).toBeNull();
    });

    it("does not run an attempt for a peer whose line is already known", async () => {
      const client = serveFrom({ owner: OWNER_AT_LINE, pool: OWNER_AT_LINE });
      answerWith(agentAnswer({ taskId: TASK_ID }));
      mount(route);
      await waitFor(() => {
        expect(client.sessions).toHaveLength(1);
      });

      state(client, "live");

      await waitFor(() => {
        expect(latestRequest().agentTarget).not.toBeNull();
      });
      expect(mocks.settleAttempt).not.toHaveBeenCalled();
    });

    it("does not run an attempt before the server has said which peer serves the chat", async () => {
      const client = serveFrom({ owner: OWNER_AT_LINE, pool: BELOW_LINE });
      resetNegotiatedStreamVersions();
      answerWith(agentAnswer({ taskId: TASK_ID }));
      mount(route);
      await waitFor(() => {
        expect(client.sessions).toHaveLength(1);
      });
      await waitFor(() => {
        expect(mocks.request).toHaveBeenCalledTimes(1);
      });

      expect(mocks.settleAttempt).not.toHaveBeenCalled();
    });

    it.each([
      [
        "an answer for another task",
        agentAnswer({ taskId: OTHER_TASK_ID }),
        "This reference now points to a different agent.",
      ],
      [
        "an answer that no longer states the public id",
        { ...agentAnswer({ taskId: TASK_ID }), publicId: null },
        "No agent you can open matches this reference.",
      ],
    ])(
      "refuses %s at once, running no attempt",
      async (_title, answer, notice) => {
        serveFrom({ owner: OWNER_AT_LINE, pool: BELOW_LINE });
        resetNegotiatedStreamVersions();
        answerWith(answer);

        mount(route);

        await waitFor(() => {
          expect(toastError).toHaveBeenCalledWith(notice, expect.anything());
        });
        expect(mocks.settleAttempt).not.toHaveBeenCalled();
      },
    );

    it("counts an attempt for its own request only: a later request holds asking until its own attempt has ended", async () => {
      const second = Promise.withResolvers<void>();
      let attempts = 0;
      mocks.settleAttempt.mockImplementation(async () => {
        attempts += 1;
        if (attempts === 2) await second.promise;
        return "settled";
      });
      const client = serveFrom({ owner: OWNER_AT_LINE, pool: BELOW_LINE });
      resetNegotiatedStreamVersions();
      answerWith(agentAnswer({ taskId: TASK_ID }));
      const view = mountWith(route, () => undefined);
      await waitFor(() => {
        expect(client.sessions).toHaveLength(1);
      });
      state(client, "live");
      await waitFor(() => {
        expect(toastError).toHaveBeenCalledTimes(1);
      });

      act(() => {
        requestClock.at = 2;
        view.rerender();
      });

      // The answer of the later request retains the chat's state again.
      await waitFor(() => {
        expect(client.sessions).toHaveLength(2);
      });
      act(() => {
        client.sessions[1]?.emit(
          {
            kind: "serving",
            hasBinaryPayload: false,
            serving: {
              ownerHostId: HOST_ID,
              state: "live",
              catchingUp: null,
            },
          },
          null,
        );
      });
      await waitFor(() => {
        expect(mocks.settleAttempt).toHaveBeenCalledTimes(2);
      });

      expect(toastError).toHaveBeenCalledTimes(1);
      expect(latestRequest()).toMatchObject({
        asking: true,
        agentTarget: null,
      });
      await act(async () => {
        second.resolve();
        await second.promise;
      });
      await waitFor(() => {
        expect(toastError).toHaveBeenCalledTimes(2);
      });
    });

    it("counts an attempt for its own request only when the route names another agent at the same landing: the second runs its own attempt and decides nothing before it ends", async () => {
      const SECOND_PUBLIC_ID = "agt-public-2";
      const second = Promise.withResolvers<void>();
      let attempts = 0;
      mocks.settleAttempt.mockImplementation(async () => {
        attempts += 1;
        if (attempts === 2) await second.promise;
        return "settled";
      });
      const client = serveFrom({ owner: OWNER_AT_LINE, pool: BELOW_LINE });
      resetNegotiatedStreamVersions();
      mocks.request.mockImplementation((_method, params) => {
        const asked = (params as { readonly text: string }).text;
        return Promise.resolve({
          result: {
            match: "agent",
            agent: {
              ...agentAnswer({ taskId: TASK_ID }),
              publicId: asked,
            },
          },
        });
      });
      const props: { -readonly [K in keyof RouteProps]: RouteProps[K] } = {
        ...route,
      };
      const view = mountWith(props, () => undefined);
      await waitFor(() => {
        expect(client.sessions).toHaveLength(1);
      });
      state(client, "live");
      await waitFor(() => {
        expect(toastError).toHaveBeenCalledTimes(1);
      });

      // Same landing, another agent named: only the public id moves.
      act(() => {
        props.focusAgentPublicId = SECOND_PUBLIC_ID;
        view.rerender();
      });

      // The answer of the later request retains the chat's state again.
      await waitFor(() => {
        expect(client.sessions).toHaveLength(2);
      });
      act(() => {
        client.sessions[1]?.emit(
          {
            kind: "serving",
            hasBinaryPayload: false,
            serving: {
              ownerHostId: HOST_ID,
              state: "live",
              catchingUp: null,
            },
          },
          null,
        );
      });
      await waitFor(() => {
        expect(mocks.settleAttempt).toHaveBeenCalledTimes(2);
      });
      await quietWindow();
      expect(toastError).toHaveBeenCalledTimes(1);
      expect(latestRequest()).toMatchObject({
        asking: true,
        agentTarget: null,
      });
      await act(async () => {
        second.resolve();
        await second.promise;
      });
      await waitFor(() => {
        expect(toastError).toHaveBeenCalledTimes(2);
      });
    });
  });

  it("refuses at once, with the witness silent, an answer for another task", async () => {
    serveFrom({ owner: OWNER_AT_LINE, pool: BELOW_LINE });
    answerWith(agentAnswer({ taskId: OTHER_TASK_ID }));

    mount(route);

    await waitFor(() => {
      expect(toastError).toHaveBeenCalledWith(
        "This reference now points to a different agent.",
        expect.anything(),
      );
    });
    expect(latestRequest().agentTarget).toBeNull();
    expect(expectationOf()).toBeNull();
  });

  it("refuses at once, with the witness silent, an answer that no longer states the public id", async () => {
    serveFrom({ owner: OWNER_AT_LINE, pool: BELOW_LINE });
    answerWith({ ...agentAnswer({ taskId: TASK_ID }), publicId: null });

    mount(route);

    await waitFor(() => {
      expect(toastError).toHaveBeenCalledWith(
        "No agent you can open matches this reference.",
        expect.anything(),
      );
    });
    expect(latestRequest().agentTarget).toBeNull();
    expect(expectationOf()).toBeNull();
  });

  it("focuses a tile already open as it is, files no expectation, and does not wait for the peer", async () => {
    serveFrom({ owner: OWNER_AT_LINE, pool: BELOW_LINE });
    useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
    useEpicCanvasStore.getState().openEpicTabWithId(TAB_ID, TASK_ID, "Task");
    useEpicCanvasStore.getState().openTileInTab(
      TAB_ID,
      makeOpenableNodeRef({
        id: CHAT_ID,
        instanceId: "inst-open",
        type: "chat",
        name: "Fix the build",
        hostId: HOST_ID,
      }),
    );
    mountTileSurface("inst-open", undefined);
    answerWith(agentAnswer({ taskId: TASK_ID }));

    mountWith(route, (handle) => {
      handle.store.setState({
        chats: {
          allIds: [CHAT_ID],
          byId: {
            [CHAT_ID]: {
              id: CHAT_ID,
              title: "Fix the build",
              parentId: null,
              createdAt: 0,
              updatedAt: 0,
              userId: OWNER_KEY,
              ownedByViewer: true,
              hostId: HOST_ID,
              isTitleEditedByUser: false,
              docResident: false,
              archivedAt: null,
              settings: null,
              pendingMove: false,
            },
          },
        },
      });
    });

    await waitFor(() => {
      expect(latestRequest().agentTarget).not.toBeNull();
    });
    expect(expectationOf()).toBeNull();
    expect(toastError).not.toHaveBeenCalled();
  });
});

describe("a verdict that refuses is decided again on the facts as they stand when it is published", () => {
  const route = {
    focusArtifactId: undefined,
    focusAgentPublicId: PUBLIC_ID,
    active: null,
  } as const;

  it("asks, and says nothing, when the handshake states the resolver as the refusal for a peer that did not is published", async () => {
    recordNegotiatedHostMethods(HOST_ID, ["epic.listTasks"]);
    answerWith(agentAnswer({ taskId: TASK_ID }));
    meanwhile.when = () => true;
    meanwhile.change = () => {
      recordNegotiatedHostMethods(HOST_ID, ["agent.resolveReference"]);
    };

    mount(route);

    await waitFor(() => {
      expect(mocks.request).toHaveBeenCalledTimes(1);
    });
    await waitFor(() => {
      expect(latestRequest().agentTarget).not.toBeNull();
    });
    expect(toastError).not.toHaveBeenCalled();
  });

  it("proceeds, saying nothing, when the task's list stops colliding with the agent as the refusal is published", async () => {
    let handle: OpenEpicStoreHandle | null = null;
    answerWith(agentAnswer({ taskId: TASK_ID }));
    meanwhile.atAnswer = () => {
      if (handle === null) throw new Error("the task's store was not prepared");
      listChat(handle, CHAT_ID);
    };

    mountWith(route, (prepared) => {
      handle = prepared;
      // Another owner's row under the chat id: the list collides with the agent.
      prepared.store.setState({
        chats: {
          allIds: [CHAT_ID],
          byId: {
            [CHAT_ID]: { ...projectedChat(CHAT_ID), userId: "owner-other" },
          },
        },
      });
    });

    await waitFor(() => {
      expect(latestRequest().agentTarget).not.toBeNull();
    });
    expect(toastError).not.toHaveBeenCalled();
  });

  it("proceeds, saying nothing, when the tile of another owner at the address closes as the refusal is published", async () => {
    holdChatTile("owner-other");
    answerWith(agentAnswer({ taskId: TASK_ID }));
    meanwhile.atAnswer = () => {
      const canvas = useEpicCanvasStore.getState().canvasByTabId[TAB_ID];
      const pane =
        canvas === undefined
          ? undefined
          : collectPanes(canvas.root).find((candidate) =>
              candidate.tabInstanceIds.includes("inst-held"),
            );
      if (pane === undefined) throw new Error("the tile is on no pane");
      useEpicCanvasStore
        .getState()
        .closeCanvasTab(TAB_ID, pane.id, "inst-held");
    };

    mountWith(route, (prepared) => {
      listChat(prepared, CHAT_ID);
    });

    await waitFor(() => {
      expect(latestRequest().agentTarget).not.toBeNull();
    });
    expect(toastError).not.toHaveBeenCalled();
  });

  it("asks nothing and says nothing when the handshake's manifest is cleared as the cached error that refuses is published", async () => {
    answerWith("unchecked");
    meanwhile.atAnswer = () => {
      resetNegotiatedManifests();
    };

    mount(route);

    await waitFor(() => {
      expect(mocks.request).toHaveBeenCalledTimes(1);
    });
    await quietWindow();
    expect(toastError).not.toHaveBeenCalled();
    expect(latestRequest()).toMatchObject({ asking: false, agentTarget: null });
    expect(mocks.request).toHaveBeenCalledTimes(1);
  });

  it("says a refusal that still stands when it is published once, and publishes it refused", async () => {
    holdChatTile("owner-other");
    answerWith(agentAnswer({ taskId: TASK_ID }));
    // Something changes under the request, but not the fact the refusal stands on.
    meanwhile.atAnswer = () => {
      recordNegotiatedHostMethods(HOST_ID, [
        "agent.resolveReference",
        "epic.listTasks",
      ]);
    };

    mountWith(route, (prepared) => {
      listChat(prepared, CHAT_ID);
    });

    await waitFor(() => {
      expect(toastError).toHaveBeenCalledWith(
        "A different agent with the same ID is already open in this task. Close it to open this one.",
        expect.anything(),
      );
    });
    expect(latestRequest()).toMatchObject({ asking: false, agentTarget: null });
    await quietWindow();
    expect(toastError).toHaveBeenCalledTimes(1);
  });
});

describe("a route that focuses the tile whose mounted body proves the answered owner", () => {
  const route = {
    focusArtifactId: undefined,
    focusAgentPublicId: PUBLIC_ID,
    active: null,
  } as const;
  const OWNER_B = "owner-b";

  /** The answer names A, the owner the tile's body shows. */
  function answerAsA(): void {
    answerWith(agentAnswer({ taskId: TASK_ID }));
  }

  /** The route's tab holds an untagged tile of the chat. */
  function holdUntaggedTile(): void {
    const store = useEpicCanvasStore.getState();
    store.openEpicTabWithId(TAB_ID, TASK_ID, "Task");
    store.openTileInTab(
      TAB_ID,
      makeOpenableNodeRef({
        id: CHAT_ID,
        instanceId: "inst-held",
        type: "chat",
        name: "Fix the build",
        hostId: HOST_ID,
      }),
    );
  }

  function mountBody(shown: string): MountedLiveSurface {
    return mountLiveSurface({
      epicId: TASK_ID,
      chatId: CHAT_ID,
      hostId: HOST_ID,
      instanceId: "inst-held",
      ownerTag: undefined,
      shownOwnerUserId: shown,
      viewerUserId: "user-test",
    });
  }

  it("refuses when the tile's body shows B and the answer names A", async () => {
    holdUntaggedTile();
    mountBody(OWNER_B);
    answerAsA();

    mountWith(route, (handle) => {
      listChat(handle, CHAT_ID);
    });

    await waitFor(() => {
      expect(toastError).toHaveBeenCalledTimes(1);
    });
    expect(latestRequest().agentTarget).toBeNull();
    expect(heldInstances()).toEqual(["inst-held"]);
  });

  /** The answer and the task's list both name B. */
  function answerAndListAsB(handle: OpenEpicStoreHandle): void {
    const answered = agentAnswer({ taskId: TASK_ID });
    answerWith({
      ...answered,
      identity: { ...answered.identity, ownerUserId: OWNER_B },
    });
    handle.store.setState({
      chats: {
        allIds: [CHAT_ID],
        byId: { [CHAT_ID]: { ...projectedChat(CHAT_ID), userId: OWNER_B } },
      },
    });
  }

  it("refuses an ordinary live body of A when the answer and the list name B, though A's body is proven", async () => {
    holdUntaggedTile();
    mountBody(OWNER_KEY);

    mountWith(route, answerAndListAsB);

    await waitFor(() => {
      expect(toastError).toHaveBeenCalledTimes(1);
    });
    expect(latestRequest().agentTarget).toBeNull();
    expect(heldInstances()).toEqual(["inst-held"]);
  });

  it("focuses the live body of B when the answer and the list name B", async () => {
    holdUntaggedTile();
    mountBody(OWNER_B);

    mountWith(route, answerAndListAsB);

    await waitFor(() => {
      expect(latestRequest().agentTarget).not.toBeNull();
    });
    expect(heldInstances()).toEqual(["inst-held"]);
    expect(toastError).not.toHaveBeenCalled();
  });

  it("refuses a tile no mounted body proves, then re-decides once when its proof arrives, on the same request", async () => {
    holdUntaggedTile();
    answerAsA();
    mountWith(route, (handle) => {
      listChat(handle, CHAT_ID);
    });
    await waitFor(() => {
      expect(toastError).toHaveBeenCalledTimes(1);
    });
    expect(latestRequest().agentTarget).toBeNull();
    // The refusal withholds the default landing and keeps the request's key.
    const key = latestRequest().requestKeyId;
    expect(latestRequest().holdsLanding).toBe(true);
    const asked = mocks.request.mock.calls.length;

    act(() => {
      mountBody(OWNER_KEY);
    });

    await waitFor(() => {
      expect(latestRequest().agentTarget).not.toBeNull();
    });
    expect(latestRequest().requestKeyId).toBe(key);
    expect(heldInstances()).toEqual(["inst-held"]);
    expect(mocks.request.mock.calls).toHaveLength(asked);
    expect(toastError).toHaveBeenCalledTimes(1);
  });

  it("refuses when the mounted session advances past its baseline before the open verdict is published", async () => {
    holdUntaggedTile();
    mountBody(OWNER_KEY);
    answerAsA();
    const proof = () =>
      readChatTileSurfaceOwner({
        epicId: TASK_ID,
        chatId: CHAT_ID,
        hostId: HOST_ID,
        instanceId: "inst-held",
        ownerUserId: undefined,
      });
    const seen: string[] = [];
    // In the commit where the asking component first renders the host's
    // answer, after its open verdict is decided and before its effects publish it.
    meanwhile.atAnswer = () => {
      seen.push(`proof before: ${proof()}`);
      const handle = __getChatSessionRegistryForTests().peek(
        TASK_ID,
        { chatId: CHAT_ID, tileInstanceId: "inst-held" },
        HOST_ID,
      );
      if (handle === null) {
        throw new Error("the tile's session is not registered");
      }
      // The body stays mounted; the connection moves past its baseline.
      handle.store.setState((state) => ({
        connectionEpoch: state.connectionEpoch + 1,
      }));
      seen.push(`proof after: ${proof()}`);
    };

    mountWith(route, (handle) => {
      listChat(handle, CHAT_ID);
    });

    await waitFor(() => {
      expect(toastError).toHaveBeenCalled();
    });
    // One notice, under the request's own id: a repeat of it is the same toast.
    expect(new Set(toastError.mock.calls.map(([notice]) => notice))).toEqual(
      new Set(["No agent you can open matches this reference."]),
    );
    expect(
      new Set(toastError.mock.calls.map(([, options]) => options?.id)).size,
    ).toBe(1);
    expect(seen).toEqual([`proof before: ${OWNER_KEY}`, "proof after: null"]);
    expect(latestRequest().agentTarget).toBeNull();
    expect(
      committedRequests.some((request) => request.agentAnswer !== null),
    ).toBe(false);
    expect(heldInstances()).toEqual(["inst-held"]);
  });
});

describe("publishing an answer the viewer may no longer use", () => {
  it.each([
    {
      change: "nothing changes",
      happens: () => undefined,
      published: true,
      requests: 1,
    },
    {
      change: "the cloud verdict is lost",
      happens: () => {
        useAuthStore.setState({ status: "unverified" });
      },
      published: false,
      requests: 1,
    },
    {
      change: "another viewer signs in",
      happens: () => {
        // The new viewer's own question is held, so only the answer fetched
        // for the previous viewer could be published.
        answerWith("pending");
        useAuthStore
          .getState()
          .setSignedIn(
            { userId: "user-other", userName: "O", email: "o@example.com" },
            { userId: "user-other", username: "O" },
            [],
          );
      },
      published: false,
      requests: 2,
    },
  ])(
    "publishes the open: $published, when $change after the render that decided it and before its effect",
    async ({ happens, published, requests }) => {
      // With the line on record the first render of the answer decides to open.
      recordNegotiatedStreamMethodVersions(
        HOST_ID,
        new Map([
          [
            "chat.subscribe",
            { major: 1, minor: CHAT_SUBSCRIBE_OPEN_EXPECTATION_MINOR },
          ],
        ]),
      );
      answerWith(agentAnswer({ taskId: TASK_ID }));
      const reached = { answer: false };
      meanwhile.atAnswer = () => {
        reached.answer = true;
        happens();
      };

      mount({
        focusArtifactId: undefined,
        focusAgentPublicId: PUBLIC_ID,
        active: null,
      });
      await waitFor(() => {
        expect(reached.answer).toBe(true);
      });
      await quietWindow();

      expect(mocks.request).toHaveBeenCalledTimes(requests);
      expect(
        committedRequests.some((request) => request.agentAnswer !== null),
      ).toBe(published);
      expect(
        readChatOpenExpectation({
          epicId: TASK_ID,
          chatId: CHAT_ID,
          hostId: HOST_ID,
        }),
      ).toBeNull();
    },
  );
});

describe("a route that names an agent whose chat the task does not hold, while it lists only unarchived chats", () => {
  let lookupHost: LookupHost;
  let detach: () => void;
  let task: OpenEpicStoreHandle;

  /** The agent the host answers with: the viewer's own chat of this task. */
  function ownAgent(): ReferencedAgent {
    const base = agentAnswer({ taskId: TASK_ID });
    return {
      ...base,
      identity: { ...base.identity, ownerUserId: LOOKUP_VIEWER },
    };
  }

  function archivedChatRow(): LookupReply {
    return {
      kind: "rows",
      chats: [
        lookupRow(CHAT_ID, {
          ownerUserId: LOOKUP_VIEWER,
          originHostId: HOST_ID,
          publicId: PUBLIC_ID,
          title: "Fix the build",
          archived: true,
          archivedAt: 5,
        }),
      ],
      absent: [],
      notChat: [],
    };
  }

  function mountRoute(): { readonly unmount: () => void } {
    return mountHandle(
      {
        focusArtifactId: undefined,
        focusAgentPublicId: PUBLIC_ID,
        active: null,
      },
      task,
    );
  }

  beforeEach(() => {
    signInLookupViewer(LOOKUP_VIEWER);
    task = openLookupSessionFor(TASK_ID);
    task.store.setState({ chatRecordListAuthoritative: true });
    lookupHost = createLookupHost(13, LOOKUP_VIEWER);
    recordNegotiatedHostMethods(HOST_ID, ["agent.resolveReference"]);
    detach = attachChatLookupTransport(task.store, lookupHost.transport);
    answerWith(ownAgent());
  });

  afterEach(() => {
    vi.useRealTimers();
    detach();
    task.dispose();
    lookupHost.queryClient.clear();
  });

  it("keeps asking while the chat is read by id, and opens it once the read answers", async () => {
    const gate = Promise.withResolvers<LookupReply>();
    lookupHost.answer = () => gate.promise;

    mountRoute();

    await waitFor(() => {
      expect(lookupHost.requests).toEqual([[CHAT_ID]]);
    });
    expect(latestRequest()).toMatchObject({
      asking: true,
      agentTarget: null,
    });

    gate.resolve(archivedChatRow());

    await waitFor(() => {
      expect(latestRequest().agentTarget).not.toBeNull();
    });
    expect(latestRequest()).toMatchObject({
      asking: false,
      requestedArtifactId: CHAT_ID,
      agentTarget: { id: CHAT_ID, type: "chat", hostId: HOST_ID },
    });
    expect(toastError).not.toHaveBeenCalled();
  });

  it("reads nothing and refuses with the unavailable notice, never the not-listed one, when the stream has only retracted the bare id, which another owner or host can share", async () => {
    task.store.setState({ chatRetractions: { [CHAT_ID]: "deleted" } });
    lookupHost.answer = archivedChatRow;

    mountRoute();

    await waitFor(() => {
      expect(toastError).toHaveBeenCalledWith(
        AGENT_MATCH_UNAVAILABLE_NOTICE,
        expect.anything(),
      );
    });
    expect(toastError).toHaveBeenCalledTimes(1);
    expect(lookupHost.requests).toEqual([]);
    expect(latestRequest()).toMatchObject({ asking: false, agentTarget: null });
  });

  it("refuses with the not-listed notice, reading nothing, when this app's confirmed delete of the chat's owner and host was made", async () => {
    task.store.setState({
      confirmedChatDeletions: [
        {
          chatId: CHAT_ID,
          ownerUserId: LOOKUP_VIEWER,
          originHostId: HOST_ID,
        },
      ],
    });
    lookupHost.answer = archivedChatRow;
    mocks.settleAttempt.mockImplementation((hostId) => {
      recordNegotiatedStreamMethodVersions(
        hostId,
        new Map([
          [
            "chat.subscribe",
            { major: 1, minor: CHAT_SUBSCRIBE_OPEN_EXPECTATION_MINOR - 1 },
          ],
        ]),
      );
      return Promise.resolve("settled");
    });

    mountRoute();

    await waitFor(() => {
      expect(toastError).toHaveBeenCalledWith(
        AGENT_NOT_LISTED_NOTICE,
        expect.anything(),
      );
    });
    expect(toastError).toHaveBeenCalledTimes(1);
    expect(lookupHost.requests).toEqual([]);
    expect(latestRequest()).toMatchObject({ asking: false, agentTarget: null });
  });

  it.each([
    [
      "a read the host refuses",
      (): LookupReply => {
        throw lookupFailure("FORBIDDEN");
      },
    ],
    [
      "an id that names no chat",
      (): LookupReply => ({
        kind: "rows",
        chats: [],
        absent: [],
        notChat: [CHAT_ID],
      }),
    ],
  ] as const)(
    "refuses with the unavailable notice, not a not-listed one, and opens nothing, after %s",
    async (_name, answer) => {
      lookupHost.answer = answer;

      mountRoute();

      await waitFor(() => {
        expect(toastError).toHaveBeenCalledWith(
          AGENT_MATCH_UNAVAILABLE_NOTICE,
          expect.anything(),
        );
      });
      expect(toastError).toHaveBeenCalledTimes(1);
      expect(latestRequest()).toMatchObject({
        asking: false,
        agentTarget: null,
      });
    },
  );

  it("opens again from the cached answer on a Back to the same request, asking neither the resolver nor the reader again", async () => {
    lookupHost.answer = archivedChatRow;
    const first = mountRoute();
    await waitFor(() => {
      expect(latestRequest().agentTarget).not.toBeNull();
    });
    first.unmount();
    latest = null;

    mountRoute();

    await waitFor(() => {
      expect(latestRequest().agentTarget).not.toBeNull();
    });
    expect(mocks.request).toHaveBeenCalledTimes(1);
    expect(lookupHost.requests).toEqual([[CHAT_ID]]);
  });

  it("sends one read by id for a Back to the same request while the first read is still out, and opens once it lands", async () => {
    const gate = Promise.withResolvers<LookupReply>();
    lookupHost.answer = () => gate.promise;
    const first = mountRoute();
    await waitFor(() => {
      expect(lookupHost.requests).toEqual([[CHAT_ID]]);
    });
    first.unmount();
    latest = null;
    mountRoute();

    gate.resolve(archivedChatRow());

    await waitFor(() => {
      expect(latestRequest().agentTarget).not.toBeNull();
    });
    expect(lookupHost.requests).toEqual([[CHAT_ID]]);
  });

  it("refuses with the unavailable notice once its read has not answered within the wait, and not before", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    lookupHost.answer = () => new Promise<LookupReply>(() => undefined);

    mountRoute();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(CHAT_READ_WAIT_MS - 1);
    });
    expect(toastError).not.toHaveBeenCalled();
    expect(latestRequest()).toMatchObject({ asking: true, agentTarget: null });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1);
    });

    expect(toastError).toHaveBeenCalledExactlyOnceWith(
      AGENT_MATCH_UNAVAILABLE_NOTICE,
      expect.anything(),
    );
    expect(latestRequest()).toMatchObject({ asking: false, agentTarget: null });
  });

  it("reads the chat once for the request: after the read fails, a list that answers again asks nothing more and opens nothing late", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    lookupHost.answer = () => {
      throw lookupFailure("RPC_ERROR");
    };

    mountRoute();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(CHAT_READ_WAIT_MS);
    });
    expect(toastError).toHaveBeenCalledExactlyOnceWith(
      AGENT_MATCH_UNAVAILABLE_NOTICE,
      expect.anything(),
    );
    await act(async () => {
      await vi.advanceTimersByTimeAsync(31_000);
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(31_000);
    });
    const requested = lookupHost.requests.length;
    task.store.setState({
      chatRecordListAnswerSequence:
        task.store.getState().chatRecordListAnswerSequence + 1,
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(31_000);
    });

    expect(lookupHost.requests).toHaveLength(requested);
    expect(toastError).toHaveBeenCalledTimes(1);
    expect(latestRequest()).toMatchObject({ asking: false, agentTarget: null });
  });

  it("stays refused once its read has run past the wait, whatever row the same read then delivers", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const gate = Promise.withResolvers<LookupReply>();
    lookupHost.answer = () => gate.promise;

    mountRoute();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(CHAT_READ_WAIT_MS);
    });
    expect(toastError).toHaveBeenCalledExactlyOnceWith(
      AGENT_MATCH_UNAVAILABLE_NOTICE,
      expect.anything(),
    );
    vi.useRealTimers();
    gate.resolve(archivedChatRow());
    await waitFor(() => {
      expect(Object.hasOwn(task.store.getState().chats.byId, CHAT_ID)).toBe(
        true,
      );
    });

    expect(toastError).toHaveBeenCalledTimes(1);
    expect(latestRequest()).toMatchObject({ asking: false, agentTarget: null });
    expect(lookupHost.requests).toEqual([[CHAT_ID]]);
  });

  /** A read of the chat has written its row into the task's references, and the worker has not yet published the chat. */
  function seedPointReadAheadOfProjection(): void {
    const held = task.store.getState().chatRecordRefs;
    task.store.setState({
      chatRecordRefs: {
        ...held,
        byKey: {
          ...held.byKey,
          [chatRecordKey(LOOKUP_VIEWER, CHAT_ID)]: {
            chatId: CHAT_ID,
            ownerUserId: LOOKUP_VIEWER,
            hostId: HOST_ID,
            title: "Fix the build",
            publicId: PUBLIC_ID,
            pendingMove: false,
            deltaSeq: held.seq + 1,
            readById: "projected",
          },
        },
        seq: held.seq + 1,
      },
    });
  }

  it("keeps asking while the worker has not published a chat a read has listed, and opens once it has", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    seedPointReadAheadOfProjection();
    lookupHost.answer = () => new Promise<LookupReply>(() => undefined);

    mountRoute();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(CHAT_READ_WAIT_MS - 1);
    });

    expect(latestRequest()).toMatchObject({ asking: true, agentTarget: null });
    expect(toastError).not.toHaveBeenCalled();
    vi.useRealTimers();
    task.store.getState().applyChatRecords(
      [
        lookupRow(CHAT_ID, {
          ownerUserId: LOOKUP_VIEWER,
          originHostId: HOST_ID,
          publicId: PUBLIC_ID,
          title: "Fix the build",
          archived: true,
          archivedAt: 5,
        }),
      ],
      null,
    );

    await waitFor(() => {
      expect(latestRequest().agentTarget).not.toBeNull();
    });
    expect(toastError).not.toHaveBeenCalled();
  });

  it("refuses with the unavailable notice, and opens nothing, when the worker never publishes a chat a read has listed", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    seedPointReadAheadOfProjection();
    lookupHost.answer = () => new Promise<LookupReply>(() => undefined);

    mountRoute();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(CHAT_READ_WAIT_MS);
    });

    expect(toastError).toHaveBeenCalledExactlyOnceWith(
      AGENT_MATCH_UNAVAILABLE_NOTICE,
      expect.anything(),
    );
    expect(latestRequest()).toMatchObject({ asking: false, agentTarget: null });
  });

  it("sends no read while no transport is attached, then exactly one once it is, and opens on that visit", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    detach();
    lookupHost.answer = archivedChatRow;

    mountRoute();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(CHAT_READ_WAIT_MS - 1_000);
    });
    expect(lookupHost.requests).toEqual([]);
    expect(latestRequest()).toMatchObject({ asking: true, agentTarget: null });
    detach = attachChatLookupTransport(task.store, lookupHost.transport);
    vi.useRealTimers();

    await waitFor(() => {
      expect(latestRequest().agentTarget).not.toBeNull();
    });
    expect(lookupHost.requests).toEqual([[CHAT_ID]]);
    expect(toastError).not.toHaveBeenCalled();
  });

  it("refuses once with the unavailable notice, and sends no read, when no transport is attached by the wait", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    detach();
    lookupHost.answer = archivedChatRow;

    mountRoute();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(CHAT_READ_WAIT_MS);
    });

    expect(toastError).toHaveBeenCalledExactlyOnceWith(
      AGENT_MATCH_UNAVAILABLE_NOTICE,
      expect.anything(),
    );
    expect(lookupHost.requests).toEqual([]);
    expect(latestRequest()).toMatchObject({ asking: false, agentTarget: null });
  });
});
