/**
 * Shared test harness for the `AgentReferenceChip` suites: module mocks,
 * per-test lifecycle hooks, and fixtures shared across sibling test files.
 */
import { mountLiveSurface } from "@/lib/chats/__tests__/mounted-surface-fixtures";
import {
  StrictMode,
  createElement,
  useEffect,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  type RenderResult,
} from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { toast } from "sonner";
import { afterEach, beforeEach, expect, onTestFinished, vi } from "vitest";
import type { RoleClaim } from "@traycer/protocol/persistence/epic/role-claims";
import { CHAT_SUBSCRIBE_OPEN_EXPECTATION_MINOR } from "@traycer/protocol/host/agent/gui/subscribe";
import {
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
import {
  AGENT_ID,
  HOST_ID,
  OPEN_TASK_ID,
  OWNER_KEY,
  answerListWith,
  chatProjection,
  createReferenceHost,
  disposeOpenEpicListings,
  latestOpenEpicListing,
  listedRefRow,
  openEpicListing,
  referencedAgent,
  resolveCalls,
} from "@/components/chat/__tests__/agent-reference-chip-support";
import { TextSegment } from "@/components/chat/segments/text-segment";
import { TooltipProvider } from "@/components/ui/tooltip";
import {
  __resetChatOpenExpectationsForTests,
  readChatOpenExpectation,
} from "@/lib/chats/chat-open-expectations";
import {
  ChatServingWitnessContext,
  useChatServingHostId,
  useTakeServingHandoff,
} from "@/lib/chats/chat-serving-witness";
import { PoolChatServingWitness } from "@/lib/chats/pool-chat-serving-witness";
import { EpicSessionContext } from "@/lib/registries/epic-session-registry";
import { handleHostIds } from "@/lib/registries/epic-session-registry";
import { AgentRolesEnabledContext } from "@/hooks/runner/use-runner-feature-settings-query";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import type { EpicTileNavigation } from "@/hooks/epic/use-epic-tile-navigation";
import type { TilePlacement } from "@/stores/epics/canvas/actions";
import {
  DEFAULT_TILE_PLACEMENT_SETTINGS,
  useSettingsStore,
} from "@/stores/settings/settings-store";
import { makeOpenableNodeRef } from "@/stores/epics/canvas/types";
import type { OpenEpicStoreHandle } from "@/stores/epics/open-epic/store";

export const PUBLIC_A = AGENT_ID;
export const CHAT_A_ID = "b1c2d3e4-1111-4222-8333-444455556666";
export const CHAT_B_ID = "c7d8e9f0-aaaa-4bbb-8ccc-ddddeeeeffff";
export const CHAT_C_ID = "d3e4f5a6-1111-4222-8333-444455556666";
export const CLAIM_SUFFIX = "-aaaa-4bbb-8ccc-ddddeeeeffff";

const hoistedMocks = vi.hoisted(() => {
  const request =
    vi.fn<(method: string, params: unknown) => Promise<unknown>>();
  // The same host, recording the signal each request was handed.
  const requestWithSignal = vi.fn<
    (
      method: string,
      params: unknown,
      signal: AbortSignal | undefined,
    ) => Promise<unknown>
  >((method, params) => request(method, params));
  return {
    request,
    requestWithSignal,
    client: {
      getActiveHostId: () => "host-test",
      getRequestContextUserId: () => "user-test",
      onChange: () => () => undefined,
      request,
      requestWithSignal,
    },
    openTile: vi.fn<(intent: unknown, source: unknown) => void>(),
    // The attach attempt a click runs on the serving peer when its line is
    // not known yet: a test makes it record the peer's handshake and end.
    settleAttempt:
      vi.fn<
        (
          hostId: string,
          signal: AbortSignal,
        ) => Promise<"settled" | "not-shared">
      >(),
    navigateToTabIntent:
      vi.fn<(navigate: unknown, intent: unknown, source: unknown) => void>(),
    readiness: {
      ready: true,
      // The peer the click asks to look the agent up.
      hostId: "host-test",
      listeners: new Set<() => void>(),
    },
    agentRoles: { enabled: true, listeners: new Set<() => void>() },
    drawLegacyAgent: false,
    freezeDrawnClaim: false,
    roleClaims: {
      current: {},
    },
  };
});

/**
 * Where an open goes. `real`: through the app's own tile navigation and the
 * canvas store's placement. `double`: a stand-in that places the node as a
 * tile, focusing the chat's tile where one is open already. `aside`: the
 * same, but a chat already open is placed again in a tab of its own.
 * `nowhere`: an open that places nothing.
 */
const hoistedNavigation = vi.hoisted(
  (): {
    mode: "real" | "double" | "aside" | "nowhere";
    /** Runs inside the real executor's navigation, immediately before it prepares the open. */
    beforeOpen: (() => void) | null;
    /** Runs inside the real executor's navigation, right after the open placed. */
    afterOpen: ((placement: TilePlacement) => void) | null;
  } => ({
    mode: "double",
    beforeOpen: null,
    afterOpen: null,
  }),
);

// The open chat's own host as the directory lists it, whether the build has a
// pool, and the witness the click asks: nothing is asked about a chat's serving
// peer unless all three are set.
const hoistedServing = vi.hoisted(
  (): {
    entry: HostDirectoryEntry | null;
    openRefHostId: string | null;
    pool: boolean;
    witness: PoolChatServingWitness | null;
    readonly directoryListeners: Set<() => void>;
  } => ({
    entry: null,
    openRefHostId: null,
    pool: false,
    witness: null,
    directoryListeners: new Set(),
  }),
);

export const mocks = hoistedMocks;
export const navigation = hoistedNavigation;
export const serving = hoistedServing;

export function setHostReady(ready: boolean): void {
  mocks.readiness.ready = ready;
  for (const listener of mocks.readiness.listeners) listener();
}

export function setAgentRolesEnabled(enabled: boolean): void {
  mocks.agentRoles.enabled = enabled;
  for (const listener of mocks.agentRoles.listeners) listener();
}

function subscribeAgentRoles(listener: () => void): () => void {
  mocks.agentRoles.listeners.add(listener);
  return () => {
    mocks.agentRoles.listeners.delete(listener);
  };
}

// The directory entry a tile's serving reader sees for the chat's host: the
// one the click's own directory holds.
vi.mock("@/hooks/host/use-host-directory-entry", async () => {
  const { useSyncExternalStore } = await import("react");
  return {
    useHostDirectoryEntry: (hostId: string | null): HostDirectoryEntry | null =>
      useSyncExternalStore(
        (listener: () => void) => {
          hoistedServing.directoryListeners.add(listener);
          return () => {
            hoistedServing.directoryListeners.delete(listener);
          };
        },
        () => (hostId === "host-test" ? hoistedServing.entry : null),
      ),
  };
});

vi.mock("@/lib/host", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/host")>()),
  useOptionalHostClient: () => hoistedMocks.client,
  useHostBinding: () =>
    hoistedServing.entry === null
      ? null
      : {
          directory: {
            hasConcludedDiscovery: () => false,
            hasFailedDiscovery: () => false,
            findById: (hostId: string) =>
              hostId === "host-test" ? hoistedServing.entry : null,
            onChange: (listener: () => void) => {
              hoistedServing.directoryListeners.add(listener);
              return {
                dispose: () => {
                  hoistedServing.directoryListeners.delete(listener);
                },
              };
            },
          },
        },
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
        hoistedServing.pool
          ? actual.createHostRpcTierPlan(poolEntry)
          : actual.readProcessHostRpcTierPlan(),
    };
  },
);

vi.mock("@/lib/host/use-durable-stream-transport", () => ({
  useSharedSessionAttempt: () => hoistedMocks.settleAttempt,
}));

vi.mock("@/lib/host/runtime", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/host/runtime")>()),
  useOptionalHostClient: () => hoistedMocks.client,
}));

vi.mock("@/hooks/host/use-reactive-host-readiness", async () => {
  const { useSyncExternalStore } = await import("react");
  return {
    useReactiveHostReadiness: () => {
      const isReady = useSyncExternalStore(
        (listener) => {
          hoistedMocks.readiness.listeners.add(listener);
          return () => {
            hoistedMocks.readiness.listeners.delete(listener);
          };
        },
        () => hoistedMocks.readiness.ready,
      );
      return {
        hostId: hoistedMocks.readiness.hostId,
        isReady,
        hasRpcEndpoint: true,
        canExecute: isReady,
        requestContextUserId: "user-test",
      };
    },
  };
});

vi.mock("@tanstack/react-router", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@tanstack/react-router")>()),
  useNavigate: () => vi.fn(),
  useRouter: () => ({ state: { location: { pathname: "/epics" } } }),
}));

vi.mock("@/lib/tab-navigation", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/tab-navigation")>()),
  navigateToTabIntent: hoistedMocks.navigateToTabIntent,
}));

vi.mock(
  "@/components/chat/agent-reference-resolution",
  async (importOriginal) => {
    const actual =
      await importOriginal<
        typeof import("@/components/chat/agent-reference-resolution")
      >();
    return {
      ...actual,
      resolveAgentReference: (
        input: Parameters<typeof actual.resolveAgentReference>[0],
      ) => {
        if (!hoistedMocks.drawLegacyAgent)
          return actual.resolveAgentReference(input);
        const legacy = actual.resolveLegacyAgentReference(input);
        return legacy === null
          ? { kind: "none" }
          : { ...legacy, kind: "legacy" };
      },
    };
  },
);

vi.mock("@/lib/epic-selectors", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/epic-selectors")>();
  return {
    ...actual,
    useEpicAgentRoleClaimsByAgentId: () => {
      const claims = actual.useEpicAgentRoleClaimsByAgentId();
      return hoistedMocks.freezeDrawnClaim
        ? hoistedMocks.roleClaims.current
        : claims;
    },
  };
});

vi.mock("@/hooks/epic/use-epic-tile-navigation", async (importOriginal) => {
  const actual =
    await importOriginal<
      typeof import("@/hooks/epic/use-epic-tile-navigation")
    >();
  return {
    useEpicTileNavigation: (): EpicTileNavigation => {
      const real = actual.useEpicTileNavigation();
      return {
        openTile: (intent, provenance) => {
          hoistedMocks.openTile(intent, provenance);
          return hoistedNavigation.mode === "real"
            ? real.openTile(intent, provenance)
            : null;
        },
        openTileReportingPlacement: (intent, provenance) => {
          hoistedMocks.openTile(intent, provenance);
          if (hoistedNavigation.mode === "real") {
            hoistedNavigation.beforeOpen?.();
            const opened = real.openTileReportingPlacement(intent, provenance);
            hoistedNavigation.afterOpen?.(opened.placement);
            return opened;
          }
          return {
            target: null,
            placement:
              hoistedNavigation.mode === "nowhere"
                ? { kind: "not-placed" }
                : placeOpenedTile(intent, hoistedNavigation.mode === "double"),
          };
        },
      };
    },
  };
});

vi.mock("@/hooks/epic/use-epic-agent-open-ref", () => ({
  useEpicAgentOpenRef: (args: { readonly nodeId: string }) => () => ({
    id: args.nodeId,
    type: "chat",
    hostId: hoistedServing.openRefHostId ?? HOST_ID,
  }),
}));

export const { reference, answerReference } = createReferenceHost(
  mocks.request,
);
export const toastError = vi.spyOn(toast, "error");
let queryClient: QueryClient;

export function getQueryClient(): QueryClient {
  return queryClient;
}

function Providers(props: { readonly children: ReactNode }): ReactNode {
  const agentRolesEnabled = useSyncExternalStore(
    subscribeAgentRoles,
    () => mocks.agentRoles.enabled,
  );
  return createElement(
    StrictMode,
    null,
    createElement(
      QueryClientProvider,
      { client: queryClient },
      createElement(
        AgentRolesEnabledContext,
        { value: agentRolesEnabled },
        createElement(
          ChatServingWitnessContext.Provider,
          { value: serving.witness },
          createElement(TooltipProvider, null, props.children),
        ),
      ),
    ),
  );
}

export function messageIn(
  handle: OpenEpicStoreHandle,
  markdown: string,
): ReactNode {
  // The role claims the test names are the store's, which the chip's draw and
  // the legacy lookup at the click both read.
  handle.store.setState({
    agentRoles: { byAgentId: mocks.roleClaims.current },
  });
  return createElement(
    EpicSessionContext,
    { value: handle },
    createElement(TextSegment, {
      findUnitId: null,
      markdown,
      isStreaming: false,
      nextStepActions: null,
    }),
  );
}

export function renderWithChipProviders(ui: ReactNode): RenderResult {
  return render(ui, { wrapper: Providers });
}

export function renderMarkdown(
  handle: OpenEpicStoreHandle,
  markdown: string,
): RenderResult {
  return render(messageIn(handle, markdown), { wrapper: Providers });
}

/** The list states these public ids and no others, as a snapshot does. */
export function statePublicIds(
  handle: OpenEpicStoreHandle,
  rows: ReadonlyArray<{ readonly chatId: string; readonly publicId: string }>,
): void {
  answerListWith(
    handle,
    rows.map((row) =>
      listedRefRow({
        ...row,
        ownerUserId: OWNER_KEY,
        title: handle.store.getState().chats.byId[row.chatId].title,
      }),
    ),
  );
}

export function roleClaim(claimId: string, agentId: string): RoleClaim {
  return {
    claimId,
    agentId,
    userId: "user-1",
    role: "reviewer",
    scope: "the change",
    claimedAt: 1_700_000_000_000,
  };
}

export function addressOf(chatId: string) {
  return { epicId: OPEN_TASK_ID, chatId, hostId: HOST_ID };
}

export const CHAT_A = chatProjection(CHAT_A_ID, "Fix the build");

/** The browser dispatches `auxclick`, and no `click`, for every button but the primary. */
export function auxclick(element: Element, button: number): void {
  fireEvent(
    element,
    new MouseEvent("auxclick", { bubbles: true, cancelable: true, button }),
  );
}

export async function chipOfChatA(): Promise<HTMLElement> {
  return screen.findByRole("button", { name: "Fix the build" });
}

const SERVED_CHAT = {
  hostId: HOST_ID,
  epicId: OPEN_TASK_ID,
  chatId: CHAT_A_ID,
} as const;

/** The tile instance the `call`th open placed on the canvas. */
export function placedInstanceOf(call: number): string {
  const intent = mocks.openTile.mock.calls[call]?.[0];
  if (
    typeof intent === "object" &&
    intent !== null &&
    "node" in intent &&
    typeof intent.node === "object" &&
    intent.node !== null &&
    "instanceId" in intent.node &&
    typeof intent.node.instanceId === "string"
  ) {
    return intent.node.instanceId;
  }
  throw new Error("the open placed no tile");
}

/** The instances of chat `chatId` that tiles on the canvas hold. */
export function chatInstancesOnCanvas(chatId: string): string[] {
  return Object.values(useEpicCanvasStore.getState().canvasByTabId).flatMap(
    (canvas) =>
      Object.values(canvas?.tilesByInstanceId ?? {}).flatMap((ref) =>
        ref !== undefined && ref.id === chatId ? [ref.instanceId] : [],
      ),
  );
}

/**
 * What the tile navigation does with an open, as a stand-in: places the
 * opened chat as a tile on the canvas, unless `dedupe` and that chat's tile
 * is already open (the navigation focuses that one instead). Without `dedupe`
 * the tile goes to a tab of its own.
 */
export function placeOpenedTile(
  intent: unknown,
  dedupe: boolean,
): TilePlacement {
  if (
    typeof intent !== "object" ||
    intent === null ||
    !("node" in intent) ||
    typeof intent.node !== "object" ||
    intent.node === null ||
    !("id" in intent.node) ||
    typeof intent.node.id !== "string" ||
    !("instanceId" in intent.node) ||
    typeof intent.node.instanceId !== "string" ||
    !("hostId" in intent.node) ||
    typeof intent.node.hostId !== "string"
  ) {
    return { kind: "not-placed" };
  }
  const { id, instanceId, hostId } = intent.node;
  const canvas = useEpicCanvasStore.getState();
  const open = chatInstancesOnCanvas(id);
  if (dedupe && open.length > 0) {
    return { kind: "focused-existing", instanceId: open[0] };
  }
  // A tile of a chat already open in a tab is focused by the canvas, never
  // added again: an open to the side goes to another tab.
  const tabId = dedupe ? "tab-open" : `tab-${instanceId}`;
  if (canvas.canvasByTabId[tabId] === undefined) {
    canvas.openEpicTabWithId(tabId, OPEN_TASK_ID, "Task");
  }
  useEpicCanvasStore.getState().openTileInTab(
    tabId,
    makeOpenableNodeRef({
      id,
      instanceId,
      type: "chat",
      name: "Fix the build",
      hostId,
    }),
  );
  return { kind: "created", instanceId };
}

/**
 * The first reads a tile instance of the opened chat makes of its serving
 * state, as the chat tile makes them: the hosts it would dial, in order, then
 * the take of the state a click parked for that instance.
 */
export function mountServingReader(instanceId: string): {
  readonly hosts: ReadonlyArray<string>;
  readonly unmount: () => void;
} {
  const hosts: string[] = [];
  function Reader(): ReactNode {
    const hostId = useChatServingHostId(SERVED_CHAT);
    useTakeServingHandoff(instanceId);
    useEffect(() => {
      hosts.push(hostId);
    });
    return null;
  }
  const view = render(
    createElement(
      EpicSessionContext,
      { value: latestOpenEpicListing() },
      createElement(Reader, null),
    ),
    { wrapper: Providers },
  );
  return { hosts, unmount: view.unmount };
}

/** The tile `instanceId`'s body is mounted live, showing `shownOwnerUserId`. */
export function mountTileSurface(
  instanceId: string,
  shownOwnerUserId: string,
  ownerTag: string | undefined,
) {
  return mountLiveSurface({
    epicId: OPEN_TASK_ID,
    chatId: CHAT_A_ID,
    hostId: HOST_ID,
    instanceId,
    ownerTag,
    shownOwnerUserId,
    viewerUserId: "user-test",
  });
}

/** The open task's tab holds the chat's tile, tagged with `owner` (untagged for `null`). */
export function holdChatTile(owner: string | null): void {
  const store = useEpicCanvasStore.getState();
  store.openEpicTabWithId("tab-open", OPEN_TASK_ID, "Task");
  const node = makeOpenableNodeRef({
    id: CHAT_A_ID,
    instanceId: "inst-held",
    type: "chat",
    name: "Fix the build",
    hostId: HOST_ID,
  });
  store.openTileInTab(
    "tab-open",
    owner === null ? node : { ...node, ownerUserId: owner },
  );
  if (owner === null || owner === OWNER_KEY) {
    mountTileSurface("inst-held", OWNER_KEY, owner ?? undefined);
  }
}

export const PREFIX = CHAT_A_ID.slice(0, 8);

/**
 * What a chat.subscribe on `hostId` (the chat's host by default) negotiates,
 * from that host's stream handshake: the unary manifest never holds a stream
 * method, so this is where a click reads the serving peer's line.
 */
export function servingChatSubscribe(minor: number, hostId: string): void {
  recordNegotiatedStreamMethodVersions(
    hostId,
    new Map([["chat.subscribe", { major: 1, minor }]]),
  );
}

/** Longer than any wait a click could still hold once its answer is out. */
const PAST_ANY_RE_CHECK_BUDGET_MS = 60_000;

/**
 * The re-check is asked at once and answered only on release. The fake clock
 * is installed here, before the click, so a timer the click schedules is on
 * it: `releaseAndSettle` answers the re-check and runs the clock well past the
 * click's budget, so what has not happened by then does not happen.
 */
export function holdReCheck(): {
  readonly release: () => void;
  readonly releaseAndSettle: () => Promise<void>;
} {
  const answer = mocks.request.getMockImplementation();
  if (answer === undefined) throw new Error("the host answers nothing");
  const gate = Promise.withResolvers<void>();
  mocks.request.mockImplementation(async (method, params) => {
    if (method !== "agent.resolveReference") return answer(method, params);
    await gate.promise;
    return answer(method, params);
  });
  vi.useFakeTimers({ shouldAdvanceTime: true });
  return {
    release: () => {
      gate.resolve();
    },
    releaseAndSettle: async () => {
      try {
        await act(async () => {
          gate.resolve();
          await vi.advanceTimersByTimeAsync(PAST_ANY_RE_CHECK_BUDGET_MS);
        });
      } finally {
        vi.useRealTimers();
      }
    },
  };
}

export function answerWithPublicId(): void {
  answerReference(
    referencedAgent({
      taskId: OPEN_TASK_ID,
      chatId: CHAT_A_ID,
      ownerUserId: OWNER_KEY,
      publicId: PUBLIC_A,
    }),
    {},
  );
}

/** Clicks the chip `text` draws for chat A, and holds the re-check it asks. */
export async function clickAndHold(
  handle: OpenEpicStoreHandle,
  text: string,
  subscribeMinor: number,
) {
  return clickWithAndHold(handle, text, subscribeMinor, {});
}

/** {@link clickAndHold}, with the mouse event's own fields (`button: 1` is a middle click). */
export async function clickWithAndHold(
  handle: OpenEpicStoreHandle,
  text: string,
  subscribeMinor: number,
  init: MouseEventInit,
) {
  servingChatSubscribe(subscribeMinor, HOST_ID);
  answerWithPublicId();
  const held = holdReCheck();
  const view = renderMarkdown(handle, `Ask ${text} now.`);
  const chip = await chipOfChatA();
  if (init.button === undefined) fireEvent.click(chip, init);
  else auxclick(chip, init.button);
  await waitFor(() => {
    expect(resolveCalls(mocks.request)).toBe(1);
  });
  return { ...held, view };
}

/**
 * The signal the click's re-check was handed to the host client with: the
 * first reference request, for a chip drawn from the list, which asks nothing.
 */
export function reCheckSignal(): AbortSignal {
  const call = mocks.requestWithSignal.mock.calls.find(
    ([method]) => method === "agent.resolveReference",
  );
  const signal = call?.[2];
  if (signal === undefined) throw new Error("the re-check carried no signal");
  return signal;
}

export const AT_THE_LINE = CHAT_SUBSCRIBE_OPEN_EXPECTATION_MINOR;

/** A team sandbox's chat, the pool at `poolMinor`, and the server's state not yet heard. */
export function serveChat(poolMinor: number): FakeStreamClient {
  serving.entry = remoteEntry(HOST_ID, sandboxFacts("team-1"));
  serving.pool = true;
  const client = new FakeStreamClient(true);
  serving.witness = new PoolChatServingWitness();
  serving.witness.setStreamClient(client, null);
  servingChatSubscribe(poolMinor, POOL_HOST_ID);
  return client;
}

export function state(client: FakeStreamClient, at: "live" | "at-rest"): void {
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

/** The click's re-check answered, and the click now waiting on the witness. */
export async function answered(
  client: FakeStreamClient,
  held: { readonly releaseAndSettle: () => Promise<void> },
): Promise<void> {
  await held.releaseAndSettle();
  await waitFor(() => {
    expect(client.sessions).toHaveLength(1);
  });
}

export function listedReady(): OpenEpicStoreHandle {
  const handle = openEpicListing({ chats: [CHAT_A] });
  answerListWith(handle, [
    {
      ...listedRefRow({
        chatId: CHAT_A_ID,
        ownerUserId: OWNER_KEY,
        publicId: PUBLIC_A,
        title: "Fix the build",
      }),
      pendingMove: false,
    },
  ]);
  return handle;
}

export function trackWitnessReleases(): number[] {
  const witness = serving.witness;
  if (witness === null) throw new Error("no witness is served");
  const releases: number[] = [];
  const retain = witness.retain.bind(witness);
  const spy = vi.spyOn(witness, "retain").mockImplementation((chat) => {
    const index = releases.push(0) - 1;
    const release = retain(chat);
    return () => {
      releases[index] = (releases[index] ?? 0) + 1;
      release();
    };
  });
  onTestFinished(() => {
    spy.mockRestore();
  });
  return releases;
}

/** How many canvas subscriptions the click took, and how many it dropped. */
interface CanvasSubscriptions {
  readonly subscribed: () => number;
  readonly unsubscribed: () => number;
}

function trackCanvasSubscriptions(): CanvasSubscriptions {
  const subscribe = useEpicCanvasStore.subscribe;
  let subscribed = 0;
  let unsubscribed = 0;
  const spy = vi
    .spyOn(useEpicCanvasStore, "subscribe")
    .mockImplementation((listener) => {
      subscribed += 1;
      const off = subscribe(listener);
      return () => {
        unsubscribed += 1;
        off();
      };
    });
  onTestFinished(() => {
    spy.mockRestore();
  });
  return {
    subscribed: () => subscribed,
    unsubscribed: () => unsubscribed,
  };
}

export function expectEachRetainReleasedOnce(
  releases: ReadonlyArray<number>,
): void {
  expect(releases.length).toBeGreaterThan(0);
  expect(releases).toEqual(releases.map(() => 1));
}

export function everySessionClosed(client: FakeStreamClient): boolean {
  return client.sessions.every((session) => session.closed);
}

export function everySessionOpen(client: FakeStreamClient): boolean {
  return client.sessions.every((session) => !session.closed);
}

/**
 * A chat of another machine than the task's list, whose serving state
 * another surface already reads and the server has said is at rest. That
 * surface lets go of the chat through `releaseOther`.
 */
export async function crossHostChatAtRest(): Promise<{
  readonly client: FakeStreamClient;
  readonly handle: OpenEpicStoreHandle;
  readonly releaseOther: () => void;
  readonly releases: ReadonlyArray<number>;
  readonly canvas: CanvasSubscriptions;
}> {
  const client = serveChat(AT_THE_LINE - 1);
  serving.entry = remoteEntry(HOST_ID, null);
  const handle = listedReady();
  handleHostIds.set(handle, "host-list");
  const witness = serving.witness;
  if (witness === null) throw new Error("no witness is served");
  const releases = trackWitnessReleases();
  const canvas = trackCanvasSubscriptions();
  const releaseOther = witness.retain(SERVED_CHAT);
  await waitFor(() => {
    expect(client.sessions).toHaveLength(1);
  });
  state(client, "at-rest");
  return { client, handle, releaseOther, releases, canvas };
}

/** A click on that chat: it decides on the pool, below the line. */

export async function clickedOnThePool() {
  const chat = await crossHostChatAtRest();
  const held = await clickAndHold(chat.handle, CHAT_A_ID, AT_THE_LINE);
  await answered(chat.client, held);
  await waitFor(() => {
    expect(mocks.openTile).toHaveBeenCalledTimes(1);
  });
  return chat;
}

/**
 * The same click after the other surface lets go. The parked state keeps
 * the chat's serving decision until the new tile reads it.
 */
export async function openedByReferenceOnThePool() {
  const clicked = await clickedOnThePool();
  expect(
    readChatOpenExpectation(addressOf(CHAT_A_ID))?.expected.ownerUserId,
  ).toBe(OWNER_KEY);
  clicked.releaseOther();
  return clicked;
}

beforeEach(() => {
  queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  mocks.readiness.ready = true;
  mocks.readiness.hostId = "host-test";
  mocks.agentRoles.enabled = true;
  mocks.roleClaims.current = {};
  mocks.freezeDrawnClaim = false;
  mocks.drawLegacyAgent = false;
  mocks.settleAttempt.mockReset();
  // Unless a test says otherwise, the attempt reaches a peer at the line.
  mocks.settleAttempt.mockImplementation((hostId) => {
    servingChatSubscribe(CHAT_SUBSCRIBE_OPEN_EXPECTATION_MINOR, hostId);
    return Promise.resolve("settled");
  });
  recordNegotiatedHostMethods(HOST_ID, ["agent.resolveReference"]);
  answerReference("none", {});
  toastError.mockClear();
  navigation.mode = "real";
  navigation.beforeOpen = null;
  navigation.afterOpen = null;
  useSettingsStore.setState({ tilePlacement: DEFAULT_TILE_PLACEMENT_SETTINGS });
  useEpicCanvasStore
    .getState()
    .openEpicTabWithId("tab-open", OPEN_TASK_ID, "Task");
  __resetChatOpenExpectationsForTests();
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
  vi.useRealTimers();
  serving.witness?.dispose();
  serving.witness = null;
  serving.entry = null;
  serving.openRefHostId = null;
  serving.pool = false;
  disposeOpenEpicListings();
  vi.clearAllMocks();
  mocks.request.mockReset();
  resetNegotiatedManifests();
  resetNegotiatedStreamVersions();
  __resetChatOpenExpectationsForTests();
  useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
  useAuthStore.getState().setSignedOut();
});
