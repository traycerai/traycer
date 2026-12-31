import { CommGraphSelectionScopeContext } from "@/components/epic-canvas/comm-graph/comm-graph-details-context";
const registerFindAdapterMock = vi.hoisted(() =>
  vi.fn<(adapter: TileFindAdapter) => void>(),
);

vi.mock("@/components/epic-canvas/tile-find/tile-find-adapter-context", () => ({
  useRegisterTileFindAdapter: registerFindAdapterMock,
}));

// The floor signs resolve host display names through the host directory, which
// is a Query like every other host read - so this suite needs the provider and
// an inert binding, the same pair the other comm-graph suites install.
vi.mock("@/lib/host", () => ({
  useHostBinding: () => null,
}));

// Keep the light default mutable so a theme flip can test that the render loop
// restarts exactly once.
const resolvedThemeMock = vi.hoisted(() => ({
  current: "light" as "light" | "dark",
}));

vi.mock("@/providers/use-resolved-theme", () => ({
  useResolvedTheme: () => ({
    resolvedTheme: resolvedThemeMock.current,
    themePreset: "default",
  }),
}));

// Stub activity tiers to avoid reading the open session. Keep selectors needed
// by the detail panel.
vi.mock("@/lib/epic-selectors", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/epic-selectors")>();
  // A new Map on every render would trigger a repaint and mask idle frame bugs.
  const activityTiers = new Map();
  return {
    ...actual,
    useEpicAgentActivityTiers: () => activityTiers,
    // The hover card resolves these per-agent, the same way the graph node
    // does - and this suite renders no `EpicSessionProvider` for the real
    // selector to read through.
    useEpicNodeHostId: () => "host-1",
    useEpicNodeOwnerKind: () => "chat",
  };
});

vi.mock("@/hooks/agent/use-host-reachability", () => ({
  useHostReachability: () => ({ status: "reachable" }),
}));

// Keep the real hit target without loading worktree and PR dependencies.
// Supplement tests swap in a fuller tooltip via vi.fn and restore the
// trigger-only default afterward.
const AGENT_HOVER_TOOLTIP_TRIGGER_ONLY = vi.hoisted(
  () => (props: { readonly trigger: ReactNode }) => props.trigger,
);
vi.mock("@/components/epic-canvas/sidebar/agent-hover-tooltip", () => ({
  AgentHoverTooltip: vi.fn(AGENT_HOVER_TOOLTIP_TRIGGER_ONLY),
}));

import { busyAgentIds } from "@/lib/comm-graph/office/__tests__/busy-agent-ids";
import {
  officeBenchNamedAgentIds,
  officeBenchOverride,
} from "@/components/epic-canvas/comm-graph/office/office-bench";
import {
  act,
  cleanup,
  fireEvent,
  render,
  type RenderResult,
  screen,
  within,
} from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
  type MockInstance,
} from "vitest";
import { cloneElement, type ReactNode } from "react";
import { AgentHoverTooltip } from "@/components/epic-canvas/sidebar/agent-hover-tooltip";
import { CommGraphOfficeCanvas } from "@/components/epic-canvas/comm-graph/office/comm-graph-office-canvas";
import {
  useAppLocalNotificationsStore,
  type AppLocalNotificationEntry,
} from "@/stores/notifications/app-local-notifications-store";
import { useCommGraphTimelineStore } from "@/stores/epics/comm-graph-timeline-store";
import {
  commGraphPairId,
  type CommGraphAgentNode,
} from "@/lib/comm-graph/comm-graph-model";
import type { CommGraphEvent } from "@/lib/comm-graph/comm-graph-events";
import type { CommGraphPulse } from "@/lib/comm-graph/comm-graph-timeline";
import { OfficeScene } from "@/lib/comm-graph/office/office-scene";
import { OFFICE_VIEWS } from "@/lib/comm-graph/office/views/office-view";
import type { OfficeView } from "@/lib/comm-graph/office/views/office-view";
import { shownOfficePopulation } from "@/lib/comm-graph/office/__tests__/office-population-fixtures";
import { BASE_STEP_MS } from "@/components/epic-canvas/comm-graph/use-comm-graph-transport";
import { OFFICE_FRAME_INTERVAL_MS } from "@/components/epic-canvas/comm-graph/office/office-frame-gate";
import { agentAppearance } from "@/lib/comm-graph/office/office-appearance";
import { officeModelTier } from "@/lib/comm-graph/office/office-model-tier";
import {
  OFFICE_TILE,
  type OfficeAgentInput,
  type OfficeAgentStatus,
  type OfficeBlockFill,
  type OfficeDrawable,
  type OfficeFloor,
  type OfficeHitRegion,
  type OfficeLayout,
  type OfficeLod,
  type OfficePoint,
  type OfficeRect,
  type OfficeSceneInput,
  type OfficeSeat,
  type OfficeCivicTally,
  type OfficeSign,
  OFFICE_CHARACTER_HEIGHT,
  type OfficeSpriteName,
  type OfficeTileRect,
} from "@/lib/comm-graph/office/office-types";
import {
  officePalette,
  officeSpriteColors,
  officeSpriteMaps,
  officeSpriteSize,
  rasterizeSpriteMap,
  type RasterizedSprite,
} from "@/lib/comm-graph/office/office-pixel-art";
import * as OfficePixelArt from "@/lib/comm-graph/office/office-pixel-art";
import {
  OFFICE_SIGN_FONT_PX,
  OFFICE_SIGN_LETTER_SPACING_EM,
  OFFICE_SIGN_MONOSPACE_STACK,
  OFFICE_SIGN_PADDING_X,
  OFFICE_SIGN_PADDING_Y,
  OFFICE_SIREN_FRAME_MS,
  officeSignCenterX,
  officeSignsToDraw,
  type OfficeSignToDraw,
} from "@/lib/comm-graph/office/office-signs";
import * as OfficeSigns from "@/lib/comm-graph/office/office-signs";
import {
  agent as officeMember,
  HQ,
  solos,
} from "@/lib/comm-graph/office/__tests__/office-scene-fixtures";
import type {
  CommGraphTileCamera,
  CommGraphTileViewState,
} from "@/stores/epics/canvas/types";
import type { TileFindAdapter } from "@/stores/tile-find";
import { CommGraphTileLayout } from "@/components/epic-canvas/comm-graph/comm-graph-layout";
import { CommGraphViewModeToggle } from "@/components/epic-canvas/comm-graph/comm-graph-view-mode-toggle";
import type { CommGraphOfficeCanvasProps } from "@/components/epic-canvas/comm-graph/office/comm-graph-office-canvas";
import { OfficeStaticLayer } from "@/components/epic-canvas/comm-graph/office/office-static-layer";
import { useThemeLibraryStore } from "@/stores/settings/theme-library-store";
import { makeTestEpic } from "@/lib/comm-graph/office/office-test-epic";
import {
  OFFICE_LOD_CLOSEUP_ZOOM,
  OFFICE_LOD_OFFICE_ZOOM,
  officeLodForZoom,
} from "@/lib/comm-graph/office/office-lod";
import { NAME_TAG_LINE_HEIGHT } from "@/components/epic-canvas/comm-graph/office/office-name-tags";
import { OFFICE_LABEL_HALO_PX } from "@/components/epic-canvas/comm-graph/office/office-label-space";
import { commGraphForeignEndAmong } from "@/lib/comm-graph/comm-graph-model";
import { heldFeedOf } from "@/lib/comm-graph/__tests__/held-feed-fixture";

const OFFICE_VIEW: CommGraphTileViewState = {
  x: 0,
  y: 0,
  zoom: 1,
  mode: "office",
  officeView: null,
  officeAutoView: null,
  officeAutoGeneration: null,
  officeCameraView: null,
  // Unread by this canvas, which is handed the PROJECTION the tile builds:
  // `x`, `y` and `zoom` above are this suite's camera, and the office
  // canvas has no idea the field exists.
  officeCamera: null,
};

/** Large enough to hold this suite's fixtures with room to spare. */
const WHOLE_WORLD: OfficeRect = { x: 0, y: 0, width: 4000, height: 4000 };

/**
 * The harness observer never fires, leaving the canvas ineligible. Drive the
 * callbacks directly, so observe and unobserve need no element tracking.
 */
type ObserverEntryLike = { readonly isIntersecting: boolean };
type ObserverCallback = (entries: ReadonlyArray<ObserverEntryLike>) => void;
let activeObserverCallbacks: Array<ObserverCallback> = [];

class ControllableIntersectionObserver {
  private readonly callback: ObserverCallback;
  constructor(callback: ObserverCallback) {
    this.callback = callback;
    activeObserverCallbacks.push(callback);
  }
  observe(): void {}
  unobserve(): void {}
  disconnect(): void {
    activeObserverCallbacks = activeObserverCallbacks.filter(
      (registered) => registered !== this.callback,
    );
  }
  takeRecords(): ReadonlyArray<ObserverEntryLike> {
    return [];
  }
}

/** Reports intersection to every office canvas currently observing. */
function setIntersecting(value: boolean): void {
  act(() => {
    for (const callback of activeObserverCallbacks) {
      callback([{ isIntersecting: value }]);
    }
  });
}

beforeEach(() => {
  activeObserverCallbacks = [];
  vi.stubGlobal("IntersectionObserver", ControllableIntersectionObserver);
  resolvedThemeMock.current = "light";
});

/**
 * Use real selectors so a canvas that stops reading the store fails here. Agent
 * nodes carry no status. Events supply awaiting senders and the host indicator
 * can supply attention. For failure, seed an unread notification addressed to
 * the agent on its own host. Avoid terminal.* kinds because the office maps
 * terminal failures to attention.
 */
function seedFailure(agentId: string, hostId: string | null): void {
  // Type the row so a bad field reports here instead of against the entire
  // store union.
  const row: AppLocalNotificationEntry = {
    id: `local-failure-${agentId}`,
    originHostId: hostId,
    updatedAt: 1,
    readAt: null,
    kind: "stream.transport.error",
    sourceRef: null,
    // `kind: "chat"` is the payload union's discriminant, not decoration:
    // `NotificationPayload` is a union over nine entity kinds and this is the
    // one that addresses an agent by `{epicId, chatId}`.
    payload: { kind: "chat", epicId: "epic-1", chatId: agentId },
    message: "stream failed",
    detail: null,
    displayedUpdatedAt: 1,
  };
  useAppLocalNotificationsStore.setState((state) => ({
    byId: { ...state.byId, [row.id]: row },
  }));
}

function agent(id: string, name: string): CommGraphAgentNode {
  return {
    id,
    kind: "chat",
    name,
    hostId: "host-1",
    parentId: null,
    harnessId: null,
    model: null,
    archived: false,
    archivedAt: null,
    createdAt: 1,
  };
}

const ORCHESTRATOR = agent("agent-1", "Orchestrator");
const REVIEWER = agent("agent-2", "Reviewer");
/** Never part of the default fixture's agents; opted into by name via `agents`. */
const OFFSCREEN = agent("agent-3", "Offscreen scout");
/** A second host with two agents rather than one: a lone root on a host settles as that host's HQ, so a real second host needs a lead and a member under it. */
const HOST_B_LEAD: CommGraphAgentNode = {
  ...agent("agent-4", "Bay lead"),
  hostId: "host-2",
};
const HOST_B_MEMBER: CommGraphAgentNode = {
  ...agent("agent-5", "Bay member"),
  hostId: "host-2",
  parentId: HOST_B_LEAD.id,
};

interface OfficeRenderOptions {
  readonly events: ReadonlyArray<CommGraphEvent>;
  readonly pulse: CommGraphPulse | null;
  readonly pulseKey: string | null;
  readonly playing?: boolean;
}

const STATIC_OFFICE: OfficeRenderOptions = {
  events: [],
  pulse: null,
  pulseKey: null,
};

function officeElement(
  visibleIds: ReadonlySet<string>,
  options: OfficeRenderOptions,
  overrides: Partial<CommGraphOfficeCanvasProps>,
) {
  const listed = overrides.agents ?? [ORCHESTRATOR, REVIEWER];
  return (
    <CommGraphOfficeCanvas
      epicId="epic-1"
      tileInstanceId="comm-graph-instance-1"
      agents={[ORCHESTRATOR, REVIEWER]}
      epicAgents={listed}
      placedEvents={options.events}
      asOfEvents={options.events}
      agentIds={visibleIds}
      position={null}
      events={options.events}
      foreignEndOf={commGraphForeignEndAmong(visibleIds)}
      held={heldFeedOf({})}
      hosts={[]}
      initialHistoryCaughtUp={false}
      playing={options.playing ?? false}
      pulse={options.pulse}
      pulseKey={options.pulseKey}
      modeToggle={null}
      notice={null}
      view={OFFICE_VIEW}
      officeView={OFFICE_VIEWS.floor}
      ready
      onRegisterFlush={vi.fn()}
      viewPicker={null}
      onCameraChange={vi.fn()}
      canJump={() => false}
      onJump={vi.fn()}
      canJumpToSender={() => false}
      onJumpToSender={vi.fn()}
      canJumpToCreated={() => false}
      onJumpToCreated={vi.fn()}
      openerOf={(agentId) =>
        listed.some((one) => one.id === agentId) ? vi.fn() : null
      }
      {...overrides}
    />
  );
}

function renderOffice(visibleIds: ReadonlySet<string>) {
  return render(withQueryClient(officeElement(visibleIds, STATIC_OFFICE, {})));
}

/** Stubs the office canvas container's measured box and re-triggers the resize path that reads it. */
function setCanvasSize(size: {
  width: number;
  height: number;
  tileWidth?: number;
}): void {
  const container = screen.getByTestId("comm-graph-office-canvas");
  const body = container.parentElement?.parentElement;
  if (body === null || body === undefined)
    throw new Error("expected the Office body");
  // Both nodes inherit the same prototype mock. Give each its own box so
  // changing the canvas width cannot also change the tile width.
  body.getBoundingClientRect = () =>
    DOMRect.fromRect({ ...size, width: size.tileWidth ?? size.width });
  container.getBoundingClientRect = () => DOMRect.fromRect(size);
  fireEvent(window, new Event("resize"));
}

/**
 * What the scene ACTUALLY framed, read back through a type guard.
 *
 * A `vi.spyOn` records its calls as `any`, and these frames are read field by
 * field, which the repo's type rules refuse. Guarding at the boundary keeps
 * every read typed without a cast and without wrapping the real method - which
 * would mean referencing an unbound prototype method to call through to.
 */
interface SpiedCalls {
  readonly mock: { readonly calls: ReadonlyArray<ReadonlyArray<unknown>> };
}

interface SpiedResults {
  readonly mock: {
    readonly results: ReadonlyArray<{ readonly value: unknown }>;
  };
}

function isOfficeRect(value: unknown): value is OfficeRect {
  if (typeof value !== "object" || value === null) return false;
  if (!("x" in value && "y" in value)) return false;
  if (!("width" in value && "height" in value)) return false;
  return (
    typeof value.x === "number" &&
    typeof value.y === "number" &&
    typeof value.width === "number" &&
    typeof value.height === "number"
  );
}

function isHitRegion(value: unknown): value is OfficeHitRegion {
  if (typeof value !== "object" || value === null) return false;
  if (!("agentId" in value && "rect" in value)) return false;
  return typeof value.agentId === "string" && isOfficeRect(value.rect);
}

/** The world rect of the most recent frame, or `null` if none was drawn. */
function lastFramedRect(spy: SpiedCalls): OfficeRect | null {
  const view = spy.mock.calls.at(-1)?.[1];
  return isOfficeRect(view) ? view : null;
}

/** The hit regions of the most recent frame, empty if none was drawn. */
function lastHitRegions(spy: SpiedResults): ReadonlyArray<OfficeHitRegion> {
  const frame = spy.mock.results.at(-1)?.value;
  if (typeof frame !== "object" || frame === null) return [];
  if (!("hitRegions" in frame)) return [];
  const regions = frame.hitRegions;
  if (!Array.isArray(regions)) return [];
  // Built by hand rather than `.filter`: `Array.isArray` narrows to `any[]`,
  // whose `filter` would hand back `any[]` however well the guard is typed.
  const hits: OfficeHitRegion[] = [];
  for (const region of regions) {
    if (isHitRegion(region)) hits.push(region);
  }
  return hits;
}

/**
 * Mirror fitCamera for these viewports, with 24px padding per side and a 6x
 * zoom cap. The minimum viewport and zoom clamps do not apply here.
 */
function fitCameraLike(
  floor: { readonly width: number; readonly height: number },
  viewport: { readonly width: number; readonly height: number },
): { readonly x: number; readonly y: number; readonly zoom: number } {
  const FIT_PADDING = 24;
  const MAX_FIT_ZOOM = 6;
  const availableWidth = viewport.width - FIT_PADDING * 2;
  const availableHeight = viewport.height - FIT_PADDING * 2;
  const zoom = Math.min(
    MAX_FIT_ZOOM,
    Math.min(availableWidth / floor.width, availableHeight / floor.height),
  );
  return {
    zoom,
    x: (viewport.width - floor.width * zoom) / 2,
    y: (viewport.height - floor.height * zoom) / 2,
  };
}

/**
 * With the civic rooms, a 4400×2500 viewport fits the two agents at 6x with
 * margins of 88px and 50px. Subtract both margins and divide by six to recover
 * the floor size.
 */
const TWO_AGENT_FLOOR = { width: 704, height: 400 };

/**
 * Invert the private worldRectOf transform on the observed frame to read the
 * camera without access to runtime state.
 */
function cameraFromFrame(
  spy: SpiedCalls,
  viewport: { readonly width: number; readonly height: number },
): { readonly x: number; readonly y: number; readonly zoom: number } | null {
  const rect = lastFramedRect(spy);
  if (rect === null || rect.width === 0) return null;
  const zoom = viewport.width / rect.width;
  return { zoom, x: -rect.x * zoom, y: -rect.y * zoom };
}

function withQueryClient(children: ReactNode) {
  return (
    <QueryClientProvider
      client={
        new QueryClient({ defaultOptions: { queries: { retry: false } } })
      }
    >
      {children}
    </QueryClientProvider>
  );
}

const PAIR_EDGE_ID = commGraphPairId(ORCHESTRATOR.id, REVIEWER.id);

const REQUEST_EVENT: CommGraphEvent = {
  id: 1,
  timestamp: 10,
  hostId: "host-1",
  kind: "a2a_message",
  senderAgentId: ORCHESTRATOR.id,
  receiverAgentId: REVIEWER.id,
  responseId: "r1",
  inReplyTo: null,
  expectReply: false,
  messageText: "take a look",
  noticeReason: null,
  originKind: null,
  originChatId: null,
  originRefId: null,
  peerEpicId: null,
};

const REQUEST_PULSE: CommGraphPulse = {
  kind: "edge",
  edgeId: PAIR_EDGE_ID,
  pulseKind: "request",
  fromAgentId: ORCHESTRATOR.id,
  toAgentId: REVIEWER.id,
};

const IN_FLIGHT: OfficeRenderOptions = {
  events: [REQUEST_EVENT],
  pulse: REQUEST_PULSE,
  pulseKey: "row-1",
};

function officeAgentInput(agent: CommGraphAgentNode): OfficeAgentInput {
  return {
    id: agent.id,
    name: agent.name,
    kind: agent.kind,
    hostId: agent.hostId,
    archivedAt: agent.archivedAt,
    modelTier: officeModelTier(agent.model),
    harnessId: agent.harnessId,
    model: agent.model,
    parentId: agent.parentId,
    archived: agent.archived,
    createdAt: agent.createdAt,
    appearance: agentAppearance(agent.id, agent.kind, agent.harnessId),
  };
}

/**
 * Replay both syncs for {@link IN_FLIGHT} in a deterministic parallel scene.
 * The component’s scene is private and duplicating the geometry could give a
 * different answer.
 */
function envelopeRect(visibleIds: ReadonlySet<string>): OfficeRect {
  const scene = new OfficeScene(OFFICE_VIEWS.floor, null);
  const agents = [ORCHESTRATOR, REVIEWER].map(officeAgentInput);
  const statusById = new Map<string, OfficeAgentStatus>();
  const base: OfficeSceneInput = {
    agents,

    visibleAgentIds: visibleIds,
    statusById,
    partition: shownOfficePopulation({
      agents,
      namedAgentIds: busyAgentIds(statusById),
    }),
    activityById: new Map(),
    // Vacant desks depend on viewport size. Match the zero bounds the component
    // reads from jsdom at sync.
    viewport: { width: 0, height: 0 },
    pulse: null,
    pulseKey: null,
    // The component's own value at the speed this suite runs (1x), so the
    // parallel scene stays the identical question if the base step changes.
    stepMs: BASE_STEP_MS / 1,
    cursorMs: null,
    cursorEventId: null,
    clockMs: 0,
    openRequestsByReceiver: new Map(),
    playing: false,
    reducedMotion: false,
    feedSettled: false,
  };
  // The first sync MATERIALIZES the floor and never replays its row, so the
  // envelope only exists after a second sync carrying a new key - exactly the
  // sequence the canvas performs across the two renders below.
  scene.sync(base);
  scene.sync({ ...base, pulse: REQUEST_PULSE, pulseKey: "row-1" });
  const regions = scene.frame(2, WHOLE_WORLD).envelopeHitRegions;
  if (regions.length === 0) throw new Error("No envelope was in flight");
  return regions[0].rect;
}

/**
 * Check rename effects in an independent scene so the hover update under test
 * cannot supply its own expected lettering.
 */
function sceneWhereabouts(
  agents: ReadonlyArray<OfficeAgentInput>,
  agentId: string,
): string | null {
  const scene = new OfficeScene(OFFICE_VIEWS.floor, null);
  const statusById = new Map(
    agents.map((agent) => [agent.id, "working" as const]),
  );
  const ids = new Set(agents.map((agent) => agent.id));
  scene.sync({
    agents,

    visibleAgentIds: ids,
    statusById,
    partition: shownOfficePopulation({
      agents,
      namedAgentIds: busyAgentIds(statusById),
    }),
    activityById: new Map(),
    viewport: { width: 0, height: 0 },
    pulse: null,
    pulseKey: null,
    stepMs: BASE_STEP_MS / 1,
    cursorMs: null,
    cursorEventId: null,
    clockMs: 0,
    openRequestsByReceiver: new Map(),
    playing: false,
    reducedMotion: false,
    feedSettled: false,
  });
  scene.frame(1, WHOLE_WORLD);
  return scene.whereabouts(agentId);
}

function latestFindAdapter(): TileFindAdapter {
  const adapter = registerFindAdapterMock.mock.lastCall?.[0];
  if (adapter === undefined) throw new Error("Find adapter was not registered");
  return adapter;
}

/** `makeTestEpic`'s agents are `OfficeAgentInput`; the canvas takes the projection's own node shape. */
function canvasAgent(agent: OfficeAgentInput): CommGraphAgentNode {
  return {
    id: agent.id,
    name: agent.name,
    kind: agent.kind,
    hostId: agent.hostId,
    parentId: agent.parentId,
    harnessId: agent.harnessId,
    model: agent.model,
    archived: agent.archived,
    archivedAt: agent.archivedAt,
    createdAt: agent.createdAt,
  };
}

/**
 * A stub context and controllable animation frames let the loop run in jsdom.
 * Check the camera’s actual framing since a locate call alone cannot prove the
 * agent is visible.
 */
function installCanvas(): { readonly step: () => void } {
  const noop = () => undefined;
  // The proxy is typed at its SOURCE rather than asserted onto afterwards: a
  // literal carrying three of this interface's hundred-odd members does not
  // overlap it enough for a single assertion, and widening through `unknown`
  // to get there is exactly what the type rules forbid. Everything the
  // painter reaches for that is not answered here is a no-op.
  const blank = {} as CanvasRenderingContext2D;
  const face = { font: "10px monospace", letterSpacing: "0px" };
  // Restore font and spacing like a browser. A sign plate’s 0.08em spacing
  // could otherwise leak into later measurements and poison the shared
  // text-only width cache across tests.
  const stack: Array<{ font: string; letterSpacing: string }> = [];
  const context = new Proxy(blank, {
    get: (_target, key): unknown => {
      if (key === "measureText") {
        return (text: string) => ({
          width: modelledTextWidth(text, face.font, face.letterSpacing),
        });
      }
      if (key === "createImageData") {
        return (width: number, height: number) => ({
          data: new Uint8ClampedArray(width * height * 4),
        });
      }
      if (key === "save") {
        return () => {
          stack.push({ ...face });
        };
      }
      if (key === "restore") {
        return () => {
          const previous = stack.pop();
          if (previous !== undefined) {
            face.font = previous.font;
            face.letterSpacing = previous.letterSpacing;
          }
        };
      }
      return noop;
    },
    set: (_target, key, value): boolean => {
      // The face is the one thing this proxy has to REMEMBER rather than
      // discard: `measureText` answers in whatever the caller just set.
      if (key === "font" && typeof value === "string") face.font = value;
      if (key === "letterSpacing" && typeof value === "string") {
        face.letterSpacing = value;
      }
      return true;
    },
  });
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation(
    () => context,
  );
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(
    () => new DOMRect(0, 0, 1040, 700),
  );
  let nextId = 0;
  const callbacks = new Map<number, FrameRequestCallback>();
  vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => {
    nextId += 1;
    callbacks.set(nextId, callback);
    return nextId;
  });
  vi.stubGlobal("cancelAnimationFrame", (id: number) => callbacks.delete(id));
  let now = performance.now();
  return {
    step: () =>
      act(() => {
        now += 100;
        const pending = [...callbacks.values()];
        callbacks.clear();
        for (const callback of pending) callback(now);
      }),
  };
}

afterEach(() => {
  cleanup();
  registerFindAdapterMock.mockClear();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
  useCommGraphTimelineStore.setState({ stateByEpicId: {} });
  useAppLocalNotificationsStore.setState({ byId: {} });
});

/**
 * Without a 2D context, test that agents remain reachable. The scene tests
 * cover frame construction.
 */
describe("CommGraphOfficeCanvas", () => {
  it("renders the floor without a 2d context instead of throwing", () => {
    const result = renderOffice(new Set([ORCHESTRATOR.id, REVIEWER.id]));

    expect(result.getByTestId("comm-graph-office-canvas")).toBeDefined();
    expect(
      screen.getByRole("img", {
        name: "Office view of the communication graph",
      }),
    ).toBeDefined();
  });

  it("exposes one accessible control per agent that exists as of the cursor", () => {
    // The second agent has not been revealed by the cursor yet, so it has no
    // character on the floor and must have no way to be opened either.
    renderOffice(new Set([ORCHESTRATOR.id]));

    expect(
      screen.getByTestId(`comm-graph-office-agent-${ORCHESTRATOR.id}`)
        .textContent,
    ).toBe("Orchestrator");
    expect(
      screen.queryByTestId(`comm-graph-office-agent-${REVIEWER.id}`),
    ).toBeNull();
  });

  it("opens the agent's activity panel from the accessible control", () => {
    renderOffice(new Set([ORCHESTRATOR.id, REVIEWER.id]));
    expect(screen.queryByTestId("comm-graph-agent-panel")).toBeNull();

    fireEvent.click(
      screen.getByTestId(`comm-graph-office-agent-${REVIEWER.id}`),
    );

    expect(screen.getByTestId("comm-graph-agent-panel")).toBeDefined();
    expect(screen.getAllByText("Reviewer").length).toBeGreaterThan(0);
  });

  it("names another task's agent by its task in an agent's rows, and a local agent with its stand-in's spelling by name", () => {
    const lookalike = agent("peer:1:B:x", "Lookalike");
    const events: ReadonlyArray<CommGraphEvent> = [
      {
        ...REQUEST_EVENT,
        id: 5,
        senderAgentId: lookalike.id,
        receiverAgentId: ORCHESTRATOR.id,
      },
      {
        ...REQUEST_EVENT,
        id: 6,
        timestamp: 20,
        senderAgentId: "x",
        receiverAgentId: ORCHESTRATOR.id,
        peerEpicId: "B",
      },
    ];
    render(
      withQueryClient(
        officeElement(
          new Set([ORCHESTRATOR.id, lookalike.id]),
          { ...STATIC_OFFICE, events },
          { agents: [ORCHESTRATOR, lookalike] },
        ),
      ),
    );

    fireEvent.click(
      screen.getByTestId(`comm-graph-office-agent-${ORCHESTRATOR.id}`),
    );

    const sender = within(
      screen.getByTestId("comm-graph-detail-row-host-1-6"),
    ).getByText("Task B");
    expect(sender.closest("button")).toBeNull();
    expect(
      screen.queryByTestId("comm-graph-detail-host-1-6-sender"),
    ).toBeNull();
    expect(
      screen.getByTestId("comm-graph-detail-host-1-5-sender").textContent,
    ).toBe("Lookalike");
  });

  it("tells an agent's panel how far the feed reaches and which end is in another task", () => {
    // Both ids are agents here, so only the told answer finds the foreign end.
    const events: ReadonlyArray<CommGraphEvent> = [
      {
        ...REQUEST_EVENT,
        id: 7,
        senderAgentId: REVIEWER.id,
        receiverAgentId: ORCHESTRATOR.id,
        peerEpicId: "epic-peer-123456789",
      },
    ];
    render(
      withQueryClient(
        officeElement(
          new Set([ORCHESTRATOR.id, REVIEWER.id]),
          { ...STATIC_OFFICE, events },
          {
            foreignEndOf: () => "sender",
            held: heldFeedOf({ older: "more" }),
          },
        ),
      ),
    );

    fireEvent.click(
      screen.getByTestId(`comm-graph-office-agent-${ORCHESTRATOR.id}`),
    );

    expect(
      screen.getByTestId("comm-graph-agent-panel-older-note").textContent,
    ).toBe("Earlier messages are not loaded");
    expect(
      screen.getByTestId("comm-graph-detail-row-host-1-7").textContent,
    ).toContain("Task epic-pee");
    expect(
      screen.getByTestId("comm-graph-detail-host-1-7-receiver"),
    ).toBeDefined();
    expect(
      screen.queryByTestId("comm-graph-detail-host-1-7-sender"),
    ).toBeNull();
  });

  it("closes the detail panel when its agent drops out of the as-of visible set", () => {
    const both = new Set([ORCHESTRATOR.id, REVIEWER.id]);
    const view = render(
      withQueryClient(officeElement(both, STATIC_OFFICE, {})),
    );

    fireEvent.click(
      screen.getByTestId(`comm-graph-office-agent-${REVIEWER.id}`),
    );
    expect(screen.getByTestId("comm-graph-agent-panel")).toBeDefined();
    expect(screen.getAllByText("Reviewer").length).toBeGreaterThan(0);

    // The cursor moves back before Reviewer existed: it drops out of
    // agentIds, so the surface is handed the as-of set rather than the full
    // present-day roster.
    view.rerender(
      withQueryClient(
        officeElement(new Set([ORCHESTRATOR.id]), STATIC_OFFICE, {}),
      ),
    );

    // The selected ID remains, but missing agents must leave no stale panel.
    expect(screen.queryByTestId("comm-graph-agent-panel")).toBeNull();
    expect(screen.queryByText("Reviewer")).toBeNull();
  });

  it("does not run the clock of a floor held at a position", () => {
    const { step } = installCanvas();
    const now = vi.spyOn(Date, "now").mockReturnValue(60_000);
    const syncSpy = vi.spyOn(OfficeScene.prototype, "sync");
    render(
      withQueryClient(
        officeElement(new Set([ORCHESTRATOR.id]), STATIC_OFFICE, {
          position: { timestamp: 5_000, hostId: "host-1", id: 1 },
        }),
      ),
    );
    setIntersecting(true);

    now.mockReturnValue(120_000);
    step();
    step();

    expect(syncSpy.mock.lastCall?.[0].clockMs).toBe(5_000);
  });

  describe("a tile that is resized with nothing else changing", () => {
    const SMALL = { width: 800, height: 600 };
    const LARGE = { width: 1200, height: 700 };
    const HELD = { timestamp: 5_000, hostId: "host-1", id: 1 };

    /** An office at a paused position, drawn at {@link SMALL}. */
    function pausedOffice() {
      const { step } = installCanvas();
      vi.spyOn(Date, "now").mockReturnValue(60_000);
      render(
        withQueryClient(
          officeElement(new Set([ORCHESTRATOR.id]), STATIC_OFFICE, {
            position: HELD,
          }),
        ),
      );
      setIntersecting(true);
      setCanvasSize(SMALL);
      step();
      step();
      const sync = vi.spyOn(OfficeScene.prototype, "sync");
      const frames = vi.spyOn(OfficeScene.prototype, "frame");
      const synced = () =>
        sync.mock.calls.map(([input]) => ({
          viewport: input.viewport,
          clockMs: input.clockMs,
        }));
      return { step, synced, frames };
    }

    it("syncs the scene once with the new size on the next frame and draws it, at the cursor's clock", () => {
      const { step, synced, frames } = pausedOffice();

      setCanvasSize(LARGE);
      step();

      expect(synced()).toEqual([{ viewport: LARGE, clockMs: 5_000 }]);
      expect(frames).toHaveBeenCalled();

      step();
      step();

      expect(synced()).toHaveLength(1);
    });

    it("syncs nothing for a hidden tile's 0x0, and the size it comes back with", () => {
      const { step, synced } = pausedOffice();

      setCanvasSize({ width: 0, height: 0 });
      step();
      setCanvasSize({ width: 800, height: 0 });
      step();
      setCanvasSize({ width: 0, height: 600 });
      step();

      expect(synced()).toEqual([]);

      setCanvasSize(LARGE);
      step();

      expect(synced()).toEqual([{ viewport: LARGE, clockMs: 5_000 }]);
    });

    it("draws again once synced where the frame that read the new size had been drawn", () => {
      const { step, synced, frames } = pausedOffice();
      const container = screen.getByTestId("comm-graph-office-canvas");
      vi.spyOn(container, "getBoundingClientRect").mockReturnValue(
        DOMRect.fromRect(LARGE),
      );
      // A new pixel ratio sends no resize event: a frame reads the box itself,
      // after it has synced.
      vi.stubGlobal("devicePixelRatio", 2);

      step();
      expect(synced()).toEqual([]);
      frames.mockClear();
      step();

      expect(synced()).toEqual([{ viewport: LARGE, clockMs: 5_000 }]);
      expect(frames).toHaveBeenCalled();
    });
  });

  it("lists a panel's messages from the position, drawn or not, and opens whoever they name", () => {
    const opened = vi.fn<(agentId: string) => void>();
    render(
      withQueryClient(
        officeElement(new Set([ORCHESTRATOR.id]), STATIC_OFFICE, {
          agents: [ORCHESTRATOR],
          epicAgents: [ORCHESTRATOR, REVIEWER],
          asOfEvents: [REQUEST_EVENT],
          openerOf: (agentId) => () => opened(agentId),
        }),
      ),
    );

    fireEvent.click(
      screen.getByTestId(`comm-graph-office-agent-${ORCHESTRATOR.id}`),
    );
    const panel = screen.getByTestId("comm-graph-agent-panel");
    expect(panel.textContent).toContain("take a look");
    fireEvent.click(within(panel).getByRole("button", { name: /Reviewer/ }));

    expect(opened).toHaveBeenCalledWith(REVIEWER.id);
  });

  it("registers a Find adapter that searches the agents on the floor", async () => {
    const { rerender } = renderOffice(new Set([ORCHESTRATOR.id, REVIEWER.id]));

    await act(async () => {
      await latestFindAdapter().search({
        requestId: 3,
        query: "review",
        matchCase: false,
      });
    });

    const snapshot = latestFindAdapter().getSnapshot();
    expect(snapshot.total).toBe(1);
    expect(snapshot.activeUnitId).toBe(REVIEWER.id);
    rerender(
      withQueryClient(
        officeElement(
          new Set([ORCHESTRATOR.id, REVIEWER.id]),
          STATIC_OFFICE,
          {},
        ),
      ),
    );
    expect(latestFindAdapter().getSnapshot().activeUnitId).toBe(REVIEWER.id);
    rerender(
      withQueryClient(
        officeElement(new Set([ORCHESTRATOR.id]), STATIC_OFFICE, {}),
      ),
    );
    await act(() => latestFindAdapter().next());
    expect(latestFindAdapter().getSnapshot().total).toBe(0);
  });

  it("searches only the agents the cursor has revealed", async () => {
    renderOffice(new Set([ORCHESTRATOR.id]));

    await act(async () => {
      await latestFindAdapter().search({
        requestId: 4,
        query: "review",
        matchCase: false,
      });
    });

    expect(latestFindAdapter().getSnapshot().total).toBe(0);
  });

  it("opens the agent panel when Find focuses a match", async () => {
    renderOffice(new Set([ORCHESTRATOR.id, REVIEWER.id]));
    setIntersecting(true);
    await act(async () => {
      await latestFindAdapter().search({
        requestId: 5,
        query: "e",
        matchCase: false,
      });
    });
    expect(screen.queryByTestId("comm-graph-agent-panel")).toBeNull();

    // `next` moves off the first match and focuses the one it lands on;
    // focusing is what opens the panel, so a match is readable and not merely
    // pointed at.
    await act(async () => {
      await latestFindAdapter().next();
    });

    expect(screen.getByTestId("comm-graph-agent-panel")).toBeDefined();
  });

  it("returns the focus to the view toggle from a panel that Find opened", async () => {
    render(
      withQueryClient(
        <CommGraphTileLayout bar={null}>
          {officeElement(
            new Set([ORCHESTRATOR.id, REVIEWER.id]),
            STATIC_OFFICE,
            {
              modeToggle: (
                <CommGraphViewModeToggle mode="office" onModeChange={vi.fn()} />
              ),
            },
          )}
        </CommGraphTileLayout>,
      ),
    );
    setIntersecting(true);
    // Elsewhere on the canvas as Find shows its match, pressing nothing.
    const floor = screen.getByRole("img", {
      name: "Office view of the communication graph",
    });
    act(() => floor.focus());
    await act(async () => {
      await latestFindAdapter().search({
        requestId: 6,
        query: "e",
        matchCase: false,
      });
      await latestFindAdapter().next();
    });
    expect(document.activeElement).toBe(floor);

    const close = screen.getByRole("button", { name: "Close details" });
    act(() => close.focus());
    fireEvent.click(close);

    expect(screen.queryByTestId("comm-graph-agent-panel")).toBeNull();
    expect(document.activeElement).toBe(
      screen.getByTestId("comm-graph-mode-office"),
    );
  });

  it("opens the pair thread when an envelope in flight is clicked", () => {
    const both = new Set([ORCHESTRATOR.id, REVIEWER.id]);
    const view = render(
      withQueryClient(officeElement(both, STATIC_OFFICE, {})),
    );
    setIntersecting(true);
    // A first render with no pulse, then the row: the scene deliberately does
    // not replay the row its very first sync arrives on.
    view.rerender(withQueryClient(officeElement(both, IN_FLIGHT, {})));
    const rect = envelopeRect(both);
    // The gestures live on the CANVAS, not on the wrapper - the wrapper is the
    // parent of the overlay controls, and taking pointer capture there stole
    // their clicks.
    const surface = screen.getByRole("img", {
      name: "Office view of the communication graph",
    });

    // The camera is untouched here (jsdom starts no frame loop), so sprite
    // pixels and client pixels coincide and the centre of the box is the click.
    const point = {
      clientX: rect.x + rect.width / 2,
      clientY: rect.y + rect.height / 2,
    };
    fireEvent.pointerDown(surface, { pointerId: 1, ...point });
    fireEvent.pointerUp(surface, { pointerId: 1, ...point });

    expect(screen.getByTestId("comm-graph-thread-panel").textContent).toContain(
      "Orchestrator ⇄ Reviewer",
    );
    // The message in flight is the pair's, so the panel is the PAIR's history -
    // not either endpoint's own activity.
    expect(screen.queryByTestId("comm-graph-agent-panel")).toBeNull();
  });

  it("does not open anything on a cancelled pointer", () => {
    // The browser took the pointer before any drag. Cancel must clear the
    // press and release capture without opening the envelope or an agent.
    const both = new Set([ORCHESTRATOR.id, REVIEWER.id]);
    const view = render(
      withQueryClient(officeElement(both, STATIC_OFFICE, {})),
    );
    view.rerender(withQueryClient(officeElement(both, IN_FLIGHT, {})));
    const rect = envelopeRect(both);
    const surface = screen.getByRole("img", {
      name: "Office view of the communication graph",
    });

    const point = {
      clientX: rect.x + rect.width / 2,
      clientY: rect.y + rect.height / 2,
    };
    fireEvent.pointerDown(surface, { pointerId: 1, ...point });
    fireEvent.pointerCancel(surface, { pointerId: 1, ...point });

    expect(screen.queryByTestId("comm-graph-thread-panel")).toBeNull();
    expect(screen.queryByTestId("comm-graph-agent-panel")).toBeNull();
  });

  it("stays mounted and reachable while its frame loop is paused", () => {
    // A hidden tab keeps its tiles mounted. Without a 2D context jsdom can
    // check reachability only. The frame gate suite covers pausing.
    vi.spyOn(document, "hidden", "get").mockReturnValue(true);
    renderOffice(new Set([ORCHESTRATOR.id, REVIEWER.id]));

    fireEvent(document, new Event("visibilitychange"));

    expect(screen.getByTestId("comm-graph-office-canvas")).toBeDefined();
    for (const agent of [ORCHESTRATOR, REVIEWER]) {
      expect(
        screen.getByTestId(`comm-graph-office-agent-${agent.id}`).textContent,
      ).toBe(agent.name);
    }
    fireEvent.click(
      screen.getByTestId(`comm-graph-office-agent-${REVIEWER.id}`),
    );
    expect(screen.getByTestId("comm-graph-agent-panel")).toBeDefined();
  });

  it("carries a zoom control set the pointer gestures are not the only route to", () => {
    renderOffice(new Set([ORCHESTRATOR.id]));

    expect(screen.getByTestId("comm-graph-office-zoom-in")).toBeDefined();
    expect(screen.getByTestId("comm-graph-office-zoom-out")).toBeDefined();
    expect(screen.getByTestId("comm-graph-office-fit")).toBeDefined();
  });

  it("draws no cursor chip over the floor, detached or playing", () => {
    // The transport bar owns replay time and play state. Keep the drawing clear
    // in both detached states.
    for (const playing of [false, true]) {
      render(
        withQueryClient(
          officeElement(
            new Set([ORCHESTRATOR.id, REVIEWER.id]),
            { ...STATIC_OFFICE, playing },
            { position: { timestamp: 1_000, hostId: "host-1", id: 1 } },
          ),
        ),
      );

      expect(screen.queryByTestId("comm-graph-office-cursor-chip")).toBeNull();
      expect(screen.queryByText(/paused at/i)).toBeNull();
      expect(screen.queryByText(/replaying/i)).toBeNull();
      // ANTI-VACUITY: the canvas really mounted at a held position, so "no
      // chip" is a fact about this floor and not about a render that never
      // reached the state the chip needed.
      expect(screen.getByTestId("comm-graph-office-zoom-in")).toBeDefined();
      cleanup();
    }
  });

  it("suspends its scene while ineligible and resumes it exactly once on return", () => {
    const both = new Set([ORCHESTRATOR.id, REVIEWER.id]);
    const view = render(
      withQueryClient(officeElement(both, STATIC_OFFICE, {})),
    );
    // Eligible first, so a scene exists to be suspended - a canvas that has
    // never been eligible has no scene at all, and a transition onto one
    // would go through the bare `sync` branch, not `resume`.
    setIntersecting(true);

    const syncSpy = vi.spyOn(OfficeScene.prototype, "sync");
    const resumeSpy = vi.spyOn(OfficeScene.prototype, "resume");

    setIntersecting(false);

    for (let change = 0; change < 20; change += 1) {
      view.rerender(
        withQueryClient(
          officeElement(
            both,
            { ...STATIC_OFFICE, pulseKey: `row-${change}` },
            {},
          ),
        ),
      );
    }
    expect(syncSpy).not.toHaveBeenCalled();
    expect(resumeSpy).not.toHaveBeenCalled();

    setIntersecting(true);

    // Eligibility runs before sync, so a simultaneous change resumes. Resume
    // adopts the suppressed pulse key before calling sync once. Only the resume
    // spy distinguishes that path.
    expect(resumeSpy).toHaveBeenCalledTimes(1);
    expect(syncSpy).toHaveBeenCalledTimes(1);
  });

  it("seeds ineligible for a laid-out tile scrolled off screen, and does no scene work before the observer answers (F4)", () => {
    // A tile below the fold still participates in layout. Stub checkVisibility
    // and bounds because jsdom supplies neither real layout nor this check.
    HTMLElement.prototype.checkVisibility = () => true;
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue(
      new DOMRect(0, 5000, 1040, 700),
    );
    const sync = vi.spyOn(OfficeScene.prototype, "sync");

    try {
      render(
        withQueryClient(
          officeElement(
            new Set([ORCHESTRATOR.id, REVIEWER.id]),
            STATIC_OFFICE,
            {},
          ),
        ),
      );
      // No `setIntersecting` call at all: the observer has not reported
      // anything yet, so whatever happened here happened off the SYNCHRONOUS
      // seed alone - the thing this fix changed.
      expect(sync).not.toHaveBeenCalled();
    } finally {
      Reflect.deleteProperty(HTMLElement.prototype, "checkVisibility");
    }
  });

  it("does not spin the frame loop while eligible but not ready, and starts once a scene exists (rAF-spin gate)", () => {
    // A visible tile can still be loading history. Wait for ready to create a
    // scene or the loop will schedule empty frames.
    const { step } = installCanvas();
    const rafSpy = vi.spyOn(window, "requestAnimationFrame");
    const sync = vi.spyOn(OfficeScene.prototype, "sync");
    const frames = vi.spyOn(OfficeScene.prototype, "frame");

    const view = render(
      withQueryClient(
        officeElement(new Set([ORCHESTRATOR.id, REVIEWER.id]), STATIC_OFFICE, {
          ready: false,
        }),
      ),
    );
    setIntersecting(true);

    expect(sync).not.toHaveBeenCalled();
    expect(rafSpy).not.toHaveBeenCalled();

    rafSpy.mockClear();
    view.rerender(
      withQueryClient(
        officeElement(new Set([ORCHESTRATOR.id, REVIEWER.id]), STATIC_OFFICE, {
          ready: true,
        }),
      ),
    );

    // The sync effect built and fed a scene, and that is what wakes the
    // loop - not a fresh eligibility flip, since none happened here.
    expect(sync).toHaveBeenCalled();
    expect(rafSpy).toHaveBeenCalled();
    step();
    expect(frames).toHaveBeenCalled();
  });

  describe("F2 - the camera-shift compensation on a world-growing replan", () => {
    /**
     * Use desk-only layouts to force shiftFromPrevious without growing a real
     * tower. Camera compensation needs no errand spot.
     */
    const SHIFT_FLOOR_1: OfficeFloor = {
      hostId: null,
      bounds: { col: 0, row: 0, cols: 16, rows: 20 },
      doorTile: { col: 0, row: 0 },
      lobbyTile: { col: 0, row: 1 },
      receptionTile: { col: 0, row: 2 },
      receptionQueueTiles: [],
      queueFacing: "down",
      corridorTiles: [],
      clockTile: { col: 15, row: 0 },
      stairsTile: null,
      errandSpots: [],
      cafeteria: null,
      gameRoom: null,
      areaSigns: [],
      amenities: [],
      civic: [],
      road: null,
    };
    const SHIFT_FLOOR_2: OfficeFloor = {
      ...SHIFT_FLOOR_1,
      doorTile: { col: 0, row: 4 },
      lobbyTile: { col: 0, row: 5 },
      receptionTile: { col: 0, row: 6 },
      clockTile: { col: 15, row: 4 },
    };
    const SHIFT_DESK_A1: OfficeSeat = {
      seatId: "h/0/shift-a",
      kind: "desk",
      deskTile: { col: 2, row: 2 },
      chairTile: { col: 2, row: 3 },
      facing: "up",
      hitTiles: { width: 1, height: 1 },
      hitBox: null,
      floorIndex: 0,
      roomId: null,
      hostId: null,
      manager: false,
      civicRoomId: null,
    };
    const SHIFT_DESK_A2: OfficeSeat = {
      ...SHIFT_DESK_A1,
      deskTile: { col: 2, row: 6 },
      chairTile: { col: 2, row: 7 },
    };
    const SHIFT_DESK_B2: OfficeSeat = {
      seatId: "h/0/shift-b",
      kind: "desk",
      deskTile: { col: 5, row: 6 },
      chairTile: { col: 5, row: 7 },
      facing: "up",
      hitTiles: { width: 1, height: 1 },
      hitBox: null,
      floorIndex: 0,
      roomId: null,
      hostId: null,
      manager: false,
      civicRoomId: null,
    };
    function shiftAllWalkable(): ReadonlyArray<ReadonlyArray<boolean>> {
      return Array.from({ length: 20 }, () =>
        Array.from({ length: 16 }, () => true),
      );
    }
    const SHIFT_LAYOUT_1: OfficeLayout = {
      view: "floor",
      cols: 16,
      rows: 20,
      desks: new Map([["shift-a", { ...SHIFT_DESK_A1, agentId: "shift-a" }]]),
      seats: new Map([["h/0/shift-a", SHIFT_DESK_A1]]),
      signs: [],
      rooms: [],
      floors: [SHIFT_FLOOR_1],
      doorTile: { col: 0, row: 0 },
      lobbyTile: { col: 0, row: 1 },
      props: [],
      walkable: shiftAllWalkable(),
      frozen: null,
      shiftFromPrevious: null,
      stable: true,
    };
    const SHIFT_LAYOUT_2: OfficeLayout = {
      view: "floor",
      cols: 16,
      rows: 20,
      desks: new Map([
        ["shift-a", { ...SHIFT_DESK_A2, agentId: "shift-a" }],
        ["shift-b", { ...SHIFT_DESK_B2, agentId: "shift-b" }],
      ]),
      seats: new Map([
        ["h/0/shift-a", SHIFT_DESK_A2],
        ["h/0/shift-b", SHIFT_DESK_B2],
      ]),
      signs: [],
      rooms: [],
      floors: [SHIFT_FLOOR_2],
      doorTile: { col: 0, row: 4 },
      lobbyTile: { col: 0, row: 5 },
      props: [],
      walkable: shiftAllWalkable(),
      frozen: null,
      // A REAL uniform shift, the same shape a storey addition reports -
      // `applyShift` reads only this field and does not care why the plan
      // says so.
      shiftFromPrevious: { col: 0, row: 4 },
      stable: true,
    };
    const SHIFT_VIEW: OfficeView = {
      ...OFFICE_VIEWS.floor,
      plan: (input) =>
        input.agents.length <= 1 ? SHIFT_LAYOUT_1 : SHIFT_LAYOUT_2,
    };
    const SHIFT_AGENT_A = agent("shift-a", "Shift A");
    const SHIFT_AGENT_B = agent("shift-b", "Shift B");
    const SHIFT_VIEWPORT = { width: 1040, height: 700 };

    it("persists the shift-compensated camera when a growth-triggered shift lands while manually framed", () => {
      const { step } = installCanvas();
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
      const onCameraChange = vi.fn();
      const frames = vi.spyOn(OfficeScene.prototype, "frame");
      // FIXED_CAMERA_VIEW starts at x=5, disabling auto-fit from mount.
      const view = render(
        withQueryClient(
          officeElementWithView(
            SHIFT_VIEW,
            new Set(["shift-a"]),
            [SHIFT_AGENT_A],
            { onCameraChange },
          ),
        ),
      );
      setIntersecting(true);
      step();
      const before = cameraFromFrame(frames, SHIFT_VIEWPORT);
      if (before === null) throw new Error("no frame drawn before growth");

      view.rerender(
        withQueryClient(
          officeElementWithView(
            SHIFT_VIEW,
            new Set(["shift-a", "shift-b"]),
            [SHIFT_AGENT_A, SHIFT_AGENT_B],
            { onCameraChange },
          ),
        ),
      );
      step();

      const after = cameraFromFrame(frames, SHIFT_VIEWPORT);
      if (after === null) throw new Error("no frame drawn after growth");
      // Anti-vacuity: the shift actually moved the camera the loop drew with -
      // otherwise the assertion below would pass even reading a persist that
      // never happened. The shift is a pure row translation ({col: 0, row:
      // 4}), so it is `y`, not `x`, that has to have moved.
      expect(after.y).not.toBeCloseTo(before.y);

      act(() => {
        vi.advanceTimersByTime(150);
      });

      expect(onCameraChange).toHaveBeenCalled();
      const last = onCameraChange.mock.calls.at(-1)?.[0] as {
        x: number;
        y: number;
        zoom: number;
      };
      expect(last.x).toBeCloseTo(after.x);
      expect(last.y).toBeCloseTo(after.y);
      expect(last.zoom).toBeCloseTo(after.zoom);
    });

    it("does not persist the camera when the floor shifts before manual framing", () => {
      const { step } = installCanvas();
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
      const onCameraChange = vi.fn();
      const view = render(
        withQueryClient(
          officeElementWithView(
            SHIFT_VIEW,
            new Set(["shift-a"]),
            [SHIFT_AGENT_A],
            // The stored neutral camera leaves the opening framing to the canvas.
            { onCameraChange, view: OFFICE_VIEW },
          ),
        ),
      );
      setIntersecting(true);
      step();

      view.rerender(
        withQueryClient(
          officeElementWithView(
            SHIFT_VIEW,
            new Set(["shift-a", "shift-b"]),
            [SHIFT_AGENT_A, SHIFT_AGENT_B],
            { onCameraChange, view: OFFICE_VIEW },
          ),
        ),
      );
      step();

      act(() => {
        vi.advanceTimersByTime(150);
      });

      // A reload of the neutral camera chooses its opening framing anew.
      expect(onCameraChange).not.toHaveBeenCalled();
    });

    it("persists the shifted MANUAL BASELINE, not the live playback camera, when a real playback pan owns the camera (Finding 26)", () => {
      // Playback pans must leave the manual baseline intact. Offset both
      // cameras on growth and save the shifted baseline so reload restores
      // manual framing in the new world. Start far from a real pulse to force a
      // playback pan.
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
      const onCameraChange = vi.fn();
      const farView: CommGraphTileViewState = {
        ...FIXED_CAMERA_VIEW,
        x: -10000,
        y: -10000,
      };
      const pulse: CommGraphPulse = {
        kind: "agent",
        agentId: "shift-a",
        senderAgentId: "shift-a",
        senderNodeId: "agent:shift-a",
      };

      // Measure the world shift without playback or panning. Finish calibration
      // and cleanup before installing the outer canvas. Each install owns a
      // separate frame queue, so reversing them would strand the outer step.
      const calibrateShift = (): { readonly x: number; readonly y: number } => {
        const { step: calibrateStep } = installCanvas();
        const calibrationFrames = vi.spyOn(OfficeScene.prototype, "frame");
        const calibration = render(
          withQueryClient(
            officeElementWithView(
              SHIFT_VIEW,
              new Set(["shift-a"]),
              [SHIFT_AGENT_A],
              {},
            ),
          ),
        );
        setIntersecting(true);
        calibrateStep();
        const before = cameraFromFrame(calibrationFrames, SHIFT_VIEWPORT);
        if (before === null) throw new Error("no calibration frame before");
        calibration.rerender(
          withQueryClient(
            officeElementWithView(
              SHIFT_VIEW,
              new Set(["shift-a", "shift-b"]),
              [SHIFT_AGENT_A, SHIFT_AGENT_B],
              {},
            ),
          ),
        );
        calibrateStep();
        const after = cameraFromFrame(calibrationFrames, SHIFT_VIEWPORT);
        if (after === null) throw new Error("no calibration frame after");
        cleanup();
        // FIXED_CAMERA_VIEW's zoom is 1 throughout calibration (no pan, no
        // auto-fit), so the raw delta already IS the world-unit shift.
        return { x: before.x - after.x, y: before.y - after.y };
      };
      const shiftWorld = calibrateShift();

      // The OUTER installCanvas, AFTER calibration - so `step` and the main
      // render below share the SAME (latest) requestAnimationFrame stub.
      const { step } = installCanvas();
      const frames = vi.spyOn(OfficeScene.prototype, "frame");
      const view = render(
        withQueryClient(
          officeElementWithView(
            SHIFT_VIEW,
            new Set(["shift-a"]),
            [SHIFT_AGENT_A],
            {
              onCameraChange,
              playing: true,
              view: farView,
              pulse,
              pulseKey: "shift-pulse-1",
            },
          ),
        ),
      );
      setIntersecting(true);
      // The frame requests a pan after advancing the camera. The next frame
      // starts it at zero progress and the third shows movement (100ms of
      // 250ms). Grow before arrival so panning still triggers the frame that
      // consumes the shift.
      step();
      step();
      step();

      const framedAfterPan = cameraFromFrame(frames, SHIFT_VIEWPORT);
      if (framedAfterPan === null) throw new Error("no frame drawn after pan");
      // Anti-vacuity: the playback pan actually moved the LIVE camera away
      // from the deliberately-far starting point - a real reframe owns the
      // camera here, not the decline case.
      expect(framedAfterPan.x).not.toBeCloseTo(farView.x);
      expect(framedAfterPan.y).not.toBeCloseTo(farView.y);

      view.rerender(
        withQueryClient(
          officeElementWithView(
            SHIFT_VIEW,
            new Set(["shift-a", "shift-b"]),
            [SHIFT_AGENT_A, SHIFT_AGENT_B],
            {
              onCameraChange,
              playing: true,
              view: farView,
              pulse,
              pulseKey: "shift-pulse-1",
            },
          ),
        ),
      );
      step();

      const liveAfterGrowth = cameraFromFrame(frames, SHIFT_VIEWPORT);
      if (liveAfterGrowth === null) {
        throw new Error("no frame drawn after growth");
      }

      act(() => {
        vi.advanceTimersByTime(150);
      });

      expect(onCameraChange).toHaveBeenCalled();
      const last = onCameraChange.mock.calls.at(-1)?.[0] as {
        x: number;
        y: number;
        zoom: number;
      };
      const expectedBaseline = {
        x: farView.x - shiftWorld.x * farView.zoom,
        y: farView.y - shiftWorld.y * farView.zoom,
      };
      expect(last.x).toBeCloseTo(expectedBaseline.x, 1);
      expect(last.y).toBeCloseTo(expectedBaseline.y, 1);
      expect(last.zoom).toBeCloseTo(farView.zoom);
      expect(last.x).not.toBeCloseTo(liveAfterGrowth.x);
      expect(last.y).not.toBeCloseTo(liveAfterGrowth.y);
    });

    it("flushes the shifted MANUAL BASELINE on a mode-switch, not the live playback camera, while a baseline write is pending (Finding 28)", () => {
      // Baseline and live writes share a 150ms timer. Flush synchronously
      // during that window, as a mode switch would. A pending baseline must
      // yield the shifted manual framing even while playback owns the live
      // camera.
      const onCameraChange = vi.fn();
      const registered: {
        current: (() => CommGraphTileCamera | null) | null;
      } = { current: null };
      const captureFlush = (
        take: (() => CommGraphTileCamera | null) | null,
      ): void => {
        registered.current = take;
      };
      const farView: CommGraphTileViewState = {
        ...FIXED_CAMERA_VIEW,
        x: -10000,
        y: -10000,
      };
      const pulse: CommGraphPulse = {
        kind: "agent",
        agentId: "shift-a",
        senderAgentId: "shift-a",
        senderNodeId: "agent:shift-a",
      };

      // Measure the world shift and clean up before installing the outer canvas
      // so the two frame queues stay separate.
      const calibrateShift = (): { readonly x: number; readonly y: number } => {
        const { step: calibrateStep } = installCanvas();
        const calibrationFrames = vi.spyOn(OfficeScene.prototype, "frame");
        const calibration = render(
          withQueryClient(
            officeElementWithView(
              SHIFT_VIEW,
              new Set(["shift-a"]),
              [SHIFT_AGENT_A],
              {},
            ),
          ),
        );
        setIntersecting(true);
        calibrateStep();
        const before = cameraFromFrame(calibrationFrames, SHIFT_VIEWPORT);
        if (before === null) throw new Error("no calibration frame before");
        calibration.rerender(
          withQueryClient(
            officeElementWithView(
              SHIFT_VIEW,
              new Set(["shift-a", "shift-b"]),
              [SHIFT_AGENT_A, SHIFT_AGENT_B],
              {},
            ),
          ),
        );
        calibrateStep();
        const after = cameraFromFrame(calibrationFrames, SHIFT_VIEWPORT);
        if (after === null) throw new Error("no calibration frame after");
        cleanup();
        return { x: before.x - after.x, y: before.y - after.y };
      };
      const shiftWorld = calibrateShift();

      const { step } = installCanvas();
      const frames = vi.spyOn(OfficeScene.prototype, "frame");
      const view = render(
        withQueryClient(
          officeElementWithView(
            SHIFT_VIEW,
            new Set(["shift-a"]),
            [SHIFT_AGENT_A],
            {
              onCameraChange,
              playing: true,
              view: farView,
              pulse,
              pulseKey: "shift-pulse-1",
              onRegisterFlush: captureFlush,
            },
          ),
        ),
      );
      setIntersecting(true);
      // Step through the pan request and activation to the first movement.
      // Playback sets persistOnArrival false, so a saved destination cannot
      // mask the pending baseline.
      step();
      step();
      step();

      const framedAfterPan = cameraFromFrame(frames, SHIFT_VIEWPORT);
      if (framedAfterPan === null) throw new Error("no frame drawn after pan");
      expect(framedAfterPan.x).not.toBeCloseTo(farView.x);
      expect(framedAfterPan.y).not.toBeCloseTo(farView.y);

      view.rerender(
        withQueryClient(
          officeElementWithView(
            SHIFT_VIEW,
            new Set(["shift-a", "shift-b"]),
            [SHIFT_AGENT_A, SHIFT_AGENT_B],
            {
              onCameraChange,
              playing: true,
              view: farView,
              pulse,
              pulseKey: "shift-pulse-1",
              onRegisterFlush: captureFlush,
            },
          ),
        ),
      );
      step();

      const liveAfterGrowth = cameraFromFrame(frames, SHIFT_VIEWPORT);
      if (liveAfterGrowth === null) {
        throw new Error("no frame drawn after growth");
      }

      // NO timer advance - read the flush synchronously, the way a mode
      // switch mid-debounce actually would.
      if (registered.current === null) {
        throw new Error("flush was never registered");
      }
      const flushed = registered.current();
      if (flushed === null) throw new Error("flush returned null mid-write");

      expect(onCameraChange).not.toHaveBeenCalled();
      const expectedBaseline = {
        x: farView.x - shiftWorld.x * farView.zoom,
        y: farView.y - shiftWorld.y * farView.zoom,
      };
      expect(flushed.x).toBeCloseTo(expectedBaseline.x, 1);
      expect(flushed.y).toBeCloseTo(expectedBaseline.y, 1);
      expect(flushed.zoom).toBeCloseTo(farView.zoom);
      expect(flushed.x).not.toBeCloseTo(liveAfterGrowth.x);
      expect(flushed.y).not.toBeCloseTo(liveAfterGrowth.y);
    });

    it("persists the shift-compensated camera when playback is on but DECLINED to pan, unlike the case above (Finding 24)", () => {
      // Playback can decline a pan even with auto-pan enabled, leaving the live
      // camera manually framed. Force this with a null pulse.
      const { step } = installCanvas();
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
      const onCameraChange = vi.fn();
      const frames = vi.spyOn(OfficeScene.prototype, "frame");
      const view = render(
        withQueryClient(
          officeElementWithView(
            SHIFT_VIEW,
            new Set(["shift-a"]),
            [SHIFT_AGENT_A],
            // FIXED_CAMERA_VIEW disables auto-fit. The default null pulse key
            // prevents playback from reframing.
            { onCameraChange, playing: true },
          ),
        ),
      );
      setIntersecting(true);
      step();
      const before = cameraFromFrame(frames, SHIFT_VIEWPORT);
      if (before === null) throw new Error("no frame drawn before growth");

      view.rerender(
        withQueryClient(
          officeElementWithView(
            SHIFT_VIEW,
            new Set(["shift-a", "shift-b"]),
            [SHIFT_AGENT_A, SHIFT_AGENT_B],
            { onCameraChange, playing: true },
          ),
        ),
      );
      step();

      const after = cameraFromFrame(frames, SHIFT_VIEWPORT);
      if (after === null) throw new Error("no frame drawn after growth");
      // Anti-vacuity: the shift actually moved the camera the loop drew
      // with, the same check the manually-framed sibling test makes.
      expect(after.y).not.toBeCloseTo(before.y);

      act(() => {
        vi.advanceTimersByTime(150);
      });

      expect(onCameraChange).toHaveBeenCalled();
      const last = onCameraChange.mock.calls.at(-1)?.[0] as {
        x: number;
        y: number;
        zoom: number;
      };
      expect(last.x).toBeCloseTo(after.x);
      expect(last.y).toBeCloseTo(after.y);
      expect(last.zoom).toBeCloseTo(after.zoom);
    });

    it("scales a shifted ACTIVE PAN's endpoint by that endpoint's OWN zoom, not the live camera zoom (Finding 8)", () => {
      // A world shift translates each pan endpoint by the shift times its own
      // zoom. Using the live interpolated zoom would save the wrong
      // destination. Flush mid-pan because takePendingView returns the
      // destination for persistOnArrival pans.

      // Calibrate without a pan so only shift × zoom moves the camera.
      const calibrateShift = (): { readonly x: number; readonly y: number } => {
        const { step } = installCanvas();
        const frames = vi.spyOn(OfficeScene.prototype, "frame");
        const calibration = render(
          withQueryClient(
            officeElementWithView(
              SHIFT_VIEW,
              new Set(["shift-a"]),
              [SHIFT_AGENT_A],
              {},
            ),
          ),
        );
        setIntersecting(true);
        step();
        const before = cameraFromFrame(frames, SHIFT_VIEWPORT);
        if (before === null) throw new Error("no calibration frame before");
        calibration.rerender(
          withQueryClient(
            officeElementWithView(
              SHIFT_VIEW,
              new Set(["shift-a", "shift-b"]),
              [SHIFT_AGENT_A, SHIFT_AGENT_B],
              {},
            ),
          ),
        );
        step();
        const after = cameraFromFrame(frames, SHIFT_VIEWPORT);
        if (after === null) throw new Error("no calibration frame after");
        cleanup();
        // FIXED_CAMERA_VIEW's zoom is 1 throughout calibration (no pan, no
        // auto-fit), so the raw delta already IS the world-unit shift.
        return { x: before.x - after.x, y: before.y - after.y };
      };
      const shiftWorld = calibrateShift();

      // Phase 2: the real case - a Find pan in flight, zooming OUT from a
      // starting zoom (8) above MAX_FIT_ZOOM (6), when the same growth lands.
      const { step } = installCanvas();
      const registered: {
        current: (() => CommGraphTileCamera | null) | null;
      } = { current: null };
      const captureFlush = (
        take: (() => CommGraphTileCamera | null) | null,
      ): void => {
        registered.current = take;
      };
      const view = render(
        withQueryClient(
          officeElementWithView(
            SHIFT_VIEW,
            new Set(["shift-a"]),
            [SHIFT_AGENT_A],
            {
              // Non-neutral and explicitly zoomed in past the fit cap, so
              // auto-fit stays off and Find's `Math.min(fitted.zoom,
              // camera.zoom)` picks the CAPPED fitted.zoom (6), not this
              // starting zoom - guaranteeing fromZoom (8) !== toZoom (6).
              view: { ...FIXED_CAMERA_VIEW, zoom: 8 },
              onRegisterFlush: captureFlush,
            },
          ),
        ),
      );
      setIntersecting(true);
      step();

      act(() => {
        void latestFindAdapter().search({
          requestId: 1,
          query: "Shift A",
          matchCase: false,
        });
      });
      // ONE frame: takes the pending request into an ACTIVE pan, `startedAt`
      // = this frame's timestamp - in flight, progress 0, nowhere near
      // arrived.
      step();

      if (registered.current === null) {
        throw new Error("flush was never registered");
      }
      const beforeGrowth = registered.current();
      if (beforeGrowth === null) {
        throw new Error("flush returned null before growth - no active pan");
      }
      // Anti-vacuity: the pan really does zoom OUT, or the fix and the old
      // bug would be indistinguishable at this endpoint.
      expect(beforeGrowth.zoom).toBeLessThan(8);

      // The growth-triggered resync, landing WHILE the pan above is still
      // mid-flight (progress 0.4 after this next frame - AUTO_PAN_MS is 250).
      view.rerender(
        withQueryClient(
          officeElementWithView(
            SHIFT_VIEW,
            new Set(["shift-a", "shift-b"]),
            [SHIFT_AGENT_A, SHIFT_AGENT_B],
            {
              view: { ...FIXED_CAMERA_VIEW, zoom: 8 },
              onRegisterFlush: captureFlush,
            },
          ),
        ),
      );
      step();

      const afterGrowth = registered.current();
      if (afterGrowth === null) {
        throw new Error("flush returned null after growth - pan dropped");
      }

      // The destination's OWN zoom (toZoom) is what the shift must scale by -
      // unaffected by the shift itself, so it stays exactly what Find picked.
      expect(afterGrowth.zoom).toBeCloseTo(beforeGrowth.zoom, 6);
      expect(afterGrowth.x).toBeCloseTo(
        beforeGrowth.x - shiftWorld.x * beforeGrowth.zoom,
        1,
      );
      expect(afterGrowth.y).toBeCloseTo(
        beforeGrowth.y - shiftWorld.y * beforeGrowth.zoom,
        1,
      );
    });

    it("rebases an in-flight drag's origin when a growth shift lands mid-drag (Finding 29)", () => {
      // Each pointer move recomputes the camera from the drag origin plus the
      // pointer delta. An unshifted origin would undo compensation on the next
      // move. Calibrate the world shift first.
      const calibrateShift = (): { readonly x: number; readonly y: number } => {
        const { step: calibrateStep } = installCanvas();
        const calibrationFrames = vi.spyOn(OfficeScene.prototype, "frame");
        const calibration = render(
          withQueryClient(
            officeElementWithView(
              SHIFT_VIEW,
              new Set(["shift-a"]),
              [SHIFT_AGENT_A],
              {},
            ),
          ),
        );
        setIntersecting(true);
        calibrateStep();
        const before = cameraFromFrame(calibrationFrames, SHIFT_VIEWPORT);
        if (before === null) throw new Error("no calibration frame before");
        calibration.rerender(
          withQueryClient(
            officeElementWithView(
              SHIFT_VIEW,
              new Set(["shift-a", "shift-b"]),
              [SHIFT_AGENT_A, SHIFT_AGENT_B],
              {},
            ),
          ),
        );
        calibrateStep();
        const after = cameraFromFrame(calibrationFrames, SHIFT_VIEWPORT);
        if (after === null) throw new Error("no calibration frame after");
        cleanup();
        return { x: before.x - after.x, y: before.y - after.y };
      };
      const shiftWorld = calibrateShift();

      // The OUTER installCanvas, AFTER calibration - see the calibration blocks above
      // for why the ordering matters.
      const { step } = installCanvas();
      const frames = vi.spyOn(OfficeScene.prototype, "frame");
      const view = render(
        withQueryClient(
          officeElementWithView(
            SHIFT_VIEW,
            new Set(["shift-a"]),
            [SHIFT_AGENT_A],
            {},
          ),
        ),
      );
      setIntersecting(true);
      step();

      const canvas = screen.getByRole("img", {
        name: "Office view of the communication graph",
      });

      // Drag past CLICK_SLOP_PX along Y because the shift moves only rows.
      const originX = 100;
      const originY = 100;
      fireEvent.pointerDown(canvas, {
        pointerId: 1,
        clientX: originX,
        clientY: originY,
      });
      fireEvent.pointerMove(canvas, {
        pointerId: 1,
        clientX: originX,
        clientY: originY + 50,
      });
      step();

      const afterFirstMove = cameraFromFrame(frames, SHIFT_VIEWPORT);
      if (afterFirstMove === null) throw new Error("no frame after first move");

      // Growth lands WHILE the drag is still in flight (pointer still down,
      // no pointerUp yet).
      view.rerender(
        withQueryClient(
          officeElementWithView(
            SHIFT_VIEW,
            new Set(["shift-a", "shift-b"]),
            [SHIFT_AGENT_A, SHIFT_AGENT_B],
            {},
          ),
        ),
      );
      step();

      // The SAME target point as the first move - dx/dy from the drag's
      // origin are unchanged, so what changes the resulting camera is only
      // whether `dragRef.current.cameraX/cameraY` was rebased by the shift.
      fireEvent.pointerMove(canvas, {
        pointerId: 1,
        clientX: originX,
        clientY: originY + 50,
      });
      step();

      const afterSecondMove = cameraFromFrame(frames, SHIFT_VIEWPORT);
      if (afterSecondMove === null) {
        throw new Error("no frame after second move");
      }

      // Anti-vacuity: the shift really did move something - otherwise the
      // compensation assertion below would pass even for a shift that never
      // happened.
      expect(shiftWorld.y).not.toBeCloseTo(0, 1);

      // An unshifted origin would reproduce the first move and undo growth.
      expect(afterSecondMove.y).not.toBeCloseTo(afterFirstMove.y, 1);
      expect(afterSecondMove.y).toBeCloseTo(
        afterFirstMove.y - shiftWorld.y * afterFirstMove.zoom,
        1,
      );
      expect(afterSecondMove.x).toBeCloseTo(
        afterFirstMove.x - shiftWorld.x * afterFirstMove.zoom,
        1,
      );

      fireEvent.pointerUp(canvas, {
        pointerId: 1,
        clientX: originX,
        clientY: originY + 50,
      });
    });
  });

  it("persists the framing captured when persistView was SCHEDULED, not a fire-time re-read of a playback pan that seized the camera meanwhile (Finding 30)", () => {
    // Save the manual patch when scheduling the 150ms debounce. Playback can
    // take over before the timer fires, and reading the live camera then would
    // persist a transient pan.
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const onCameraChange = vi.fn();
    const { step } = installCanvas();
    const frames = vi.spyOn(OfficeScene.prototype, "frame");
    const viewport = { width: 1040, height: 700 };
    // Manually framed and deliberately far from the agent's real seat, so a
    // real playback pan (not a decline) is what seizes the camera below - the
    // same technique the F2 test uses.
    const farView: CommGraphTileViewState = {
      ...FIXED_CAMERA_VIEW,
      x: -10000,
      y: -10000,
    };
    const pulse: CommGraphPulse = {
      kind: "agent",
      agentId: ORCHESTRATOR.id,
      senderAgentId: ORCHESTRATOR.id,
      senderNodeId: `agent:${ORCHESTRATOR.id}`,
    };
    const view = render(
      withQueryClient(
        officeElementWithView(
          OFFICE_VIEWS.floor,
          new Set([ORCHESTRATOR.id]),
          [ORCHESTRATOR],
          { onCameraChange, view: farView },
        ),
      ),
    );
    setIntersecting(true);
    step();

    const canvas = screen.getByRole("img", {
      name: "Office view of the communication graph",
    });
    // The manual gesture that ENDS and schedules `persistView`: press, move
    // past CLICK_SLOP_PX, release.
    fireEvent.pointerDown(canvas, {
      pointerId: 1,
      clientX: 100,
      clientY: 100,
    });
    fireEvent.pointerMove(canvas, {
      pointerId: 1,
      clientX: 150,
      clientY: 100,
    });
    step();

    const manualFrame = cameraFromFrame(frames, viewport);
    if (manualFrame === null) throw new Error("no frame after manual drag");

    fireEvent.pointerUp(canvas, {
      pointerId: 1,
      clientX: 150,
      clientY: 100,
    });

    // Start playback inside the 150ms debounce. Leave three frames for the
    // focus request, pan activation and movement before the write.
    view.rerender(
      withQueryClient(
        officeElementWithView(
          OFFICE_VIEWS.floor,
          new Set([ORCHESTRATOR.id]),
          [ORCHESTRATOR],
          {
            onCameraChange,
            view: farView,
            playing: true,
            pulse,
            pulseKey: "f30-pulse",
          },
        ),
      ),
    );
    step();
    step();
    step();

    const playFrame = cameraFromFrame(frames, viewport);
    if (playFrame === null) throw new Error("no frame after playback pan");
    // Anti-vacuity: the playback pan really did seize the live camera away
    // from the manual framing - otherwise the assertion below would pass even
    // reading a re-read that never happened to differ.
    expect(playFrame.x).not.toBeCloseTo(manualFrame.x, 1);

    act(() => {
      vi.advanceTimersByTime(150);
    });

    expect(onCameraChange).toHaveBeenCalled();
    const last = onCameraChange.mock.calls.at(-1)?.[0] as {
      x: number;
      y: number;
      zoom: number;
    };
    // The distinguishing assertion: what got persisted is the SCHEDULE-time
    // manual framing, not the playback reframe that owns the screen when the
    // timer actually fires.
    expect(last.x).toBeCloseTo(manualFrame.x, 1);
    expect(last.y).toBeCloseTo(manualFrame.y, 1);
    expect(last.zoom).toBeCloseTo(manualFrame.zoom);
    expect(last.x).not.toBeCloseTo(playFrame.x, 1);
  });

  it("refreshes the open hover card's whereabouts when a rename reletters its room, without the member's box moving (Finding 31)", () => {
    // A lead rename changes the room label without moving a member. The card
    // must refresh even with an unchanged rect. Expose the supplement here and
    // restore the trigger-only mock in finally.
    vi.mocked(AgentHoverTooltip).mockImplementation((props) => (
      <>
        {props.trigger}
        {props.extraContent}
      </>
    ));
    try {
      const { step } = installCanvas();
      const frames = vi.spyOn(OfficeScene.prototype, "frame");
      const fixture = makeTestEpic("one-team", 12, 1);
      // Cabins contain a root’s whole subtree, so rename the root. A nested
      // lead has no separate room.
      const lead = fixture.agents.find((a) => a.parentId === null);
      if (lead === undefined) throw new Error("fixture has no root lead");
      const member = fixture.agents.find((a) => a.parentId === lead.id);
      if (member === undefined) {
        throw new Error("fixture has no member under the lead");
      }
      const agents = fixture.agents.map(canvasAgent);
      const ids = new Set(agents.map((a) => a.id));

      const view = render(
        withQueryClient(
          officeElement(ids, STATIC_OFFICE, {
            agents,
            // x=1 disables auto-fit. At unit zoom add that offset to the hit
            // center for screen coordinates.
            view: { ...OFFICE_VIEW, x: 1 },
          }),
        ),
      );
      setIntersecting(true);
      step();

      const hit = lastHitRegions(frames).find((r) => r.agentId === member.id);
      if (hit === undefined) throw new Error("no hit region for the member");
      const canvas = screen.getByRole("img", {
        name: "Office view of the communication graph",
      });
      const x = hit.rect.x + hit.rect.width / 2 + 1;
      const y = hit.rect.y + hit.rect.height / 2;
      fireEvent.pointerMove(canvas, { clientX: x, clientY: y });

      // The move sets hover state. Focus avoids the real tooltip's hover
      // delay, though this mock renders the supplement directly.
      const trigger = screen.getByTestId(
        `comm-graph-office-hover-trigger-${member.id}`,
      );
      fireEvent.focus(trigger);

      const before = screen.getByTestId(
        "comm-graph-office-hover-where",
      ).textContent;

      const renamedAgents = agents.map((agent) =>
        agent.id === lead.id ? { ...agent, name: "Renamed Lead" } : agent,
      );
      view.rerender(
        withQueryClient(
          officeElement(ids, STATIC_OFFICE, {
            agents: renamedAgents,
            view: { ...OFFICE_VIEW, x: 1 },
          }),
        ),
      );
      step();

      // Anti-vacuity (a): the member's own hit region did not move - the
      // rename is the only thing that could have changed what the open card
      // shows.
      const hitAfter = lastHitRegions(frames).find(
        (r) => r.agentId === member.id,
      );
      if (hitAfter === undefined) {
        throw new Error("no hit region for the member after rename");
      }
      expect(hitAfter.rect).toEqual(hit.rect);

      // Prove the member’s whereabouts changed in an independent scene. The
      // card’s gated update is itself under test.
      const renamedFixtureAgents = fixture.agents.map((agent) =>
        agent.id === lead.id ? { ...agent, name: "Renamed Lead" } : agent,
      );
      const sceneBefore = sceneWhereabouts(fixture.agents, member.id);
      const sceneAfter = sceneWhereabouts(renamedFixtureAgents, member.id);
      expect(sceneAfter).not.toBe(sceneBefore);

      const after = screen.getByTestId(
        "comm-graph-office-hover-where",
      ).textContent;
      expect(after).not.toBe(before);
      expect(after).toContain("Renamed Lead");
    } finally {
      vi.mocked(AgentHoverTooltip).mockImplementation(
        AGENT_HOVER_TOOLTIP_TRIGGER_ONLY,
      );
    }
  });

  it("leaves nothing read-only in the bottom-left corner for a gesture to snag on (Finding 36)", () => {
    // Read-only siblings beside the zoom buttons could intercept pans and
    // double-clicks. Check the rendered tree because jsdom has no layout.
    render(
      withQueryClient(
        officeElement(
          new Set([ORCHESTRATOR.id, REVIEWER.id]),
          STATIC_OFFICE,
          {},
        ),
      ),
    );

    const zoomIn = screen.getByTestId("comm-graph-office-zoom-in");
    const corner = zoomIn.parentElement;
    if (corner === null) throw new Error("zoom-in has no parent group");

    expect(corner.className).toContain("absolute");
    expect(corner.className).not.toContain("pointer-events-none");
    expect(
      Array.from(corner.children).map((child) =>
        child.getAttribute("data-testid"),
      ),
    ).toEqual([
      "comm-graph-office-zoom-in",
      "comm-graph-office-zoom-out",
      "comm-graph-office-fit",
    ]);
  });

  it("carries a glyph on its lod 0 pip for attention, failure, awaiting and archived", () => {
    // jsdom draws nothing, so this reads the same answer the canvas's own
    // scene would give at overview zoom, the way `envelopeRect` already does
    // for the envelope box - a parallel scene fed the identical statuses.
    const attention = agent("agent-attn", "Attention");
    const failure = agent("agent-fail", "Failure");
    const awaiting = agent("agent-wait", "Awaiting");
    const archived = agent("agent-arch", "Archived");
    const roster = [attention, failure, awaiting, archived];
    const ids = new Set(roster.map((one) => one.id));

    const scene = new OfficeScene(OFFICE_VIEWS.floor, null);
    const agents = roster.map(officeAgentInput);
    const statusById = new Map<string, OfficeAgentStatus>([
      [attention.id, "attention"],
      [failure.id, "failure"],
      [awaiting.id, "awaiting"],
      [archived.id, "archived"],
    ]);
    scene.sync({
      agents,

      visibleAgentIds: ids,
      statusById,
      partition: shownOfficePopulation({
        agents,
        namedAgentIds: busyAgentIds(statusById),
      }),
      activityById: new Map(),
      viewport: { width: 0, height: 0 },
      pulse: null,
      pulseKey: null,
      stepMs: BASE_STEP_MS,
      cursorMs: null,
      cursorEventId: null,
      clockMs: 0,
      openRequestsByReceiver: new Map(),
      playing: false,
      reducedMotion: false,
      feedSettled: false,
    });

    const pips = scene.frame(0, WHOLE_WORLD).actors;
    function glyphOf(agentId: string): string {
      const pip = pips.find(
        (drawable) => drawable.kind === "pip" && drawable.agentId === agentId,
      );
      if (pip === undefined || pip.kind !== "pip") {
        throw new Error(`no pip for ${agentId}`);
      }
      return pip.glyph;
    }

    expect(glyphOf(attention.id)).toBe("bang");
    expect(glyphOf(failure.id)).toBe("bang");
    expect(glyphOf(awaiting.id)).toBe("ring");
    expect(glyphOf(archived.id)).toBe("hollow");
  });

  it("renders the given view picker inside its chrome, beside the mode toggle", () => {
    // Only the office canvas accepts a view picker, so check placement here.
    const marker = <div data-testid="marker-view-picker">Marker</div>;
    render(
      withQueryClient(
        officeElement(new Set([ORCHESTRATOR.id]), STATIC_OFFICE, {
          viewPicker: marker,
        }),
      ),
    );

    const surface = screen.getByTestId("comm-graph-office-canvas");
    expect(surface.contains(screen.getByTestId("marker-view-picker"))).toBe(
      true,
    );
  });

  it("pans on a plain wheel and persists the camera after the debounce", () => {
    vi.useFakeTimers();
    const onCameraChange = vi.fn();
    render(
      withQueryClient(
        officeElement(new Set([ORCHESTRATOR.id]), STATIC_OFFICE, {
          onCameraChange,
        }),
      ),
    );
    const surface = screen.getByTestId("comm-graph-office-canvas");

    fireEvent.wheel(surface, { deltaX: 40, deltaY: 25 });
    expect(onCameraChange).not.toHaveBeenCalled();

    act(() => {
      vi.advanceTimersByTime(150);
    });

    expect(onCameraChange).toHaveBeenCalledWith({ x: -40, y: -25, zoom: 1 });
  });

  it("scales a line-mode wheel notch by the line height before panning, not by the raw delta (Finding 21)", () => {
    // A line-mode wheel reports lines. Convert each to 16 CSS pixels before
    // panning.
    vi.useFakeTimers();
    const onCameraChange = vi.fn();
    render(
      withQueryClient(
        officeElement(new Set([ORCHESTRATOR.id]), STATIC_OFFICE, {
          onCameraChange,
        }),
      ),
    );
    const surface = screen.getByTestId("comm-graph-office-canvas");

    fireEvent.wheel(surface, { deltaX: 0, deltaY: 3, deltaMode: 1 });

    act(() => {
      vi.advanceTimersByTime(150);
    });

    expect(onCameraChange).toHaveBeenCalledWith({ x: 0, y: -48, zoom: 1 });
  });

  it("leaves a pixel-mode wheel notch unscaled, contrasting the line-mode case above (Finding 21)", () => {
    // The pixel control catches scaling every wheel event regardless of unit.
    vi.useFakeTimers();
    const onCameraChange = vi.fn();
    render(
      withQueryClient(
        officeElement(new Set([ORCHESTRATOR.id]), STATIC_OFFICE, {
          onCameraChange,
        }),
      ),
    );
    const surface = screen.getByTestId("comm-graph-office-canvas");

    fireEvent.wheel(surface, { deltaX: 0, deltaY: 48, deltaMode: 0 });

    act(() => {
      vi.advanceTimersByTime(150);
    });

    expect(onCameraChange).toHaveBeenCalledWith({ x: 0, y: -48, zoom: 1 });
  });

  it("zooms about the cursor on ctrl-wheel instead of panning", () => {
    vi.useFakeTimers();
    const onCameraChange = vi.fn();
    render(
      withQueryClient(
        officeElement(new Set([ORCHESTRATOR.id]), STATIC_OFFICE, {
          onCameraChange,
        }),
      ),
    );
    const surface = screen.getByTestId("comm-graph-office-canvas");

    // A pinch arrives as ctrl-wheel; a negative deltaY is a zoom IN.
    fireEvent.wheel(surface, {
      deltaY: -300,
      ctrlKey: true,
      clientX: 0,
      clientY: 0,
    });

    act(() => {
      vi.advanceTimersByTime(150);
    });

    expect(onCameraChange).toHaveBeenCalledTimes(1);
    const camera = onCameraChange.mock.calls[0][0] as { zoom: number };
    // Anchored at (0, 0) with the camera already at (0, 0), so only the zoom
    // moves - the pan half of the same gesture is covered above.
    expect(camera.zoom).toBeGreaterThan(1);
  });

  it("fits the whole floor to the tile on F, and persists it after the debounce", () => {
    vi.useFakeTimers();
    const onCameraChange = vi.fn();
    render(
      withQueryClient(
        officeElement(new Set([ORCHESTRATOR.id, REVIEWER.id]), STATIC_OFFICE, {
          onCameraChange,
        }),
      ),
    );
    // Eligible first, so a scene exists for `fitToFloor` to read a world size
    // from - `peekScene()` returns null otherwise and F would be a no-op.
    setIntersecting(true);
    // Saturate the 6x cap on the 704×400 floor for exact camera values.
    // F fits immediately and saves the camera after the debounce.
    setCanvasSize({ width: 4400, height: 2500 });

    const surface = screen.getByRole("img", {
      name: "Office view of the communication graph",
    });
    fireEvent.keyDown(surface, { key: "F" });

    act(() => {
      vi.advanceTimersByTime(150);
    });

    expect(onCameraChange).toHaveBeenCalledWith(
      fitCameraLike(TWO_AGENT_FLOOR, { width: 4400, height: 2500 }),
    );
  });

  it("restores a saved whole-floor fit and keeps its centre on resize", () => {
    const { step } = installCanvas();
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const frames = vi.spyOn(OfficeScene.prototype, "frame");
    const save =
      vi.fn<(camera: { x: number; y: number; zoom: number }) => void>();
    const register = vi.fn<CommGraphOfficeCanvasProps["onRegisterFlush"]>();
    const agents = new Set([ORCHESTRATOR.id, REVIEWER.id]);
    const original = { width: 440, height: 230 };
    const resized = { width: 660, height: 360 };
    const tile = render(
      withQueryClient(
        officeElement(agents, STATIC_OFFICE, {
          onCameraChange: save,
          onRegisterFlush: register,
        }),
      ),
    );
    setIntersecting(true);
    setCanvasSize(original);
    step();

    fireEvent.click(screen.getByTestId("comm-graph-office-fit"));
    step();
    act(() => {
      vi.advanceTimersByTime(150);
    });
    const fitted = cameraFromFrame(frames, original);
    const saved = save.mock.lastCall?.[0];
    if (fitted === null || saved === undefined)
      throw new Error("expected a saved fit");
    expect(fitted.zoom).toBeLessThan(OFFICE_LOD_OFFICE_ZOOM);
    expect(saved).toEqual(fitCameraLike(TWO_AGENT_FLOOR, original));

    setCanvasSize(resized);
    step();
    const camera = cameraFromFrame(frames, resized);
    expect(camera?.zoom).toBeCloseTo(fitted.zoom);
    expect(camera?.x).toBeCloseTo(
      fitted.x + (resized.width - original.width) / 2,
    );
    expect(camera?.y).toBeCloseTo(
      fitted.y + (resized.height - original.height) / 2,
    );
    const flushed = register.mock.lastCall?.[0]?.();
    if (flushed === undefined || flushed === null || camera === null)
      throw new Error("expected a pending resize camera");
    expect(flushed.zoom).toBeCloseTo(camera.zoom);
    expect(flushed.x).toBeCloseTo(camera.x);
    expect(flushed.y).toBeCloseTo(camera.y);

    tile.unmount();
    render(
      withQueryClient(
        officeElement(agents, STATIC_OFFICE, {
          view: { ...OFFICE_VIEW, ...flushed },
        }),
      ),
    );
    setIntersecting(true);
    setCanvasSize(resized);
    step();
    expect(cameraFromFrame(frames, resized)).toEqual(camera);
  });

  it("keeps Fit in whole-tile coordinates across a detail panel and remount", () => {
    const { step } = installCanvas();
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const frames = vi.spyOn(OfficeScene.prototype, "frame");
    const register = vi.fn<CommGraphOfficeCanvasProps["onRegisterFlush"]>();
    const agents = new Set([ORCHESTRATOR.id, REVIEWER.id]);
    const viewport = { width: 920, height: 640 };
    const narrowed = { width: 560, height: 640, tileWidth: viewport.width };
    const mount = (view: CommGraphTileViewState) =>
      render(
        withQueryClient(
          officeElement(agents, STATIC_OFFICE, {
            view,
            onRegisterFlush: register,
          }),
        ),
      );
    const first = mount(OFFICE_VIEW);
    setIntersecting(true);
    setCanvasSize(viewport);
    step();

    fireEvent.click(screen.getByTestId("comm-graph-office-fit"));
    step();
    const fit = cameraFromFrame(frames, viewport);
    if (fit === null) throw new Error("expected the whole-tile fit");
    fireEvent.click(
      screen.getByTestId(`comm-graph-office-agent-${ORCHESTRATOR.id}`),
    );
    expect(screen.getByTestId("comm-graph-agent-panel")).toBeDefined();
    setCanvasSize(narrowed);
    step();
    const next = cameraFromFrame(frames, narrowed);
    expect(next?.x).toBeCloseTo(fit.x + (narrowed.width - viewport.width) / 2);
    const stored = register.mock.lastCall?.[0]?.();
    if (stored === undefined || stored === null)
      throw new Error("expected the pending fit");
    expect(stored.x).toBeCloseTo(fit.x);
    expect(stored.y).toBeCloseTo(fit.y);
    expect(stored.zoom).toBeCloseTo(fit.zoom);

    first.unmount();
    const reopened = mount({ ...OFFICE_VIEW, ...stored });
    fireEvent.click(
      screen.getByTestId(`comm-graph-office-agent-${ORCHESTRATOR.id}`),
    );
    setIntersecting(true);
    setCanvasSize(narrowed);
    step();
    expect(cameraFromFrame(frames, narrowed)).toEqual(next);
    reopened.unmount();

    mount({ ...OFFICE_VIEW, ...stored });
    setIntersecting(true);
    setCanvasSize(viewport);
    step();
    expect(cameraFromFrame(frames, viewport)).toEqual(fit);
  });

  it.each([
    { events: [REQUEST_EVENT], picture: "with the archived sender's message" },
    { events: [], picture: "without messages" },
  ])("opens on the person beside an empty desk $picture", ({ events }) => {
    const { step } = installCanvas();
    const frames = vi.spyOn(OfficeScene.prototype, "frame");
    const viewport = { width: 240, height: 325 };
    const visible = new Set([ORCHESTRATOR.id, REVIEWER.id]);
    const agents = [
      { ...ORCHESTRATOR, archived: true, archivedAt: 20 },
      REVIEWER,
    ];
    render(
      withQueryClient(
        officeElement(
          visible,
          { ...STATIC_OFFICE, events },
          {
            agents,
            initialHistoryCaughtUp: true,
          },
        ),
      ),
    );
    setIntersecting(true);
    setCanvasSize(viewport);
    step();

    const scene = frames.mock.contexts.at(-1);
    const frame = frames.mock.results.at(-1);
    const rect = lastFramedRect(frames);
    if (
      !(scene instanceof OfficeScene) ||
      frame?.type !== "return" ||
      rect === null
    )
      throw new Error("expected the opening frame");
    expect(scene.locate(ORCHESTRATOR.id)).not.toBeNull();
    const receiver = frame.value.hitRegions.find(
      (region) => region.agentId === REVIEWER.id && region.sprite !== undefined,
    );
    if (receiver === undefined)
      throw new Error("expected the receiver in view");
    const centre = receiver.rect.x + receiver.rect.width / 2;
    expect(centre).toBeGreaterThan(rect.x);
    expect(centre).toBeLessThan(rect.x + rect.width);
    expect(rect.x).toBeGreaterThan(0);
  });

  it("opens a large office at people zoom on its newest drawn sender", () => {
    const { step } = installCanvas();
    const frames = vi.spyOn(OfficeScene.prototype, "frame");
    const viewport = { width: 350, height: 325 };
    const people = [ORCHESTRATOR, REVIEWER];
    const event = {
      ...REQUEST_EVENT,
      id: REQUEST_EVENT.id + 1,
      timestamp: REQUEST_EVENT.timestamp + 1,
      responseId: "r2",
      senderAgentId: REVIEWER.id,
      receiverAgentId: ORCHESTRATOR.id,
    };
    const element = (
      agents: ReadonlyArray<CommGraphAgentNode>,
      events: ReadonlyArray<CommGraphEvent>,
    ) =>
      withQueryClient(
        officeElement(
          new Set(agents.map(({ id }) => id)),
          {
            ...STATIC_OFFICE,
            events,
          },
          { agents, initialHistoryCaughtUp: true },
        ),
      );
    const view = render(element(people, [REQUEST_EVENT, event]));
    setIntersecting(true);
    setCanvasSize(viewport);
    step();

    const camera = cameraFromFrame(frames, viewport);
    expect(camera?.zoom).toBeCloseTo(OFFICE_LOD_OFFICE_ZOOM);
    const scene = frames.mock.contexts.at(-1);
    if (!(scene instanceof OfficeScene) || camera === null)
      throw new Error("expected the opening frame");
    const desk = scene.locate(REVIEWER.id);
    if (desk === null) throw new Error("the newest sender has no desk");
    const world = scene.worldSize();
    const zoom = camera.zoom;
    expect(camera.x).toBeCloseTo(
      Math.max(
        viewport.width - world.width * zoom,
        Math.min(0, viewport.width / 2 - (desk.x + desk.width / 2) * zoom),
      ),
    );
    expect(world.height * zoom).toBeLessThan(viewport.height);
    expect(camera.y).toBeCloseTo((viewport.height - world.height * zoom) / 2);

    const arrivals = Array.from({ length: 28 }, (_, index) =>
      agent(`new-worker-${index}`, `New worker ${index}`),
    );
    view.rerender(
      element(
        [...people, ...arrivals],
        [
          REQUEST_EVENT,
          event,
          ...arrivals.map((arrival, index) => ({
            ...event,
            id: event.id + index + 1,
            timestamp: event.timestamp + index + 1,
            senderAgentId: arrival.id,
          })),
        ],
      ),
    );
    step();
    expect(scene.worldSize()).not.toEqual(world);
    const next = cameraFromFrame(frames, viewport);
    const sameDesk = scene.locate(REVIEWER.id);
    if (sameDesk === null || next === null)
      throw new Error("the visible desk was lost");
    expect(next.zoom).toBeCloseTo(zoom);
    expect(sameDesk.x * zoom + next.x).toBeCloseTo(desk.x * zoom + camera.x);
    expect(sameDesk.y * zoom + next.y).toBeCloseTo(desk.y * zoom + camera.y);
  });

  it("waits for a complete picture on a new mount and keeps it through a later seek", () => {
    const { step } = installCanvas();
    const frames = vi.spyOn(OfficeScene.prototype, "frame");
    const viewport = { width: 1040, height: 700 };
    const agents = new Set([ORCHESTRATOR.id, REVIEWER.id]);
    const element = (held: CommGraphOfficeCanvasProps["held"]) =>
      withQueryClient(
        officeElement(agents, STATIC_OFFICE, {
          held,
          initialHistoryCaughtUp: held.opened,
        }),
      );
    const tile = render(
      element(heldFeedOf({ state: "loading", opened: true })),
    );
    setIntersecting(true);
    setCanvasSize(viewport);
    step();
    expect(frames).not.toHaveBeenCalled();
    expect(
      screen.queryByTestId(`comm-graph-office-agent-${ORCHESTRATOR.id}`),
    ).toBeNull();

    tile.rerender(
      element(
        heldFeedOf({
          events: [REQUEST_EVENT],
          position: {
            timestamp: REQUEST_EVENT.timestamp,
            hostId: REQUEST_EVENT.hostId,
            id: REQUEST_EVENT.id,
          },
        }),
      ),
    );
    step();
    expect(frames).not.toHaveBeenCalled();

    tile.rerender(element(heldFeedOf({})));
    step();
    const expected = fitCameraLike(TWO_AGENT_FLOOR, viewport);
    const camera = cameraFromFrame(frames, viewport);
    expect(camera?.zoom).toBeCloseTo(expected.zoom);
    expect(camera?.x).toBeCloseTo(expected.x);
    expect(camera?.y).toBeCloseTo(expected.y);
    tile.rerender(element(heldFeedOf({ state: "loading", opened: true })));
    step();
    expect(
      screen.getByTestId(`comm-graph-office-agent-${ORCHESTRATOR.id}`),
    ).toBeDefined();
    expect(cameraFromFrame(frames, viewport)).toEqual(camera);
  });

  it("claims the wheel and disables camera buttons while the floor is empty", () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const { step } = installCanvas();
    const frames = vi.spyOn(OfficeScene.prototype, "frame");
    const onCameraChange = vi.fn();
    const viewport = { width: 1040, height: 700 };
    const element = (opened: boolean) =>
      withQueryClient(
        officeElement(new Set([ORCHESTRATOR.id, REVIEWER.id]), STATIC_OFFICE, {
          held: heldFeedOf({ opened, state: opened ? "ready" : "loading" }),
          onCameraChange,
        }),
      );
    const view = render(element(false));
    setIntersecting(true);
    setCanvasSize(viewport);
    const frame = screen.getByTestId("comm-graph-office-canvas");
    const wheel = new WheelEvent("wheel", {
      bubbles: true,
      cancelable: true,
      deltaY: 100,
    });
    fireEvent(frame, wheel);
    expect(wheel.defaultPrevented).toBe(true);
    for (const action of ["zoom-in", "zoom-out", "fit"]) {
      const button = screen.getByTestId(`comm-graph-office-${action}`);
      expect(button.hasAttribute("disabled")).toBe(true);
      fireEvent.click(button);
    }
    act(() => {
      vi.advanceTimersByTime(150);
    });
    expect(onCameraChange).not.toHaveBeenCalled();

    view.rerender(element(true));
    step();
    expect(cameraFromFrame(frames, viewport)?.zoom).toBeCloseTo(
      fitCameraLike(TWO_AGENT_FLOOR, viewport).zoom,
    );
  });

  it.each(["ready", "failed"] as const)(
    "frames an idle agent in a narrow office with a %s feed",
    (state) => {
      const { step } = installCanvas();
      const frames = vi.spyOn(OfficeScene.prototype, "frame");
      const viewport = { width: 240, height: 360 };
      render(
        withQueryClient(
          officeElement(new Set([ORCHESTRATOR.id]), STATIC_OFFICE, {
            agents: [ORCHESTRATOR],
            held: heldFeedOf({ state, opened: state === "ready" }),
          }),
        ),
      );
      setIntersecting(true);
      setCanvasSize(viewport);
      step();

      const rect = lastFramedRect(frames);
      const result = frames.mock.results.at(-1);
      const person =
        result?.type === "return"
          ? result.value.hitRegions.find(
              ({ agentId, sprite }) =>
                agentId === ORCHESTRATOR.id && sprite !== undefined,
            )?.rect
          : undefined;
      if (rect === null || person === undefined)
        throw new Error("expected a person in the frame");
      expect(person.x + person.width / 2).toBeGreaterThan(rect.x);
      expect(person.x + person.width / 2).toBeLessThan(rect.x + rect.width);
      expect(person.y + person.height / 2).toBeGreaterThan(rect.y);
      expect(person.y + person.height / 2).toBeLessThan(rect.y + rect.height);
    },
  );

  it.each([
    {
      fallback: "disconnected",
      fitPressed: false,
      result: "frames its first complete picture",
    },
    {
      fallback: "disconnected",
      fitPressed: true,
      result: "keeps the chosen fit",
    },
    {
      fallback: "failed",
      fitPressed: false,
      result: "frames its first complete picture",
    },
    {
      fallback: "missing",
      fitPressed: false,
      result: "frames its first complete picture",
    },
  ])("$result after a $fallback feed recovers", ({ fallback, fitPressed }) => {
    const { step } = installCanvas();
    const frames = vi.spyOn(OfficeScene.prototype, "frame");
    const viewport = { width: 240, height: 325 };
    const visible = new Set([ORCHESTRATOR.id, REVIEWER.id]);
    const held = heldFeedOf({
      events: [
        {
          ...REQUEST_EVENT,
          senderAgentId: REVIEWER.id,
          receiverAgentId: ORCHESTRATOR.id,
        },
      ],
    });
    const view = render(
      withQueryClient(
        officeElement(visible, STATIC_OFFICE, {
          held: heldFeedOf({
            state: fallback === "disconnected" ? "loading" : "ready",
            opened: true,
            replayDisconnected: fallback === "disconnected",
            hasReadFailure: fallback === "failed",
            isMissingArms: fallback === "missing",
          }),
          initialHistoryCaughtUp: true,
        }),
      ),
    );
    setIntersecting(true);
    setCanvasSize(viewport);
    step();

    if (fitPressed) {
      fireEvent.click(screen.getByTestId("comm-graph-office-fit"));
      step();
    }
    const before = cameraFromFrame(frames, viewport);
    view.rerender(
      withQueryClient(
        officeElement(
          visible,
          { ...STATIC_OFFICE, events: held.events },
          {
            held,
            initialHistoryCaughtUp: true,
          },
        ),
      ),
    );
    step();
    const after = cameraFromFrame(frames, viewport);
    if (fitPressed) expect(after).toEqual(before);
    else {
      expect(after?.zoom).toBeCloseTo(OFFICE_LOD_OFFICE_ZOOM);
      const scene = frames.mock.contexts.at(-1);
      if (!(scene instanceof OfficeScene) || before === null || after === null)
        throw new Error("expected the fallback and recovered frames");
      const desk = scene.locate(REVIEWER.id);
      if (desk === null)
        throw new Error("expected the recovered sender's desk");
      const x = viewport.width / 2 - (desk.x + desk.width / 2) * after.zoom;
      expect(x).toBeGreaterThan(
        viewport.width - scene.worldSize().width * after.zoom,
      );
      expect(x).toBeLessThan(0);
      expect(after.x).toBeCloseTo(x);
      expect(after.x).not.toBeCloseTo(before.x);
    }
  });

  it("returns to 1x on 0, from the centre of the tile", () => {
    vi.useFakeTimers();
    const onCameraChange = vi.fn();
    render(
      withQueryClient(
        officeElement(new Set([ORCHESTRATOR.id]), STATIC_OFFICE, {
          onCameraChange,
        }),
      ),
    );
    const surface = screen.getByRole("img", {
      name: "Office view of the communication graph",
    });

    fireEvent.keyDown(surface, { key: "+" });
    fireEvent.keyDown(surface, { key: "0" });

    act(() => {
      vi.advanceTimersByTime(150);
    });

    const last = onCameraChange.mock.calls.at(-1)?.[0] as { zoom: number };
    expect(last.zoom).toBeCloseTo(1, 5);
  });

  it("leaves a modified chord - Cmd/Ctrl+F, Cmd/Ctrl+Minus, Cmd/Ctrl+0 - to the global keybinding provider (F3)", () => {
    // The global keybinding provider runs these during the CAPTURE phase,
    // before this target handler ever sees the event - so matching them here
    // by `event.key` alone would fire the office action on top of whatever
    // the global command already did, and this handler's own
    // `preventDefault` cannot undo a command that already ran.
    vi.useFakeTimers();
    const onCameraChange = vi.fn();
    render(
      withQueryClient(
        officeElement(new Set([ORCHESTRATOR.id, REVIEWER.id]), STATIC_OFFICE, {
          onCameraChange,
        }),
      ),
    );
    setIntersecting(true);
    const surface = screen.getByRole("img", {
      name: "Office view of the communication graph",
    });

    // fireEvent returns false for preventDefault. Ignored chords must leave the
    // global command’s default handling intact.
    const metaF = fireEvent.keyDown(surface, { key: "f", metaKey: true });
    const ctrlMinus = fireEvent.keyDown(surface, { key: "-", ctrlKey: true });
    const metaZero = fireEvent.keyDown(surface, { key: "0", metaKey: true });

    act(() => {
      vi.advanceTimersByTime(150);
    });

    // Neither the Fit nor the zoom-out ran: nothing was ever persisted.
    expect(onCameraChange).not.toHaveBeenCalled();
    expect(metaF).toBe(true);
    expect(ctrlMinus).toBe(true);
    expect(metaZero).toBe(true);
  });

  it("still fits on a bare F even though modified chords are now guarded (F3 guard)", () => {
    // A handler ignoring every key would pass the modified chord case. Bare F
    // must still fit.
    vi.useFakeTimers();
    const onCameraChange = vi.fn();
    render(
      withQueryClient(
        officeElement(new Set([ORCHESTRATOR.id, REVIEWER.id]), STATIC_OFFICE, {
          onCameraChange,
        }),
      ),
    );
    setIntersecting(true);
    setCanvasSize({ width: 4400, height: 2500 });
    const surface = screen.getByRole("img", {
      name: "Office view of the communication graph",
    });

    fireEvent.keyDown(surface, { key: "f" });

    act(() => {
      vi.advanceTimersByTime(150);
    });

    expect(onCameraChange).toHaveBeenCalledWith(
      fitCameraLike(TWO_AGENT_FLOOR, { width: 4400, height: 2500 }),
    );
  });

  it("cancels a pending camera persist on unmount, leaving no stale write behind", () => {
    // The same unmount a view pick's remount performs: the
    // unmount cancels the debounce. A pan mid-flight when that happens must
    // not land after the fact.
    vi.useFakeTimers();
    const onCameraChange = vi.fn();
    const view = render(
      withQueryClient(
        officeElement(new Set([ORCHESTRATOR.id]), STATIC_OFFICE, {
          onCameraChange,
        }),
      ),
    );
    const surface = screen.getByTestId("comm-graph-office-canvas");

    fireEvent.wheel(surface, { deltaX: 40, deltaY: 0 });
    view.unmount();

    act(() => {
      vi.advanceTimersByTime(150);
    });

    expect(onCameraChange).not.toHaveBeenCalled();
  });

  it("keeps the pair panel open outside its held rows and closes on feed withdrawal", () => {
    const both = new Set([ORCHESTRATOR.id, REVIEWER.id]);
    const scope = {};
    const inFeed = (child: ReactNode, value: object) => (
      <CommGraphSelectionScopeContext value={value}>
        {withQueryClient(child)}
      </CommGraphSelectionScopeContext>
    );
    const view = render(inFeed(officeElement(both, STATIC_OFFICE, {}), scope));
    setIntersecting(true);
    view.rerender(inFeed(officeElement(both, IN_FLIGHT, {}), scope));
    const rect = envelopeRect(both);
    const surface = screen.getByRole("img", {
      name: "Office view of the communication graph",
    });
    const point = {
      clientX: rect.x + rect.width / 2,
      clientY: rect.y + rect.height / 2,
    };
    fireEvent.pointerDown(surface, { pointerId: 1, ...point });
    fireEvent.pointerUp(surface, { pointerId: 1, ...point });

    expect(screen.getByTestId("comm-graph-thread-panel")).toBeDefined();

    // Hiding an end from the floor does not take its messages away.
    view.rerender(
      inFeed(officeElement(new Set([ORCHESTRATOR.id]), IN_FLIGHT, {}), scope),
    );

    expect(screen.getByTestId("comm-graph-thread-panel")).toBeDefined();

    // Back before the pair's first message.
    const outside = officeElement(both, IN_FLIGHT, { asOfEvents: [] });
    view.rerender(inFeed(outside, scope));
    expect(
      screen.getByTestId("comm-graph-thread-panel-empty").textContent,
    ).toContain("No messages on this pair yet.");

    view.rerender(inFeed(outside, {}));
    expect(screen.queryByTestId("comm-graph-thread-panel")).toBeNull();
  });

  it("stands the floor at the position's time and names who is not there from the messages ahead", () => {
    const syncSpy = vi.spyOn(OfficeScene.prototype, "sync");
    render(
      withQueryClient(
        officeElement(new Set([ORCHESTRATOR.id]), STATIC_OFFICE, {
          placedEvents: [REQUEST_EVENT],
          position: {
            timestamp: 5_000,
            hostId: "host-1",
            id: 1,
            eventId: "row-1",
          },
        }),
      ),
    );
    setIntersecting(true);

    act(() => {
      useCommGraphTimelineStore
        .getState()
        .setCursor("epic-1", { timestamp: 9_000, hostId: "host-1", id: 2 });
    });

    const input = syncSpy.mock.lastCall?.[0];
    expect(input?.partition.members.get(ORCHESTRATOR.id)?.named).toBe(false);
    expect(input?.partition.members.get(REVIEWER.id)?.named).toBe(true);
    expect(input?.cursorMs).toBe(5_000);
    expect(input?.cursorEventId).toBe("row-1");
    expect(input?.clockMs).toBe(5_000);
  });

  it.each([
    {
      where: "held on the newest row, before the archival",
      position: { timestamp: REQUEST_EVENT.timestamp, hostId: "host-1", id: 1 },
      atDesk: true,
      sheets: 0,
    },
    { where: "live", position: null, atDesk: false, sheets: 1 },
  ])(
    "seats somebody archived later than the newest row as of the position: $where",
    ({ position, atDesk, sheets }) => {
      const syncSpy = vi.spyOn(OfficeScene.prototype, "sync");
      const leaver: CommGraphAgentNode = {
        ...REVIEWER,
        archived: true,
        archivedAt: 5_000,
      };
      render(
        withQueryClient(
          officeElement(
            new Set([ORCHESTRATOR.id, leaver.id]),
            { events: [REQUEST_EVENT], pulse: null, pulseKey: null },
            { agents: [ORCHESTRATOR, leaver], position },
          ),
        ),
      );
      setIntersecting(true);

      const scene = syncSpy.mock.contexts.at(-1);
      if (!(scene instanceof OfficeScene)) {
        throw new Error("the office never synced");
      }
      const frame = scene.frame(2, WHOLE_WORLD);
      expect(
        frame.hitRegions.some(
          (region) =>
            region.agentId === leaver.id &&
            region.rect.height === OFFICE_CHARACTER_HEIGHT,
        ),
      ).toBe(atDesk);
      expect(
        frame.props.filter(
          (drawable) =>
            drawable.kind === "sprite" && drawable.sprite.name === "dust-sheet",
        ),
      ).toHaveLength(sheets);
    },
  );

  const PAIR = [ORCHESTRATOR, REVIEWER];
  const ONE_SHOWN = new Set([ORCHESTRATOR.id]);
  const NO_EVENTS: ReadonlyArray<CommGraphEvent> = [];
  const ONE_EVENT = [REQUEST_EVENT];

  it.each([
    {
      changed: "the drawn messages",
      from: { ids: ONE_SHOWN, events: NO_EVENTS, placed: ONE_EVENT },
      to: { ids: ONE_SHOWN, events: ONE_EVENT, placed: ONE_EVENT },
      named: [true, true],
    },
    {
      changed: "the placed messages",
      from: { ids: ONE_SHOWN, events: NO_EVENTS, placed: NO_EVENTS },
      to: { ids: ONE_SHOWN, events: NO_EVENTS, placed: ONE_EVENT },
      named: [false, true],
    },
    {
      changed: "who is shown",
      from: { ids: ONE_SHOWN, events: NO_EVENTS, placed: ONE_EVENT },
      to: {
        ids: new Set(PAIR.map((one) => one.id)),
        events: NO_EVENTS,
        placed: ONE_EVENT,
      },
      named: [false, false],
    },
  ])(
    "says who is named again when only $changed change",
    ({ from, to, named }) => {
      const syncSpy = vi.spyOn(OfficeScene.prototype, "sync");
      const at = (step: typeof from) =>
        withQueryClient(
          officeElement(step.ids, STATIC_OFFICE, {
            agents: PAIR,
            events: step.events,
            placedEvents: step.placed,
          }),
        );
      const view = render(at(from));
      setIntersecting(true);

      view.rerender(at(to));

      const members = syncSpy.mock.lastCall?.[0].partition.members;
      expect(PAIR.map((one) => members?.get(one.id)?.named)).toEqual(named);
    },
  );

  it("plans a bench office from the bench's own naming, not the task's messages", () => {
    const href = window.location.href;
    window.history.replaceState({}, "", "?officeBench=60");
    const agents = officeBenchOverride() ?? [];
    const named = officeBenchNamedAgentIds() ?? new Set<string>();
    const syncSpy = vi.spyOn(OfficeScene.prototype, "sync");
    render(
      withQueryClient(
        // Every other one, so the bench's naming is read for those who are
        // shown and for those who are still to come.
        officeElement(
          new Set(agents.filter((_one, at) => at % 2 === 0).map((a) => a.id)),
          STATIC_OFFICE,
          { agents },
        ),
      ),
    );
    setIntersecting(true);
    window.history.replaceState({}, "", href);

    const members = syncSpy.mock.lastCall?.[0].partition.members;
    expect(named.size).toBeGreaterThan(0);
    expect(
      [...(members?.values() ?? [])]
        .filter((member) => member.named)
        .map((member) => member.agentId)
        .sort(),
    ).toEqual([...named].sort());
  });

  it("names and opens an end of the pair that is not on the floor", () => {
    const opened = vi.fn<(agentId: string) => void>();
    const both = new Set([ORCHESTRATOR.id, REVIEWER.id]);
    const view = render(
      withQueryClient(officeElement(both, STATIC_OFFICE, {})),
    );
    setIntersecting(true);
    view.rerender(withQueryClient(officeElement(both, IN_FLIGHT, {})));
    const rect = envelopeRect(both);
    const surface = screen.getByRole("img", {
      name: "Office view of the communication graph",
    });
    const point = {
      clientX: rect.x + rect.width / 2,
      clientY: rect.y + rect.height / 2,
    };
    fireEvent.pointerDown(surface, { pointerId: 1, ...point });
    fireEvent.pointerUp(surface, { pointerId: 1, ...point });

    view.rerender(
      withQueryClient(
        officeElement(new Set([ORCHESTRATOR.id]), IN_FLIGHT, {
          agents: [ORCHESTRATOR],
          epicAgents: [ORCHESTRATOR, REVIEWER],
          openerOf: (agentId) => () => opened(agentId),
        }),
      ),
    );

    const panel = screen.getByTestId("comm-graph-thread-panel");
    expect(panel.textContent).toContain(REVIEWER.name);
    fireEvent.click(
      within(panel).getAllByRole("button", { name: /Reviewer/ })[0],
    );
    expect(opened).toHaveBeenCalledWith(REVIEWER.id);
  });

  it("pans to an agent found through Find, aimed from the seat book (scene.locate), not a pixel result", async () => {
    // jsdom never runs the animation loop that would actually move the
    // camera (no 2d context), so the observable claim here is that the pan
    // is AIMED FROM THE SEAT BOOK - `scene.locate` - not that a pixel moved.
    const locateSpy = vi.spyOn(OfficeScene.prototype, "locate");
    const both = new Set([ORCHESTRATOR.id, REVIEWER.id, OFFSCREEN.id]);
    render(
      withQueryClient(
        officeElement(both, STATIC_OFFICE, {
          agents: [ORCHESTRATOR, REVIEWER, OFFSCREEN],
        }),
      ),
    );
    // A scene has to exist before there is anything for `locate` to read.
    setIntersecting(true);

    await act(async () => {
      await latestFindAdapter().search({
        requestId: 101,
        query: "Offscreen",
        matchCase: false,
      });
    });
    await act(async () => {
      await latestFindAdapter().next();
    });

    expect(locateSpy).toHaveBeenCalledWith(OFFSCREEN.id);
    // Focusing a Find match also selects the agent, which is the other half
    // of "select AND take the camera to it" the panel's own contract
    // promises.
    expect(screen.getByTestId("comm-graph-agent-panel")).toBeDefined();
  });

  it("persists the camera once a Find-focused pan reaches its destination (pan-persist)", async () => {
    const { step } = installCanvas();
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const onCameraChange = vi.fn();
    const both = new Set([ORCHESTRATOR.id, REVIEWER.id, OFFSCREEN.id]);
    render(
      withQueryClient(
        officeElement(both, STATIC_OFFICE, {
          agents: [ORCHESTRATOR, REVIEWER, OFFSCREEN],
          onCameraChange,
        }),
      ),
    );
    setIntersecting(true);
    step();

    await act(async () => {
      await latestFindAdapter().search({
        requestId: 102,
        query: "Offscreen",
        matchCase: false,
      });
    });
    await act(async () => {
      await latestFindAdapter().next();
    });

    // The pan is a 400ms ease; enough real frames to let it arrive.
    for (let index = 0; index < 6; index += 1) step();
    act(() => {
      vi.advanceTimersByTime(150);
    });

    // A user-driven aim survives a remount, an eviction or a reload the way
    // a drag or zoom already does.
    expect(onCameraChange).toHaveBeenCalled();
  });

  it("does not persist the camera when a playback auto-pan reaches its destination (pan-persist guard)", () => {
    // The negative case: a playback auto-pan reframes itself on every cursor
    // step and must not be written back, unlike the user-driven aim above.
    const { step } = installCanvas();
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const onCameraChange = vi.fn();
    render(
      withQueryClient(
        officeElement(new Set([ORCHESTRATOR.id, REVIEWER.id]), IN_FLIGHT, {
          onCameraChange,
          // Far from the pulse's focus point, so the auto-pan has somewhere
          // real to go.
          view: { ...OFFICE_VIEW, x: -10000, y: -10000 },
          playing: true,
        }),
      ),
    );
    setIntersecting(true);
    for (let index = 0; index < 8; index += 1) step();

    act(() => {
      vi.advanceTimersByTime(150);
    });

    expect(onCameraChange).not.toHaveBeenCalled();
  });

  it("flushes an in-flight persistOnArrival pan's DESTINATION when leaving Office mid-pan, not the pre-pan framing", async () => {
    // A Find pan persists only on arrival. Until then there is no debounce to
    // flush, so a mode switch must read the destination directly from the
    // active pan.
    const { step } = installCanvas();
    const locateSpy = vi.spyOn(OfficeScene.prototype, "locate");
    const registered: {
      current: (() => CommGraphTileCamera | null) | null;
    } = { current: null };
    const captureFlush = (
      take: (() => CommGraphTileCamera | null) | null,
    ): void => {
      registered.current = take;
    };
    render(
      withQueryClient(
        officeElement(new Set([ORCHESTRATOR.id, REVIEWER.id]), STATIC_OFFICE, {
          // x=1 disables auto-fit from mount so Find inherits a predictable 1x
          // zoom.
          view: { ...OFFICE_VIEW, x: 1 },
          onRegisterFlush: captureFlush,
        }),
      ),
    );
    setIntersecting(true);
    step();

    await act(async () => {
      await latestFindAdapter().search({
        requestId: 301,
        query: "Orchestrator",
        matchCase: false,
      });
    });
    await act(async () => {
      await latestFindAdapter().next();
    });
    // ONE frame: `advanceCamera` takes the request and starts the active pan
    // with `startedAt` = this very frame's timestamp, so progress is 0 here -
    // in flight, nowhere near arrived, and nothing has debounced yet either.
    step();

    const box = locateSpy.mock.results.at(-1)?.value as {
      x: number;
      y: number;
      width: number;
      height: number;
    } | null;
    if (box === null) {
      throw new Error("the Find focus never located a box to aim at");
    }
    // Center the located box in the stub’s 1040×700 viewport at 1x.
    const expected = {
      x: 1040 / 2 - (box.x + box.width / 2) * 1,
      y: 700 / 2 - (box.y + box.height / 2) * 1,
      zoom: 1,
    };

    if (registered.current === null) {
      throw new Error("flush was never registered");
    }
    const flushed = registered.current();
    if (flushed === null) throw new Error("flush returned null mid-pan");

    // Anti-vacuity: a real move away from the neutral mount camera, not a
    // coincidence of `expected` happening to also be neutral.
    expect(expected).not.toEqual({ x: 0, y: 0, zoom: 1 });
    expect(flushed.x).toBeCloseTo(expected.x, 6);
    expect(flushed.y).toBeCloseTo(expected.y, 6);
    expect(flushed.zoom).toBeCloseTo(expected.zoom, 6);
  });

  it("re-centers an in-flight pan's destination when the viewport resizes under it (Finding 9)", async () => {
    // A Find pick opens the transient detail panel AND requests a pan
    // in the same handler, but the panel steals width from the flex row a
    // frame later - so the pan resolves against the wider pre-panel box and
    // the frozen destination centres the agent where the narrowed floor no
    // longer reaches. The resize shifts the in-flight pan's
    // destination by half the size delta on `setViewport`, keeping the same
    // focus centred in the new box. Read back through the same
    // `onRegisterFlush` flush, since it answers
    // an in-flight `persistOnArrival` pan's destination directly.
    const { step } = installCanvas();
    const registered: {
      current: (() => CommGraphTileCamera | null) | null;
    } = { current: null };
    const captureFlush = (
      take: (() => CommGraphTileCamera | null) | null,
    ): void => {
      registered.current = take;
    };
    render(
      withQueryClient(
        officeElement(new Set([ORCHESTRATOR.id, REVIEWER.id]), STATIC_OFFICE, {
          // Non-neutral: auto-fit stays off, so nothing but the pan and the
          // resize below ever touches the camera.
          view: { ...OFFICE_VIEW, x: 1 },
          onRegisterFlush: captureFlush,
        }),
      ),
    );
    setIntersecting(true);
    step();

    await act(async () => {
      await latestFindAdapter().search({
        requestId: 302,
        query: "Orchestrator",
        matchCase: false,
      });
    });
    await act(async () => {
      await latestFindAdapter().next();
    });
    // ONE frame: the pan is now active, progress 0 - in flight, nowhere near
    // arrived, exactly the window the detail panel's own resize lands in.
    step();

    if (registered.current === null) {
      throw new Error("flush was never registered");
    }
    const beforeResize = registered.current();
    if (beforeResize === null) {
      throw new Error("flush returned null before resize - no active pan");
    }

    // The detail panel opening: installCanvas's stubbed box narrows from
    // 1040 to 800 (height unchanged), the shape a side panel taking width
    // from the flex row reports.
    setCanvasSize({ width: 800, height: 700 });

    const afterResize = registered.current();
    if (afterResize === null) {
      throw new Error("flush returned null after resize - pan dropped");
    }

    // Anti-vacuity: a real width change, or the shift below is trivially 0
    // regardless of whether the fix runs.
    expect(800).not.toBe(1040);
    expect(afterResize.x).toBeCloseTo(beforeResize.x + (800 - 1040) / 2, 6);
    // Height did not change, so the y endpoint is untouched.
    expect(afterResize.y).toBeCloseTo(beforeResize.y, 6);
    expect(afterResize.zoom).toBeCloseTo(beforeResize.zoom, 6);
  });

  it("re-centers against the last NONZERO viewport when a resized restore follows a hide (Finding 13)", async () => {
    // Comparing against the IMMEDIATELY
    // PREVIOUS viewport - but a hidden tile's resize callback reports 0x0, so
    // a hide followed by a resized restore saw `prev` as zero, the guard
    // failed, and the pan resumed against its pre-hide endpoint even though
    // the box came back at a different size. Tracking the last NONZERO
    // viewport (`lastMeasuredViewport`) fixes it: the restore recentres
    // against the PRE-HIDE size, not the immediate (zero) previous one.
    const { step } = installCanvas();
    const registered: {
      current: (() => CommGraphTileCamera | null) | null;
    } = { current: null };
    const captureFlush = (
      take: (() => CommGraphTileCamera | null) | null,
    ): void => {
      registered.current = take;
    };
    render(
      withQueryClient(
        officeElement(new Set([ORCHESTRATOR.id, REVIEWER.id]), STATIC_OFFICE, {
          view: { ...OFFICE_VIEW, x: 1 },
          onRegisterFlush: captureFlush,
        }),
      ),
    );
    setIntersecting(true);
    step();

    await act(async () => {
      await latestFindAdapter().search({
        requestId: 201,
        query: "Orchestrator",
        matchCase: false,
      });
    });
    await act(async () => {
      await latestFindAdapter().next();
    });
    step();

    if (registered.current === null) {
      throw new Error("flush was never registered");
    }
    const beforeHide = registered.current();
    if (beforeHide === null) {
      throw new Error("flush returned null before hide - no active pan");
    }

    // The tile is hidden: installCanvas's stubbed box collapses to 0x0, the
    // shape a `display:none` resize callback reports. A degenerate box is
    // not one to centre in, so this must not move the destination at all.
    setCanvasSize({ width: 0, height: 0 });
    const afterHide = registered.current();
    if (afterHide === null) {
      throw new Error("flush returned null while hidden - pan dropped");
    }
    expect(afterHide.x).toBeCloseTo(beforeHide.x, 6);
    expect(afterHide.y).toBeCloseTo(beforeHide.y, 6);

    // The tile returns at a DIFFERENT size than it had before the hide
    // (1040 -> 700, narrower still than the pre-hide box) - the restore a
    // pane resize during a hide would report.
    setCanvasSize({ width: 700, height: 700 });
    const afterRestore = registered.current();
    if (afterRestore === null) {
      throw new Error("flush returned null after restore - pan dropped");
    }

    // Anti-vacuity: a real size change from the PRE-HIDE box, or the shift
    // below is trivially 0 regardless of whether the fix runs.
    expect(700).not.toBe(1040);
    expect(afterRestore.x).toBeCloseTo(beforeHide.x + (700 - 1040) / 2, 6);
    expect(afterRestore.y).toBeCloseTo(beforeHide.y, 6);
    expect(afterRestore.zoom).toBeCloseTo(beforeHide.zoom, 6);
  });

  it("zooms about a real hovered agent on double-click, same as it does an empty floor (F6)", () => {
    const { step } = installCanvas();
    const frames = vi.spyOn(OfficeScene.prototype, "frame");
    render(
      withQueryClient(
        officeElement(new Set([ORCHESTRATOR.id, REVIEWER.id]), STATIC_OFFICE, {
          // A non-default view keeps auto-fit off, so the camera stays
          // exactly what was authored: a hit region's rect (sprite space)
          // can then be fed straight in as a screen coordinate, which an
          // auto-fitted camera would otherwise move out from under it.
          view: { ...OFFICE_VIEW, x: 1 },
        }),
      ),
    );
    setIntersecting(true);
    step();

    const hit = lastHitRegions(frames).find(
      (r) => r.agentId === ORCHESTRATOR.id,
    );
    if (hit === undefined) throw new Error("no real agent hit region");
    const canvas = screen.getByRole("img", {
      name: "Office view of the communication graph",
    });
    const x = hit.rect.x + hit.rect.width / 2 + 1;
    const y = hit.rect.y + hit.rect.height / 2;
    fireEvent.pointerMove(canvas, { clientX: x, clientY: y });
    const trigger = screen.getByTestId(
      `comm-graph-office-hover-trigger-${ORCHESTRATOR.id}`,
    );

    fireEvent.doubleClick(trigger, { clientX: x, clientY: y });
    step();

    const afterAgent = lastFramedRect(frames);
    // The same zoom-in a double-click over empty floor performs - the
    // hover trigger sits ON the floor, not ahead of its gesture.
    expect(afterAgent?.width).toBeCloseTo(1040 / 1.25);
  });

  it.each([
    ["no model", null, null],
    ["a large model", "claude-opus-4-5", "· large model"],
    ["a model no size marker names", "house-model-7", "· medium model"],
  ])(
    "reads the hovered agent's size class from %s",
    (_label, model, modelWord) => {
      vi.mocked(AgentHoverTooltip).mockImplementation((props) => (
        <>
          {props.trigger}
          {props.extraContent}
        </>
      ));
      try {
        const { step } = installCanvas();
        const frames = vi.spyOn(OfficeScene.prototype, "frame");
        render(
          withQueryClient(
            officeElement(
              new Set([ORCHESTRATOR.id, REVIEWER.id]),
              STATIC_OFFICE,
              {
                agents: [{ ...ORCHESTRATOR, model }, REVIEWER],
                view: { ...OFFICE_VIEW, x: 1 },
              },
            ),
          ),
        );
        setIntersecting(true);
        step();
        const hit = lastHitRegions(frames).find(
          (r) => r.agentId === ORCHESTRATOR.id,
        );
        if (hit === undefined) throw new Error("no real agent hit region");
        fireEvent.pointerMove(
          screen.getByRole("img", {
            name: "Office view of the communication graph",
          }),
          {
            clientX: hit.rect.x + hit.rect.width / 2 + 1,
            clientY: hit.rect.y + hit.rect.height / 2,
          },
        );
        fireEvent.focus(
          screen.getByTestId(
            `comm-graph-office-hover-trigger-${ORCHESTRATOR.id}`,
          ),
        );

        const line = screen.getByTestId(
          "comm-graph-office-hover-supplement",
        ).textContent;
        if (modelWord === null) expect(line).not.toContain("model");
        else expect(line).toContain(modelWord);
      } finally {
        vi.mocked(AgentHoverTooltip).mockImplementation(
          AGENT_HOVER_TOOLTIP_TRIGGER_ONLY,
        );
      }
    },
  );

  /**
   * Compare both targets from the same starting camera in separate renders.
   * Sharing a render compounds the 1.25× zoom and can hide a missed agent
   * gesture.
   */
  function worldWidthAfterDoubleClick(target: "empty" | "agent"): number {
    const { step } = installCanvas();
    const frames = vi.spyOn(OfficeScene.prototype, "frame");
    render(
      withQueryClient(
        officeElement(new Set([ORCHESTRATOR.id, REVIEWER.id]), STATIC_OFFICE, {
          view: { ...OFFICE_VIEW, x: 1 },
        }),
      ),
    );
    setIntersecting(true);
    step();
    const canvas = screen.getByRole("img", {
      name: "Office view of the communication graph",
    });
    if (target === "empty") {
      fireEvent.doubleClick(canvas, { clientX: 900, clientY: 600 });
    } else {
      const hit = lastHitRegions(frames).find(
        (r) => r.agentId === ORCHESTRATOR.id,
      );
      if (hit === undefined) throw new Error("no real agent hit region");
      const x = hit.rect.x + hit.rect.width / 2 + 1;
      const y = hit.rect.y + hit.rect.height / 2;
      fireEvent.pointerMove(canvas, { clientX: x, clientY: y });
      const trigger = screen.getByTestId(
        `comm-graph-office-hover-trigger-${ORCHESTRATOR.id}`,
      );
      fireEvent.doubleClick(trigger, { clientX: x, clientY: y });
    }
    step();
    const after = lastFramedRect(frames);
    if (after === null) throw new Error("no frame");
    const width = after.width;
    cleanup();
    // Only what THIS call's `installCanvas()` stubbed (the 2d context, the
    // bounding rect, `OfficeScene.prototype.frame`) - never the outer
    // `beforeEach`'s `IntersectionObserver` stub, which the second render
    // still needs. `vi.unstubAllGlobals()` would take that down too.
    vi.restoreAllMocks();
    return width;
  }

  it("zooms the agent hit target and the empty floor by the same amount (F6)", () => {
    const emptyWidth = worldWidthAfterDoubleClick("empty");
    const agentWidth = worldWidthAfterDoubleClick("agent");

    // Parity is the claim - each against the OTHER, not just each against
    // the bare constant, which a compounded double zoom would satisfy too.
    expect(agentWidth).toBeCloseTo(emptyWidth);
    expect(agentWidth).toBeCloseTo(1040 / 1.25);
  });

  it("pans a Find match into view through the seat book, not the viewport-culled hit regions (Find off-screen)", async () => {
    // `search` matches by name, off a 309-agent fixture, with the camera
    // pinned far from every seat so the target starts with no hit region at
    // all.
    const { step } = installCanvas();
    const frames = vi.spyOn(OfficeScene.prototype, "frame");
    const fixture = makeTestEpic("triage", 309, 1);
    const agents = fixture.agents.map(canvasAgent);
    const target = agents.at(-1);
    if (target === undefined) throw new Error("fixture empty");
    render(
      withQueryClient(
        officeElement(new Set(agents.map((a) => a.id)), STATIC_OFFICE, {
          agents,
          view: { ...OFFICE_VIEW, x: -10000, y: -10000 },
        }),
      ),
    );
    setIntersecting(true);
    step();

    // Off screen before the search: absent from the real drawn frame's hit
    // regions, the same box the OLD `frameMatches` read its bounds from.
    expect(
      lastHitRegions(frames).some((region) => region.agentId === target.id),
    ).toBe(false);

    await act(async () => {
      await latestFindAdapter().search({
        requestId: 1,
        query: target.name,
        matchCase: false,
      });
    });
    for (let index = 0; index < 6; index += 1) step();

    // On screen after: the real animation loop actually carried the camera
    // to the seat book's location for an agent that never had a hit region
    // to read a bound from.
    expect(
      lastHitRegions(frames).some((region) => region.agentId === target.id),
    ).toBe(true);
  });
});

/**
 * jsdom has no text shaping. Model a 0.6em monospace advance plus letter
 * spacing. A plate tracked at 0.08em is about 13% wider than a tag at the same
 * font size, so character counts alone cannot select the board layout.
 */
const MONOSPACE_ADVANCE_EM = 0.6;

/** The face's em size in CSS pixels, as the caller set it. */
function modelledFontPx(font: string): number {
  const px = /(\d+(?:\.\d+)?)px/.exec(font);
  return px === null ? 10 : Number(px[1]);
}

function modelledTextWidth(
  text: string,
  font: string,
  letterSpacing: string,
): number {
  const tracking = /(-?\d+(?:\.\d+)?)em/.exec(letterSpacing);
  const spacing = tracking === null ? 0 : Number(tracking[1]);
  return text.length * modelledFontPx(font) * (MONOSPACE_ADVANCE_EM + spacing);
}

/**
 * Raw input for the transform stepper. The matrix in {@link RecordedCall} is
 * derived while processing these calls.
 */
interface CanvasCall {
  readonly method: string;
  readonly args: ReadonlyArray<unknown>;
}

/**
 * Canvas 2D current transform as `[a, b, c, d, e, f]`.
 *
 * `x' = a*x + c*y + e`, `y' = b*x + d*y + f`. Identity is
 * `[1, 0, 0, 1, 0, 0]`. Screen-space chrome is `[dpr, 0, 0, dpr, 0, 0]`;
 * the camera's world transform is `[dpr*zoom, 0, 0, dpr*zoom, dpr*x, dpr*y]`.
 */
type CanvasTransform = readonly [
  number,
  number,
  number,
  number,
  number,
  number,
];

const CANVAS_IDENTITY: CanvasTransform = [1, 0, 0, 1, 0, 0];

function multiplyCanvasTransform(
  left: CanvasTransform,
  right: CanvasTransform,
): CanvasTransform {
  const [a, b, c, d, e, f] = left;
  const [a2, b2, c2, d2, e2, f2] = right;
  return [
    a * a2 + c * b2,
    b * a2 + d * b2,
    a * c2 + c * d2,
    b * c2 + d * d2,
    a * e2 + c * f2 + e,
    b * e2 + d * f2 + f,
  ];
}

function applyCanvasTransform(
  transform: CanvasTransform,
  x: number,
  y: number,
): { readonly x: number; readonly y: number } {
  return {
    x: transform[0] * x + transform[2] * y + transform[4],
    y: transform[1] * x + transform[3] * y + transform[5],
  };
}

function sixNumberTransform(
  args: ReadonlyArray<unknown>,
): CanvasTransform | null {
  if (args.length < 6) return null;
  const a = args[0];
  const b = args[1];
  const c = args[2];
  const d = args[3];
  const e = args[4];
  const f = args[5];
  if (
    typeof a !== "number" ||
    typeof b !== "number" ||
    typeof c !== "number" ||
    typeof d !== "number" ||
    typeof e !== "number" ||
    typeof f !== "number"
  ) {
    return null;
  }
  return [a, b, c, d, e, f];
}

/**
 * List every method that changes transform state. Reject unsupported operations
 * and argument shapes so replay cannot silently keep a stale matrix. See {@link
 * stepCanvasTransform} for why reset is refused.
 */
const TRANSFORM_AFFECTING_METHODS: ReadonlySet<string> = new Set([
  "save",
  "restore",
  "setTransform",
  "resetTransform",
  "scale",
  "translate",
  "transform",
  "rotate",
  "reset",
]);

/** The six numbers a matrix op was called with, or a throw naming the op. */
function requiredTransformArgs(call: CanvasCall): CanvasTransform {
  const six = sixNumberTransform(call.args);
  if (six !== null) return six;
  // Reject the valid DOMMatrix overload until it is modeled. A reader limited
  // to own properties could miss prototype getters and replay a real matrix as
  // identity.
  throw new Error(
    `stepCanvasTransform: ${call.method} was not called with six numbers ` +
      "(the DOMMatrix form is not modelled)",
  );
}

/** Two numeric arguments, or a throw naming the op that wanted them. */
function requiredNumberPair(call: CanvasCall): readonly [number, number] {
  const first = call.args[0];
  const second = call.args[1];
  if (typeof first !== "number" || typeof second !== "number") {
    throw new Error(`stepCanvasTransform: ${call.method} needs two numbers`);
  }
  return [first, second];
}

/**
 * The ops that COMPOSE with the matrix already in force, rather than
 * replacing it - which is what a real context does with each of them.
 */
function composeCanvasTransform(
  current: CanvasTransform,
  call: CanvasCall,
): CanvasTransform {
  if (call.method === "scale") {
    const [sx, sy] = requiredNumberPair(call);
    return multiplyCanvasTransform(current, [sx, 0, 0, sy, 0, 0]);
  }
  if (call.method === "translate") {
    const [tx, ty] = requiredNumberPair(call);
    return multiplyCanvasTransform(current, [1, 0, 0, 1, tx, ty]);
  }
  if (call.method === "rotate") {
    const radians = call.args[0];
    if (typeof radians !== "number") {
      throw new Error("stepCanvasTransform: rotate needs a number");
    }
    const cos = Math.cos(radians);
    const sin = Math.sin(radians);
    return multiplyCanvasTransform(current, [cos, sin, -sin, cos, 0, 0]);
  }
  if (call.method === "transform") {
    return multiplyCanvasTransform(current, requiredTransformArgs(call));
  }
  if (TRANSFORM_AFFECTING_METHODS.has(call.method)) {
    throw new Error(
      `stepCanvasTransform models no rule for ${call.method}, which moves the CTM`,
    );
  }
  return current;
}

/**
 * Reject reset even though resetting the matrix and stack would be simple. It
 * also erases the bitmap. The recorder cannot reconstruct a raster, so keeping
 * earlier calls would falsely count erased paint.
 */
function stepCanvasTransform(
  current: CanvasTransform,
  stack: CanvasTransform[],
  call: CanvasCall,
): CanvasTransform {
  if (call.method === "save") {
    stack.push(current);
    return current;
  }
  if (call.method === "restore") {
    const previous = stack.pop();
    return previous ?? current;
  }
  if (call.method === "setTransform") return requiredTransformArgs(call);
  if (call.method === "resetTransform") return CANVAS_IDENTITY;
  return composeCanvasTransform(current, call);
}

/** A coordinate pair. In {@link RecordedCall.screen}, device pixels. */
interface Point2D {
  readonly x: number;
  readonly y: number;
}

/** An axis-aligned box, in whichever space the value that carries it names. */
interface ScreenBox {
  readonly left: number;
  readonly top: number;
  readonly width: number;
  readonly height: number;
}

/**
 * Screen coordinates are device pixels. Divide by devicePixelRatio for CSS
 * pixels. Keep points in argument order, expanding rectangles to four corners,
 * and scale lengths such as radii and maxWidth.
 */
interface CallGeometry {
  readonly points: ReadonlyArray<Point2D>;
  readonly lengths: ReadonlyArray<number>;
}

const NO_CALL_GEOMETRY: CallGeometry = { points: [], lengths: [] };

/**
 * Use screen for projected positions and sizes. Raw args preserve text, sprite
 * references, colors and arity. See {@link createRecordingContext}.
 */
interface RecordedCall extends CanvasCall {
  /** The CTM in force when this call was made - before it, for a matrix op. */
  readonly transform: CanvasTransform;
  /** `args`' coordinates, projected through {@link transform}. */
  readonly screen: CallGeometry;
}

/** Reads a call's coordinates IN ITS OWN SPACE, for the recorder to project. */
type CallGeometryReader = (call: CanvasCall) => CallGeometry;

/** One numeric argument, or a throw naming the slot that wanted one. */
function requiredCoordinate(call: CanvasCall, index: number): number {
  const value = call.args[index];
  if (typeof value !== "number" || !Number.isFinite(value)) {
    throw new Error(
      `recordCallGeometry: ${call.method} argument ${index} is ` +
        `${String(value)}, not a finite number, so the coordinate it is ` +
        "meant to carry cannot be projected",
    );
  }
  return value;
}

/** The coordinate pairs sitting at these argument index pairs. */
function coordinatesAt(
  call: CanvasCall,
  ...slots: ReadonlyArray<readonly [number, number]>
): ReadonlyArray<Point2D> {
  return slots.map(([xIndex, yIndex]) => ({
    x: requiredCoordinate(call, xIndex),
    y: requiredCoordinate(call, yIndex),
  }));
}

function pointGeometry(
  call: CanvasCall,
  ...slots: ReadonlyArray<readonly [number, number]>
): CallGeometry {
  return { points: coordinatesAt(call, ...slots), lengths: [] };
}

/**
 * Project all four corners in perimeter order. Under rotation or skew, an
 * origin and scaled size cannot reconstruct the shape. {@link screenBoxOf}
 * takes its bounding box.
 */
function rectGeometry(
  call: CanvasCall,
  /** The argument indices of `x`, `y`, `width` and `height`, in that order. */
  slots: readonly [number, number, number, number],
): CallGeometry {
  const x = requiredCoordinate(call, slots[0]);
  const y = requiredCoordinate(call, slots[1]);
  const width = requiredCoordinate(call, slots[2]);
  const height = requiredCoordinate(call, slots[3]);
  return {
    points: [
      { x, y },
      { x: x + width, y },
      { x: x + width, y: y + height },
      { x, y: y + height },
    ],
    lengths: [],
  };
}

const RECT_READER: CallGeometryReader = (call) =>
  rectGeometry(call, [0, 1, 2, 3]);

/** `fillText`/`strokeText`: the anchor, and `maxWidth` when it was passed. */
const TEXT_READER: CallGeometryReader = (call) => ({
  points: coordinatesAt(call, [1, 2]),
  lengths: call.args.length > 3 ? [requiredCoordinate(call, 3)] : [],
});

/** `arc`: the centre and the radius. The angles that follow are neither. */
const ARC_READER: CallGeometryReader = (call) => ({
  points: coordinatesAt(call, [0, 1]),
  lengths: [requiredCoordinate(call, 2)],
});

/** `arcTo`: the two tangent points, then the radius. */
const ARC_TO_READER: CallGeometryReader = (call) => ({
  points: coordinatesAt(call, [0, 1], [2, 3]),
  lengths: [requiredCoordinate(call, 4)],
});

/** `ellipse`: the centre, then both radii. The rotation is an angle. */
const ELLIPSE_READER: CallGeometryReader = (call) => ({
  points: coordinatesAt(call, [0, 1]),
  lengths: [requiredCoordinate(call, 2), requiredCoordinate(call, 3)],
});

/** `createRadialGradient`: a centre and a radius, twice over. */
const RADIAL_GRADIENT_READER: CallGeometryReader = (call) => ({
  points: coordinatesAt(call, [0, 1], [3, 4]),
  lengths: [requiredCoordinate(call, 2), requiredCoordinate(call, 5)],
});

/**
 * `roundRect`: the rect, plus a single numeric corner radius when one was
 * passed. The list-of-radii form is refused rather than guessed at - the
 * same call this file makes on the `DOMMatrix` form of `setTransform`.
 */
const ROUND_RECT_READER: CallGeometryReader = (call) => {
  const box = rectGeometry(call, [0, 1, 2, 3]);
  const radii = call.args[4];
  if (radii === undefined) return box;
  if (typeof radii === "number") {
    return { points: box.points, lengths: [radii] };
  }
  throw new Error(
    "recordCallGeometry: roundRect's list-of-radii form is not modelled",
  );
};

/**
 * `drawImage`, told apart by arity exactly as the API itself is.
 *
 * The nine-argument form's FIRST rect addresses the source image's own
 * pixels and is deliberately left alone; only the destination rect is on
 * this canvas.
 */
const DRAW_IMAGE_READER: CallGeometryReader = (call) => {
  if (call.args.length === 3) return pointGeometry(call, [1, 2]);
  if (call.args.length === 5) return rectGeometry(call, [1, 2, 3, 4]);
  if (call.args.length === 9) return rectGeometry(call, [5, 6, 7, 8]);
  throw new Error(
    `recordCallGeometry: drawImage took ${call.args.length} arguments, ` +
      "which is none of its three forms",
  );
};

/** This suite's own blit marker: `drawOfficeSprite(ref, at, theme)`. */
const OFFICE_SPRITE_READER: CallGeometryReader = (call) => {
  const at = call.args[1];
  if (typeof at !== "object" || at === null || !("x" in at) || !("y" in at)) {
    throw new Error(
      "recordCallGeometry: drawOfficeSprite was not given a point to blit at",
    );
  }
  const { x, y } = at;
  if (typeof x !== "number" || typeof y !== "number") {
    throw new Error(
      "recordCallGeometry: drawOfficeSprite's point is not numeric",
    );
  }
  return { points: [{ x, y }], lengths: [] };
};

/**
 * Classify every renderer method here, in {@link COORDINATE_FREE_METHODS} or in
 * {@link TRANSFORM_AFFECTING_METHODS}. Reject unknown methods so unmodeled
 * positions cannot pass as calls with no geometry.
 */
const CALL_GEOMETRY_READERS: ReadonlyMap<string, CallGeometryReader> = new Map([
  ["clearRect", RECT_READER],
  ["fillRect", RECT_READER],
  ["strokeRect", RECT_READER],
  ["rect", RECT_READER],
  ["roundRect", ROUND_RECT_READER],
  ["fillText", TEXT_READER],
  ["strokeText", TEXT_READER],
  ["moveTo", (call) => pointGeometry(call, [0, 1])],
  ["lineTo", (call) => pointGeometry(call, [0, 1])],
  ["quadraticCurveTo", (call) => pointGeometry(call, [0, 1], [2, 3])],
  ["bezierCurveTo", (call) => pointGeometry(call, [0, 1], [2, 3], [4, 5])],
  ["arc", ARC_READER],
  ["arcTo", ARC_TO_READER],
  ["ellipse", ELLIPSE_READER],
  ["drawImage", DRAW_IMAGE_READER],
  ["createLinearGradient", (call) => pointGeometry(call, [0, 1], [2, 3])],
  ["createRadialGradient", RADIAL_GRADIENT_READER],
  ["putImageData", (call) => pointGeometry(call, [1, 2])],
  ["getImageData", RECT_READER],
  ["drawOfficeSprite", OFFICE_SPRITE_READER],
]);

/**
 * The two methods the 2D spec EXEMPTS from the current transform: they
 * address the backing bitmap directly, so their coordinates are already
 * device pixels and projecting them would invent a displacement the browser
 * does not apply.
 */
const DEVICE_SPACE_METHODS: ReadonlySet<string> = new Set([
  "putImageData",
  "getImageData",
]);

/**
 * Methods that mark the canvas or move its state without naming a position.
 * Listed rather than assumed, so that the classification is total.
 */
const COORDINATE_FREE_METHODS: ReadonlySet<string> = new Set([
  "beginPath",
  "closePath",
  "fill",
  "stroke",
  "clip",
  "setLineDash",
  "getLineDash",
  "createImageData",
  "createPattern",
]);

/** How a property assignment is recorded: `set:fillStyle`, `set:font`. */
const RECORDED_PROPERTY_PREFIX = "set:";

/** Relative slack for the similarity tests: a part in a billion, not a pixel. */
const SIMILARITY_TOLERANCE = 1e-9;

/**
 * Finite matrices can still overflow in intermediate calculations. Check
 * derived values before comparison or division. NaN defeats ordered guards, and
 * Infinity can pass a lower bound, compare equal to another Infinity or produce
 * NaN in subsequent arithmetic.
 */
function requiredFiniteDerivation(
  value: number,
  what: string,
  method: string,
  transform: CanvasTransform,
): number {
  if (Number.isFinite(value)) return value;
  // Built only on the failing path: this runs for every recorded call.
  throw new Error(
    `recordCallGeometry: ${method}'s ${what} came out ${String(value)} ` +
      `under the CTM [${transform.join(", ")}]`,
  );
}

/**
 * A directionless length has one scale only for perpendicular columns of equal
 * norm, with zero handled separately. Compare relative to column size. At scale
 * 1e-5 an absolute tolerance of 1e-9 on area could admit parallel columns.
 * Check derived values even with a finite matrix.
 */
function similarityScaleOf(transform: CanvasTransform, method: string): number {
  const [a, b, c, d] = transform;
  // Normalize by the largest component before computing norms. Even
  // hypot(MAX_VALUE, MAX_VALUE) overflows, so comparing unscaled norms can
  // mistake two infinities for equal lengths. Restore the scale last.
  const largestComponent = Math.max(
    Math.abs(a),
    Math.abs(b),
    Math.abs(c),
    Math.abs(d),
  );
  // Zero has no reference magnitude for relative checks. Its true length scale
  // is zero. tagBoxesFrom rejects invisible results by area.
  if (largestComponent === 0) return 0;
  const derived = (value: number, what: string): number =>
    requiredFiniteDerivation(value, what, method, transform);
  const firstColumn = derived(
    Math.hypot(a / largestComponent, b / largestComponent),
    "first column norm",
  );
  const secondColumn = derived(
    Math.hypot(c / largestComponent, d / largestComponent),
    "second column norm",
  );
  const largestColumn = Math.max(firstColumn, secondColumn);
  if (
    Math.abs(firstColumn - secondColumn) >
    SIMILARITY_TOLERANCE * largestColumn
  ) {
    throw new Error(
      `recordCallGeometry: ${method} carries a length under a CTM whose ` +
        `columns have different norms (${firstColumn} and ${secondColumn}, ` +
        `relative to its largest component ${largestComponent}); a length ` +
        "under a non-uniform transform is not modelled",
    );
  }
  // Perpendicular unit columns span area one. The absolute determinant catches
  // both shear and collapse without multiplying raw norms, whose product
  // underflows at scale 1e-200. After normalization the larger norm lies in [1,
  // √2]. The preceding relative check keeps the other within a billionth of it,
  // so both divisors are positive. Check the resulting span for finiteness.
  const spanned = derived(
    Math.abs(
      (a / largestComponent / firstColumn) *
        (d / largestComponent / secondColumn) -
        (b / largestComponent / firstColumn) *
          (c / largestComponent / secondColumn),
    ),
    "unit column span",
  );
  if (1 - spanned > SIMILARITY_TOLERANCE) {
    throw new Error(
      `recordCallGeometry: ${method} carries a length under a CTM that is ` +
        `not a similarity: its unit columns span ${spanned} of the 1 that ` +
        "two perpendicular columns would. A shear scales a length by which " +
        "way it points, and a collapse leaves it no area at all; neither is " +
        "modelled",
    );
  }
  // Check again when restoring magnitude. A MAX_VALUE diagonal fits but
  // orthogonal columns of length √2 × MAX_VALUE overflow.
  return derived(firstColumn * largestComponent, "length scale");
}

/** A call's coordinates, on screen. See {@link CALL_GEOMETRY_READERS}. */
function projectCallGeometry(
  call: CanvasCall,
  transform: CanvasTransform,
): CallGeometry {
  const reader = CALL_GEOMETRY_READERS.get(call.method);
  if (reader === undefined) {
    if (
      call.method.startsWith(RECORDED_PROPERTY_PREFIX) ||
      TRANSFORM_AFFECTING_METHODS.has(call.method) ||
      COORDINATE_FREE_METHODS.has(call.method)
    ) {
      return NO_CALL_GEOMETRY;
    }
    throw new Error(
      `recordCallGeometry: ${call.method} is classified neither as a call ` +
        "that takes coordinates nor as one that does not. Give it a reader " +
        "in `CALL_GEOMETRY_READERS` or list it in `COORDINATE_FREE_METHODS`.",
    );
  }
  const geometry = reader(call);
  if (DEVICE_SPACE_METHODS.has(call.method)) return geometry;
  const scale =
    geometry.lengths.length === 0
      ? 1
      : similarityScaleOf(transform, call.method);
  // Projecting finite inputs can still overflow, so check the results here.
  return {
    points: geometry.points.map((point) => {
      const projected = applyCanvasTransform(transform, point.x, point.y);
      return {
        x: requiredFiniteDerivation(
          projected.x,
          "projected x",
          call.method,
          transform,
        ),
        y: requiredFiniteDerivation(
          projected.y,
          "projected y",
          call.method,
          transform,
        ),
      };
    }),
    lengths: geometry.lengths.map((length) =>
      requiredFiniteDerivation(
        length * scale,
        "scaled length",
        call.method,
        transform,
      ),
    ),
  };
}

/**
 * Reject calls without coordinates. Returning undefined could let two absent
 * anchors compare equal.
 */
function screenPointOf(call: RecordedCall): Point2D {
  const { points } = call.screen;
  if (points.length === 0) {
    throw new Error(
      `screenPointOf: ${call.method} carries no coordinates to read`,
    );
  }
  return points[0];
}

/** The bounding box, on screen, of every coordinate a call took. */
function screenBoxOf(call: RecordedCall): ScreenBox {
  const { points } = call.screen;
  if (points.length === 0) {
    throw new Error(
      `screenBoxOf: ${call.method} carries no coordinates to read`,
    );
  }
  const xs = points.map((point) => point.x);
  const ys = points.map((point) => point.y);
  const left = Math.min(...xs);
  const top = Math.min(...ys);
  return {
    left,
    top,
    width: Math.max(...xs) - left,
    height: Math.max(...ys) - top,
  };
}

/**
 * Undo the renderer’s DPR scaling to convert device pixels to CSS pixels.
 */
function cssOf(point: Point2D): Point2D {
  const dpr = window.devicePixelRatio || 1;
  return { x: point.x / dpr, y: point.y / dpr };
}

/** {@link screenBoxOf}, in CSS pixels. */
function cssBoxOf(call: RecordedCall): ScreenBox {
  const dpr = window.devicePixelRatio || 1;
  const box = screenBoxOf(call);
  return {
    left: box.left / dpr,
    top: box.top / dpr,
    width: box.width / dpr,
    height: box.height / dpr,
  };
}

/**
 * Whether this CTM is device-pixel-ratio scale and nothing else — no
 * camera zoom, no camera translation. That is the screen-space reset
 * `setTransform(dpr, 0, 0, dpr, 0, 0)`.
 */
function isDeviceScaleTransform(
  transform: CanvasTransform,
  dpr: number,
): boolean {
  return (
    transform[0] === dpr &&
    transform[1] === 0 &&
    transform[2] === 0 &&
    transform[3] === dpr &&
    transform[4] === 0 &&
    transform[5] === 0
  );
}

/**
 * Step each context’s matrix as calls arrive to avoid opt-in, linear replay for
 * every lookup.
 */
interface RecorderState {
  readonly calls: RecordedCall[];
  readonly matrixStack: CanvasTransform[];
  transform: CanvasTransform;
}

/**
 * The sprite spy records outside the proxy. Key by the actual context so each
 * marker uses the matrix of the context receiving the blit.
 */
const RECORDING_CONTEXTS = new WeakMap<object, RecorderState>();

/**
 * Stamp before stepping so a draw uses the current transform and setTransform
 * records the matrix it replaces.
 */
function recordCall(
  state: RecorderState,
  method: string,
  args: ReadonlyArray<unknown>,
): void {
  const call: CanvasCall = { method, args };
  const transform = state.transform;
  state.calls.push({
    method,
    args,
    transform,
    screen: projectCallGeometry(call, transform),
  });
  const next = stepCanvasTransform(transform, state.matrixStack, call);
  // Check every composed transform here. NaN defeats ordered comparisons for
  // column norms, span and area, so invalid tags could count as visible yet
  // never overlap.
  if (!next.every((value) => Number.isFinite(value))) {
    throw new Error(
      `stepCanvasTransform: ${method} left the CTM non-finite ` +
        `[${next.join(", ")}]`,
    );
  }
  state.transform = next;
}

/**
 * Record a sprite marker in paint order under the target context’s matrix.
 * Calling through would mix detached canvas operations into the same calls
 * array and record a fictitious blit.
 */
function recordDrawOfficeSprite(): MockInstance<
  typeof OfficePixelArt.drawOfficeSprite
> {
  const blitSpy = vi.spyOn(OfficePixelArt, "drawOfficeSprite");
  blitSpy.mockImplementation((ctx, ref, at, theme) => {
    const state = RECORDING_CONTEXTS.get(ctx);
    if (state === undefined) {
      throw new Error(
        "recordDrawOfficeSprite: this blit was issued on a context the suite " +
          "did not create, so there is no CTM to stamp its marker with",
      );
    }
    recordCall(state, "drawOfficeSprite", [ref, at, theme]);
  });
  return blitSpy;
}

/**
 * jsdom has no canvas backend. Record calls instead of pixels, supplying usable
 * measureText and createImageData results. Project positions and sizes by
 * default so a missing screen-space reset cannot hide behind unchanged raw
 * arguments. Read them through {@link screenPointOf} and {@link screenBoxOf}.
 * Keep args for text, sprites, colors, arity and explicit model-space checks.
 * Reject unknown methods and requests for points on coordinate-free calls.
 */
function createRecordingContext(calls: RecordedCall[]): unknown {
  const backing: Record<string, unknown> = {};
  // Restore the property bag so a plate’s 0.08em tracking cannot leak into
  // later name measurements. Restoring an empty stack does nothing, as in a
  // browser.
  const stack: Array<Record<string, unknown>> = [];
  // The MATRIX stack is a second one, deliberately: `save`/`restore` unwind
  // the property bag above and the CTM together, but they are different
  // state, and `stepCanvasTransform` owns the matrix half.
  const state: RecorderState = {
    calls,
    matrixStack: [],
    transform: CANVAS_IDENTITY,
  };
  const context = new Proxy(backing, {
    get(_target, prop) {
      if (typeof prop !== "string") return undefined;
      if (prop === "measureText") {
        // The recorder already stores every assignment, so the face a caller
        // set is readable straight off the backing object.
        return (text: string) => ({
          width: modelledTextWidth(
            text,
            typeof backing.font === "string" ? backing.font : "10px monospace",
            typeof backing.letterSpacing === "string"
              ? backing.letterSpacing
              : "0px",
          ),
        });
      }
      if (prop === "createImageData") {
        return (width: number, height: number) => ({
          data: new Uint8ClampedArray(width * height * 4),
          width,
          height,
        });
      }
      if (prop === "canvas") return document.createElement("canvas");
      if (prop === "save") {
        return (...args: ReadonlyArray<unknown>): void => {
          stack.push({ ...backing });
          recordCall(state, prop, args);
        };
      }
      if (prop === "restore") {
        return (...args: ReadonlyArray<unknown>): void => {
          const previous = stack.pop();
          if (previous !== undefined) {
            for (const key of Object.keys(backing)) delete backing[key];
            Object.assign(backing, previous);
          }
          recordCall(state, prop, args);
        };
      }
      return (...args: ReadonlyArray<unknown>): void => {
        recordCall(state, prop, args);
      };
    },
    set(_target, prop, value) {
      if (typeof prop === "string") {
        backing[prop] = value;
        recordCall(state, `${RECORDED_PROPERTY_PREFIX}${prop}`, [value]);
      }
      return true;
    },
  });
  RECORDING_CONTEXTS.set(context, state);
  return context;
}

/** Installs a `getContext` stub and returns its undo. */
function stubGetContext(factory: () => unknown): () => void {
  const original = Object.getOwnPropertyDescriptor(
    HTMLCanvasElement.prototype,
    "getContext",
  );
  Object.defineProperty(HTMLCanvasElement.prototype, "getContext", {
    configurable: true,
    value: factory,
  });
  return () => {
    if (original === undefined) {
      Reflect.deleteProperty(HTMLCanvasElement.prototype, "getContext");
      return;
    }
    Object.defineProperty(HTMLCanvasElement.prototype, "getContext", original);
  };
}

/**
 * Reject unclassified calls and missing coordinates so positions cannot escape
 * checks.
 */
describe("the recording context's geometry classification", () => {
  let calls: RecordedCall[] = [];
  let restoreGetContext: (() => void) | null = null;

  /** The recording context itself, through the seam the renderer gets it by. */
  function recordingContext(): CanvasRenderingContext2D {
    const context = document.createElement("canvas").getContext("2d");
    if (context === null) throw new Error("expected a recording context");
    return context;
  }

  beforeEach(() => {
    calls = [];
    restoreGetContext = stubGetContext(() => createRecordingContext(calls));
  });

  afterEach(() => {
    restoreGetContext?.();
    restoreGetContext = null;
  });

  it("refuses to record a context method no classification names", () => {
    // Keep a real unused method unclassified for this probe. If the office
    // starts drawing focus rings, classify drawFocusIfNeeded and choose another
    // method.
    const context = recordingContext();
    expect(() =>
      context.drawFocusIfNeeded(document.createElement("div")),
    ).toThrow(
      "drawFocusIfNeeded is classified neither as a call that takes " +
        "coordinates nor as one that does not",
    );
    // And nothing reached the stream: a call half-written before the throw
    // would carry exactly the unchecked geometry the throw exists to refuse.
    expect(calls).toEqual([]);
  });

  it("refuses to answer where a call with no coordinates landed", () => {
    const context = recordingContext();
    context.beginPath();
    const beginPath = calls.find((call) => call.method === "beginPath");
    if (beginPath === undefined) {
      throw new Error("expected a recorded beginPath");
    }
    // beginPath has no geometry. An undefined anchor could let two missing
    // values compare equal.
    expect(beginPath.screen.points).toEqual([]);
    expect(() => screenPointOf(beginPath)).toThrow(
      "beginPath carries no coordinates to read",
    );
  });
});

/**
 * The default view triggers auto-fit. Offset x to keep a predictable camera at
 * unit zoom.
 */
const FIXED_CAMERA_VIEW: CommGraphTileViewState = {
  x: 5,
  y: 0,
  zoom: 1,
  mode: "office",
  officeView: null,
  officeAutoView: null,
  officeAutoGeneration: null,
  officeCameraView: null,
  // See `OFFICE_VIEW`: the canvas reads the three fields above, never this one.
  officeCamera: null,
};

function officeElementWithView(
  officeView: OfficeView,
  visibleIds: ReadonlySet<string>,
  agents: ReadonlyArray<CommGraphAgentNode>,
  overrides: Partial<CommGraphOfficeCanvasProps>,
) {
  return (
    <CommGraphOfficeCanvas
      epicId="epic-1"
      tileInstanceId="comm-graph-instance-renderer"
      agents={agents}
      agentIds={visibleIds}
      position={null}
      events={[]}
      foreignEndOf={commGraphForeignEndAmong(visibleIds)}
      held={heldFeedOf({})}
      epicAgents={agents}
      placedEvents={[]}
      asOfEvents={[]}
      hosts={[]}
      initialHistoryCaughtUp={false}
      playing={false}
      pulse={null}
      pulseKey={null}
      modeToggle={null}
      notice={null}
      view={FIXED_CAMERA_VIEW}
      officeView={officeView}
      ready
      onRegisterFlush={vi.fn()}
      viewPicker={null}
      onCameraChange={vi.fn()}
      canJump={() => false}
      onJump={vi.fn()}
      canJumpToSender={() => false}
      onJumpToSender={vi.fn()}
      canJumpToCreated={() => false}
      onJumpToCreated={vi.fn()}
      openerOf={() => null}
      {...overrides}
    />
  );
}

const BOUNDING_RECT_STUB: DOMRect = {
  x: 0,
  y: 0,
  width: 1200,
  height: 800,
  top: 0,
  left: 0,
  right: 1200,
  bottom: 800,
  toJSON: () => ({}),
};

interface FillTextRecord {
  readonly text: string;
  /** The anchor in CSS pixels ON SCREEN, not the argument the caller passed. */
  readonly x: number;
  readonly y: number;
  readonly font: string;
  readonly letterSpacing: string;
  /**
   * CTM length scale in CSS pixels, usually 1 in screen space or the camera
   * zoom in world space. Scale the font’s glyph width along with the anchor.
   */
  readonly cssScale: number;
  readonly blockId: number;
}

/**
 * Replay save and restore in order to recover each label’s font and letter
 * spacing. Read anchors from projected screen geometry.
 */
function replayFillText(
  recordedCalls: ReadonlyArray<RecordedCall>,
): ReadonlyArray<FillTextRecord> {
  let font = "10px monospace";
  let letterSpacing = "0px";
  const stateStack: Array<{
    readonly font: string;
    readonly letterSpacing: string;
  }> = [];
  const blockStack: number[] = [];
  let nextBlockId = 0;
  const records: FillTextRecord[] = [];
  for (const call of recordedCalls) {
    if (call.method === "save") {
      stateStack.push({ font, letterSpacing });
      nextBlockId += 1;
      blockStack.push(nextBlockId);
      continue;
    }
    if (call.method === "restore") {
      const previous = stateStack.pop();
      if (previous !== undefined) {
        font = previous.font;
        letterSpacing = previous.letterSpacing;
      }
      blockStack.pop();
      continue;
    }
    if (call.method === "set:font" && typeof call.args[0] === "string") {
      font = call.args[0];
      continue;
    }
    if (
      call.method === "set:letterSpacing" &&
      typeof call.args[0] === "string"
    ) {
      letterSpacing = call.args[0];
      continue;
    }
    if (call.method === "fillText") {
      const [text] = call.args;
      if (typeof text === "string") {
        const dpr = window.devicePixelRatio || 1;
        const anchor = screenPointOf(call);
        records.push({
          text,
          x: anchor.x / dpr,
          y: anchor.y / dpr,
          font,
          letterSpacing,
          cssScale: similarityScaleOf(call.transform, call.method) / dpr,
          blockId: blockStack[blockStack.length - 1] ?? 0,
        });
      }
    }
  }
  return records;
}

interface TagBox {
  readonly left: number;
  readonly right: number;
  readonly y: number;
  /**
   * The em box's height in CSS pixels on screen. A tag box is otherwise a
   * span at a baseline, and a span cannot say whether anything was actually
   * covered - see {@link tagBoxesFrom}'s refusal.
   */
  readonly height: number;
  readonly text: string;
}

/**
 * Reject nonfinite box measurements before checking area and overlap. NaN can
 * bypass both guards and Infinity can pass a lower bound.
 */
function requiredFiniteTagNumber(
  value: number,
  what: string,
  text: string,
): number {
  if (Number.isFinite(value)) return value;
  throw new Error(
    `tagBoxesFrom: "${text}"'s ${what} came out ${String(value)}`,
  );
}

/**
 * Each tag uses four backing passes followed by the true anchor in one
 * save/restore block. Take its last fillText and exclude bold sign plates by
 * font. Deduplicate text and position across identical settling frames so tags
 * cannot collide with themselves. Use CSS pixels throughout, scaling glyphs by
 * the transform as well as projecting the anchor. A zero scale is valid
 * geometry, but counting its empty boxes would let invisible tags pass both
 * presence and strict overlap checks.
 */
function tagBoxesFrom(
  records: ReadonlyArray<FillTextRecord>,
): ReadonlyArray<TagBox> {
  const byBlock = new Map<number, FillTextRecord[]>();
  for (const record of records) {
    const list = byBlock.get(record.blockId);
    if (list === undefined) byBlock.set(record.blockId, [record]);
    else list.push(record);
  }
  const seen = new Set<string>();
  const boxes: TagBox[] = [];
  for (const list of byBlock.values()) {
    const last = list[list.length - 1];
    if (last.font.startsWith("bold ")) continue;
    const key = `${last.text}\0${last.x}\0${last.y}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const width = requiredFiniteTagNumber(
      modelledTextWidth(last.text, last.font, last.letterSpacing) *
        last.cssScale,
      "width",
      last.text,
    );
    const height = requiredFiniteTagNumber(
      modelledFontPx(last.font) * last.cssScale,
      "height",
      last.text,
    );
    if (width <= 0 || height <= 0) {
      throw new Error(
        `tagBoxesFrom: "${last.text}" was painted with no area on screen ` +
          `(${width} x ${height} CSS px), so no case can call it a tag that ` +
          "is there",
      );
    }
    boxes.push({
      left: requiredFiniteTagNumber(last.x - width / 2, "left", last.text),
      right: requiredFiniteTagNumber(last.x + width / 2, "right", last.text),
      y: last.y,
      height,
      text: last.text,
    });
  }
  return boxes;
}

/**
 * Require strict horizontal overlap and baseline separation at most
 * NAME_TAG_LINE_HEIGHT. Include the exact boundary to catch tags staggered down
 * one line as well as cubbies sharing a baseline.
 */
function collisions(boxes: ReadonlyArray<TagBox>): ReadonlyArray<string> {
  const sorted = [...boxes].sort(
    (leftBox, rightBox) =>
      leftBox.y - rightBox.y || leftBox.left - rightBox.left,
  );
  const violations: string[] = [];
  for (let i = 0; i < sorted.length; i += 1) {
    for (let j = i + 1; j < sorted.length; j += 1) {
      if (sorted[j].y - sorted[i].y > NAME_TAG_LINE_HEIGHT) break;
      if (
        sorted[i].left < sorted[j].right &&
        sorted[j].left < sorted[i].right
      ) {
        violations.push(
          `${sorted[i].text}@(${sorted[i].left.toFixed(1)}-${sorted[i].right.toFixed(1)},${sorted[i].y}) overlaps ${sorted[j].text}@(${sorted[j].left.toFixed(1)}-${sorted[j].right.toFixed(1)},${sorted[j].y})`,
        );
      }
    }
  }
  return violations;
}

describe("CommGraphOfficeCanvas fixups 1 and 2 - renderer projection, semantic zoom and board width (F5, F10, F11)", () => {
  let rafQueue: Array<{
    readonly id: number;
    readonly callback: FrameRequestCallback;
  }> = [];
  let nextRafId = 1;
  let canceledRafIds = new Set<number>();
  let calls: RecordedCall[] = [];
  let restoreGetContext: (() => void) | null = null;
  let frameClockMs = 0;

  /**
   * Advance past the 30fps interval on every step. Wall-clock timestamps can
   * repeat within a batch, causing the rate cap to skip frames.
   */
  function flushRaf(times: number): void {
    for (let step = 0; step < times; step += 1) {
      frameClockMs += OFFICE_FRAME_INTERVAL_MS + 1;
      const pending = rafQueue;
      rafQueue = [];
      act(() => {
        for (const queued of pending) {
          if (!canceledRafIds.has(queued.id)) queued.callback(frameClockMs);
        }
      });
    }
  }

  beforeEach(() => {
    activeObserverCallbacks = [];
    vi.stubGlobal("IntersectionObserver", ControllableIntersectionObserver);
    calls = [];
    rafQueue = [];
    canceledRafIds = new Set();
    nextRafId = 1;
    frameClockMs = 0;
    vi.stubGlobal("requestAnimationFrame", (cb: FrameRequestCallback) => {
      const id = nextRafId;
      nextRafId += 1;
      rafQueue.push({ id, callback: cb });
      return id;
    });
    vi.stubGlobal("cancelAnimationFrame", (id: number) => {
      canceledRafIds.add(id);
    });
    vi.spyOn(Element.prototype, "getBoundingClientRect").mockReturnValue(
      BOUNDING_RECT_STUB,
    );
    restoreGetContext = stubGetContext(() => createRecordingContext(calls));
  });

  afterEach(() => {
    cleanup();
    restoreGetContext?.();
    restoreGetContext = null;
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    useCommGraphTimelineStore.setState({ stateByEpicId: {} });
    useAppLocalNotificationsStore.getState().deactivateIdentity();
  });

  const RENDERER_BOUNDS: OfficeTileRect = {
    col: 0,
    row: 0,
    cols: 16,
    rows: 16,
  };

  function emptyFloor(): OfficeFloor {
    return {
      hostId: null,
      bounds: RENDERER_BOUNDS,
      doorTile: { col: 0, row: 0 },
      lobbyTile: { col: 0, row: 1 },
      receptionTile: { col: 0, row: 2 },
      receptionQueueTiles: [],
      queueFacing: "down",
      corridorTiles: [],
      clockTile: { col: 15, row: 0 },
      stairsTile: null,
      errandSpots: [],
      cafeteria: null,
      gameRoom: null,
      areaSigns: [],
      amenities: [],
      civic: [],
      road: null,
    };
  }

  function allWalkable(
    rows: number,
    cols: number,
  ): ReadonlyArray<ReadonlyArray<boolean>> {
    return Array.from({ length: rows }, () =>
      Array.from({ length: cols }, () => true),
    );
  }

  /** A projector that shifts every projected x by +2048px - the F5 recipe. */
  const SHIFTED_PROJECTOR_X = 2048;

  it("F5: carries the projected sign anchor to the board's label text, not raw tile math", () => {
    const boardSign: OfficeSign = {
      kind: "board",
      tile: { col: 2, row: 2 },
      widthTiles: 8,
      text: "",
      ownerAgentId: null,
      hostId: null,
      agentIds: [],
      civicRoomId: null,
    };
    const layout: OfficeLayout = {
      view: "floor",
      cols: 16,
      rows: 16,
      desks: new Map(),
      seats: new Map(),
      signs: [boardSign],
      rooms: [],
      floors: [emptyFloor()],
      doorTile: { col: 0, row: 0 },
      lobbyTile: { col: 0, row: 1 },
      props: [],
      walkable: allWalkable(16, 16),
      frozen: null,
      shiftFromPrevious: null,
      stable: true,
    };
    const view: OfficeView = {
      ...OFFICE_VIEWS.floor,
      plan: () => layout,
      // The hand-made board is the case's own, not one the Floor letters.
      redress: (held) => held,
      painter: {
        ...OFFICE_VIEWS.floor.painter,
        projector: () => ({
          project: (col: number, row: number) => ({
            x: SHIFTED_PROJECTOR_X + col * OFFICE_TILE,
            y: row * OFFICE_TILE,
          }),
          bounds: { x: 0, y: 0, width: 4096, height: 4096 },
          seatLift: () => 0,
        }),
      },
    };

    render(
      withQueryClient(officeElementWithView(view, new Set<string>(), [], {})),
    );
    setIntersecting(true);
    flushRaf(3);

    // Eight tiles give 128px, enough for the abbreviation but not the full
    // reading. A bare total would omit 0D. The recorded transform stays
    // attached to the selected call.
    const boardText = calls.find(
      (call) =>
        call.method === "fillText" &&
        typeof call.args[0] === "string" &&
        call.args[0].startsWith("0D"),
    );
    if (boardText === undefined) {
      throw new Error("expected the board's abbreviated roster on the canvas");
    }

    // Read the projected anchor. Only DPR scaling should remain after the
    // screen-space reset, which raw arguments cannot verify.
    const dpr = window.devicePixelRatio || 1;
    expect(
      isDeviceScaleTransform(boardText.transform, dpr),
      "board lettering is drawn in screen space",
    ).toBe(true);

    // At 1× with x=5, center eight tiles from column 2 after projecting the
    // 2048px offset. The result is 2048 + 2×16 + 8×16/2 + 5 = 2149 CSS px.
    expect(screenPointOf(boardText).x / dpr).toBe(2149);
  });

  it("F10: an unhovered, unselected, unmatched agent's name tag draws nothing at LOD 1", () => {
    const seat = {
      seatId: "h/0/worker",
      kind: "desk" as const,
      deskTile: { col: 4, row: 4 },
      chairTile: { col: 4, row: 5 },
      facing: "down" as const,
      hitTiles: { width: 1, height: 1 },
      hitBox: null,
      floorIndex: 0,
      roomId: null,
      hostId: null,
      manager: false,
      civicRoomId: null,
    };
    const layout: OfficeLayout = {
      view: "floor",
      cols: 16,
      rows: 16,
      desks: new Map([["worker", { ...seat, agentId: "worker" }]]),
      seats: new Map([["h/0/worker", seat]]),
      signs: [],
      rooms: [],
      floors: [emptyFloor()],
      doorTile: { col: 0, row: 0 },
      lobbyTile: { col: 0, row: 1 },
      props: [],
      walkable: allWalkable(16, 16),
      frozen: null,
      shiftFromPrevious: null,
      stable: true,
    };
    const view: OfficeView = { ...OFFICE_VIEWS.floor, plan: () => layout };
    const worker = agent("worker", "Worker");

    render(
      withQueryClient(
        officeElementWithView(view, new Set(["worker"]), [worker], {}),
      ),
    );
    setIntersecting(true);
    flushRaf(3);

    const nameTextCalls = calls.filter(
      (call) =>
        call.method === "fillText" &&
        typeof call.args[0] === "string" &&
        call.args[0].includes("Worker"),
    );
    // Required rule: at LOD 1, a name tag is drawn only for a hovered,
    // selected, or search-matched agent. This one is none of those, so it
    // must produce zero text calls; the unfixed renderer draws it regardless.
    expect(nameTextCalls).toHaveLength(0);
  });

  /** The same camera, zoomed past the 1.6 threshold into the close-up band. */
  const CLOSE_UP_CAMERA_VIEW: CommGraphTileViewState = {
    ...FIXED_CAMERA_VIEW,
    zoom: 2,
  };

  function seatAt(args: {
    readonly seatId: string;
    readonly col: number;
    readonly row: number;
    /**
     * Require an explicit width in tiles because it sets the seated tag’s fit
     * budget.
     */
    readonly width: number;
  }): OfficeSeat {
    return {
      seatId: args.seatId,
      kind: "desk",
      deskTile: { col: args.col, row: args.row },
      chairTile: { col: args.col, row: args.row + 1 },
      facing: "down",
      hitTiles: { width: args.width, height: 1 },
      hitBox: null,
      floorIndex: 0,
      roomId: null,
      hostId: null,
      manager: false,
      civicRoomId: null,
    };
  }

  /**
   * Place the chair far from the door so an agent revealed during playback
   * keeps walking through the sampled frames.
   */
  function walkInView(): OfficeView {
    const host = seatAt({ seatId: "h/0/host", col: 2, row: 2, width: 1 });
    const worker = seatAt({ seatId: "h/0/worker", col: 12, row: 12, width: 1 });
    const layout: OfficeLayout = {
      view: "floor",
      cols: 16,
      rows: 16,
      desks: new Map([
        ["host", { ...host, agentId: "host" }],
        ["worker", { ...worker, agentId: "worker" }],
      ]),
      seats: new Map([
        ["h/0/host", host],
        ["h/0/worker", worker],
      ]),
      signs: [],
      rooms: [],
      floors: [emptyFloor()],
      doorTile: { col: 0, row: 0 },
      lobbyTile: { col: 0, row: 1 },
      props: [],
      walkable: allWalkable(16, 16),
      frozen: null,
      shiftFromPrevious: null,
      stable: true,
    };
    return { ...OFFICE_VIEWS.floor, plan: () => layout };
  }

  // One shared first word, so a single query matches both and the seated one
  // becomes the control for the walking one.
  const HOST_AGENT = agent("host", "Alpha Sitter");
  const WALKER_AGENT = agent("worker", "Alpha Walker");

  /**
   * First sync seats everyone silently. Reveal the walker on the next commit
   * during playback to trigger a walk-in.
   */
  function renderWithWalker(args: {
    readonly view: OfficeView;
    readonly camera: CommGraphTileViewState;
  }): RenderResult {
    const { camera, view } = args;
    const rendered = render(
      withQueryClient(
        officeElementWithView(view, new Set(["host"]), [HOST_AGENT], {
          view: camera,
        }),
      ),
    );
    setIntersecting(true);
    flushRaf(2);
    rendered.rerender(
      withQueryClient(
        officeElementWithView(
          view,
          new Set(["host", "worker"]),
          [HOST_AGENT, WALKER_AGENT],
          { view: camera, playing: true },
        ),
      ),
    );
    flushRaf(3);
    return rendered;
  }

  /** Every string this frame actually painted. */
  function paintedText(): ReadonlyArray<string> {
    const painted: string[] = [];
    for (const call of calls) {
      if (call.method !== "fillText") continue;
      const [text] = call.args;
      if (typeof text === "string") painted.push(text);
    }
    return painted;
  }

  it("F10 fixture control: revealing an agent during playback really does leave it out of its chair", () => {
    // Replay both syncs in a parallel scene to verify the walk despite jsdom’s
    // lack of pixels.
    const view = walkInView();
    const scene = new OfficeScene(view, null);
    const both = [HOST_AGENT, WALKER_AGENT].map(officeAgentInput);
    const first = [officeAgentInput(HOST_AGENT)];
    function syncInput(args: {
      readonly agents: ReadonlyArray<OfficeAgentInput>;
      readonly ids: ReadonlySet<string>;
      readonly playing: boolean;
    }): OfficeSceneInput {
      return {
        agents: args.agents,

        visibleAgentIds: args.ids,
        statusById: new Map(),
        partition: shownOfficePopulation({
          agents: args.agents,
          namedAgentIds: busyAgentIds(new Map()),
        }),
        activityById: new Map(),
        viewport: { width: 1200, height: 800 },
        pulse: null,
        pulseKey: null,
        stepMs: BASE_STEP_MS,
        cursorMs: null,
        cursorEventId: null,
        clockMs: 0,
        openRequestsByReceiver: new Map(),
        playing: args.playing,
        reducedMotion: false,
        feedSettled: false,
      };
    }
    scene.sync(
      syncInput({ agents: first, ids: new Set(["host"]), playing: false }),
    );
    scene.sync(
      syncInput({
        agents: both,
        ids: new Set(["host", "worker"]),
        playing: true,
      }),
    );

    const away = scene.frame(2, WHOLE_WORLD).awayAgentIds;
    expect(away.has("worker")).toBe(true);
    expect(away.has("host")).toBe(false);
  });

  it("F10: names a SELECTED walker at LOD 1", () => {
    renderWithWalker({ view: walkInView(), camera: FIXED_CAMERA_VIEW });
    // The floor's own accessible list is how a reader opens an agent without
    // a pointer, and it is the same selection the pointer sets.
    act(() => {
      screen.getByTestId("comm-graph-office-agent-worker").click();
    });
    calls.length = 0;
    flushRaf(2);
    expect(paintedText()).toContain("Alpha Walker");
    // Without the LOD 1 guard the seated control would paint AS in its 16px
    // seat. The full name cannot fit, so checking its absence would prove
    // nothing.
    expect(paintedText()).not.toContain("AS");
  });

  it("F10: names a SEARCH-MATCHED walker at LOD 1", async () => {
    renderWithWalker({ view: walkInView(), camera: FIXED_CAMERA_VIEW });
    await act(async () => {
      await latestFindAdapter().search({
        requestId: 7,
        query: "alpha",
        matchCase: false,
      });
    });
    calls.length = 0;
    flushRaf(2);

    // Compare label counts, since Find can supply a missing name itself.
    // The sitter's 16px seat admits only AS. The walker has no seat limit.
    const walker = paintedText().filter((text) => text === "Alpha Walker");
    const sitter = paintedText().filter((text) => text === "AS");
    expect(sitter.length).toBeGreaterThan(0);
    expect(walker.length).toBe(sitter.length);
  });

  it("F10: names an ordinary walker at LOD 2", () => {
    renderWithWalker({ view: walkInView(), camera: CLOSE_UP_CAMERA_VIEW });
    calls.length = 0;
    flushRaf(2);

    // LOD 2 names everyone, isolating fit. The 32px seat fits Alpha but neither
    // the 72px full name nor a six-character prefix plus ellipsis. The walker
    // has no seat limit.
    const painted = paintedText();
    expect(painted).toContain("Alpha Walker");
    expect(painted).toContain("Alpha");
    expect(painted).not.toContain("Alpha Sitter");
  });

  const SIX_CHAR_FLOOR_CAMERA_VIEW: CommGraphTileViewState = {
    ...FIXED_CAMERA_VIEW,
    zoom: 2.5,
  };

  it("fixup 8: a name that cannot clear the six-character clip floor lands on initials, not a shorter clip", () => {
    // At zoom 2.5 everyone is named (LOD 2) and one tile allows 40px. Each
    // untracked glyph costs 6px. The 114px name and 66px first word miss. Six
    // kept characters plus an ellipsis cost 42px. Five would fit but violate
    // the minimum, leaving BQ at 12px.
    const seat = seatAt({ seatId: "h/0/floor-seat", col: 2, row: 2, width: 1 });
    const layout: OfficeLayout = {
      view: "floor",
      cols: 16,
      rows: 16,
      desks: new Map([["floor-seat", { ...seat, agentId: "floor-seat" }]]),
      seats: new Map([["h/0/floor-seat", seat]]),
      signs: [],
      rooms: [],
      floors: [emptyFloor()],
      doorTile: { col: 0, row: 0 },
      lobbyTile: { col: 0, row: 1 },
      props: [],
      walkable: allWalkable(16, 16),
      frozen: null,
      shiftFromPrevious: null,
      stable: true,
    };
    const view: OfficeView = { ...OFFICE_VIEWS.floor, plan: () => layout };
    const floorAgent = agent("floor-seat", "Bartholomew Quigley");
    render(
      withQueryClient(
        cloneElement(
          officeElementWithView(
            view,
            new Set(["floor-seat"]),
            [floorAgent],
            {},
          ),
          { view: SIX_CHAR_FLOOR_CAMERA_VIEW },
        ),
      ),
    );
    setIntersecting(true);
    flushRaf(2);

    const painted = paintedText();
    expect(painted).toContain("BQ");
    expect(painted).not.toContain("Barth…");
  });

  it("F11 fixup 7: names all five of a wide HQ board's hottest, spelt out rather than lettered to initials", () => {
    // Narrow HQ boards fall back to counts below the first-name option. Use 48
    // tiles (768px) so all five full names fit, including tracking and padding.
    const roster = ["a", "b", "c", "d", "e", "f"];
    const names = [
      "Alpha Build",
      "Beta Queue",
      "Gamma Store",
      "Delta Auth",
      "Epsilon Docs",
      "Zeta Idle",
    ];
    const hqBoard: OfficeSign = {
      kind: "hq-board",
      tile: { col: 2, row: 2 },
      widthTiles: 48,
      text: "",
      ownerAgentId: null,
      hostId: null,
      agentIds: roster,
      civicRoomId: null,
    };
    const layout: OfficeLayout = {
      view: "floor",
      cols: 64,
      rows: 64,
      desks: new Map(),
      seats: new Map(),
      signs: [hqBoard],
      rooms: [],
      floors: [emptyFloor()],
      doorTile: { col: 0, row: 0 },
      lobbyTile: { col: 0, row: 1 },
      props: [],
      walkable: allWalkable(64, 64),
      frozen: null,
      shiftFromPrevious: null,
      stable: true,
    };
    const view: OfficeView = { ...OFFICE_VIEWS.floor, plan: () => layout };
    const agents = roster.map((id, index) => agent(id, names[index]));

    render(
      withQueryClient(officeElementWithView(view, new Set(roster), agents, {})),
    );
    setIntersecting(true);
    flushRaf(3);

    // Found by the first word either way, so a failure prints the plate that
    // WAS painted rather than `undefined`.
    const plate = paintedText().find((text) => text.includes("ALPHA"));
    // Plates uppercase the five hottest names. Zeta Idle ranks sixth.
    expect(plate).toBe(
      "ALPHA BUILD · BETA QUEUE · GAMMA STORE · DELTA AUTH · EPSILON DOCS",
    );
    // And it fits. This canvas answers `measureText` in the face the caller
    // set, so a tracked bold 10px plate advances 6.8px a character: the
    // plate is 66*6.8 + 8 = 456.8px on a board 48 tiles * 16px * zoom 1 =
    // 768px wide.
    const measured = (plate?.length ?? 0) * 6.8 + 8;
    expect(measured).toBeLessThanOrEqual(48 * OFFICE_TILE);
  });

  it("F11: gives an HQ board a different summary than an ordinary board over the same roster", () => {
    const roster = ["a", "b", "c", "d", "e"];
    // Use eight tiles each. At two tiles both boards fall back to the same
    // total, hiding the difference.
    const ordinaryBoard: OfficeSign = {
      kind: "board",
      tile: { col: 2, row: 2 },
      widthTiles: 8,
      text: "",
      ownerAgentId: null,
      hostId: null,
      agentIds: roster,
      civicRoomId: null,
    };
    const hqBoard: OfficeSign = {
      kind: "hq-board",
      // Separate the boards vertically by eight rows. Side by side their plates
      // overlap and shared occupancy suppresses one, so the comparison would
      // lose a reading.
      tile: { col: 0, row: 10 },
      widthTiles: 8,
      text: "",
      ownerAgentId: null,
      hostId: null,
      agentIds: roster,
      civicRoomId: null,
    };
    const layout: OfficeLayout = {
      view: "floor",
      cols: 16,
      rows: 16,
      desks: new Map(),
      seats: new Map(),
      signs: [ordinaryBoard, hqBoard],
      rooms: [],
      floors: [emptyFloor()],
      doorTile: { col: 0, row: 0 },
      lobbyTile: { col: 0, row: 1 },
      props: [],
      walkable: allWalkable(16, 16),
      frozen: null,
      shiftFromPrevious: null,
      stable: true,
    };
    const view: OfficeView = { ...OFFICE_VIEWS.floor, plan: () => layout };
    const agents = roster.map((id) => agent(id, id));

    render(
      withQueryClient(officeElementWithView(view, new Set(roster), agents, {})),
    );
    setIntersecting(true);
    flushRaf(3);

    // Every sign plate is exactly one `fillText`, and at this zoom nothing
    // else writes text: name tags are suppressed at lod 1 for an agent that is
    // neither hovered, selected nor matched, and a single-floor building draws
    // no storey label. So these two strings ARE the two boards.
    const plateTexts = calls
      .filter((call) => call.method === "fillText")
      .map((call) => call.args[0])
      .filter((text): text is string => typeof text === "string");
    expect(plateTexts).toHaveLength(2);
    // HQ ranks the five hottest agents. Ordinary boards report activity
    // buckets.
    expect(plateTexts[0]).not.toBe(plateTexts[1]);
  });

  interface PaintedPlate {
    readonly text: unknown;
    /** Where the middle of the text stands, on screen. */
    readonly x: number;
    readonly boxWidth: number;
    /** The backing painted just before the text. */
    readonly box: ScreenBox | null;
    /** The arguments after the text and its place. */
    readonly limit: ReadonlyArray<unknown>;
  }

  /** Each sign's text with the box painted just before it. */
  function paintedPlates(): PaintedPlate[] {
    const plates: PaintedPlate[] = [];
    let box: ScreenBox | null = null;
    for (const call of calls) {
      if (call.method === "roundRect") box = cssBoxOf(call);
      if (call.method !== "fillText") continue;
      plates.push({
        text: call.args[0],
        x: cssOf(screenPointOf(call)).x,
        boxWidth: box?.width ?? 0,
        box,
        limit: call.args.slice(3),
      });
    }
    return plates;
  }

  describe("the head's board over the rooms of its storey", () => {
    const LEADS = ["a", "b", "c"].map((lead, index) =>
      officeMember(lead, "hq", 20 + index),
    );
    const SOLOS = solos("s", 4, 30);
    const REPORTS = ["a", "b", "c"].map((lead, index) =>
      officeMember(`${lead}1`, lead, 40 + index),
    );
    /** Who is there as the office opens, and after each arrival. */
    const ARRIVALS = [
      [HQ, LEADS[0]],
      [HQ, LEADS[0], ...SOLOS],
      [HQ, ...LEADS, ...SOLOS, ...REPORTS],
    ].map((people) => people.map(canvasAgent));
    /** A message to everybody, so that nobody is away from their desk. */
    function messagesTo(
      people: ReadonlyArray<CommGraphAgentNode>,
    ): ReadonlyArray<CommGraphEvent> {
      return people.map((person, index) => ({
        ...REQUEST_EVENT,
        id: index + 1,
        senderAgentId: HQ.id,
        receiverAgentId: person.id,
      }));
    }
    const ZOOMS = [0.7, 1.1, 1.8, 2.6, 4];

    interface PaintedSign {
      readonly entry: OfficeSignToDraw;
      /** The backing, on screen, or `null` where the sign was left out. */
      readonly box: ScreenBox | null;
    }

    /** Every sign the canvas is given that `keep` lets through, as painted. */
    function paintSigns(
      viewId: "building" | "towers",
      zoom: number,
      keep: (sign: OfficeSign) => boolean,
    ): ReadonlyArray<PaintedSign> {
      cleanup();
      calls.length = 0;
      const resolve = OfficeSigns.officeSignsToDraw;
      const spy = vi
        .spyOn(OfficeSigns, "officeSignsToDraw")
        .mockImplementation((args) =>
          resolve({ ...args, signs: args.signs.filter(keep) }),
        );
      const officeOf = (people: ReadonlyArray<CommGraphAgentNode>) => {
        const events = messagesTo(people);
        return withQueryClient(
          cloneElement(
            officeElementWithView(
              OFFICE_VIEWS[viewId],
              new Set(people.map((person) => person.id)),
              people,
              { events, placedEvents: events },
            ),
            { view: { ...FIXED_CAMERA_VIEW, zoom } },
          ),
        );
      };
      const [opening, ...arrivals] = ARRIVALS;
      const screen = render(officeOf(opening));
      setIntersecting(true);
      flushRaf(3);
      for (const people of arrivals) {
        calls.length = 0;
        screen.rerender(officeOf(people));
        flushRaf(3);
      }
      const last = spy.mock.results.at(-1);
      spy.mockRestore();
      if (last === undefined || last.type !== "return") {
        throw new Error("expected the canvas to resolve its signs");
      }
      const written = paintedPlates();
      return last.value.map((entry) => {
        const x =
          officeSignCenterX(entry) * zoom +
          FIXED_CAMERA_VIEW.x -
          entry.shiftLeftPx;
        const at = written.findIndex(
          (plate) =>
            plate.text === entry.text.toUpperCase() &&
            Math.abs(plate.x - x) < 0.001,
        );
        const box = at < 0 ? null : written[at].box;
        if (at >= 0) written.splice(at, 1);
        return { entry, box };
      });
    }

    const VIEWS = ["building", "towers"] as const;

    function everySign(): boolean {
      return true;
    }
    function isHeadBoard(sign: OfficeSign): boolean {
      return sign.kind === "hq-board";
    }
    function isNotHeadBoard(sign: OfficeSign): boolean {
      return sign.kind !== "hq-board";
    }

    function overlap(one: ScreenBox, other: ScreenBox): boolean {
      return (
        other.left + other.width - one.left > 0.001 &&
        one.left + one.width - other.left > 0.001 &&
        other.top + other.height - one.top > 0.001 &&
        one.top + one.height - other.top > 0.001
      );
    }

    function writtenBoxes(
      painted: ReadonlyArray<PaintedSign>,
    ): ReadonlyArray<ScreenBox> {
      return painted.flatMap(({ box }) => (box === null ? [] : [box]));
    }

    function headBoardOf(painted: ReadonlyArray<PaintedSign>): ScreenBox {
      const box = painted.find(({ entry }) => isHeadBoard(entry.sign))?.box;
      if (box === undefined || box === null) {
        throw new Error("expected the head's board to be written");
      }
      return box;
    }

    it.each(VIEWS)(
      "writes every board, every count and the head's board in %s, none over another",
      (viewId) => {
        for (const zoom of ZOOMS) {
          const painted = paintSigns(viewId, zoom, everySign);
          const owed = painted.filter(
            ({ entry }) =>
              entry.sign.kind === "board" ||
              entry.sign.kind === "hq-board" ||
              entry.sign.seatedAgentIds !== undefined,
          );
          const boxes = writtenBoxes(painted);
          const covered = boxes.filter((box, index) =>
            boxes.slice(index + 1).some((other) => overlap(box, other)),
          );

          expect(
            owed
              .filter(({ box }) => box === null)
              .map(({ entry }) => entry.text),
            `left out at ${zoom}`,
          ).toEqual([]);
          expect(covered, `overlapping at ${zoom}`).toEqual([]);
          expect(new Set(owed.map(({ entry }) => entry.sign.kind))).toEqual(
            new Set(["plate", "board", "hq-board"]),
          );
        }
      },
    );

    it.each([
      { viewId: "building", covered: [true, false] },
      { viewId: "towers", covered: [true] },
    ] as const)(
      "raises the head's board only where a room's sign is under it, in $viewId",
      ({ viewId, covered }) => {
        const seen = ZOOMS.map((zoom) => {
          const own = headBoardOf(paintSigns(viewId, zoom, isHeadBoard));
          const painted = paintSigns(viewId, zoom, everySign);
          const drawn = headBoardOf(painted);
          const under = writtenBoxes(
            painted.filter(({ entry }) => isNotHeadBoard(entry.sign)),
          ).some((box) => overlap(box, own));
          return {
            zoom,
            under,
            raised: own.top - drawn.top > 0.001,
            aside: drawn.left - own.left,
          };
        });

        expect(seen).toEqual(
          seen.map(({ zoom, under }) => ({
            zoom,
            under,
            raised: under,
            aside: 0,
          })),
        );
        expect(new Set(seen.map(({ under }) => under))).toEqual(
          new Set(covered),
        );
      },
    );

    it.each(VIEWS)(
      "leaves the rooms' signs where they stand without a head's board, in %s",
      (viewId) => {
        for (const zoom of ZOOMS) {
          const without = paintSigns(viewId, zoom, isNotHeadBoard);
          const painted = paintSigns(viewId, zoom, everySign);

          expect(
            painted
              .filter(({ entry }) => isNotHeadBoard(entry.sign))
              .map(({ box }) => box),
            `at ${zoom}`,
          ).toEqual(without.map(({ box }) => box));
        }
      },
    );
  });

  describe("a plate's count and a board wider than its tile", () => {
    const TEAM_OF_ELEVEN = Array.from(
      { length: 11 },
      (_unused, index) => `eleven-${index}`,
    );
    const PAIR = ["pair-0", "pair-1"];
    const HUNDRED = Array.from(
      { length: 100 },
      (_unused, index) => `hundred-${index}`,
    );

    /** A plate over `widthTiles` on its own row, owned by the first of them. */
    function plateOn(
      row: number,
      widthTiles: number,
      agentIds: ReadonlyArray<string>,
    ): OfficeSign {
      return {
        kind: "plate",
        tile: { col: 2, row },
        widthTiles,
        text: "Ada",
        ownerAgentId: agentIds[0],
        hostId: null,
        agentIds,
        civicRoomId: null,
        rungs: "name",
      };
    }

    const SIGNS: ReadonlyArray<OfficeSign> = [
      {
        ...plateOn(2, 2, TEAM_OF_ELEVEN),
        seatedAgentIds: TEAM_OF_ELEVEN.slice(1),
      },
      { ...plateOn(6, 2, PAIR), seatedAgentIds: PAIR },
      { ...plateOn(10, 6, PAIR), text: "Eve", ownerAgentId: PAIR[1] },
      { ...plateOn(14, 3, HUNDRED), boardTiles: 1 },
      {
        kind: "board",
        tile: { col: 5, row: 14 },
        widthTiles: 1,
        text: "",
        ownerAgentId: null,
        hostId: null,
        agentIds: HUNDRED,
        civicRoomId: null,
      },
    ];

    function paint(): ReadonlyArray<PaintedPlate> {
      const layout: OfficeLayout = {
        view: "floor",
        cols: 64,
        rows: 64,
        desks: new Map(),
        seats: new Map(),
        signs: SIGNS,
        rooms: [],
        floors: [emptyFloor()],
        doorTile: { col: 0, row: 0 },
        lobbyTile: { col: 0, row: 1 },
        props: [],
        walkable: allWalkable(64, 64),
        frozen: null,
        shiftFromPrevious: null,
        stable: true,
      };
      const everyone = [...TEAM_OF_ELEVEN, ...PAIR, ...HUNDRED];
      render(
        withQueryClient(
          officeElementWithView(
            { ...OFFICE_VIEWS.floor, plan: () => layout },
            new Set(everyone),
            everyone.map((id) => agent(id, id === PAIR[1] ? "Eve" : "Ada")),
            {},
          ),
        ),
      );
      setIntersecting(true);
      flushRaf(3);
      return paintedPlates();
    }

    /** Where the middle of a sign's own tiles is on screen, at this camera. */
    function middleOf(col: number, widthTiles: number): number {
      return (col + widthTiles / 2) * OFFICE_TILE + FIXED_CAMERA_VIEW.x;
    }

    /** A plate's face: bold 10px, tracked, with its padding. */
    function widthOf(text: string): number {
      return text.length * 6.8 + 8;
    }

    function platesSaying(text: string): ReadonlyArray<PaintedPlate> {
      return paint().filter((plate) => plate.text === text);
    }

    it("narrows a count wider than its desk into a box as wide as the desk", () => {
      const [plate] = platesSaying("10/11");

      expect(widthOf("10/11")).toBeGreaterThan(2 * OFFICE_TILE);
      expect(plate.boxWidth).toBeCloseTo(2 * OFFICE_TILE);
      // One pixel clear on each side.
      expect(plate.limit).toEqual([2 * OFFICE_TILE - 2]);
    });

    it("paints a count that fits as wide as its text", () => {
      const [plate] = platesSaying("2");

      expect(plate.boxWidth).toBeCloseTo(widthOf("2"));
    });

    it("sets no limit on the letters of a plate that only names", () => {
      const [plate] = platesSaying("EVE");

      expect(plate.limit).toEqual([]);
    });

    it("stands a board that needs more than its tile to the left, and the plate beside it with it", () => {
      const painted = paint();
      const [board] = painted.filter((plate) => plate.text === "100");
      const [beside] = painted.filter(
        (plate) => plate.text === "ADA" && plate.x < board.x,
      );
      const half = (widthOf("100") - OFFICE_TILE) / 2;

      expect(board.x).toBeCloseTo(middleOf(5, 1) - half);
      expect(beside.x).toBeCloseTo(middleOf(2, 3) - half);
    });
  });

  it("letters a civic sign with the scene's live occupancy, not the bare word", () => {
    // Close-up starts at 1.6. A nonzero count distinguishes live occupancy from
    // an empty tally.
    const epic = makeTestEpic("one-team", 12, 9);
    const live = epic.agents.filter((person) => !person.archived);
    // `.at` rather than `live[0]`, so the guard below is a real check: an
    // index read is typed non-optional here and the throw would be dead code.
    const crashed = live.at(0);
    if (crashed === undefined) throw new Error("expected a live agent");
    const nodes: CommGraphAgentNode[] = epic.agents.map((person) => ({
      id: person.id,
      kind: person.kind,
      name: person.name,
      hostId: person.hostId,
      parentId: person.parentId,
      harnessId: person.harnessId,
      model: person.model,
      archived: person.archived,
      archivedAt: person.archivedAt,
      createdAt: person.createdAt,
    }));
    const store = useAppLocalNotificationsStore.getState();
    store.activateIdentity("k4-civic-sign");
    store.upsert({
      id: "k4-civic-fail",
      originHostId: crashed.hostId,
      updatedAt: 1,
      readAt: null,
      kind: "stream.transport.error",
      sourceRef: crashed.id,
      payload: {
        kind: "chat",
        epicId: "epic-1",
        chatId: crashed.id,
      },
      message: "crash",
      detail: null,
    });

    render(
      withQueryClient(
        cloneElement(
          officeElementWithView(
            OFFICE_VIEWS.floor,
            new Set(live.map((person) => person.id)),
            nodes,
            {},
          ),
          {
            view: {
              ...FIXED_CAMERA_VIEW,
              zoom: OFFICE_LOD_CLOSEUP_ZOOM,
            },
          },
        ),
      ),
    );
    setIntersecting(true);
    flushRaf(4);

    const plate = paintedText().find((text) => text.startsWith("INFIRMARY"));
    expect(plate).toBeDefined();
    const match = /^INFIRMARY · (\d+) OF (\d+)$/.exec(plate ?? "");
    expect(match).not.toBeNull();
    if (match === null) return;
    const taken = Number(match[1]);
    const beds = Number(match[2]);
    expect(taken).toBeGreaterThan(0);
    expect(taken).toBeLessThan(beds);
  });

  /**
   * Feed projected corners through the painter override to exercise the canvas
   * quad branch. A correct isometric frame alone cannot prove the canvas fills
   * the region.
   */
  it("T5: paints a lod-0 quad drawable as one filled path, not a fillRect", () => {
    // An arbitrary, deliberately non-axis-aligned quadrilateral - if the
    // canvas silently fell back to treating this as a bounding box (as a
    // `block` would be), the traced path below would not match it.
    const quadPoints: readonly [
      OfficePoint,
      OfficePoint,
      OfficePoint,
      OfficePoint,
    ] = [
      { x: 120, y: 40 },
      { x: 168, y: 64 },
      { x: 120, y: 88 },
      { x: 72, y: 64 },
    ];
    const quadFill: OfficeBlockFill = "room";
    const quadDrawable: OfficeDrawable = {
      kind: "quad",
      points: quadPoints,
      fill: quadFill,
    };
    const layout: OfficeLayout = {
      view: "floor",
      cols: 16,
      rows: 16,
      desks: new Map(),
      seats: new Map(),
      signs: [],
      rooms: [],
      floors: [emptyFloor()],
      doorTile: { col: 0, row: 0 },
      lobbyTile: { col: 0, row: 1 },
      props: [],
      walkable: allWalkable(16, 16),
      frozen: null,
      shiftFromPrevious: null,
      stable: true,
    };
    const view: OfficeView = {
      ...OFFICE_VIEWS.floor,
      plan: () => layout,
      painter: {
        ...OFFICE_VIEWS.floor.painter,
        // The floor’s identity projector needs only blocks. Substitute an
        // isometric quad at LOD 0 and keep the real painter in other bands.
        floor: (
          floorLayout: OfficeLayout,
          tiles: OfficeTileRect,
          lod: OfficeLod,
        ) =>
          lod === 0
            ? [quadDrawable]
            : OFFICE_VIEWS.floor.painter.floor(floorLayout, tiles, lod),
      },
    };

    // Stay below 0.7 to reach the override. This zoom also sets the expected
    // screen corners.
    const QUAD_ZOOM = 0.5;
    render(
      withQueryClient(
        officeElementWithView(view, new Set<string>(), [], {
          view: { ...FIXED_CAMERA_VIEW, zoom: QUAD_ZOOM },
        }),
      ),
    );
    setIntersecting(true);
    flushRaf(3);

    // Anti-vacuity: a frame that drew nothing would leave this array empty
    // and every assertion below vacuously true.
    expect(calls.length).toBeGreaterThan(0);

    const drawCallIndex = calls.findIndex(
      (call) => call.method === "beginPath",
    );
    // `beginPath` is used only by the quad path and Find's ring/underline in
    // this frame; with no agents on screen and Find untouched, the block
    // map's own call is the one this frame can produce.
    expect(drawCallIndex).toBeGreaterThanOrEqual(0);
    const fillStyleBefore = [...calls]
      .slice(0, drawCallIndex)
      .reverse()
      .find((call) => call.method === "set:fillStyle");
    // `blockColor("room", palette)` resolves to `palette.wallLight` - proving
    // the fill the SCENE chose survives to the actual paint call, not just
    // that some path got filled.
    expect(fillStyleBefore?.args[0]).toBe(officePalette("light").wallLight);

    const traced = calls.slice(drawCallIndex, drawCallIndex + 6);
    expect(traced.map((call) => call.method)).toEqual([
      "beginPath",
      "moveTo",
      "lineTo",
      "lineTo",
      "lineTo",
      "closePath",
    ]);
    // Check the projected perimeter in order, starting with moveTo. Each CSS
    // point is the world point times zoom plus camera offset. Raw arguments
    // cannot verify the transform and a bounding box loses the corners.
    const dpr = window.devicePixelRatio || 1;
    const onScreen = (point: OfficePoint): Point2D => ({
      x: (point.x * QUAD_ZOOM + FIXED_CAMERA_VIEW.x) * dpr,
      y: (point.y * QUAD_ZOOM + FIXED_CAMERA_VIEW.y) * dpr,
    });
    expect(traced[1]?.screen.points).toEqual([onScreen(quadPoints[0])]);
    expect(traced[2]?.screen.points).toEqual([onScreen(quadPoints[1])]);
    expect(traced[3]?.screen.points).toEqual([onScreen(quadPoints[2])]);
    expect(traced[4]?.screen.points).toEqual([onScreen(quadPoints[3])]);
    const fillAfter = calls
      .slice(drawCallIndex)
      .find((call) => call.method === "fill" || call.method === "fillRect");
    // The close is followed by a `fill()` of the traced path - not a
    // `fillRect`, which is what a `block` drawable (or a canvas that fell
    // back to one) would call instead.
    expect(fillAfter?.method).toBe("fill");

    // Only the full-viewport background may use fillRect. The region needs its
    // actual corners.
    const rectCalls = calls.filter((call) => call.method === "fillRect");
    expect(rectCalls).toHaveLength(1);
    // The clear starts at the viewport's own origin ON SCREEN - it runs under
    // the frame-top screen-space reset, before the camera transform goes in,
    // so the camera's `x: 5` must not reach it.
    expect(screenBoxOf(rectCalls[0])).toMatchObject({ left: 0, top: 0 });
  });

  describe("CommGraphOfficeCanvas fixup 3 - N1 Find annotates an agent, not its parts", () => {
    /**
     * City agents have many hit regions. Use a unique name to count labels for
     * one agent. Agent 1 would also match Agent 10.
     */
    const ONLY_MATCH = "Quilfeather";
    /** Long enough that the ordinary tag truncates it; same first word. */
    const LONG_MATCH = "Quilfeather Zarrowmere";

    function realCity(name: string) {
      const fixture = makeTestEpic("one-team", 12, 9);
      const agents = fixture.agents.map(canvasAgent);
      const matched = { ...agents[0], name };
      return {
        agents: [matched, ...agents.slice(1)],
        matched,
        ids: new Set(agents.map((a) => a.id)),
      };
    }

    /** One `drawScreenLabel` is four backing passes plus one text pass. */
    const PASSES_PER_LABEL = 5;

    function renderCity(zoom: number, name: string) {
      const { agents, ids, matched } = realCity(name);
      render(
        withQueryClient(
          cloneElement(
            officeElementWithView(OFFICE_VIEWS.city, ids, agents, {}),
            { view: { ...FIXED_CAMERA_VIEW, zoom } },
          ),
        ),
      );
      setIntersecting(true);
      flushRaf(3);
      return matched;
    }

    async function findFor(query: string) {
      await act(async () => {
        await latestFindAdapter().search({
          requestId: 1,
          query,
          matchCase: false,
        });
      });
    }

    /**
     * Count full names and clipped prefixes so a clipped tag plus a full Find
     * label cannot pass as one. Match case to exclude uppercase room plates.
     */
    function namePaints(name: string): number {
      return paintedText().filter(
        (text) =>
          text === name ||
          (text.endsWith("…") && name.startsWith(text.slice(0, -1))),
      ).length;
    }

    it("paints a matched agent's name once, not once per hit region", async () => {
      const matched = renderCity(1, ONLY_MATCH);
      await findFor(matched.name);
      calls.length = 0;
      // ONE frame. Every count below is per frame, and a flush is a frame.
      flushRaf(1);

      // ONE label. The old path walked `frame.hitRegions` and drew a label for
      // every entry, which on a real City building is its roof, its windows,
      // its body and its seat backstop - thirty-two labels stacked four pixels
      // apart, 160 passes where ten are allowed.
      expect(namePaints(matched.name)).toBe(PASSES_PER_LABEL);
    });

    it("keeps one name when the ordinary tag TRUNCATES it", async () => {
      // A one-tile City seat at 1x yields initials. At 2.7x the 43.2px budget
      // fits the minimum seven-glyph clip (42px), so a duplicate full Find
      // label would be visible alongside it.
      const matched = renderCity(2.7, LONG_MATCH);
      await findFor(matched.name);
      calls.length = 0;
      flushRaf(1);

      expect(namePaints(matched.name)).toBe(PASSES_PER_LABEL);
      // And the one that survived is the tag's, fitted to its own seat -
      // not Find's untruncated copy over the top of it.
      const painted = paintedText().filter((text) => text.endsWith("…"));
      expect(painted).toContain("Quilfe…");
      expect(paintedText()).not.toContain(LONG_MATCH);
    });

    it("keeps one name on a matched agent whose anchor is moving", async () => {
      const matched = renderCity(1, ONLY_MATCH);
      await findFor(matched.name);

      // Several consecutive frames of a live office. A duplicate that tracks
      // the same anchor is invisible to a single still frame - both copies sit
      // on top of each other - so the count has to hold while the anchor moves.
      const anchors: number[] = [];
      for (let frame = 0; frame < 6; frame += 1) {
        calls.length = 0;
        flushRaf(1);
        expect(namePaints(matched.name)).toBe(PASSES_PER_LABEL);
        const painted = calls.find(
          (call) =>
            call.method === "fillText" &&
            typeof call.args[0] === "string" &&
            call.args[0].startsWith(ONLY_MATCH.slice(0, 6)),
        );
        // WHERE THE NAME LANDED, not the anchor asked for: a tag that tracked
        // a moving character while the camera cancelled the motion is a name
        // that never moved on screen, and only the projected point can say so.
        if (painted !== undefined) anchors.push(screenPointOf(painted).x);
      }
      // The office really did move under it, so the frames above were not six
      // copies of one still picture.
      expect(anchors.length).toBeGreaterThan(0);
      expect(new Set(anchors).size).toBeGreaterThan(1);
    });

    it("draws no Find name at overview, where the office draws no names at all", async () => {
      const matched = renderCity(0.5, ONLY_MATCH);
      await findFor(matched.name);
      calls.length = 0;
      flushRaf(1);

      // Overview bans name tags outright - a name there is a smear over a
      // five-pixel pip. Find used to print straight past that rule.
      expect(namePaints(matched.name)).toBe(0);
      // The ring is not a name and stays: at this zoom it is the only thing
      // that can say where the match is.
      const rings = calls.filter((call) => call.method === "strokeRect");
      expect(rings.length).toBeGreaterThan(0);
    });

    it("paints nothing for an empty match", async () => {
      const matched = renderCity(1, ONLY_MATCH);
      await findFor("no-such-agent-anywhere");
      calls.length = 0;
      flushRaf(1);

      // The control: unhovered, unselected and unmatched, this agent has no
      // name on the canvas at all, so the positive above is Find's doing.
      expect(namePaints(matched.name)).toBe(0);
    });

    it("rings a matched agent once over all of its parts", async () => {
      const matched = renderCity(1, ONLY_MATCH);
      await findFor(matched.name);
      calls.length = 0;
      flushRaf(1);

      // One ring an agent, not one a part. F4's regions are untouched - the
      // pointer still resolves to whichever part was clicked - but an agent is
      // annotated as the one thing a reader is looking for.
      const rings = calls.filter((call) => call.method === "strokeRect");
      expect(rings).toHaveLength(1);
    });
  });

  /**
   * Find should name the agent whose tag is dropped and skip those already
   * named. The sampled real layouts space desks too far apart to force this
   * collision. Use a hand-built floor with one-tile pitch and real rendering,
   * layout and Find.
   */
  describe("CommGraphOfficeCanvas fixup 4 - a tag DROPPED for collision still gets exactly one name, from Find", () => {
    /**
     * At 1.6x the four desks span 76.8px between outer centers. Each
     * 14-character label needs 84px. Give seats an artificial four-tile width
     * (102.4px) so fitting cannot shrink away the overlap. Ascending centerX
     * placement uses the anchor and both shifts on the first three desks,
     * leaving the rightmost tag without a slot.
     */
    const CLUSTER_NAMES: ReadonlyArray<string> = [
      "Zebra Overflow Name",
      "Yellow Clutter Agent",
      "Xenon Packed Mesh Name",
      "Walrus Dense Tag Name",
    ];
    const CLUSTER_CAMERA_VIEW: CommGraphTileViewState = {
      ...FIXED_CAMERA_VIEW,
      zoom: 1.6,
    };
    /** One `drawScreenLabel` is four backing passes plus one text pass. */
    const PASSES_PER_LABEL = 5;

    function clusterLayout(): OfficeLayout {
      const seats = CLUSTER_NAMES.map((_, index) =>
        seatAt({
          seatId: `h/0/cluster-${index}`,
          col: 4 + index,
          row: 5,
          width: 4,
        }),
      );
      return {
        view: "floor",
        cols: 16,
        rows: 16,
        desks: new Map(
          seats.map((seat, index) => [
            `cluster-${index}`,
            { ...seat, agentId: `cluster-${index}` },
          ]),
        ),
        seats: new Map(seats.map((seat) => [seat.seatId, seat])),
        signs: [],
        rooms: [],
        floors: [emptyFloor()],
        doorTile: { col: 0, row: 0 },
        lobbyTile: { col: 0, row: 1 },
        props: [],
        walkable: allWalkable(16, 16),
        frozen: null,
        shiftFromPrevious: null,
        stable: true,
      };
    }

    function clusterAgents(): ReadonlyArray<CommGraphAgentNode> {
      return CLUSTER_NAMES.map((name, index) =>
        agent(`cluster-${index}`, name),
      );
    }

    function renderCluster(): void {
      const layout = clusterLayout();
      const view: OfficeView = { ...OFFICE_VIEWS.floor, plan: () => layout };
      const clusterAgentNodes = clusterAgents();
      render(
        withQueryClient(
          cloneElement(
            officeElementWithView(
              view,
              new Set(clusterAgentNodes.map((person) => person.id)),
              clusterAgentNodes,
              {},
            ),
            { view: CLUSTER_CAMERA_VIEW },
          ),
        ),
      );
      setIntersecting(true);
      flushRaf(3);
    }

    async function findFor(query: string): Promise<void> {
      await act(async () => {
        await latestFindAdapter().search({
          requestId: 1,
          query,
          matchCase: false,
        });
      });
    }

    /**
     * Every `fillText` pass that NAMES this agent, truncation included - the
     * same shape as N1's `namePaints`, reused here because the tag path
     * truncates a long name while Find does not, and an exact-match count
     * would miss the truncated tag exactly as it did before N1's fix.
     */
    function namePaints(name: string): number {
      return paintedText().filter(
        (text) =>
          text === name ||
          (text.endsWith("…") && name.startsWith(text.slice(0, -1))),
      ).length;
    }

    it("names the DROPPED agent through Find, exactly once", async () => {
      renderCluster();
      // The rightmost desk (highest centerX): `layoutNameTags` sorts
      // ascending and has exhausted both shifts on its three neighbours by
      // the time it is reached, so its ordinary tag never gets a slot.
      const dropped = "Walrus Dense Tag Name";
      await findFor(dropped);
      calls.length = 0;
      flushRaf(1);

      expect(namePaints(dropped)).toBe(PASSES_PER_LABEL);
    });

    it("control: a PLACED agent's tag is not doubled by Find", async () => {
      renderCluster();
      // The leftmost desk takes the first slot at its own anchor and is
      // never displaced - `drawNameTags` reports it as placed, so Find must
      // stay silent for it.
      const placed = "Zebra Overflow Name";
      await findFor(placed);
      calls.length = 0;
      flushRaf(1);

      expect(namePaints(placed)).toBe(PASSES_PER_LABEL);
    });
  });

  describe("CommGraphOfficeCanvas fixup 8 (name tags) - dense cubby rows never overprint their neighbours", () => {
    /**
     * Read painted boxes after layout. Its strict vertical check accepts a
     * one-line stagger, so include that boundary when checking measured
     * horizontal overlap. At zoom 2 the 32px cubby cannot fit a six-character
     * clip plus ellipsis and these hyphenated single words have no first-word
     * or initials fallback. Use zoom 3 (48px) for populated rows and zoom 2 for
     * omission.
     */
    function locateDensestCubbyCluster(
      agents: ReadonlyArray<OfficeAgentInput>,
    ): {
      readonly focus: OfficeRect;
      readonly awayIds: ReadonlySet<string>;
    } {
      const ids = new Set(agents.map((person) => person.id));
      const probe = new OfficeScene(OFFICE_VIEWS.building, null);
      const probeStatusById = new Map<string, OfficeAgentStatus>();
      probe.sync({
        agents,

        visibleAgentIds: ids,
        statusById: probeStatusById,
        partition: shownOfficePopulation({
          agents,
          namedAgentIds: busyAgentIds(probeStatusById),
        }),
        activityById: new Map(),
        viewport: { width: 1200, height: 800 },
        pulse: null,
        pulseKey: null,
        stepMs: BASE_STEP_MS,
        cursorMs: null,
        cursorEventId: null,
        clockMs: 0,
        openRequestsByReceiver: new Map(),
        playing: false,
        reducedMotion: false,
        feedSettled: false,
      });
      const probeFrame = probe.frame(2, WHOLE_WORLD);
      // LIVE ONLY: an away agent's seat prints "reserve", not its own name,
      // so it contributes no candidate tag and would only dilute the count.
      const cubbyDesks = Array.from(
        probe.layout()?.desks.entries() ?? [],
      ).filter(
        ([agentId, desk]) =>
          desk.hitTiles.width === 1 && !probeFrame.awayAgentIds.has(agentId),
      );
      if (cubbyDesks.length === 0) {
        throw new Error(
          "expected the 309-agent triage Building to seat at least one live cubby occupant",
        );
      }
      // THE DENSEST CUBBY, not merely the first one found: a lone occupied
      // cubby near the door proves nothing about a dense row.
      let bestAgentId = cubbyDesks[0][0];
      let bestNeighbourCount = -1;
      for (const [agentId, desk] of cubbyDesks) {
        const neighbours = cubbyDesks.filter(([, other]) => {
          if (other === desk) return false;
          const dCol = other.deskTile.col - desk.deskTile.col;
          const dRow = other.deskTile.row - desk.deskTile.row;
          return Math.abs(dCol) <= 6 && Math.abs(dRow) <= 6;
        }).length;
        if (neighbours > bestNeighbourCount) {
          bestNeighbourCount = neighbours;
          bestAgentId = agentId;
        }
      }
      const focus = probe.locate(bestAgentId);
      if (focus === null) {
        throw new Error(`expected a real seat for ${bestAgentId}`);
      }
      return { focus, awayIds: probeFrame.awayAgentIds };
    }

    function renderBuildingAtZoomOverCluster(
      agents: ReadonlyArray<CommGraphAgentNode>,
      probeAgents: ReadonlyArray<OfficeAgentInput>,
      zoom: number,
    ): void {
      const ids = new Set(agents.map((person) => person.id));
      const { focus } = locateDensestCubbyCluster(probeAgents);
      render(
        withQueryClient(
          cloneElement(
            officeElementWithView(OFFICE_VIEWS.building, ids, agents, {}),
            {
              view: {
                ...FIXED_CAMERA_VIEW,
                zoom,
                x: 600 - (focus.x + focus.width / 2) * zoom,
                y: 400 - (focus.y + focus.height / 2) * zoom,
              },
            },
          ),
        ),
      );
      setIntersecting(true);
      // Keep the settling draws because the idle gate may suppress later
      // frames. tagBoxesFrom deduplicates repeats. One sync without playback
      // seats everyone, so no walker changes the reading.
      flushRaf(3);
    }

    it("keeps every seated character's placed tag box disjoint from its neighbours', post-layout (309 Building, zoom 3)", () => {
      const epic = makeTestEpic("triage", 309, 1);
      const agents = epic.agents.map(canvasAgent);
      const probeAgents = agents.map(officeAgentInput);

      renderBuildingAtZoomOverCluster(agents, probeAgents, 3);

      const records = replayFillText(calls);
      const boxes = tagBoxesFrom(records);
      expect(boxes.length).toBeGreaterThan(3);
      expect(collisions(boxes)).toEqual([]);
    });

    it("companion: at zoom 2 the same dense cubby cluster names nobody, rather than overprinting them", () => {
      const epic = makeTestEpic("triage", 309, 1);
      const agents = epic.agents.map(canvasAgent);
      const probeAgents = agents.map(officeAgentInput);

      renderBuildingAtZoomOverCluster(agents, probeAgents, 2);

      const records = replayFillText(calls);
      const boxes = tagBoxesFrom(records);
      // ANTI-VACUITY: the frame still has to have painted SOMETHING (a sign
      // plate, a reserved cubby) or a blank canvas would pass this for the
      // wrong reason. The occupant check below is what actually matters.
      expect(calls.some((call) => call.method === "fillText")).toBe(true);
      const occupantBoxes = boxes.filter((box) => box.text !== "reserve");
      expect(occupantBoxes).toEqual([]);
    });
  });

  /**
   * Loop cleanup releases the baked floor bitmap. Count restarts across real
   * interactions so incidental callback identity changes cannot silently
   * discard it.
   */
  describe("CommGraphOfficeCanvas fixup 5 - the render loop restarts only for a view pick or a theme flip", () => {
    /**
     * Count starts only on connected canvases. Offscreen bakes also call
     * getContext. Spy on release independently so a restart that leaks the old
     * bitmap cannot look like an uninterrupted loop.
     */
    let mainCanvasContextCalls = 0;
    let totalCanvasContextCalls = 0;
    let restoreMainCanvasGetContext: (() => void) | null = null;
    let releaseSpy: MockInstance<() => void>;

    beforeEach(() => {
      mainCanvasContextCalls = 0;
      totalCanvasContextCalls = 0;
      restoreMainCanvasGetContext = stubGetContext(function (
        this: HTMLCanvasElement,
      ) {
        if (this.isConnected) mainCanvasContextCalls += 1;
        totalCanvasContextCalls += 1;
        return createRecordingContext(calls);
      });
      releaseSpy = vi.spyOn(OfficeStaticLayer.prototype, "release");
    });

    afterEach(() => {
      restoreMainCanvasGetContext?.();
      restoreMainCanvasGetContext = null;
      vi.useRealTimers();
      // The custom-theme case writes to the REAL theme library store (it is
      // not mocked, deliberately) to move a REAL revision - put back so a
      // later test in this file does not inherit a non-default contrast.
      useThemeLibraryStore.setState({ contrast: 100 });
    });

    const RESTART_VIEW: CommGraphTileViewState = { ...FIXED_CAMERA_VIEW };

    // REQUIRED, with `{}` written out at every caller that wants nothing.
    // A parameter default is the same ban as an optional parameter: the root
    // AGENTS list has both, and neither linter carries either.
    function renderLoop(overrides: Partial<CommGraphOfficeCanvasProps>): {
      readonly result: RenderResult;
      readonly officeView: OfficeView;
    } {
      const officeView = walkInView();
      const result = render(
        withQueryClient(
          officeElementWithView(
            officeView,
            new Set(["host", "worker"]),
            [HOST_AGENT, WALKER_AGENT],
            { view: RESTART_VIEW, ...overrides },
          ),
        ),
      );
      setIntersecting(true);
      flushRaf(1);
      // The mount itself opened the canvas's one context; only what happens
      // AFTER this point is an "interaction" for the cases below.
      mainCanvasContextCalls = 0;
      releaseSpy.mockClear();
      return { result, officeView };
    }

    /**
     * The first sync seats both agents, but the initial minute still triggers
     * paint. Settle before measuring idle. Cached draws can allocate nothing,
     * so also compare the caller’s frame spy across a subsequent flush. frame
     * runs only after the gate accepts a draw, whereas isAnimating runs even on
     * refused frames. Keep the spy with its caller to measure the same office
     * throughout.
     */
    function settleUntilParked(frames: SpiedCalls): number {
      for (let settle = 0; settle < 8; settle += 1) {
        flushRaf(1);
      }
      const parked = totalCanvasContextCalls;
      const drawnBeforeSettling = frames.mock.calls.length;
      flushRaf(1);
      expect(totalCanvasContextCalls).toBe(parked);
      expect(frames.mock.calls.length - drawnBeforeSettling).toBe(0);
      return parked;
    }

    /**
     * Use an unmodified wheel to pan the runtime camera. Rerendering the
     * initial view prop alone would not exercise the gesture.
     */
    it("a pan does not restart the loop", () => {
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
      const onCameraChange = vi.fn();
      renderLoop({ onCameraChange });
      const surface = screen.getByTestId("comm-graph-office-canvas");

      fireEvent.wheel(surface, { deltaX: 40, deltaY: 25 });
      act(() => {
        vi.advanceTimersByTime(150);
      });

      // Precondition: the camera actually moved. `panBy` subtracts the wheel
      // delta from the mounted view's (5, 0).
      expect(onCameraChange).toHaveBeenCalledWith({ x: -35, y: -25, zoom: 1 });

      expect(mainCanvasContextCalls).toBe(0);
      expect(releaseSpy).not.toHaveBeenCalled();
    });

    /**
     * Modified wheel zoom mutates the camera synchronously. Cross both LOD
     * thresholds to check for restarts without waiting for a debounce.
     */
    it("a zoom does not restart the loop", () => {
      renderLoop({});
      const surface = screen.getByTestId("comm-graph-office-canvas");

      // factor = exp(-300 / 300) = exp(-1) ≈ 0.368, below the 0.7 office
      // floor - crosses into the overview band.
      fireEvent.wheel(surface, {
        deltaY: 300,
        ctrlKey: true,
        clientX: 0,
        clientY: 0,
      });

      // factor = exp(600 / 300) = exp(2) ≈ 7.39; 0.368 * 7.39 ≈ 2.72, above
      // the 1.6 ceiling - crosses into the close-up band.
      fireEvent.wheel(surface, {
        deltaY: -600,
        ctrlKey: true,
        clientX: 0,
        clientY: 0,
      });

      expect(mainCanvasContextCalls).toBe(0);
      expect(releaseSpy).not.toHaveBeenCalled();
    });

    /**
     * Change the container’s measured bounds before dispatching resize. The
     * stub otherwise returns the same size.
     */
    it("a resize does not restart the loop", () => {
      renderLoop({});
      const canvas = document.querySelector("canvas");
      if (canvas === null) throw new Error("canvas did not render");
      expect(canvas.width).toBe(1200);
      expect(canvas.height).toBe(800);

      vi.spyOn(Element.prototype, "getBoundingClientRect").mockReturnValue({
        ...BOUNDING_RECT_STUB,
        width: 1600,
        height: 900,
        right: 1600,
        bottom: 900,
      });
      act(() => {
        window.dispatchEvent(new Event("resize"));
      });

      expect(canvas.width).toBe(1600);
      expect(canvas.height).toBe(900);

      expect(mainCanvasContextCalls).toBe(0);
      expect(releaseSpy).not.toHaveBeenCalled();
    });

    it("a view pick restarts the loop exactly once", () => {
      const { result } = renderLoop({});
      act(() => {
        result.rerender(
          withQueryClient(
            // A distinct `OfficeView` identity - the picker's own contract -
            // rather than a mutation of the one already mounted.
            officeElementWithView(
              OFFICE_VIEWS.towers,
              new Set(["host", "worker"]),
              [HOST_AGENT, WALKER_AGENT],
              { view: RESTART_VIEW },
            ),
          ),
        );
      });

      expect(mainCanvasContextCalls).toBe(1);
      expect(releaseSpy).toHaveBeenCalledTimes(1);
    });

    it("a theme flip restarts the loop exactly once", () => {
      const { result, officeView } = renderLoop({});
      resolvedThemeMock.current = "dark";
      act(() => {
        result.rerender(
          withQueryClient(
            officeElementWithView(
              officeView,
              new Set(["host", "worker"]),
              [HOST_AGENT, WALKER_AGENT],
              { view: RESTART_VIEW },
            ),
          ),
        );
      });

      expect(mainCanvasContextCalls).toBe(1);
      expect(releaseSpy).toHaveBeenCalledTimes(1);
    });

    /**
     * An epic change must discard the previous scene’s bitmap. Keep one
     * OfficeView object and change its plan through a flag. A new view identity
     * would trigger a restart on its own and mask a stale epic.
     */
    function inPlaceEpicSwapView(): {
      readonly officeView: OfficeView;
      readonly useOtherLayout: () => void;
    } {
      const firstHost = seatAt({
        seatId: "h/0/first-host",
        col: 2,
        row: 2,
        width: 1,
      });
      const firstWorker = seatAt({
        seatId: "h/0/first-worker",
        col: 12,
        row: 12,
        width: 1,
      });
      const firstLayout: OfficeLayout = {
        view: "floor",
        cols: 16,
        rows: 16,
        desks: new Map([
          ["host", { ...firstHost, agentId: "host" }],
          ["worker", { ...firstWorker, agentId: "worker" }],
        ]),
        seats: new Map([
          ["h/0/first-host", firstHost],
          ["h/0/first-worker", firstWorker],
        ]),
        signs: [],
        rooms: [],
        floors: [emptyFloor()],
        doorTile: { col: 0, row: 0 },
        lobbyTile: { col: 0, row: 1 },
        props: [],
        walkable: allWalkable(16, 16),
        frozen: null,
        shiftFromPrevious: null,
        stable: true,
      };
      const otherHost = seatAt({
        seatId: "h/0/other-host",
        col: 6,
        row: 6,
        width: 1,
      });
      const otherWorker = seatAt({
        seatId: "h/0/other-worker",
        col: 10,
        row: 10,
        width: 1,
      });
      // Move the same-sized roster to new tiles so the old bitmap is observably
      // stale.
      const otherLayout: OfficeLayout = {
        ...firstLayout,
        desks: new Map([
          ["other-host", { ...otherHost, agentId: "other-host" }],
          ["other-worker", { ...otherWorker, agentId: "other-worker" }],
        ]),
        seats: new Map([
          ["h/0/other-host", otherHost],
          ["h/0/other-worker", otherWorker],
        ]),
      };
      let layout = firstLayout;
      return {
        officeView: { ...OFFICE_VIEWS.floor, plan: () => layout },
        useOtherLayout: () => {
          layout = otherLayout;
        },
      };
    }

    const OTHER_EPIC_HOST = agent("other-host", "Beta Sitter");
    const OTHER_EPIC_WORKER = agent("other-worker", "Beta Walker");

    it("an in-place epicId change restarts the loop exactly once", () => {
      const { officeView, useOtherLayout } = inPlaceEpicSwapView();
      const result = render(
        withQueryClient(
          officeElementWithView(
            officeView,
            new Set(["host", "worker"]),
            [HOST_AGENT, WALKER_AGENT],
            { view: RESTART_VIEW },
          ),
        ),
      );
      setIntersecting(true);
      flushRaf(1);
      // The mount itself opened the canvas's one context; only what happens
      // AFTER this point is an "interaction" for the case below.
      mainCanvasContextCalls = 0;
      releaseSpy.mockClear();

      useOtherLayout();
      act(() => {
        result.rerender(
          withQueryClient(
            // Same `officeView` object as the mount - only `epicId` and the
            // roster move.
            officeElementWithView(
              officeView,
              new Set(["other-host", "other-worker"]),
              [OTHER_EPIC_HOST, OTHER_EPIC_WORKER],
              { view: RESTART_VIEW, epicId: "epic-2" },
            ),
          ),
        );
      });

      expect(mainCanvasContextCalls).toBe(1);
      expect(releaseSpy).toHaveBeenCalledTimes(1);
    });

    /**
     * Contrast changes the real theme revision while resolvedTheme stays light.
     * The static layer key changes inside the existing loop. On the next draw,
     * sync privately releases chunks and hold bakes a replacement. The public
     * release spy only sees cleanup. Expect one extra getContext on a detached
     * canvas and no new connected context to distinguish a rebuild from a loop
     * restart.
     */
    it("a custom-theme change rebuilds the layer exactly once and leaves the loop alone", () => {
      renderLoop({});
      const frames = vi.spyOn(OfficeScene.prototype, "frame");
      const totalBefore = settleUntilParked(frames);
      const drawnBefore = frames.mock.calls.length;

      act(() => {
        // In the schema's own range (70-130), so this is a contrast a user
        // can really pick - `setState` would take an out-of-range one, but
        // then the case would rest on a state the store rejects.
        useThemeLibraryStore.setState({ contrast: 120 });
      });
      flushRaf(1);

      // Precondition: the revision actually moved, and not because of a
      // mode change - `resolvedTheme` stays mocked to "light" throughout.
      expect(resolvedThemeMock.current).toBe("light");
      expect(totalCanvasContextCalls - totalBefore).toBe(1);
      // Count draws separately because repeated cached draws may allocate
      // nothing.
      expect(frames.mock.calls.length - drawnBefore).toBe(1);
      expect(mainCanvasContextCalls).toBe(0);
      expect(releaseSpy).not.toHaveBeenCalled();
    });

    /**
     * Flush several times with a fixed revision to catch an always-drawing
     * loop. Cached draws allocate nothing, so check frame calls as well as
     * allocations.
     */
    it("an idle office draws nothing while the revision holds still", () => {
      renderLoop({});
      const frames = vi.spyOn(OfficeScene.prototype, "frame");
      const parked = settleUntilParked(frames);
      const drawnAtPark = frames.mock.calls.length;

      flushRaf(6);

      expect(totalCanvasContextCalls).toBe(parked);
      expect(frames.mock.calls.length - drawnAtPark).toBe(0);
      expect(mainCanvasContextCalls).toBe(0);
      expect(releaseSpy).not.toHaveBeenCalled();
    });
  });
});

describe("CommGraphOfficeCanvas fixup 2 - real Towers semantic zoom", () => {
  let rafQueue: Array<{
    readonly id: number;
    readonly callback: FrameRequestCallback;
  }> = [];
  let nextRafId = 1;
  let canceledRafIds = new Set<number>();
  let calls: RecordedCall[] = [];
  let restoreGetContext: (() => void) | null = null;
  // Advance synthetic frames beyond the 30fps draw cap. Real wall-clock
  // deltas can be too small to draw the post-hover frame in a fast test run.
  let clockMs = 0;

  function flushRaf(times: number): void {
    for (let step = 0; step < times; step += 1) {
      const pending = rafQueue;
      rafQueue = [];
      clockMs += 100;
      act(() => {
        for (const queued of pending) {
          if (!canceledRafIds.has(queued.id)) queued.callback(clockMs);
        }
      });
    }
  }

  beforeEach(() => {
    clockMs = 0;
    activeObserverCallbacks = [];
    vi.stubGlobal("IntersectionObserver", ControllableIntersectionObserver);
    calls = [];
    rafQueue = [];
    canceledRafIds = new Set();
    nextRafId = 1;
    vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => {
      const id = nextRafId;
      nextRafId += 1;
      rafQueue.push({ id, callback });
      return id;
    });
    vi.stubGlobal("cancelAnimationFrame", (id: number) => {
      canceledRafIds.add(id);
    });
    vi.spyOn(Element.prototype, "getBoundingClientRect").mockReturnValue(
      BOUNDING_RECT_STUB,
    );
    restoreGetContext = stubGetContext(() => createRecordingContext(calls));
  });

  afterEach(() => {
    cleanup();
    restoreGetContext?.();
    restoreGetContext = null;
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  const REAL_TOWERS_AGENTS = [
    ORCHESTRATOR,
    REVIEWER,
    HOST_B_LEAD,
    HOST_B_MEMBER,
  ];

  function realTowersAtZoom(zoom: number) {
    return cloneElement(
      officeElementWithView(
        OFFICE_VIEWS.towers,
        new Set(REAL_TOWERS_AGENTS.map((person) => person.id)),
        REAL_TOWERS_AGENTS,
        {},
      ),
      { view: { ...FIXED_CAMERA_VIEW, zoom } },
    );
  }

  function realTowersFocusedAtZoom(zoom: number) {
    const agents = REAL_TOWERS_AGENTS.map(officeAgentInput);
    const statusById = new Map<string, OfficeAgentStatus>();
    const scene = new OfficeScene(OFFICE_VIEWS.towers, null);
    scene.sync({
      agents,

      visibleAgentIds: new Set(agents.map((person) => person.id)),
      statusById,
      partition: shownOfficePopulation({
        agents,
        namedAgentIds: busyAgentIds(statusById),
      }),
      activityById: new Map(),
      viewport: { width: 1200, height: 800 },
      pulse: null,
      pulseKey: null,
      stepMs: BASE_STEP_MS,
      cursorMs: null,
      cursorEventId: null,
      clockMs: 0,
      openRequestsByReceiver: new Map(),
      playing: false,
      reducedMotion: false,
      feedSettled: false,
    });
    const focus = scene.locate(ORCHESTRATOR.id);
    if (focus === null) throw new Error("expected a real Towers character");
    return cloneElement(
      officeElementWithView(
        OFFICE_VIEWS.towers,
        new Set(REAL_TOWERS_AGENTS.map((person) => person.id)),
        REAL_TOWERS_AGENTS,
        {},
      ),
      {
        view: {
          ...FIXED_CAMERA_VIEW,
          zoom,
          x: 600 - (focus.x + focus.width / 2) * zoom,
          y: 400 - (focus.y + focus.height / 2) * zoom,
        },
      },
    );
  }

  function realAgentNameCalls(): ReadonlyArray<RecordedCall> {
    return calls.filter(
      (call) =>
        call.method === "fillText" &&
        REAL_TOWERS_AGENTS.some((person) => call.args[0] === person.name),
    );
  }

  it("draws no host or agent text for real two-host Towers at LOD 0", () => {
    render(withQueryClient(realTowersAtZoom(0.5)));
    setIntersecting(true);
    flushRaf(4);
    expect(calls.filter((call) => call.method === "fillText")).toHaveLength(0);
  });

  it("draws a qualified real Towers name at LOD 1 when selected", () => {
    // At zoom 1 the 32px desk cannot fit Orchestrator or its shortest clip, and
    // one word has no initials fallback. Zoom 1.5 stays below 1.6 and allows
    // 48px for Orchest…
    render(withQueryClient(realTowersFocusedAtZoom(1.5)));
    fireEvent.click(
      screen.getByTestId(`comm-graph-office-agent-${ORCHESTRATOR.id}`),
    );
    setIntersecting(true);
    flushRaf(4);
    expect(
      calls.filter(
        (call) => call.method === "fillText" && call.args[0] === "Orchest…",
      ),
    ).not.toHaveLength(0);
  });

  it("draws a qualified real Towers name at LOD 1 when hovered", () => {
    // Zoom 1.5 keeps the clipped label in LOD 1. Hit testing needs the last
    // drawn frame. Use that frame’s camera to project the world hit region
    // through both zoom and offset before firing the pointer event.
    const frames = vi.spyOn(OfficeScene.prototype, "frame");
    render(withQueryClient(realTowersFocusedAtZoom(1.5)));
    setIntersecting(true);
    flushRaf(4);

    const hit = lastHitRegions(frames).find(
      (region) => region.agentId === ORCHESTRATOR.id,
    );
    if (hit === undefined) {
      throw new Error("no real hit region for Orchestrator");
    }
    const camera = cameraFromFrame(frames, { width: 1200, height: 800 });
    if (camera === null) throw new Error("no camera recovered from frame");
    const canvas = screen.getByRole("img", {
      name: "Office view of the communication graph",
    });
    fireEvent.pointerMove(canvas, {
      clientX: (hit.rect.x + hit.rect.width / 2) * camera.zoom + camera.x,
      clientY: (hit.rect.y + hit.rect.height / 2) * camera.zoom + camera.y,
    });
    flushRaf(4);
    expect(
      calls.some(
        (call) => call.method === "fillText" && call.args[0] === "Orchest…",
      ),
    ).toBe(true);
  });

  it("draws a qualified real Towers name when Find matches it", async () => {
    // At 1x the 32px desk cannot fit a readable Orchestrator tag. Find supplies
    // the full name.
    render(withQueryClient(realTowersFocusedAtZoom(1)));
    await act(async () => {
      await latestFindAdapter().search({
        requestId: 101,
        query: ORCHESTRATOR.name,
        matchCase: true,
      });
    });
    setIntersecting(true);
    flushRaf(4);
    expect(
      calls.filter(
        (call) =>
          call.method === "fillText" && call.args[0] === ORCHESTRATOR.name,
      ),
    ).not.toHaveLength(0);
  });

  it("draws every visible real Towers name at LOD 2", () => {
    render(withQueryClient(realTowersAtZoom(2)));
    setIntersecting(true);
    flushRaf(4);
    const names = new Set(realAgentNameCalls().map((call) => call.args[0]));
    // Only Orchestrator exceeds the 64px desk. Its 72px name clips to
    // Orchestra… before the 14-character cap.
    expect(names.has(REVIEWER.name)).toBe(true);
    expect(names.has(HOST_B_LEAD.name)).toBe(true);
    expect(names.has(HOST_B_MEMBER.name)).toBe(true);
    expect(names.has(ORCHESTRATOR.name)).toBe(false);
    expect(
      calls.some(
        (call) => call.method === "fillText" && call.args[0] === "Orchestra…",
      ),
    ).toBe(true);
  });

  it("draws NO tag-face reading of an unqualified real Towers agent at office lod (plates still paint)", () => {
    // At zoom 1 even an unguarded tag cannot fit these full names in 32px. Bay
    // lead and Bay member could still paint Bay. Check all tag-face readings
    // and exclude bold plates by font to catch a missing LOD 1 guard.
    const agents = [ORCHESTRATOR, REVIEWER, HOST_B_LEAD, HOST_B_MEMBER];
    const visibleIds = new Set(agents.map((person) => person.id));
    render(
      withQueryClient(
        officeElementWithView(OFFICE_VIEWS.towers, visibleIds, agents, {}),
      ),
    );
    setIntersecting(true);
    flushRaf(4);

    // ANTI-VACUITY: the frame really rendered - some plate (bold face)
    // painted. An empty recording (a broken render, a wrong zoom) must not
    // pass this case by having nothing to check.
    const records = replayFillText(calls);
    expect(records.some((record) => record.font.startsWith("bold "))).toBe(
      true,
    );

    function isReadingOf(text: string, name: string): boolean {
      if (text === name) return true;
      if (text.endsWith("…") && name.startsWith(text.slice(0, -1))) {
        return true;
      }
      const firstWord = name.split(" ")[0] ?? name;
      if (text === firstWord && firstWord !== name) return true;
      const initials = name
        .split(" ")
        .filter((word) => word !== "")
        .map((word) => word.slice(0, 1))
        .join("");
      return text === initials && initials.length >= 2;
    }

    const boxes = tagBoxesFrom(records);
    const unqualifiedReadings = boxes.filter((box) =>
      agents.some((person) => isReadingOf(box.text, person.name)),
    );
    expect(unqualifiedReadings).toEqual([]);
  });

  describe("CommGraphOfficeCanvas fixup 8 (name tags) - a character anchored off its seat's centre still never reaches a neighbour's tag", () => {
    /**
     * Towers anchors each character on the left column of a two-tile desk. All
     * labels in a row share the offset, so even maximal readings should stay
     * disjoint. The lead sits separately in HQ. Add one same-host solo to the
     * bullpen for a real neighbor, keeping the shared four-agent fixture
     * intact. Towers has no quiet cubbies.
     */
    const EXTRA_SOLO: CommGraphAgentNode = {
      ...agent("agent-6", "Bay overflow lead"),
      hostId: "host-2",
    };
    const ANCHOR_AGENTS: ReadonlyArray<CommGraphAgentNode> = [
      ...REAL_TOWERS_AGENTS,
      EXTRA_SOLO,
    ];

    function anchorPairFocusedAtZoom(zoom: number) {
      const agents = ANCHOR_AGENTS.map(officeAgentInput);
      const statusById = new Map<string, OfficeAgentStatus>();
      const scene = new OfficeScene(OFFICE_VIEWS.towers, null);
      scene.sync({
        agents,

        visibleAgentIds: new Set(agents.map((person) => person.id)),
        statusById,
        partition: shownOfficePopulation({
          agents,
          namedAgentIds: busyAgentIds(statusById),
        }),
        activityById: new Map(),
        viewport: { width: 1200, height: 800 },
        pulse: null,
        pulseKey: null,
        stepMs: BASE_STEP_MS,
        cursorMs: null,
        cursorEventId: null,
        clockMs: 0,
        openRequestsByReceiver: new Map(),
        playing: false,
        reducedMotion: false,
        feedSettled: false,
      });
      const focus = scene.locate(HOST_B_MEMBER.id);
      if (focus === null) throw new Error("expected a real Towers seat");
      const neighbour = scene.locate(EXTRA_SOLO.id);
      if (neighbour === null) throw new Error("expected a real Towers seat");
      return {
        element: cloneElement(
          officeElementWithView(
            OFFICE_VIEWS.towers,
            new Set(ANCHOR_AGENTS.map((person) => person.id)),
            ANCHOR_AGENTS,
            {},
          ),
          {
            view: {
              ...FIXED_CAMERA_VIEW,
              zoom,
              x: 600 - (focus.x + focus.width / 2) * zoom,
              y: 400 - (focus.y + focus.height / 2) * zoom,
            },
          },
        ),
        focus,
        neighbour,
      };
    }

    it("keeps two adjacent Towers desks' maximal readings disjoint (zoom 2)", () => {
      const { element, focus, neighbour } = anchorPairFocusedAtZoom(2);
      // Verify the plan put both desks on the same storey one two-tile pitch
      // apart. A change separating them could make the collision check pass
      // without exercising neighbors.
      expect(neighbour.y).toBe(focus.y);
      expect(neighbour.height).toBe(focus.height);
      expect(Math.abs(neighbour.x - focus.x)).toBe(2 * OFFICE_TILE);

      render(withQueryClient(element));
      setIntersecting(true);
      flushRaf(4);

      const records = replayFillText(calls);
      const boxes = tagBoxesFrom(records).filter(
        (box) => box.text === "Bay member" || box.text.startsWith("Bay overf"),
      );
      expect(boxes.length).toBe(2);
      expect(collisions(boxes)).toEqual([]);
    });
  });
});

describe("CommGraphOfficeCanvas fixup 8 - the caught-up feed is not an input to the canvas's own first plan (H1)", () => {
  it("plans its first scene while ready and the feed is behind - the flag never reaches this seam", () => {
    // Pass the uncaught-up feed explicitly to show that readiness and
    // eligibility suffice for the first canvas plan.
    const plan = vi.spyOn(OFFICE_VIEWS.floor, "plan");
    render(
      withQueryClient(
        officeElement(new Set([ORCHESTRATOR.id, REVIEWER.id]), STATIC_OFFICE, {
          ready: true,
          initialHistoryCaughtUp: false,
        }),
      ),
    );
    setIntersecting(true);
    setCanvasSize({ width: 1040, height: 700 });

    expect(plan).toHaveBeenCalled();
  });

  it("puts nothing but the three zoom buttons in the bottom-left corner", () => {
    // Keep transient feed lag, auto-fit and zoom-band labels off the drawing
    // even during catch-up.
    render(
      withQueryClient(
        officeElement(new Set([ORCHESTRATOR.id, REVIEWER.id]), STATIC_OFFICE, {
          ready: true,
          initialHistoryCaughtUp: false,
        }),
      ),
    );

    // The feed is behind AND the office is drawn - the exact state the chip
    // existed for, so this is the case that would have shown it.
    expect(
      screen.queryByTestId("comm-graph-office-catching-up-chip"),
    ).toBeNull();
    expect(screen.queryByText(/catching up/i)).toBeNull();
    expect(screen.queryByText(/statuses may lag/i)).toBeNull();
    // ANTI-VACUITY: the corner really rendered, so "no chip" is a fact about
    // the corner rather than about a canvas that never mounted.
    expect(screen.getByTestId("comm-graph-office-zoom-in")).toBeDefined();
    expect(screen.getByTestId("comm-graph-office-zoom-out")).toBeDefined();
    expect(screen.getByTestId("comm-graph-office-fit")).toBeDefined();
  });
});

/**
 * THE WARD'S BEACON, as painted. K4's signs suite pins the FRAME NUMBER;
 * K2's art pin pins the PIXEL MAPS; these cases are the seam that stops
 * either side being re-authored without the other noticing. The Floor is
 * the wrong witness: it has a road, so its ward carries no beacon at all.
 *
 * WHAT EACH CASE ACTUALLY PROVED, corrected. Against the unfixed source BOTH
 * cases fail in `chromeSirenOn`, on a lamp that is nowhere above the plate -
 * `captureChromeSiren` is the first thing either one does with a blit, so
 * `lensClearancePx` and its own throw are never reached. The red here is
 * PLACEMENT, and it is one red carried twice, not two.
 *
 * The clearance bound is therefore a FIXED-SOURCE PROPERTY: `LENS_CLEARANCE_PX`
 * is what makes the coverage claim testable from here on, not what proved the
 * fix. Both halves are worth having and the distinction is not pedantry - a
 * property pinned on fixed source holds the value against the NEXT change,
 * while a red is evidence about the last one, and only a red licenses the
 * claim that a defect was caught.
 *
 * It could be made a red only by loosening `chromeSirenOn` to accept any
 * siren blit, including the world-space one. That trades a precise failure
 * for a vague one and measures a position the fix deletes, so it is not done.
 * `3508373b9`'s body says "the FIRST case fails on a missing chrome
 * placement", which reads as a contrast with a second case that did something
 * else; it did not, and this comment is the correction.
 */
describe("CommGraphOfficeCanvas - Mission control ward beacon", () => {
  let rafQueue: Array<{
    readonly id: number;
    readonly callback: FrameRequestCallback;
  }> = [];
  let nextRafId = 1;
  let canceledRafIds = new Set<number>();
  let calls: RecordedCall[] = [];
  let restoreGetContext: (() => void) | null = null;
  let frameClockMs = 0;

  function flushRaf(times: number): void {
    for (let step = 0; step < times; step += 1) {
      frameClockMs += OFFICE_FRAME_INTERVAL_MS + 1;
      const pending = rafQueue;
      rafQueue = [];
      act(() => {
        for (const queued of pending) {
          if (!canceledRafIds.has(queued.id)) queued.callback(frameClockMs);
        }
      });
    }
  }

  beforeEach(() => {
    activeObserverCallbacks = [];
    vi.stubGlobal("IntersectionObserver", ControllableIntersectionObserver);
    calls = [];
    rafQueue = [];
    canceledRafIds = new Set();
    nextRafId = 1;
    frameClockMs = 0;
    vi.stubGlobal("requestAnimationFrame", (cb: FrameRequestCallback) => {
      const id = nextRafId;
      nextRafId += 1;
      rafQueue.push({ id, callback: cb });
      return id;
    });
    vi.stubGlobal("cancelAnimationFrame", (id: number) => {
      canceledRafIds.add(id);
    });
    vi.spyOn(Element.prototype, "getBoundingClientRect").mockReturnValue(
      BOUNDING_RECT_STUB,
    );
    restoreGetContext = stubGetContext(() => createRecordingContext(calls));
  });

  afterEach(() => {
    cleanup();
    restoreGetContext?.();
    restoreGetContext = null;
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    useAppLocalNotificationsStore.setState({ byId: {} });
  });

  const MISSION_CONTROL = OFFICE_VIEWS["mission-control"];
  /**
   * Use unattributed agents because Mission control’s civic beds have null host
   * IDs. A host-1 roster leaves the ward empty and the beacon on frame zero.
   */
  const HALL_LEAD: CommGraphAgentNode = {
    ...agent("hall-lead", "Hall lead"),
    hostId: null,
  };
  const HALL_MEMBER: CommGraphAgentNode = {
    ...agent("hall-member", "Hall member"),
    hostId: null,
    parentId: HALL_LEAD.id,
  };
  const ROSTER = [HALL_LEAD, HALL_MEMBER];
  const ROSTER_IDS: ReadonlySet<string> = new Set(
    ROSTER.map((person) => person.id),
  );
  const LAMP_SIZE = officeSpriteSize({ name: "siren-light" });
  /**
   * Allow for the opening skip and advance beyond the 250ms siren period at
   * OFFICE_FRAME_INTERVAL_MS per frame.
   */
  const FLUSHES_PER_SIREN_PERIOD =
    Math.ceil(OFFICE_SIREN_FRAME_MS / OFFICE_FRAME_INTERVAL_MS) + 1;

  /**
   * Measure from the lowest changing lens pixel’s bottom to the plate top after
   * dividing device coordinates by DPR. Screen chrome keeps this gap at 3 CSS
   * pixels across zooms.
   */
  const LENS_CLEARANCE_PX = 3;

  interface SirenBlit {
    readonly name: "siren-light" | "siren-light-b";
    /**
     * The blit's top-left in the space the renderer drew it in, kept because
     * a LENS PIXEL is an offset from it - the lamp's own sprite grid, which
     * no recorded call ever names on its own.
     */
    readonly x: number;
    readonly y: number;
    readonly theme: "light" | "dark";
    readonly matrix: CanvasTransform;
    /** The same top-left, in CSS pixels on screen. */
    readonly screen: Point2D;
  }

  function mapNamed(name: OfficeSpriteName): ReadonlyArray<string> {
    const entry = officeSpriteMaps().find(
      (candidate) => candidate.name === name,
    );
    if (entry === undefined) {
      throw new Error(`no authored map for ${name}`);
    }
    return entry.map;
  }

  function pixelAt(
    sprite: RasterizedSprite,
    x: number,
    y: number,
  ): ReadonlyArray<number> {
    const offset = (y * sprite.width + x) * 4;
    return [
      sprite.pixels[offset],
      sprite.pixels[offset + 1],
      sprite.pixels[offset + 2],
      sprite.pixels[offset + 3],
    ];
  }

  function rasterNamed(
    name: "siren-light" | "siren-light-b",
    theme: "light" | "dark",
  ): RasterizedSprite {
    return rasterizeSpriteMap(
      mapNamed(name),
      officeSpriteColors({ name }, theme),
      false,
    );
  }

  function plateFont(): string {
    return `bold ${OFFICE_SIGN_FONT_PX}px ${OFFICE_SIGN_MONOSPACE_STACK}`;
  }

  function plateMeasure(text: string): number {
    return (
      modelledTextWidth(
        text,
        plateFont(),
        `${OFFICE_SIGN_LETTER_SPACING_EM}em`,
      ) +
      OFFICE_SIGN_PADDING_X * 2
    );
  }

  function missionControlLayout(): OfficeLayout {
    const agents = ROSTER.map(officeAgentInput);
    const statusById = new Map(
      agents.map((person) => [person.id, "idle" as const]),
    );
    return MISSION_CONTROL.plan({
      agents,
      partition: shownOfficePopulation({
        agents,
        namedAgentIds: busyAgentIds(statusById),
      }),
      occupancy: new Map(),
      needsCapacity: [],
      placesHad: new Map(),
      atWork: new Set(),
      activityById: new Map(),
      viewport: {
        width: BOUNDING_RECT_STUB.width,
        height: BOUNDING_RECT_STUB.height,
      },
      previous: null,
      draft: null,
    });
  }

  function resolveWardFrame(args: {
    readonly layout: OfficeLayout;
    readonly occupied: number;
    readonly nowMs: number;
    readonly reducedMotion: boolean;
    readonly zoom: number;
  }): 0 | 1 | null {
    const ward = args.layout.floors[0]?.civic.find(
      (room) => room.kind === "infirmary",
    );
    if (ward === undefined) {
      throw new Error("expected Mission control to plan a medbay");
    }
    const occupiedByRoom: OfficeCivicTally["occupiedByRoom"] =
      args.occupied === 0
        ? new Map()
        : new Map([[ward.civicRoomId, args.occupied]]);
    const tally: OfficeCivicTally = {
      occupiedByRoom,
    };
    const drawn = officeSignsToDraw({
      floors: args.layout.floors,
      civicTally: tally,
      clock: { nowMs: args.nowMs, reducedMotion: args.reducedMotion },
      signs: args.layout.signs,
      visibleAgentIds: ROSTER_IDS,
      statusById: new Map(),
      nameById: new Map(),
      hostNameById: new Map(),
      zoom: args.zoom,
      measure: plateMeasure,
      projector: MISSION_CONTROL.painter.projector(args.layout),
      lod: officeLodForZoom(args.zoom),
    });
    const beacon = drawn.find((entry) => entry.sirenFrame !== null);
    return beacon === undefined ? null : beacon.sirenFrame;
  }

  function installReducedMotion(matches: boolean): {
    readonly setMatches: (next: boolean) => void;
  } {
    let current = matches;
    const listeners: Array<() => void> = [];
    const media = {
      get matches(): boolean {
        return current;
      },
      media: "(prefers-reduced-motion: reduce)",
      onchange: null,
      addEventListener: (_event: string, listener: () => void) => {
        listeners.push(listener);
      },
      removeEventListener: (_event: string, listener: () => void) => {
        const index = listeners.indexOf(listener);
        if (index >= 0) listeners.splice(index, 1);
      },
      addListener: () => undefined,
      removeListener: () => undefined,
      dispatchEvent: () => false,
    };
    vi.stubGlobal("matchMedia", (query: string) => {
      if (query.includes("prefers-reduced-motion")) return media;
      return {
        matches: false,
        media: query,
        onchange: null,
        addEventListener: () => undefined,
        removeEventListener: () => undefined,
        addListener: () => undefined,
        removeListener: () => undefined,
        dispatchEvent: () => false,
      };
    });
    return {
      setMatches: (next: boolean) => {
        current = next;
        act(() => {
          for (const listener of listeners) listener();
        });
      },
    };
  }

  function renderMissionControl(zoom: number): void {
    render(
      withQueryClient(
        officeElementWithView(MISSION_CONTROL, ROSTER_IDS, ROSTER, {
          view: { ...FIXED_CAMERA_VIEW, zoom },
        }),
      ),
    );
    setIntersecting(true);
  }

  function sirenNameOf(ref: unknown): "siren-light" | "siren-light-b" | null {
    if (typeof ref !== "object" || ref === null) return null;
    if (!("name" in ref)) return null;
    const name = ref.name;
    if (name === "siren-light" || name === "siren-light-b") return name;
    return null;
  }

  function sirenThemeOf(value: unknown): "light" | "dark" | null {
    if (value === "light" || value === "dark") return value;
    return null;
  }

  /**
   * Match the lamp above the plate in CSS pixels. Screen chrome preserves
   * sprite size, so use that width to align their right edges.
   */
  function chromeSirenOn(
    blits: ReadonlyArray<SirenBlit>,
    plate: ScreenBox,
  ): SirenBlit {
    const expectedX = plate.left + plate.width - LAMP_SIZE.width;
    const above = blits.filter(
      (blit) =>
        blit.screen.x === expectedX &&
        blit.screen.y + LAMP_SIZE.height <= plate.top,
    );
    if (above.length === 0) {
      throw new Error(
        `expected a chrome siren right-aligned above the plate at x=${expectedX}; saw ${JSON.stringify(blits)}`,
      );
    }
    return above[above.length - 1];
  }

  /**
   * Keep the plate’s screen box and its own transform together.
   */
  interface PlacedPlate {
    /** The plate's box in CSS pixels on screen. */
    readonly box: ScreenBox;
    readonly matrix: CanvasTransform;
  }

  interface SirenPair {
    /** The plate's box in CSS pixels on screen. */
    readonly plate: ScreenBox;
    readonly plateMatrix: CanvasTransform;
    readonly blit: SirenBlit;
  }

  /** Whether this call is the MEDBAY lettering that names a medbay plate. */
  function isMedbayLettering(call: RecordedCall): boolean {
    return (
      call.method === "fillText" &&
      typeof call.args[0] === "string" &&
      call.args[0].startsWith("MEDBAY")
    );
  }

  /**
   * Narrow the sprite marker’s unknown point here to simplify the frame walk.
   */
  function sirenBlitFrom(call: RecordedCall): SirenBlit | null {
    if (call.method !== "drawOfficeSprite") return null;
    const name = sirenNameOf(call.args[0]);
    const theme = sirenThemeOf(call.args[2]);
    if (name === null || theme === null) return null;
    const at = call.args[1];
    if (typeof at !== "object" || at === null) return null;
    if (!("x" in at) || !("y" in at)) return null;
    if (typeof at.x !== "number" || typeof at.y !== "number") return null;
    return {
      name,
      x: at.x,
      y: at.y,
      theme,
      matrix: call.transform,
      screen: cssOf(screenPointOf(call)),
    };
  }

  function sirenPairOf(
    plate: PlacedPlate,
    blits: ReadonlyArray<SirenBlit>,
  ): SirenPair {
    return {
      plate: plate.box,
      plateMatrix: plate.matrix,
      blit: chromeSirenOn(blits, plate.box),
    };
  }

  /**
   * Clear calls before sampling one frame. Pair each MEDBAY plate only with
   * subsequent blits until the next plate, using each call’s own transform.
   * Picking the last of each independently could mix drawings. Assign in the
   * loop so TypeScript sees the writes when narrowing after the null check.
   */
  function captureChromeSiren(frame: ReadonlyArray<RecordedCall>): SirenPair {
    let lastRect: PlacedPlate | null = null;
    let pendingPlate: PlacedPlate | null = null;
    let pendingBlits: SirenBlit[] = [];
    let pair: SirenPair | null = null;

    for (const call of frame) {
      if (call.method === "roundRect" || call.method === "rect") {
        lastRect = { box: cssBoxOf(call), matrix: call.transform };
      }
      if (isMedbayLettering(call)) {
        if (pendingPlate !== null) {
          pair = sirenPairOf(pendingPlate, pendingBlits);
        }
        pendingPlate = lastRect;
        pendingBlits = [];
        continue;
      }
      const blit = sirenBlitFrom(call);
      if (blit !== null) pendingBlits.push(blit);
    }
    if (pendingPlate !== null) {
      pair = sirenPairOf(pendingPlate, pendingBlits);
    }
    if (pair === null) {
      throw new Error(
        "expected a MEDBAY plate and a chrome siren in this frame",
      );
    }
    return pair;
  }

  /**
   * A lens pixel is an offset inside the sprite with no separate recorded call.
   * Project it through the blit’s matrix into CSS pixels.
   */
  function cssBox(matrix: CanvasTransform, box: ScreenBox): ScreenBox {
    // The only projection in this file that is NOT a recorded call's own, so
    // it is the only one `projectCallGeometry`'s finiteness check does not
    // already cover. Checked here for the same reason it is checked there.
    const finiteCorner = (corner: Point2D): Point2D => ({
      x: requiredFiniteDerivation(corner.x, "lens pixel x", "cssBox", matrix),
      y: requiredFiniteDerivation(corner.y, "lens pixel y", "cssBox", matrix),
    });
    const corners = [
      finiteCorner(cssOf(applyCanvasTransform(matrix, box.left, box.top))),
      finiteCorner(
        cssOf(applyCanvasTransform(matrix, box.left + box.width, box.top)),
      ),
      finiteCorner(
        cssOf(applyCanvasTransform(matrix, box.left, box.top + box.height)),
      ),
      finiteCorner(
        cssOf(
          applyCanvasTransform(
            matrix,
            box.left + box.width,
            box.top + box.height,
          ),
        ),
      ),
    ];
    const xs = corners.map((corner) => corner.x);
    const ys = corners.map((corner) => corner.y);
    const left = Math.min(...xs);
    const top = Math.min(...ys);
    return {
      left,
      top,
      width: Math.max(...xs) - left,
      height: Math.max(...ys) - top,
    };
  }

  /**
   * A 1×1 CSS box is fully outside `box` when its closed-open square does
   * not overlap the box at all. No slack: an antialiased fringe sitting on
   * the edge is inside.
   */
  function pixelFullyOutside(pixel: ScreenBox, box: ScreenBox): boolean {
    const right = box.left + box.width;
    const bottom = box.top + box.height;
    return (
      pixel.left + pixel.width <= box.left ||
      pixel.left >= right ||
      pixel.top + pixel.height <= box.top ||
      pixel.top >= bottom
    );
  }

  function differingLensPixels(
    theme: "light" | "dark",
  ): ReadonlyArray<{ readonly x: number; readonly y: number }> {
    const dark = rasterNamed("siren-light", theme);
    const lit = rasterNamed("siren-light-b", theme);
    const pixels: Array<{ x: number; y: number }> = [];
    for (let y = 0; y < dark.height; y += 1) {
      for (let x = 0; x < dark.width; x += 1) {
        const a = pixelAt(dark, x, y);
        const b = pixelAt(lit, x, y);
        if (a[0] === b[0] && a[1] === b[1] && a[2] === b[2] && a[3] === b[3]) {
          continue;
        }
        pixels.push({ x, y });
      }
    }
    return pixels;
  }

  function lensClearancePx(
    captured: {
      readonly plate: ScreenBox;
      readonly blit: SirenBlit;
    },
    lens: ReadonlyArray<{ readonly x: number; readonly y: number }>,
  ): number {
    // The plate arrives already projected - it is a recorded call's own
    // screen box - so only the lens pixels still need the matrix.
    const plateCss = captured.plate;
    const outside = lens.filter((pixel) => {
      const footprint = cssBox(captured.blit.matrix, {
        left: captured.blit.x + pixel.x,
        top: captured.blit.y + pixel.y,
        width: 1,
        height: 1,
      });
      return pixelFullyOutside(footprint, plateCss);
    });
    if (outside.length === 0) {
      throw new Error("no differing lens pixel sits fully outside the plate");
    }
    let lowestBottom = -Infinity;
    for (const pixel of outside) {
      const footprint = cssBox(captured.blit.matrix, {
        left: captured.blit.x + pixel.x,
        top: captured.blit.y + pixel.y,
        width: 1,
        height: 1,
      });
      const bottom = footprint.top + footprint.height;
      if (bottom > lowestBottom) lowestBottom = bottom;
    }
    return plateCss.top - lowestBottom;
  }

  function assertScreenChrome(
    captured: {
      readonly plateMatrix: CanvasTransform;
      readonly blit: SirenBlit;
    },
    label: string,
  ): void {
    const dpr = window.devicePixelRatio || 1;
    expect(captured.blit.matrix, `${label} same CTM`).toEqual(
      captured.plateMatrix,
    );
    expect(
      isDeviceScaleTransform(captured.plateMatrix, dpr),
      `${label} plate is screen-space`,
    ).toBe(true);
    expect(
      isDeviceScaleTransform(captured.blit.matrix, dpr),
      `${label} lamp is screen-space`,
    ).toBe(true);
  }

  function civicTaken(value: unknown): number {
    if (typeof value !== "object" || value === null) return 0;
    if (!("occupiedByRoom" in value)) return 0;
    const rooms = value.occupiedByRoom;
    if (!(rooms instanceof Map)) return 0;
    let taken = 0;
    for (const count of rooms.values()) {
      if (typeof count === "number") taken += count;
    }
    return taken;
  }

  it("keeps the blinking lens outside the plate's opaque box at office zoom and close-up", () => {
    // A roadless ward puts the beacon on the sign. Check screen geometry here.
    // The recorder cannot detect later paint covering the lamp because it does
    // not composite pixels.
    const layout = missionControlLayout();
    expect(layout.floors[0]?.road ?? null).toBeNull();
    expect(
      layout.floors[0]?.civic.some((room) => room.kind === "infirmary"),
    ).toBe(true);

    const clearances: number[] = [];
    for (const zoom of [OFFICE_LOD_OFFICE_ZOOM, OFFICE_LOD_CLOSEUP_ZOOM]) {
      const motion = installReducedMotion(true);
      seedFailure(HALL_LEAD.id, HALL_LEAD.hostId);
      const blitSpy = recordDrawOfficeSprite();
      const tally = vi.spyOn(OfficeScene.prototype, "civicTally");
      renderMissionControl(zoom);
      let taken = 0;
      for (let step = 0; step < 40; step += 1) {
        flushRaf(1);
        for (const result of tally.mock.results) {
          const n = civicTaken(result.value);
          if (n > taken) taken = n;
        }
        if (taken > 0) break;
      }
      expect(taken).toBeGreaterThan(0);
      motion.setMatches(false);
      flushRaf(2);

      calls.length = 0;
      flushRaf(1);
      const darkFrame = captureChromeSiren(calls);
      const lens = differingLensPixels(darkFrame.blit.theme);
      expect(lens.length).toBeGreaterThan(0);

      calls.length = 0;
      flushRaf(FLUSHES_PER_SIREN_PERIOD);
      const litFrame = captureChromeSiren(calls);

      expect(darkFrame.blit.name).not.toBe(litFrame.blit.name);
      assertScreenChrome(darkFrame, `zoom ${zoom} dark`);
      assertScreenChrome(litFrame, `zoom ${zoom} lit`);

      const darkClearance = lensClearancePx(darkFrame, lens);
      const litClearance = lensClearancePx(
        litFrame,
        differingLensPixels(litFrame.blit.theme),
      );
      expect(darkClearance, `zoom ${zoom} dark`).toBe(LENS_CLEARANCE_PX);
      expect(litClearance, `zoom ${zoom} lit`).toBe(LENS_CLEARANCE_PX);
      clearances.push(darkClearance);

      cleanup();
      useAppLocalNotificationsStore.setState({ byId: {} });
      blitSpy.mockRestore();
    }
    // Zoom-invariant: both the lamp and the box are screen-space, so the
    // clearance at 0.7 and at 1.6 is the same number, not two nearby ones.
    expect(clearances[0]).toBe(clearances[1]);
  });

  it("maps the resolver's frame number onto the lens pixels of Mission control's roadless ward", () => {
    // Geometry and the captured theme argument, not a composited frame.
    const layout = missionControlLayout();
    expect(layout.floors[0]?.road ?? null).toBeNull();

    const darkMap = mapNamed("siren-light").join("");
    const litMap = mapNamed("siren-light-b").join("");
    // K2's art pin, restated here so a swap of the maps cannot pass by
    // also swapping the canvas's sprite table: frame 0 has no amber, frame
    // 1 does.
    expect(darkMap).not.toContain("y");
    expect(darkMap).not.toContain("n");
    expect(litMap).toContain("y");

    for (const theme of ["light", "dark"] as const) {
      resolvedThemeMock.current = theme;

      const blitSpy = recordDrawOfficeSprite();
      renderMissionControl(OFFICE_LOD_OFFICE_ZOOM);
      calls.length = 0;
      flushRaf(4);
      const emptyResolved = resolveWardFrame({
        layout,
        occupied: 0,
        nowMs: 0,
        reducedMotion: false,
        zoom: OFFICE_LOD_OFFICE_ZOOM,
      });
      expect(emptyResolved, `${theme} empty`).toBe(0);
      const empty = captureChromeSiren(calls);
      // Check both states in both themes. Light-only clearance cannot catch
      // scaling confined to a dark or empty branch, and a transform leaves
      // sprite names and lens pixels unchanged.
      assertScreenChrome(empty, `${theme} empty`);
      expect(empty.blit.theme, `${theme} empty arg`).toBe(theme);
      const emptyDrawn = rasterNamed(empty.blit.name, empty.blit.theme);
      const emptyExpected = rasterNamed("siren-light", theme);
      expect([...emptyDrawn.pixels], `${theme} empty pixels`).toEqual([
        ...emptyExpected.pixels,
      ]);
      expect(mapNamed(empty.blit.name).join("")).not.toContain("y");

      cleanup();
      blitSpy.mockRestore();

      const motion = installReducedMotion(true);
      seedFailure(HALL_LEAD.id, HALL_LEAD.hostId);
      const occupiedSpy = recordDrawOfficeSprite();
      renderMissionControl(OFFICE_LOD_OFFICE_ZOOM);
      calls.length = 0;
      flushRaf(4);
      const occupiedResolved = resolveWardFrame({
        layout,
        occupied: 1,
        nowMs: 0,
        reducedMotion: true,
        zoom: OFFICE_LOD_OFFICE_ZOOM,
      });
      expect(occupiedResolved, `${theme} occupied`).toBe(1);
      const occupied = captureChromeSiren(calls);
      assertScreenChrome(occupied, `${theme} occupied`);
      expect(occupied.blit.theme, `${theme} occupied arg`).toBe(theme);
      const occupiedDrawn = rasterNamed(
        occupied.blit.name,
        occupied.blit.theme,
      );
      const occupiedExpected = rasterNamed("siren-light-b", theme);
      expect([...occupiedDrawn.pixels], `${theme} occupied pixels`).toEqual([
        ...occupiedExpected.pixels,
      ]);
      expect(mapNamed(occupied.blit.name).join("")).toContain("y");

      cleanup();
      occupiedSpy.mockRestore();
      motion.setMatches(false);
      useAppLocalNotificationsStore.setState({ byId: {} });
    }
  });
});

/**
 * Compare all painted text together, including outlines. Separate checks miss
 * collisions between channels, such as a tag crossing a board or a civic plate
 * covering a floor sign. Reading the frame also catches future labels that
 * bypass {@link OfficeLabelSpace}. Keep the whole grid even when only some view
 * and zoom combinations force a collision.
 */
describe("CommGraphOfficeCanvas - one occupancy set for every label on the floor", () => {
  let rafQueue: Array<{
    readonly id: number;
    readonly callback: FrameRequestCallback;
  }> = [];
  let nextRafId = 1;
  let canceledRafIds = new Set<number>();
  let calls: RecordedCall[] = [];
  let restoreGetContext: (() => void) | null = null;
  let frameClockMs = 0;

  function flushRaf(times: number): void {
    for (let step = 0; step < times; step += 1) {
      const pending = rafQueue;
      rafQueue = [];
      frameClockMs += 40;
      const at = frameClockMs;
      act(() => {
        for (const queued of pending) {
          if (!canceledRafIds.has(queued.id)) queued.callback(at);
        }
      });
    }
  }

  beforeEach(() => {
    activeObserverCallbacks = [];
    vi.stubGlobal("IntersectionObserver", ControllableIntersectionObserver);
    calls = [];
    rafQueue = [];
    canceledRafIds = new Set();
    nextRafId = 1;
    frameClockMs = 0;
    vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => {
      const id = nextRafId;
      nextRafId += 1;
      rafQueue.push({ id, callback });
      return id;
    });
    vi.stubGlobal("cancelAnimationFrame", (id: number) => {
      canceledRafIds.add(id);
    });
    // Widen the viewport because close-up culling could otherwise omit
    // overlapping pairs.
    vi.spyOn(Element.prototype, "getBoundingClientRect").mockReturnValue({
      ...BOUNDING_RECT_STUB,
      width: 2600,
      height: 1800,
      right: 2600,
      bottom: 1800,
    });
    restoreGetContext = stubGetContext(() => createRecordingContext(calls));
  });

  afterEach(() => {
    cleanup();
    restoreGetContext?.();
    restoreGetContext = null;
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  /**
   * Include bold sign plates, which {@link tagBoxesFrom} excludes. Match the
   * renderer’s reserved backing, including padding, because a wash can cover
   * adjacent text even when glyphs clear.
   */
  function everyReadingFrom(
    records: ReadonlyArray<FillTextRecord>,
  ): ReadonlyArray<TagBox> {
    const byBlock = new Map<number, FillTextRecord[]>();
    for (const record of records) {
      const list = byBlock.get(record.blockId);
      if (list === undefined) byBlock.set(record.blockId, [record]);
      else list.push(record);
    }
    const seen = new Set<string>();
    const boxes: TagBox[] = [];
    for (const list of byBlock.values()) {
      const last = list[list.length - 1];
      const key = `${last.text}\0${last.x}\0${last.y}`;
      if (seen.has(key)) continue;
      seen.add(key);
      const plate = last.font.startsWith("bold ");
      // Plates use a padded rectangle. Other labels paint a halo on all sides.
      // Include both because labels moved just clear of neighboring glyphs can
      // still overlap their outlines.
      const halo = plate ? 0 : OFFICE_LABEL_HALO_PX * last.cssScale;
      const fontPx = modelledFontPx(last.font) * last.cssScale;
      const width =
        (modelledTextWidth(last.text, last.font, last.letterSpacing) +
          (plate ? OFFICE_SIGN_PADDING_X * 2 : 0)) *
          last.cssScale +
        halo * 2;
      // A plate's baseline sits `SIGN_PADDING_Y` above its backing's bottom
      // edge, and a haloed label's sits one pixel above its own - so neither
      // box bottoms out on its `y`. `TagBox` carries a bottom-anchored height,
      // so the shift goes into `y` and the rest into `height`.
      const height =
        fontPx +
        (plate ? OFFICE_SIGN_PADDING_Y * 2 * last.cssScale : 0) +
        halo * 2;
      if (!(width > 0) || !(height > 0)) continue;
      boxes.push({
        left: last.x - width / 2,
        right: last.x + width / 2,
        y: last.y + (plate ? OFFICE_SIGN_PADDING_Y * last.cssScale : 0) + halo,
        height,
        text: last.text,
      });
    }
    return boxes;
  }

  /** Real boxes, not a baseline window: the faces here are not all one height. */
  function overlappingReadings(
    boxes: ReadonlyArray<TagBox>,
  ): ReadonlyArray<string> {
    const violations: string[] = [];
    for (let i = 0; i < boxes.length; i += 1) {
      for (let j = i + 1; j < boxes.length; j += 1) {
        const a = boxes[i];
        const b = boxes[j];
        if (a.left >= b.right || b.left >= a.right) continue;
        if (a.y - a.height >= b.y || b.y - b.height >= a.y) continue;
        violations.push(
          `"${a.text}"@(${a.left.toFixed(1)}-${a.right.toFixed(1)},${a.y.toFixed(1)}) ` +
            `overlaps "${b.text}"@(${b.left.toFixed(1)}-${b.right.toFixed(1)},${b.y.toFixed(1)})`,
        );
      }
    }
    return violations;
  }

  /**
   * A real population through a real plan - the census's own fixture, which is
   * what makes the seven pairs above reachable at all. `triage` is the shape
   * whose teams, solos and archived agents fill every civic room a view has.
   */
  const CENSUS_EPIC = makeTestEpic("triage", 200, 1);
  const CENSUS_AGENTS = CENSUS_EPIC.agents.map(canvasAgent);
  const CENSUS_VISIBLE = new Set(CENSUS_AGENTS.map((person) => person.id));

  for (const [viewName, view] of Object.entries(OFFICE_VIEWS)) {
    for (const zoom of [0.7, 1, 1.6, 2.4]) {
      it(`draws no two overlapping readings on ${viewName} at zoom ${zoom}`, () => {
        render(
          withQueryClient(
            cloneElement(
              officeElementWithView(view, CENSUS_VISIBLE, CENSUS_AGENTS, {}),
              { view: { ...FIXED_CAMERA_VIEW, zoom } },
            ),
          ),
        );
        setIntersecting(true);
        flushRaf(4);

        const boxes = everyReadingFrom(replayFillText(calls));
        // Require enough readings and at least one bold plate so empty or
        // tag-only frames cannot pass. Building has one fewer civic plate
        // because it lacks the waiting room.
        const minimumReadings = viewName === "building" ? 2 : 3;
        expect(boxes.length).toBeGreaterThan(minimumReadings);
        expect(
          replayFillText(calls).some((record) =>
            record.font.startsWith("bold "),
          ),
        ).toBe(true);
        expect(overlappingReadings(boxes)).toEqual([]);
      });
    }
  }
});
