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

// A plain constant here would make a theme flip untestable: the render loop's
// effect depends on `resolvedTheme`, and proving a flip restarts it exactly
// once needs a mock a test can change and then re-render against. `light` is
// the default every other suite in this file was written assuming.
const resolvedThemeMock = vi.hoisted(() => ({
  current: "light" as "light" | "dark",
}));

vi.mock("@/providers/use-resolved-theme", () => ({
  useResolvedTheme: () => ({
    resolvedTheme: resolvedThemeMock.current,
    themePreset: "default",
  }),
}));

// `useEpicAgentActivityTiers` resolves the open-epic session handle, which this
// suite has no use for: the office statuses it feeds are covered in
// `lib/comm-graph/office/__tests__/office-status.test.ts`. PARTIAL, because the
// detail panel this suite opens reaches other selectors in the same module.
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

// The shared tooltip pulls in the worktree/PR machinery through its OWN
// deps, none of which this suite provides - and most of this suite only
// needs the TRIGGER (the transparent hit target a click/double-click lands
// on) live in the tree, not the card's contents. Passing the trigger straight
// through keeps that element real while skipping everything downstream of it.
// Wrapped in `vi.fn` (a change to how the double is BUILT, not to what it
// renders - every other test still gets the byte-identical trigger-only
// output) so ONE test can swap in a fuller implementation to
// read the office's own supplement text, then restore this default.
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
 * A controllable stand-in for the real `IntersectionObserver`, which jsdom
 * does not implement at all - the harness's own `MockIntersectionObserver`
 * (`__tests__/test-browser-apis.ts`) never fires, so left in place the office
 * canvas would be permanently ineligible and every case that reaches its
 * scene would be untestable. `observe`/`unobserve` are no-ops on purpose:
 * this suite drives visibility by calling the registered callbacks directly,
 * not by tracking which element was observed.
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
 * PUTS A STATUS ON THE RENDERED POPULATION - the thing this suite could not do.
 *
 * Every Building and Floor office here rendered COLD, so every storey was
 * cubbies and every seat one tile: `canvasAgent` builds a `CommGraphAgentNode`,
 * which carries no status, and the canvas derives `statusById` itself from
 * sources none of these cases reached. `partitionOfficePopulation` then found
 * nothing live and nothing hot, `quietIds` returned every member, and the
 * civic layer - which IS status-driven placement - had nothing to draw.
 *
 * The canvas reads three sources, and two of them are reachable from a test
 * with no production change at all:
 *
 * - `awaiting` comes from `awaitingSenderIds(events, …)`, so it rides the
 *   `events` prop these cases already pass;
 * - `failure` comes from an unread, non-terminal app-local notification whose
 *   payload addresses the agent - which is this helper. The row has to be
 *   unread (`readAt: null`), carry the agent's own host, and NOT be one of the
 *   `terminal.*` kinds, which the indicator reads as a terminal failure and
 *   which `officeFlagKind` would then call `attention` rather than `failure`;
 * - `attention` additionally comes from the host indicator context, which is
 *   not needed here and is left alone.
 *
 * Deliberately the real selector path rather than a stubbed `statusById`: what
 * these cases are worth depends on the canvas deriving the status the way it
 * does in the app, and a stub would pass against a canvas that had stopped
 * reading the store at all.
 */
function seedFailure(agentId: string, hostId: string | null): void {
  // Annotated rather than inferred: an unannotated literal spread into
  // `setState` reports its mismatch against the whole store shape, which
  // buries the one field that is actually wrong under a page of union text.
  // Named here, a bad row points at itself.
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
 * `fitCamera`'s own formula, reproduced here because the function itself is
 * module-private - `comm-graph-office-canvas.tsx` never exports it. The
 * available box shrinks by `FIT_PADDING` (24px) on every side, the zoom that
 * fits what is left is capped at `MAX_FIT_ZOOM` (6x), and the camera centres
 * the floor inside the padded box. Both constants come straight off the
 * cited source, not a guess.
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
 * The two-agent fixture's floor (`ORCHESTRATOR` + `REVIEWER`), back-derived
 * from the existing "fits the whole floor to the tile on F" case just above:
 * at a 4400x2500 viewport it expects camera `{x: 88, y: 50, zoom: 6}`, and
 * that fit is SATURATED (zoom is pinned at `MAX_FIT_ZOOM`), so inverting
 * `fitCameraLike`'s own formula for zoom===6 gives
 * `floor.width = (4400 - 2*88) / 6 = 704` and
 * `floor.height = (2500 - 2*50) / 6 = 400`.
 *
 * GEOMETRY, RE-MEASURED: 688x304 while the Floor planned no civic rooms;
 * 704x400 now that the infirmary and the lounge stand in its amenity columns,
 * which widened the storey by one column and deepened it by six rows.
 */
const TWO_AGENT_FLOOR = { width: 704, height: 400 };

/**
 * Recovers the camera a frame was drawn with, given the viewport it was
 * drawn at - the inverse of the component's own private `worldRectOf`
 * (`x: -camera.x/zoom, y: -camera.y/zoom, width: viewport.width/zoom,
 * height: viewport.height/zoom`). Nothing in this suite holds a reference to
 * the runtime's camera object directly, so reading it back through the one
 * thing that IS observed - what the scene was asked to frame - is what lets
 * a case pin the exact camera a resize left behind, or prove it never moved.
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
 * Where the envelope for {@link IN_FLIGHT} sits, from a scene built the same
 * way the canvas builds its own and fed the same two syncs.
 *
 * Reading the component's own scene is not possible and re-deriving the
 * geometry by hand would be a second implementation of it. The scene is pure
 * and deterministic by construction - same agents, same input, same box - so a
 * parallel instance answers the identical question, and if that ever stopped
 * being true this test failing is the correct outcome.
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
    // The component stamps `runtime.getViewport()` at sync time, and jsdom's
    // `getBoundingClientRect()` is all zeros - so a parallel scene fed
    // anything else would be answering a different question: how many desks
    // stand empty follows the viewport.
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
 * `scene.whereabouts(agentId)`, from a scene independently built and synced
 * the same way the component's own scene is - so a rename's effect on a
 * room's lettering can be verified WITHOUT reading it back through the
 * component's own gated hover-card update, which is exactly the behavior
 * at issue. Same technique as {@link envelopeRect} above.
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
 * A real 2d context (recording nothing usable, but not throwing) plus a
 * controllable `requestAnimationFrame`, so the frame loop actually RUNS in
 * jsdom instead of being permanently gated off by `get2dContext`'s null. This
 * is what lets a case observe the camera and the frame it produces rather
 * than only the calls made on the way there - `scene.locate` was called is a
 * weaker claim than "the agent it names is now inside the frame".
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
  // A STATE STACK for `save`/`restore`, same reason as `createRecordingContext`
  // above: `face` is otherwise a flat bag every assignment overwrites forever,
  // so a sign plate's `save()` … `letterSpacing = "0.08em"` … `restore()`
  // would leave THIS stub still answering 0.08em to whatever measures text
  // afterward - not a property of the renderer (a real browser unwinds it),
  // but of a double that never modeled `save`/`restore` at all. That single
  // shared `measuredWidths` cache in production is keyed by text alone, so a
  // leak here does not stay local to this test: it poisons the width any
  // LATER test in this file gets back for the same string, forever.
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
 * jsdom has no 2d canvas context, so nothing here can assert a pixel. That is
 * deliberate rather than a gap being tolerated: the drawing is a pure function
 * of the frame (covered where the frame is built, in the scene's own suite),
 * while what a person can DO with the floor - reach an agent, open it, and not
 * lose the surface when there is no context at all - is exactly what survives
 * the missing context and is asserted below.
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
    // The panel names the agent that was clicked, not merely "an" agent.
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

    // The panel's own selection is still Reviewer's id, but that id is no
    // longer among the agents the surface was handed, so it resolves
    // nothing to show and renders nothing at all - it does not fall back to
    // stale data.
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
    // The floor is drawn as of the time cursor, so an agent that has not been
    // created yet is not on it - and must not be findable on it either.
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
    // A cancel is not a click - the browser took the pointer mid-press, and
    // `handlePointerCancel` only clears the drag and releases capture. It
    // must not fall through to either open path a `pointerUp` at the same
    // spot would take.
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
    // The floor pauses when its tile is not being painted - an unselected
    // Traycer tab keeps its tiles mounted under `display:none`. What pauses is
    // the LOOP and nothing else: the tile is not unmounted, its agents stay
    // reachable, and the surface is still there to come back to. Only the
    // mounting half is observable here, since jsdom's missing 2d context means
    // the loop never started in the first place; the pausing half is
    // `office-frame-gate.test.ts`.
    vi.spyOn(document, "hidden", "get").mockReturnValue(true);
    renderOffice(new Set([ORCHESTRATOR.id, REVIEWER.id]));

    fireEvent(document, new Event("visibilitychange"));

    expect(screen.getByTestId("comm-graph-office-canvas")).toBeDefined();
    for (const agent of [ORCHESTRATOR, REVIEWER]) {
      expect(
        screen.getByTestId(`comm-graph-office-agent-${agent.id}`).textContent,
      ).toBe(agent.name);
    }
    // And still openable, not merely present in the tree.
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
    // THE LAST READ-ONLY SENTENCE OVER THE DRAWING, and the fourth chip to
    // leave this canvas. It said `Paused at 14:32:07` / `Replaying 14:32:07`
    // in the top-left corner whenever the floor was detached from live -
    // which is the whole time a person is watching a replay.
    //
    // The READING survived; the chip did not. It moved to the transport bar,
    // where a media player puts its time and where it costs the drawing
    // nothing (`comm-graph-transport-cursor-time`, pinned in the transport
    // suite). The prefix went with the corner: the bar's own play/pause button
    // already says which of the two states this is.
    //
    // Pinned as an absence from BOTH states it used to appear in, because a
    // deleted component is not a decision anything can read.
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

    // The eligibility effect runs before the sync effect, so a commit that
    // flips both together takes the resume branch. `resume` is itself
    // implemented as one `sync` call with the suppressed pulse key adopted
    // first (`OfficeScene.resume`), so a `resume` call carries exactly one
    // `sync` call with it - the count that would tell resume apart from the
    // bare-sync branch is `resume`'s own, not `sync`'s.
    expect(resumeSpy).toHaveBeenCalledTimes(1);
    expect(syncSpy).toHaveBeenCalledTimes(1);
  });

  it("seeds ineligible for a laid-out tile scrolled off screen, and does no scene work before the observer answers (F4)", () => {
    // `checkVisibility` answers "is this rendered at all" - true for a tile
    // that participates in layout with no `display:none` ancestor, exactly
    // like a real card scrolled below the fold. jsdom implements neither
    // `checkVisibility` nor real layout, so it is stubbed by hand the same
    // way `office-frame-gate.test.ts`'s own `isElementVisible` cases do.
    HTMLElement.prototype.checkVisibility = () => true;
    // The bounding box a real off-screen-but-laid-out canvas would report:
    // real width and height, entirely below the viewport.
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
    // `ready` withholds the SCENE (built by a separate effect), while
    // `intersecting` alone decides ELIGIBILITY - a tile can be visible on
    // screen with its history still catching up. The loop used to start on
    // eligibility regardless, scheduling an empty `requestAnimationFrame`
    // every display frame while there was nothing to draw.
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

    // Eligible, but no scene: neither the sync effect nor the loop has
    // anything to do.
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
     * Two hand-built layouts, one agent and two, the second declaring a real
     * `shiftFromPrevious` - the same shape `office-scene.test.ts`'s own
     * "fixup 1 - F2 uniform shift" describe uses to drive
     * `OfficeScene.applyShift` without needing a real Towers growth to cross
     * a storey boundary. Only the desks matter here; no errand spot is
     * needed because this fix is about the CAMERA, not about a character's
     * in-flight errand surviving the shift.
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
      // `officeElementWithView`'s `FIXED_CAMERA_VIEW` (x:5, y:0, zoom:1) is
      // not the schema default, so auto-fit starts OFF from the very first
      // render - the office is manually framed, exactly the case this fix
      // covers.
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

      // The growth-triggered resync: a second agent arrives, the custom
      // view's plan grows the floor and declares a real `shiftFromPrevious`.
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

      // The write lands the SAME camera the frame loop actually settled on
      // (shift-compensated), not the pre-shift framing.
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
      // The shift path used to track only whether playback OWNED the
      // camera and defer the persist while it did - which left the STORED
      // last-manual camera in the OLD world's coordinates, so a Graph round
      // trip, eviction or reload jumped by the untracked translation once
      // playback let go. The fix tracks the manual framing as its own
      // baseline (`manualCameraRef`): never touched by a playback reframe,
      // but offset by the shift right alongside the live camera - so this
      // case now PERSISTS (unlike the old assertion it replaces),
      // and what it persists is the shifted BASELINE, not the live playback
      // position that owns the camera on screen.
      //
      // Same real-pan setup: a real pulse whose
      // seat is far from a deliberately distant starting camera, so
      // `requestPlaybackPan` finds the focus off screen and actually starts
      // a pan rather than declining.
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

      // Phase 1: calibrate the shift in WORLD units from a camera that is
      // NOT mid-playback and NOT mid-pan - the same technique the
      // test above uses, read out here since the expected baseline needs
      // the exact shift amount. Uses its OWN `installCanvas()` (a fresh
      // `requestAnimationFrame` stub with its own callback queue) which must
      // run to completion, `cleanup()` included, BEFORE the outer
      // `installCanvas()` below is installed - otherwise the outer `step`
      // closes over a queue this inner render never actually posts to.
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
      // THREE frames: the first two are needed before a seated character
      // even exists to resolve the pulse's focus against (a fresh mount's
      // scene has no character placed yet); the pan REQUEST is made once
      // focus resolves, but is only converted into an ACTIVE pan (and the
      // camera actually moved) on the frame after that. The third frame is
      // that first movement - 100ms of AUTO_PAN_MS's 250 (progress 0.4),
      // moved but NOT yet arrived, so `runtime.getActivePan()` is still
      // non-null when growth lands a frame later. Stepping until arrival
      // would let the active pan clear before growth, which drops `panning`
      // from the frame-gate's draw signal and skips the very frame that
      // would otherwise consume the shift.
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

      // The write lands the shifted MANUAL BASELINE (the pre-playback,
      // pre-shift framing, offset by the same shift the live camera got),
      // not the live playback reframe that owns the screen.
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
      // The distinguishing assertion: the persisted baseline is NOT the
      // live playback camera on screen right now.
      expect(last.x).not.toBeCloseTo(liveAfterGrowth.x);
      expect(last.y).not.toBeCloseTo(liveAfterGrowth.y);
    });

    it("flushes the shifted MANUAL BASELINE on a mode-switch, not the live playback camera, while a baseline write is pending (Finding 28)", () => {
      // A world shift under a playback reframe schedules
      // `persistManualBaselineFromLoop` (a pending BASELINE write), sharing
      // `persistTimerRef` with `persistView`. `takePendingView` - the
      // mode-switch/unmount flush the tile calls via `onRegisterFlush` - used
      // to fall back to `currentViewPatch()` (the LIVE camera) regardless of
      // which write was actually pending, so a switch to Graph inside the
      // 150ms debounce flushed the transient playback framing instead of the
      // shifted manual one. `pendingBaselineWriteRef` now tracks which write
      // is pending, and the flush returns the baseline when it is one.
      //
      // Same real-pan setup - reused here to reach the exact
      // same pending-baseline-write state - but this time NOT advancing the
      // debounce: the flush is read directly, synchronously, the way a mode
      // switch mid-debounce actually would.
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

      // Phase 1: calibrate the shift in WORLD units,
      // for the same reason as the calibrations above: the expected
      // baseline needs the exact shift amount. Its OWN `installCanvas()`
      // must run to completion, `cleanup()` included, BEFORE the outer one
      // below.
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
      // Same three-frame choreography: two frames before a
      // character even exists to resolve the pulse's focus, a third that
      // converts the pan REQUEST into an ACTIVE pan (mid-flight, not yet
      // arrived) - `persistOnArrival: false`, so no aim-destination branch in
      // `takePendingView` can answer ahead of the fallback this test means to
      // exercise.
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
      // The distinguishing assertion: the flush answers the BASELINE, not
      // the live playback camera on screen right now.
      expect(flushed.x).not.toBeCloseTo(liveAfterGrowth.x);
      expect(flushed.y).not.toBeCloseTo(liveAfterGrowth.y);
    });

    it("persists the shift-compensated camera when playback is on but DECLINED to pan, unlike the case above (Finding 24)", () => {
      // Codex: the old guard suppressed on `isPlaying && isAutoPanEnabled`
      // alone, but auto-pan stays enabled through every pulse where the
      // focus is already on screen and `requestPlaybackPan` DECLINES to
      // move - and in that regime the live camera is still exactly the
      // user's manual framing, same as the sibling "persists...while
      // manually framed" test at the top of this block. A null pulse (no
      // focus, no key) is the simplest way to force that decline: the same
      // setup the real-playback-pan test above used to use, before it was updated to
      // drive a REAL pan for its own (contrasting) case.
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
            // FIXED_CAMERA_VIEW (non-neutral): auto-fit off from mount, same
            // as the manually-framed case - but playback is ALSO on, with no
            // pulse/pulseKey (both null, `officeElementWithView`'s default),
            // so `requestPlaybackPan` declines outright (`key === null`) and
            // never reframes the camera.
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

      // Playback declined to pan, so the live camera was still the user's
      // framing all along - the write must land the SAME shift-compensated
      // camera the frame loop settled on, exactly as the manually-framed
      // (not playing) sibling test asserts.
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
      // A pan interpolates fromZoom -> toZoom, so a world-growing
      // replan's shift is `shift * fromZoom` screen pixels at the origin and
      // `shift * toZoom` at the destination - scaling BOTH endpoints by the
      // live camera zoom (itself somewhere mid-interpolation) leaves the
      // destination off, and a `persistOnArrival` pan then SAVES that wrong
      // framing. This drives a real Find pan whose destination zooms OUT
      // (fromZoom 8 -> toZoom capped at MAX_FIT_ZOOM 6) and lands the same
      // real growth-triggered shift this describe block already proves,
      // mid-pan, then reads the pan's destination back through the flush the
      // tile calls on mode switch/unmount (`onRegisterFlush`) - the same
      // reader, since `takePendingView`
      // answers an in-flight persistOnArrival pan's DESTINATION exactly.

      // Phase 1: calibrate the shift in WORLD units from a camera that is
      // NOT mid-pan, so `camera.x -= shift.x * camera.zoom` is the only thing
      // moving it - the same technique the sibling test above relies on,
      // read out this time rather than left implicit.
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
      // The shift path compensated the live camera, the manual
      // baseline and any pan in flight - but not a DRAG in flight. A drag's
      // stored origin (`dragRef.current.cameraX/cameraY`) is what the NEXT
      // pointer-move recomputes the camera from
      // (`camera.x = drag.cameraX + dx`), so leaving it in the old world
      // undoes the compensation the moment the pointer moves again: the
      // floor jumps back by the shift on the very next move.
      //
      // Same calibration technique, reused here to
      // learn the exact shift in world units before asserting against it.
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

      // A manual drag: press, then move past CLICK_SLOP_PX so it counts as a
      // pan rather than a click (`handlePointerMove` asserts `moved`). The
      // shift is a pure ROW translation ({col: 0, row: 4}, per the sibling
      // test above), so the drag moves in Y - the axis the shift actually
      // touches.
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

      // The distinguishing assertion: the second move lands on the
      // shift-COMPENSATED camera, not the value the first move already
      // reached (which the uncompensated origin would silently reproduce,
      // undoing the shift the growth step just applied).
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
    // Codex: a manual gesture schedules a 150ms debounced write and used to
    // re-read the LIVE camera when the timer fired. Clicking Play inside that
    // window lets a non-persistent playback auto-pan seize the live camera
    // before the callback runs - playback pans never persist on arrival, so
    // the old code silently saved that transient reframe instead of the
    // manual framing the user actually set. The fix captures the patch at
    // SCHEDULE time (`pendingPatchRef.current = currentViewPatch()`) and the
    // timer writes that captured value, never a fresh read.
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

    // Play is clicked INSIDE the 150ms debounce window: a real playback pan
    // seizes the live camera before the timer fires. Same three-frame
    // choreography as F2's test - two frames before a seated
    // character exists to resolve the pulse's focus, the pan request
    // converts to an ACTIVE pan (and the camera actually moves) on the frame
    // after that.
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
    // Codex: renaming a team LEAD reletters that team's room via
    // `withRefreshedNames` (geometry untouched, only the copied names
    // change), so a stationary MEMBER's `scene.whereabouts()` goes stale
    // while its screen rect stays exactly where it was. The frame loop's old
    // early return only compared the rect, so it never re-rendered the card.
    // The fix adds `hoverWhereaboutsRef` and re-renders when EITHER changed.
    //
    // This suite's shared `AgentHoverTooltip` mock renders only the trigger
    // (see its definition above), so the office's own supplement text never
    // reaches the DOM by default. Swapped in here for this test alone, and
    // restored in `finally` so nothing leaks to the other 111+ tests in this
    // file that depend on the trigger-only default.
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
      // "one-team": everybody under ONE lead - a single cabin/room per HOST,
      // keyed on that ROOT agent (`collectCabins`: "one cabin per root, each
      // holding its whole subtree"). A nested team's own sub-lead does NOT
      // get its own room - only the cabin's root does - so the root is the
      // "team lead" whose rename reletters the room every member reads.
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
            // A non-default view (x:1, not the neutral x:0/y:0/zoom:1
            // sentinel) keeps auto-fit off, same as F6 - the camera stays
            // exactly this identity-ish framing, so a hit region's rect
            // (sprite space) can be fed straight in as a screen coordinate.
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

      // The floor's own hover state (`hoverCard`) is set directly by the
      // move above, but the SUPPLEMENT text only reaches the DOM once the
      // shared Radix tooltip actually opens. `focus`, not a pointer hover,
      // is this repo's established way to open one synchronously in a test
      // (`tooltip-hit-testing.test.tsx`) - hover sits behind Radix's own
      // open delay, focus does not.
      const trigger = screen.getByTestId(
        `comm-graph-office-hover-trigger-${member.id}`,
      );
      fireEvent.focus(trigger);

      const before = screen.getByTestId(
        "comm-graph-office-hover-where",
      ).textContent;

      // A REAL rename driven through a scene sync: only the LEAD's (the
      // cabin root's) name changes - the member's own record, and therefore
      // its seat, is untouched.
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

      // Anti-vacuity (b): `scene.whereabouts(member)` genuinely changed - the
      // real fact this fix's `hoverWhereaboutsRef` compare exists to notice.
      // Read from an INDEPENDENT scene (`sceneWhereabouts`, same technique as
      // `envelopeRect`) rather than from the component's own gated update,
      // which is exactly the code path under test and so cannot also be the
      // oracle for it.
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
    // The bottom-left overlay (auto/catch-up/LOD chips +
    // zoom group) kept the default pointer-events on its wrapper, so a pan or
    // double-click started over the READ-ONLY chips hit the wrapper instead
    // of the canvas underneath. The answer then was a pointer-events-none
    // frame with the button group re-enabling its own.
    //
    // It is now closed by subtraction instead: all three chips are
    // gone (two of them, then the catching-up line), so the corner is
    // the button group itself - shrink-to-fit around three buttons, covering
    // no canvas a gesture could be aimed at. The frame and its opt-back-in
    // went with them; two classes that cancel out are not worth keeping to
    // describe a child that no longer exists.
    //
    // What still has to hold is the PREMISE, so that is what this asserts: no
    // read-only sibling in the corner. jsdom lays nothing out, so this reads
    // the real rendered tree rather than geometry.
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

    // Every child of the corner is one of the three buttons - so there is
    // nothing in it that a pointer can land on without meaning to.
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
    // The office is the ONLY mode this canvas draws - the graph canvas
    // (`CommGraphCanvas`) has no `viewPicker` prop at all, so there is no
    // runtime toggle to exercise on that side; this pins the positive half,
    // that whatever picker the tile hands over is rendered where it belongs.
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
    // Not yet - the write is debounced, so a still-pending pan must not have
    // reached the store.
    expect(onCameraChange).not.toHaveBeenCalled();

    act(() => {
      vi.advanceTimersByTime(150);
    });

    expect(onCameraChange).toHaveBeenCalledWith({ x: -40, y: -25, zoom: 1 });
  });

  it("scales a line-mode wheel notch by the line height before panning, not by the raw delta (Finding 21)", () => {
    // Codex: a line-mode wheel (`deltaMode: 1`, a real OS/mouse notch unit,
    // not CSS pixels) used to pan by the raw delta unchanged - a deltaY of 3
    // moved the camera 3px, when the notch itself is worth a full line
    // (`WHEEL_LINE_HEIGHT_PX = 16`) of motion. `wheelDeltaToPixels` now
    // normalizes it first.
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

    // 3 lines * 16px/line = 48px, not the raw 3px a pixel-mode read would
    // apply.
    expect(onCameraChange).toHaveBeenCalledWith({ x: 0, y: -48, zoom: 1 });
  });

  it("leaves a pixel-mode wheel notch unscaled, contrasting the line-mode case above (Finding 21)", () => {
    // Non-vacuous contrast: `deltaMode: 0` (the default OS unit for a
    // trackpad/precise wheel) must still pan by the raw delta unchanged -
    // proving the normalization above is keyed on `deltaMode`, not a change
    // that scales every wheel event regardless of its unit.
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
    // Big enough that the fit zoom hits its cap (6x) on this fixture's tiny
    // two-agent floor, which makes the expected camera an exact, round number
    // instead of a packing-dependent fraction.
    //
    // GEOMETRY, RE-MEASURED: this was 4200x1900 expecting
    // `{x: 36, y: 38, zoom: 6}` while the two-agent Floor was 688x304px. The
    // civic rooms joined that plan's amenity columns and the storey grew to
    // 704x400px, at which 1900px of height no longer saturates the cap - so
    // the viewport is enlarged until it does again and the camera is the fit
    // formula's own answer for the new floor. The claim is unchanged: F fits
    // the whole floor, and persists after the debounce.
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

    // `fireEvent` reports whether the event's default survived - `false`
    // means this handler called `preventDefault`, which a bailed-out handler
    // must never do: that would suppress the global command's own default
    // handling too.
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
    // The negative case above is only worth something alongside this: a
    // handler that bailed on every key at all would also leave `onCameraChange`
    // silent for `metaKey+f`. This pins that the guard is scoped to the
    // MODIFIER, not to the key.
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
    // A Find aim pans the camera over a real ease and
    // persists ONLY ON ARRIVAL - but until it arrives no debounce is
    // scheduled either, so `takePendingView` used to answer null for a mode
    // switch caught mid-pan and the office would reopen at the pre-pan
    // framing instead of where the person aimed. The fix flushes the ACTIVE
    // pan's destination directly from `runtime.getActivePan()`.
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
          // A non-neutral starting camera keeps auto-fit OFF from mount (see
          // "F6" above for the same trick), so nothing but the Find focus's
          // own `takeManualControl` ever touches the camera before the pan
          // starts - the zoom the pan inherits (`zoom: null`) is
          // deterministically still this view's 1x, not whatever auto-fit
          // would otherwise have fitted the floor to.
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
    // The same math `panToward` uses: `installCanvas` stubs every element's
    // box at 1040x700, and a Find focus's `zoom: null` keeps whatever the
    // camera already had - still `OFFICE_VIEW`'s 1x, since nothing else has
    // touched it.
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
   * Double-clicks empty floor and the agent hit target from the SAME starting
   * camera, in two SEPARATE renders - never the same one, one after another.
   * Two double-clicks in one render compound (the second zooms on top of the
   * first: `1040 / 1.25²`, not `1040 / 1.25`), which is exactly how the
   * original probe encoded the defect it was meant to catch: its
   * agent-then-empty "control" only agreed with the agent gesture while the
   * agent gesture was broken and did nothing. Pinning both against EACH
   * OTHER, not each against the bare constant, is what makes this a parity
   * claim rather than two coincidental readings of `ZOOM_BUTTON_FACTOR`.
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
 * A recording 2D context: every call is captured as `{method, args}` rather
 * than executed against a real surface - jsdom has no canvas backend, and the
 * point of this harness is the ARGUMENTS a draw call was made with (a sign's
 * projected x, a name tag's call count), never a pixel. `measureText` and
 * `createImageData` get real-shaped answers because callers read their
 * return value; everything else is a recorder.
 */

/**
 * `measureText`, modelled on the face the caller actually set.
 *
 * jsdom has no text shaping, so a width has to be computed rather than
 * measured - but it can be computed from the SAME two properties a browser
 * would use. Every face in the monospace stack advances 0.6em a character, and
 * `ctx.letterSpacing` is applied by `measureText` as well as by `fillText`, so
 * a sign plate (bold 10px, tracked 0.08em) comes out 13% wider a character
 * than a name tag (10px, untracked) - which is the whole reason the board
 * ladder is picked by measurement and not by counting characters.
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
 * A call as the renderer made it, before the recorder has said anything
 * about where it landed. The stepper below reads calls in this shape while
 * a recording is still being built, which is why it is not
 * {@link RecordedCall}: the matrix a call is stamped with is computed FROM
 * the call, so it cannot be an input to reading it.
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
 * EVERY 2D-context method that moves the CTM. The stepper below must have a
 * rule for each one, and throws rather than shrugging when it does not.
 *
 * The list is the tripwire: a context op added here without a branch, or an
 * argument shape the branch cannot read, stops the replay loudly instead of
 * returning the previous matrix and letting a case assert a transform that
 * was never in force. That silence is what let a rotation around the beacon
 * through - the recorder logged `rotate`, the stepper ignored it, and the
 * reconstructed CTM stayed the DPR-only one while the real paint turned.
 *
 * `reset` is listed WITHOUT a rule on purpose, so the stepper refuses it.
 * See {@link stepCanvasTransform} for why it is not modelled.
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
  // The `DOMMatrix` / `DOMMatrix2DInit` overload is VALID and is REJECTED
  // rather than modelled, deliberately. A reader for it would have to pull
  // `a`…`f` off the argument, and those are prototype getters on a real
  // `DOMMatrix` - so the obvious implementation is right for a plain init
  // object and silently the identity for an actual matrix, which is the
  // same silence this commit exists to remove, moved one level down.
  // Nothing in the office renderer uses the form; if something ever does,
  // this throw is the prompt to model it properly rather than to guess.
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
 * The matrix after one call.
 *
 * `reset` is deliberately NOT modelled here, and is listed in
 * {@link TRANSFORM_AFFECTING_METHODS} so that this throws on it. Modelling
 * the matrix half would be easy - identity CTM, empty stack - and would be a
 * worse answer than refusing, because a real `reset()` also ERASES THE
 * BITMAP. This recorder's whole premise is that the stream IS what was
 * painted; after a `reset()` every call before it has been wiped and no
 * reader models that. Handling only the matrix would close the obvious
 * escape (a `reset()` before a draw, leaving its recorded coordinates
 * unchanged while the real paint lands under identity) and open a quieter
 * one in its place: every earlier call still reading as painted. The
 * oracle already states it does not reconstruct a raster - the beacon's
 * clearance case carries that scope ruling - so erasure is out of its reach
 * by construction, and the honest reply is to stop rather than to model half
 * of it. If the renderer ever calls `reset()`, this throw is the prompt to
 * decide what a recorded stream means across one, not to guess.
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
 * EVERY COORDINATE A CALL TOOK, projected through the matrix in force when
 * it was made.
 *
 * `points` are the (x, y) pairs, in argument order, with a rect expanded to
 * its four corners (see {@link rectGeometry}). `lengths` are the scalars a
 * call carries that are distances rather than positions - a radius, a
 * `maxWidth` - scaled by the same matrix.
 *
 * Units are DEVICE pixels, which is what a CTM maps into: a caller that
 * wants CSS pixels divides by `devicePixelRatio`, as the renderer's own
 * screen-space reset multiplies by it.
 */
interface CallGeometry {
  readonly points: ReadonlyArray<Point2D>;
  readonly lengths: ReadonlyArray<number>;
}

const NO_CALL_GEOMETRY: CallGeometry = { points: [], lengths: [] };

/**
 * A call the renderer made, with WHERE IT LANDED already worked out.
 *
 * `args` is the raw argument list, and stays the right thing to read for
 * everything that is not a position: a string, a sprite ref, a colour, an
 * arity. `screen` is the same call's coordinates after the CTM, and is the
 * right thing to read for every position and size. See
 * {@link createRecordingContext} for why that split is the default.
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
 * An `(x, y, width, height)` rect as its FOUR CORNERS, in perimeter order,
 * rather than an origin and a size.
 *
 * Under a rotated or skewed CTM a rect is not a box, and an origin plus a
 * scaled size cannot be turned back into what was actually painted. Four
 * projected corners always can; a consumer that wants a box takes their
 * bounding box, which is what {@link screenBoxOf} does.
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
 * WHERE EACH METHOD'S COORDINATES SIT IN ITS ARGUMENT LIST.
 *
 * Together with {@link COORDINATE_FREE_METHODS} and
 * {@link TRANSFORM_AFFECTING_METHODS} this is a total classification of what
 * the renderer may call: {@link projectCallGeometry} throws on a method in
 * none of the three. That throw is the tripwire. A context op nobody
 * classified would otherwise be recorded with no geometry at all, which
 * reads exactly like an op that genuinely has none - and a position no case
 * can check is how the whole suite came to measure raw arguments and call
 * them screen pixels.
 *
 * Ten of these were measured against this renderer rather than guessed at
 * (`clearRect`, `fillRect`, `strokeRect`, `roundRect`, `fillText`, `moveTo`,
 * `lineTo`, `arc`, `drawImage`, `putImageData`, plus the sprite marker); the
 * rest are the remainder of the 2D API that takes coordinates, classified
 * ahead of the first caller rather than after it.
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
 * A number DERIVED from a matrix, or a throw naming the matrix it came from.
 *
 * Neither `NaN` nor `Infinity` is a value a geometric comparison can judge,
 * and they are not unjudgeable in the same way.
 *
 * Every ordered comparison with `NaN` is false, whichever way it is written,
 * so a guard reading `> tolerance` and a guard reading `<= 0` BOTH pass on
 * one. `Infinity` is different: against a finite number it compares
 * perfectly well - `Infinity > tolerance` is true - and it defeats a
 * narrower set of guards. One that compares it with ITSELF
 * (`Infinity > Infinity` is false, which is how a matrix with one enormous
 * column and one empty one read as uniform). One that asks for a LOWER
 * bound (`Infinity <= 0` is false, so an infinite tag box counts as
 * painted). And any arithmetic that turns it into a `NaN`
 * (`Infinity - Infinity`, `Infinity / Infinity`), after which the first rule
 * applies again.
 *
 * Both are reachable from a perfectly finite matrix, because the arithmetic
 * in between can overflow. That is the same silence the classification and
 * the non-finite-CTM refusal exist to remove, one level further in, so every
 * derived quantity is checked where it is produced, before anything compares
 * it or divides by it.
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
 * The one factor a CTM applies to a LENGTH - a radius, a `maxWidth`, a
 * glyph's advance.
 *
 * A length has no direction, so there is a single answer only under a
 * SIMILARITY: the matrix's two columns must have the same norm AND be
 * perpendicular. Anything else scales a length differently depending on
 * which way it points, and the honest reply is a throw rather than a number
 * picked off one column.
 *
 * EVERY COMPARISON HERE IS RELATIVE TO THE COLUMNS' OWN SIZE. An absolute
 * floor reads as strictness and is the opposite near zero: at a scale of
 * 1e-5 a slack of 1e-9 is four orders of magnitude of freedom, enough for a
 * matrix whose columns are exactly PARALLEL to pass as perpendicular. The
 * magnitudes a CTM can take are not bounded below, so nothing absolute can
 * be a tolerance on this shape.
 *
 * The matrix reaching here is finite - `recordCall` refuses one that is not
 * - but that says nothing about what the arithmetic BELOW can produce, so
 * each derived value is checked as it is made.
 */
function similarityScaleOf(transform: CanvasTransform, method: string): number {
  const [a, b, c, d] = transform;
  // PRE-SCALED BY THE LARGEST COMPONENT, so no norm can overflow for any
  // finite matrix. `hypot(MAX_VALUE, MAX_VALUE)` is `Infinity`, and an
  // infinite norm compares EQUAL to another infinite one - which is how a
  // matrix with one enormous column and one empty one read as uniform.
  // Dividing through first holds both norms in [0, 2] whatever the matrix's
  // magnitude, and the magnitude goes back onto the answer at the end.
  const largestComponent = Math.max(
    Math.abs(a),
    Math.abs(b),
    Math.abs(c),
    Math.abs(d),
  );
  // THE ALL-ZERO MATRIX, said out loud rather than left to fall out of the
  // arithmetic below - which cannot judge it, since every test that follows
  // measures against a magnitude this matrix is the absence of, and "zero is
  // within a billionth of zero" would be an accident rather than a reason.
  // It paints nothing, and zero is the true length under it: not a shape
  // this helper cannot express. Refusing to credit that zero as something a
  // reader can SEE is `tagBoxesFrom`'s job, and it does it by area.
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
  // PERPENDICULAR AND NON-DEGENERATE, IN ONE NUMBER. Lagrange's identity
  // gives det² + (c1·c2)² = ‖c1‖²‖c2‖², so the area the columns span equals
  // ‖c1‖‖c2‖ exactly when they are perpendicular, and falls away from it as
  // they close up, reaching 0 when they are parallel and the plane has
  // collapsed onto a line. So one comparison rejects a shear and a singular
  // transform together, which is the right shape: a rank-one collapse is not
  // a separate defect, it is a shear taken to its limit, and both are
  // matrices under which a length has no one factor. Testing the dot product
  // instead would need a second test for the collapse, and the two could
  // disagree.
  //
  // On the UNIT columns, so that no product of two magnitudes is ever formed:
  // comparing `|det|` against `‖c1‖‖c2‖` says the same thing in exact
  // arithmetic and not in this one, since at a scale of 1e-200 both norms are
  // ordinary numbers while their product underflows to zero and the
  // comparison degenerates to `0 > 0`. After the pre-scaling the largest
  // absolute component is exactly 1, so the LARGER of the two norms lies in
  // [1, √2]. The smaller is not bounded below by that on its own: it is
  // positive here only because the relative-norm test above has already
  // thrown unless it sits within a billionth of the larger. The unit
  // components these divisions produce are bounded rather than individually
  // guarded, which is what the check on `spanned` is for.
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
  // The magnitude put back, and checked: a similarity whose TRUE norm
  // exceeds `MAX_VALUE` has honest unit columns and an answer that does not
  // fit. A `MAX_VALUE` DIAGONAL is not that case - its columns are already
  // unit after scaling, so the answer is `MAX_VALUE` itself - but
  // `[MAX, MAX, -MAX, MAX]` is: unit columns of norm √2, and √2 × MAX_VALUE
  // overflows.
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
  // CHECKED WHERE THEY ARE MADE. The arguments were finite and the matrix
  // was, and the product of two finite numbers still need not be: a
  // coordinate under a `MAX_VALUE` scale overflows to `Infinity`, and from
  // there every comparison in every consumer takes its passing branch.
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
 * THE FIRST COORDINATE A CALL TOOK, on screen.
 *
 * Throws for a call that took none, which is the reader's half of the
 * tripwire: asking a `beginPath` or a `set:fillStyle` where it landed is a
 * question about the wrong call, and answering `undefined` would let an
 * assertion compare two nothings and pass.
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
 * A screen point in CSS pixels - what a reader's own units are.
 *
 * `screen` is device pixels because that is what a CTM maps into; the
 * renderer's screen-space reset is `setTransform(dpr, …)`, so dividing it
 * back out is what turns a matrix result into the geometry a person sees.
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
 * ONE RECORDING CONTEXT'S LIVE MATRIX, stepped as the calls arrive.
 *
 * Kept beside the call list rather than reconstructed afterwards: a replay
 * that walks the stream from the start is O(n) per lookup and, worse, is
 * something a case has to remember to ask for.
 */
interface RecorderState {
  readonly calls: RecordedCall[];
  readonly matrixStack: CanvasTransform[];
  transform: CanvasTransform;
}

/**
 * Every live recording context, keyed by the proxy handed to the renderer.
 *
 * `drawOfficeSprite` is SPIED rather than called through (see
 * {@link recordDrawOfficeSprite}), so its marker is pushed from outside the
 * proxy - and a marker stamped with anything other than the CTM of the
 * context the blit was issued ON is exactly the fiction this path exists to
 * remove. This map is how the spy reaches that context's matrix.
 */
const RECORDING_CONTEXTS = new WeakMap<object, RecorderState>();

/**
 * Records one call, stamped with where it landed, and then steps the matrix.
 *
 * The stamp is the state BEFORE this call - what a `roundRect` or a blit
 * actually draws under - so a `setTransform` carries the matrix it replaced
 * rather than the one it installed.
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
  // FINITE, the same bar `requiredCoordinate` already sets for a draw
  // coordinate - the matrix had no equivalent, and the asymmetry is the whole
  // argument. A `NaN` component poisons every number derived from it and then
  // fails every comparison downstream SILENTLY, because a comparison with
  // `NaN` is false whichever way it is written: the column-norm test, the
  // span test and `tagBoxesFrom`'s area guard all take their passing branch,
  // so a case counting tags finds them and a case asking whether they overlap
  // finds they do not. Here is where every route into the matrix meets -
  // `setTransform`, `transform`, `scale`, `translate`, `rotate`, and any
  // composition of them - so it is the one place the check belongs.
  if (!next.every((value) => Number.isFinite(value))) {
    throw new Error(
      `stepCanvasTransform: ${method} left the CTM non-finite ` +
        `[${next.join(", ")}]`,
    );
  }
  state.transform = next;
}

/**
 * Pushes a `drawOfficeSprite` marker onto the recording stream of the
 * context the blit was issued on, in the order the real call ran - so it
 * carries the same CTM and the same screen point every other recorded call
 * does.
 *
 * Does NOT call through. `officeSpriteSurface` asks `getContext` on a
 * detached canvas; this suite's stub hands back a fresh recorder bound to
 * the SAME `calls` array, so a call-through would inject `createImageData`
 * / `putImageData` / an empty `drawImage` into the painted context's
 * stream. The marker's ORDER is the fact; the blit itself would be fiction.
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
 * THE RECORDING 2D CONTEXT, and the default every case reads through.
 *
 * WHAT IT RECORDS. Each call is pushed as a {@link RecordedCall}: the method
 * name, the RAW `args` the renderer passed, the CTM in force at that moment,
 * and `screen` - the same call's coordinates projected through that CTM.
 *
 * WHICH ONE TO READ. `screen` for every POSITION and SIZE, through
 * {@link screenPointOf} / {@link screenBoxOf}. `args` for everything that is
 * not one: the string a `fillText` painted, a sprite ref, a colour, an arity.
 *
 * WHY IT IS THE DEFAULT, and not a helper a case opts into. This recorder
 * used to log `setTransform`/`scale`/`translate` faithfully and apply none of
 * them, so every case reading a draw argument's x/y was talking about
 * PRE-transform numbers while believing it had screen pixels. Deleting the
 * renderer's screen-space reset - which governs every sign label and name tag
 * in the office - disturbed no assertion in eighty cases. The measurement
 * that followed was reassuring about what had already landed (three cases
 * change verdict once the oracle transforms; the rest group, dedupe or
 * compare relatively, which a uniform affine preserves) and said nothing
 * about the next case: opt-in accuracy is accuracy nobody opts into, and the
 * next absolute-position assertion would have been born blind in exactly the
 * same way. So the projection is not something to reach for. It is what a
 * call arrives already carrying.
 *
 * WHY `args` SURVIVES BESIDE IT. The raw list is the renderer's INPUT and is
 * a fact in its own right - it is where the text, the sprite ref and the
 * colour live, and a case that means to pin a model-space coordinate can
 * still say so deliberately. Dropping it would not make the default clearer;
 * it would only push every case into unpacking `screen` for a string.
 *
 * WHAT CANNOT BE RECORDED BLIND. {@link projectCallGeometry} throws for any
 * method it has not been told about, and {@link screenPointOf} throws when
 * asked where a call with no coordinates landed. Between them, a new context
 * op cannot quietly arrive with an empty geometry that reads like an honest
 * absence.
 */
function createRecordingContext(calls: RecordedCall[]): unknown {
  const backing: Record<string, unknown> = {};
  // A STATE STACK for `save`/`restore`, the way a real 2D context works.
  // Without this, `backing` is a flat bag every assignment overwrites
  // forever: a plate's `save()` … `letterSpacing = "0.08em"` … `restore()`
  // leaves the RECORDER still reporting 0.08em to whatever measures text
  // after it, though a real browser has already unwound it. That is a
  // property of this double, not of the renderer - real production code
  // never leaked tracking across a save/restore pair - and it is exactly
  // what made an earlier pass over this file measure a name tag drawn after
  // a sign plate as if it were tracked. Restoring past the bottom of an
  // empty stack is a no-op, matching a real context's own behaviour.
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
 * THE RECORDER'S OWN CONTRACT, as cases rather than as comments.
 *
 * Both throws below exist for one reason: to stop a POSITION arriving that no
 * case can check. That is not a hypothetical failure mode here - it is the
 * history of this file, where an oracle that recorded transforms and applied
 * none of them let the renderer's screen-space reset be deleted without
 * disturbing a single assertion in eighty cases.
 *
 * Proving a throw by running a mutant once is evidence for that day. These
 * are the rule the next author trips over, and they sit beside the recorder
 * because that is what they describe.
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
    // `drawFocusIfNeeded` is a real 2D method the office never calls, and it
    // is absent from all three classifications DELIBERATELY - it is the probe
    // this case needs. Should the office ever draw a focus ring, list it in
    // `COORDINATE_FREE_METHODS` and point this case at another unclassified
    // method: what is under test is the refusal, not this particular name.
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
    // The absence is honest - `beginPath` really has no geometry, and its
    // `screen.points` really is empty. What must not happen is the READER
    // answering anyway: an `undefined` anchor lets an assertion compare two
    // nothings and pass, which is the silence one level down from the one
    // the classification above removes.
    expect(beginPath.screen.points).toEqual([]);
    expect(() => screenPointOf(beginPath)).toThrow(
      "beginPath carries no coordinates to read",
    );
  });
});

/**
 * Deliberately NOT `DEFAULT_COMM_GRAPH_VIEW` (`{x:0,y:0,zoom:1}`) - a view
 * equal to the default enables auto-fit, which frames the floor and leaves
 * the camera at whatever position that produced rather than the identity
 * camera this suite's expected coordinates are computed against.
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
   * What the CTM does to a length here, relative to a CSS pixel. `1` while
   * the text is painted in screen space; the camera's zoom while it is not.
   * {@link tagBoxesFrom} needs it because a glyph's width comes from the FONT
   * STRING, which the matrix scales as surely as it scales the anchor.
   */
  readonly cssScale: number;
  readonly blockId: number;
}

/**
 * REPLAY the calls in order, keeping the canvas state a real context
 * would have at each `fillText` - `save`/`restore` bracket `set:font`
 * and `set:letterSpacing` the same way the fixed `createRecordingContext`
 * now tracks them, so this mirrors the fixed harness rather than
 * assuming a global, unwound state.
 *
 * The anchor comes off the recorded call's SCREEN geometry, so these records
 * describe where the text landed rather than what the renderer asked for.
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
 * One of a tag box's own numbers, or a throw naming the reading.
 *
 * Same reason as {@link requiredFiniteDerivation}, at the other end of the
 * pipe: `collisions` asks `left < right`, and the area guard below asks
 * `width <= 0`, and BOTH pass on an `Infinity` or a `NaN`. A box whose
 * numbers are not real numbers is not a box a case can reason about.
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
 * ONE ENTRY A TAG. `drawScreenLabel` paints a name tag five times inside
 * one save/restore pair - four backing offsets, then the true anchor -
 * and never draws anything else in between; a sign plate's own bold
 * face is a separate save/restore pair entirely. Group by block, keep
 * only blocks whose face is NOT bold (a tag, not a plate) - by the font
 * the call was made under, not by parsing the text - and take the LAST
 * fillText in each: the exact anchor, with no backing offset.
 *
 * DE-DUPLICATED by (text, x, y): the settling flushes redraw a STILL
 * scene identically frame after frame, so the same tag's block appears
 * several times over with the exact same anchor and reading - real
 * repeats of one frame, not several agents that coincide. Keeping every
 * copy would make an unmoved tag "collide" with its own earlier frame at
 * zero distance, which is not the finding this case checks.
 *
 * EVERY NUMBER HERE IS CSS PIXELS ON SCREEN. The anchor is the recorded
 * call's projected one; the width is modelled from the font string and then
 * scaled by what the CTM does to a length, because a real context magnifies
 * the glyphs by the same matrix that moves the anchor. Under the renderer's
 * screen-space reset that scale is 1 and the widths are the face's own - the
 * case that pins the reset itself is F5.
 *
 * A READING WITH NO AREA IS NOT A READING, and this throws on one rather
 * than reporting it. Every case here that counts boxes is claiming a tag was
 * PAINTED - "both desk tags actually painted, not zero/one of them" - and a
 * box of zero width or zero height satisfies a count while covering no pixel
 * at all. It is reachable: a CTM that collapses the plane onto a point is a
 * degenerate similarity, which {@link similarityScaleOf} answers honestly
 * with `0`, leaving every anchor where it was and every box an empty one at
 * it. `collisions` would then find nothing to report either, since it asks
 * for a strict overlap. Presence is the claim; area is what makes it one.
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
 * Two boxes count as colliding when their baselines are within one line
 * height of each other - INCLUSIVE, so the tag `layoutNameTags` stagger
 * drops exactly one line below a collision (`NAME_TAG_LINE_HEIGHT` away,
 * never less) still counts, which is the "centre ±
 * measured width / 2" box test - AND their measured x-ranges overlap. A
 * cubby storey shares one baseline, so the ordinary case is caught at
 * `dy === 0`; the widened window is what still catches a stagger the
 * layout pass moved.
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
   * One drawn frame per flush, on a clock of this suite's own.
   *
   * The loop is rate-capped at 30fps off the timestamp rAF hands it, and a
   * suite runs many frames inside one wall-clock millisecond - so handing it
   * `performance.now()` makes "how many frames did I flush" depend on how
   * fast the machine got here, and every frame after the first in a batch
   * silently draws nothing. A synthetic clock that steps past the interval
   * each time is what makes a flush mean a frame.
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

    // An EIGHT-tile board is 128 screen pixels, which the abbreviated reading
    // fits and the spelt-out one does not. Matched on the abbreviation rather
    // than on a word, because what this case is about is WHERE the text lands,
    // not which rung the width picked. It used to be two tiles, which is
    // thirty-two pixels - below every reading of a roster, so the board fell
    // to a bare total and there was no "0D" on the canvas to find.
    //
    // A FILTERED COPY IS FINE. The matrix a call was made under travels on
    // the call itself, so picking one out of the stream no longer loses it -
    // this used to have to take the index in the whole recording and replay
    // up to it.
    const boardText = calls.find(
      (call) =>
        call.method === "fillText" &&
        typeof call.args[0] === "string" &&
        call.args[0].startsWith("0D"),
    );
    if (boardText === undefined) {
      throw new Error("expected the board's abbreviated roster on the canvas");
    }

    // MEASURED WHERE IT LANDED, not off the raw argument. A board label is
    // drawn AFTER the screen-space reset, so its argument is already a screen
    // coordinate and the CTM is meant to be the device scale alone - which
    // makes the assertion below identical to the raw one while the renderer
    // is right, and different the moment it is not. Reading `args[1]` cannot
    // tell those apart: deleting the reset leaves every argument in this file
    // untouched and moves the paint, which is how it survived the whole suite.
    const dpr = window.devicePixelRatio || 1;
    expect(
      isDeviceScaleTransform(boardText.transform, dpr),
      "board lettering is drawn in screen space",
    ).toBe(true);

    // Fixed camera (zoom 1, x=5, y=0): the projected anchor for tile (2,2)
    // with an eight-tile board centred on it is
    // x = 2048 + 2*16 + (8*16)/2 = 2144, screenX = 2144 * 1 + 5 = 2149. The
    // unfixed renderer instead multiplies the raw tile by OFFICE_TILE with no
    // projector at all, landing four figures short at screenX = 101.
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
     * The seat's own tile width - a REQUIRED argument, not a default: a
     * seated tag is fitted to exactly this width, so a caller that means to
     * exercise that fit (the cluster below) has to say so, and every other
     * caller has to say it does not mean to.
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
   * A floor with a chair far from its door, and the view that plans it.
   *
   * Far on purpose: an agent REVEALED while playback is running walks in from
   * the door rather than appearing in its chair, so a long walk is a walker
   * that stays a walker for as many frames as a case needs.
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
   * Renders the office, then reveals the walker on a second commit.
   *
   * The first sync seats everybody silently - that is what a first sync is -
   * so the walker has to arrive on a later one, with playback running, to be
   * announced as a walk-in rather than simply appearing in its chair.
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
    // A PARALLEL SCENE, the trick this suite already uses for the lod-0 pips:
    // jsdom draws nothing, so the fixture's own claim - that the worker is a
    // walker and not somebody sitting down - is checked against the same view
    // fed the same two syncs, rather than assumed.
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
    // The control that makes it a walker case: the other agent is seated,
    // unselected and unhovered, so the middle band leaves it unnamed.
    //
    // "Alpha Sitter" itself is no longer a possible reading at this
    // zoom - a 1-tile seat's 16px budget only ever admits its initials, "AS"
    // (the search-matched sibling case above proves that is exactly what a
    // QUALIFIED sitter paints here). Asserting the absence of a string the
    // fit ladder can never produce would pass whether or not the LOD-1
    // guard exists at all, so the control has to be the reading the ladder
    // WOULD paint if the guard were gone.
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

    // BOTH are matched, and the seated one is the control: a match ring
    // paints its agent's name itself, so counting occurrences of one name
    // alone cannot tell a name tag from a ring. What can is that a matched
    // WALKER is painted exactly as often as a matched sitter - the same ring,
    // and the same tag. Drop the tag for walkers and the walker's count falls
    // short of the sitter's by one label's worth of calls.
    //
    // The sitter's own tag is now fitted to `seatAt`'s one-tile seat
    // (16px at this zoom), and "Alpha Sitter" (12 chars) fits nothing past
    // its initials - "AS" - so the FULL "Alpha Sitter" string this case used
    // to count is gone from the canvas entirely. The walker keeps its
    // written name (`fitTiles: null`), so the count this case is actually
    // about - a matched walker named exactly as often as a matched sitter -
    // now has to compare the walker's WRITTEN reading against the sitter's
    // FITTED one, not the same string on both sides.
    const walker = paintedText().filter((text) => text === "Alpha Walker");
    const sitter = paintedText().filter((text) => text === "AS");
    expect(sitter.length).toBeGreaterThan(0);
    expect(walker.length).toBe(sitter.length);
  });

  it("F10: names an ordinary walker at LOD 2", () => {
    renderWithWalker({ view: walkInView(), camera: CLOSE_UP_CAMERA_VIEW });
    calls.length = 0;
    flushRaf(2);

    // Close-up names everything. Nobody is hovered, selected or matched here;
    // at this zoom that is not a question anybody asks - `drawNameTags` only
    // consults `isNameTagCalledFor` when `lod === 1`, so at LOD 2 there is no
    // guard left to be vacuous about. This negative is real: it is the FIT
    // ladder alone standing between "Alpha Sitter" and the canvas, and
    // removing the fit (the seated tag drawing its written name, as it did
    // before this fix) paints it and reddens this line.
    //
    // The sitter's tag is fitted to its one-tile seat (32px at this
    // zoom), which admits "Alpha" (its first word) but not the written
    // "Alpha Sitter" (72px) or a clip that keeps the required six characters
    // in front of the ellipsis. The walker is unaffected (`fitTiles: null`).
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
    // NAME_TAG_MIN_CLIPPED_CHARS = 6 is a floor the clip rung enforces, not
    // a number any existing renderer case pins - moving it to 5 changes
    // zero expectations elsewhere in this file. This is the one boundary
    // case built to land exactly on it, through the real render path.
    //
    // budget = officePlateWidthPx(1, 2.5) = max(1, 1) * 16 * 2.5 = 40px.
    // 2.5 >= 1.6, so this is LOD 2 - everyone is named, no hover/select/
    // match needed. Tag face in this harness is untracked, 10px * 0.6em =
    // 6px/char.
    //
    // "Bartholomew Quigley" (19 chars = 114px) does not fit written. The
    // clip rung tries the longest kept-prefix-plus-ellipsis that fits,
    // stopping at the floor: kept=6 gives "Bartho…" (7 chars = 42px), which
    // is OVER the 40px budget - and 6 is the last kept-length the rung will
    // try, so the clip rung yields nothing rather than trying kept=5. The
    // first word, "Bartholomew" (11 chars = 66px), also misses. Only the
    // initials rung fits: "BQ" (2 chars = 12px).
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
    // The original fixture: ordinary two-word names. Gone now is
    // the initials rung this case used to land on ("AB BQ GS DA ED" at eight
    // tiles) - below the first-names rung the HQ board now counts instead of
    // lettering, so pinning "all five named, none dropped" needs a board
    // wide enough for a name rung to actually fit. Forty-eight tiles is
    // 768px; the widest rung, the five names written out in full, is
    // sixty-six characters - 66 * 6.8 + 8 = 456.8px - comfortably inside it.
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
    // FIVE ENTRIES, spelt out in full and uppercased (`signPlateText` upper-
    // cases every plate). The sixth (Zeta Idle) is outside the five hottest
    // and stays off; the fifth is the one the old character budget used to
    // drop, and the one the old ladder's initials rung used to letter away.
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
    // EIGHT tiles each, the width a real board has. At two the pair is not
    // comparable: 32px is below every reading of this roster, so both fall to
    // the same bare total and "5" is a true thing to say about five agents
    // whether or not the board names them.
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
      // EIGHT ROWS DOWN, not eight columns across. Side by side these two
      // eight-tile boards letter close enough that their plates overlap, and
      // the frame's shared occupancy set now drops the loser instead of
      // painting them through each other - which left this case with one
      // plate where it counts two. The case is about what the two boards SAY
      // over one roster; where they hang is the fixture's own business, so it
      // hangs them somewhere a reader could actually read both.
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
    // Required rule: the HQ board ranks its five hottest agents; an ordinary
    // board reports the doing/waiting/idle buckets. They must not read the
    // same over an identical roster - the unfixed renderer gives both boards
    // the same officeBoardSummary text.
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
          // Not vacuous: each kind of sign that is owed is in this office.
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
        // Not vacuous: Building has zooms with and without a sign under it.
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
    // THE CANVAS HANDS THE SCENE'S TALLY TO THE RESOLVER. A hand-built
    // empty tally would letter `INFIRMARY · 0 OF n` at close-up; the
    // live count is what proves the seam. Close-up is
    // `OFFICE_LOD_CLOSEUP_ZOOM` (1.6), the band the counter exists at.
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
   * T5: the block map's new `quad` drawable actually reaches the
   * canvas as a filled path.
   *
   * A rewrite changed what a lod-0 region emits - four PROJECTED corners
   * instead of an axis-aligned box - but nothing upstream of the renderer
   * proves the new `kind: "quad"` arm of `drawDrawableLayer` is wired at
   * all. A painter that started emitting `quad` and a canvas that had not
   * grown the case for it would drop every overview region silently: the
   * frame would carry the drawable, `officeBakesIntoStaticFloor` would let
   * it through same as today, and the screen would just show whatever was
   * there before. Driven through the same `officeElementWithView` +
   * `painter.floor` override F5 and F10 use above, rather than a real
   * isometric plan and camera zoom, because what is under test is the
   * SWITCH in `drawDrawableLayer` - `office-plan-perf.measure.ts` and
   * `office-overview-coverage.test.ts` already cover the isometric painter
   * producing the right quads from a real Campus/City plan.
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
        // The real floor painter never emits a `quad` (its projector is the
        // identity, so `block` is all it needs) - this stands in for an
        // isometric painter's lod-0 answer without standing up a real
        // isometric plan, and only at lod 0: at lod 1/2 it falls back to the
        // real painter so the case still exercises actual floor content
        // (walls, ground) rather than an empty frame either way.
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

    // Below `OFFICE_LOD_OFFICE_ZOOM` (0.7): the camera this suite's other
    // cases hold at zoom 1 sits in the lod-1 band, which would route through
    // the real painter and never reach the override. Named, because the
    // screen corners asserted below are this zoom's own arithmetic.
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
    // The four corners, in the perimeter order `quadOf` builds them: the
    // opening `moveTo` at the first point, then a `lineTo` per remaining
    // corner - proving the renderer traces the drawable's own points rather
    // than deriving a shape from a bounding box.
    //
    // WHERE THEY LAND, not what was passed. A block map is painted under the
    // CAMERA's transform, so the screen corner of a drawable point is
    // `point * zoom + camera` in CSS pixels - the same arithmetic F5 spells
    // out for a sign anchor, one layer earlier. Asserting the raw arguments
    // proved the renderer read the drawable's points; asserting these proves
    // the quad it traced is also the quad the camera puts on the screen.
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

    // The whole point of a `quad` over the old equal-area `block`: nothing in
    // this frame paints a rectangle sized to the region. The one `fillRect`
    // this frame is allowed is the background clear at frame top, which
    // covers the full viewport and is unrelated to the quad's own bounds.
    const rectCalls = calls.filter((call) => call.method === "fillRect");
    expect(rectCalls).toHaveLength(1);
    // The clear starts at the viewport's own origin ON SCREEN - it runs under
    // the frame-top screen-space reset, before the camera transform goes in,
    // so the camera's `x: 5` must not reach it.
    expect(screenBoxOf(rectCalls[0])).toMatchObject({ left: 0, top: 0 });
  });

  describe("CommGraphOfficeCanvas fixup 3 - N1 Find annotates an agent, not its parts", () => {
    /**
     * The reproduction: a real City office, everybody working, Find
     * matching the first agent. City builds its agents out of many parts, and
     * since F4 each part is separately hit-testable - so this is the scene where
     * "one region, one label" and "one agent, one label" differ by thirty.
     */

    /**
     * One agent is given a name no other agent shares a substring with, so the
     * query matches exactly one. The fixture's own names run "Agent 1",
     * "Agent 10", ... - searching one of those matches several agents and the
     * counts below stop being about one agent's parts.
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
     * Every `fillText` pass that NAMES this agent, truncation included.
     *
     * The ordinary tag cuts a long name to fit - "Quilfeather Zarrowmere" is
     * painted "Quilfeather Z…" - so counting exact matches misses the very
     * label this case is about. That is how the shipped case passed
     * while two names were being drawn: the long name hid the truncated tag,
     * and only Find's untruncated copy was counted.
     *
     * Case-sensitive on purpose. A cabin's own plate is set in capitals
     * ("QUILFEATHER…"), and that is signage naming a room, not a name tag.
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
      // ZOOM RAISED: a City lot is one tile, and a seated tag is
      // now fitted to that seat's own width. At zoom 1 the one-tile budget
      // (16px) admits nothing past initials ("QZ"), which drops this case's
      // own mechanism - a TRUNCATED tag, not an initialed or dropped one.
      // Rung 2 needs at least a 7-glyph clip ("Quilfe…") to fit, which needs
      // 42px; 2.7 clears that (43.2px) while staying well inside the zoom
      // range this suite's other City cases already use.
      const matched = renderCity(2.7, LONG_MATCH);
      await findFor(matched.name);
      calls.length = 0;
      // ONE frame. Every count below is per frame, and a flush is a frame.
      flushRaf(1);

      // The control this case exists to be. A long name is painted
      // "Quilfe…" by the tag path and in full by Find, so the two strings
      // differ and an exact-match count sees only one of them - which is
      // exactly how this case passed while two names were on screen.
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
      // ONE frame. Every count below is per frame, and a flush is a frame.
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
      // ONE frame. Every count below is per frame, and a flush is a frame.
      flushRaf(1);

      // The control: unhovered, unselected and unmatched, this agent has no
      // name on the canvas at all, so the positive above is Find's doing.
      expect(namePaints(matched.name)).toBe(0);
    });

    it("rings a matched agent once over all of its parts", async () => {
      const matched = renderCity(1, ONLY_MATCH);
      await findFor(matched.name);
      calls.length = 0;
      // ONE frame. Every count below is per frame, and a flush is a frame.
      flushRaf(1);

      // One ring an agent, not one a part. F4's regions are untouched - the
      // pointer still resolves to whichever part was clicked - but an agent is
      // annotated as the one thing a reader is looking for.
      const rings = calls.filter((call) => call.method === "strokeRect");
      expect(rings).toHaveLength(1);
    });
  });

  /**
   * `drawNameTags` reports the agents it PLACED a tag for, not the agents it
   * OFFERED one to: `layoutNameTags` is greedy and drops a tag with nowhere
   * free rather than drawing it over a neighbour, so an agent can qualify for
   * a tag, be offered one, and still end up unnamed by that path. Find is
   * supposed to fill in for exactly that agent - never for one whose tag was
   * actually drawn, which would just be a second name at the same anchor.
   *
   * Real desks are not close enough for this on their own: Towers, Building,
   * Mission Control, Campus and City all space a room's chairs several tiles
   * apart (checked directly against `layoutNameTags`, fed the real projected
   * anchors of a real `one-team(12)` office in every registered view, with
   * every candidate's name forced to the 14-character cap `truncate` allows
   * - nothing ever collided). So this cluster is a small HAND-BUILT Floor
   * layout, the same pattern `F5`/`F10`/`walkInView` above already use to get
   * exact control over tile positions - real `OfficeScene`, real
   * `drawNameTags`, real `layoutNameTags`, real `drawFindOverlay`, nothing
   * stubbed - just four desks one tile apart instead of a real plan's wider
   * spacing.
   */
  describe("CommGraphOfficeCanvas fixup 4 - a tag DROPPED for collision still gets exactly one name, from Find", () => {
    /**
     * Four desks, one tile apart, all in the same row. Each name is well
     * past `MAX_LABEL_CHARS` (14), so every tag truncates to the same
     * 14-character width - the exact shape `office-name-tags.test.ts`'s own
     * "skips a tag with nowhere free" case uses, just reached through the
     * real renderer instead of `layoutNameTags` directly. `layoutNameTags`
     * places in ascending `centerX` order and has three slots (the anchor
     * plus two shifts); a one-tile pitch at zoom 1.6 puts even the two
     * FARTHEST apart of these four within the tag's own width, so all six
     * pairs overlap and the fourth (rightmost) is the one left with nowhere
     * to go.
     *
     * A seated tag is fitted to its own seat, so
     * two neighbours' tags then never overlap BY CONSTRUCTION - which
     * retires a one-tile-pitch collision as a real scenario: a seat that
     * narrow would have fitted its neighbour's tag down to initials long
     * before the pitch mattered. So each seat here is given `width: 4` -
     * 102.4px at this zoom, enough to hold a full 14-character tag (84px)
     * unfitted - while the desks stay one tile apart. A SEAT wider than its
     * own desk is spacing no real plan produces; it exists here only to let
     * this fixture keep proving what it always proved (a collision
     * `layoutNameTags` itself has to resolve) without also becoming a test
     * of the fit ladder, which the resolver's own suite already covers.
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
      // ONE frame. Every count below is per frame, and a flush is a frame.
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
      // ONE frame. Every count below is per frame, and a flush is a frame.
      flushRaf(1);

      expect(namePaints(placed)).toBe(PASSES_PER_LABEL);
    });
  });

  describe("CommGraphOfficeCanvas fixup 8 (name tags) - dense cubby rows never overprint their neighbours", () => {
    /**
     * THE SITTING'S OWN REGRESSION, replayed from the frame's recorded
     * `fillText` calls - POST-`layoutNameTags`, the placed output, not what
     * each tag asked for before layout touched it. That still catches the
     * finding: `layoutNameTags` resolves a collision by shifting the loser
     * down exactly one line height (`NAME_TAG_LINE_HEIGHT`) and checking the
     * strict `<` in `overlaps()`, which only asks whether the two boxes'
     * baselines coincide - a shift of exactly one line height already
     * clears that strict check, so the tag is PLACED rather than dropped,
     * still sitting horizontally on top of its neighbour. `collisions()`
     * below reopens exactly that gap: its baseline window is INCLUSIVE
     * (`dy <= NAME_TAG_LINE_HEIGHT`, not `<`), so a tag the layout pass
     * staggered one line down still counts as a neighbour rather than
     * reading as resolved. A case built from `layoutNameTags`' own strict
     * check would never see this - it would have to reimplement the exact
     * mechanism being tested, which begs the question - so this reads the
     * canvas's actual painted boxes and checks them under the
     * "centre ± measured width / 2" rule instead of the placer's own.
     *
     * ZOOM 3, not 2: at a one-tile budget of 16 px (zoom 2) the honest
     * ladder answer for this fixture's `team-N-lead` / `team-N-member-K`
     * names is `null` - they are single hyphenated words with no rung 3
     * (one word has no "first word" distinct from itself) and no rung 4
     * (one word's initials is one letter, which never qualifies) - so a
     * collision assertion at zoom 2 would be checking boxes that were never
     * drawn. At zoom 3 the one-tile budget is 48 px and every reading in
     * this fixture resolves, so the cubby rows the finding is about are
     * fully populated and a collision check means something. See the zoom-2
     * companion below for the "or nothing" half of the same finding.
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
      // A settled floor draws nothing new once nothing has changed (the
      // frame loop's own idle gate), so this reads the accumulated calls of
      // the settling flushes themselves rather than resetting and hoping
      // for one more - a STILL scene redraws the same frame identically,
      // and the de-duplication in `tagBoxesFrom` collapses those repeats
      // back to one. Nobody is revealed mid-flight (one sync, `playing`
      // stays false throughout `officeElementWithView`'s default render),
      // so every character here is seated and none is a walker staggering
      // the read.
      flushRaf(3);
    }

    it("keeps every seated character's placed tag box disjoint from its neighbours', post-layout (309 Building, zoom 3)", () => {
      const epic = makeTestEpic("triage", 309, 1);
      const agents = epic.agents.map(canvasAgent);
      const probeAgents = agents.map(officeAgentInput);

      renderBuildingAtZoomOverCluster(agents, probeAgents, 3);

      const records = replayFillText(calls);
      const boxes = tagBoxesFrom(records);
      // ANTI-VACUITY: a case that found nothing to check is not a case.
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
   * The render loop's effect used to list `applyCanvasSize`, `peekScene` and
   * `syncLodBand` as dependencies beside `officeView`, `resolvedTheme` and
   * `runtime` - three callbacks whose own identity is stable across every
   * interaction below, so the listing cost nothing YET. But an identity
   * change in any one of them tears the whole loop down, and the cleanup
   * calls `staticLayer.release()`, throwing away the floor's baked bitmap -
   * the most expensive thing the tile holds. These cases pin the loop's
   * actual restart count through real interactions, which is the fix's
   * point: a callback identity change should not be able to cost the office
   * its floor, whether or not one happens to change today.
   */
  describe("CommGraphOfficeCanvas fixup 5 - the render loop restarts only for a view pick or a theme flip", () => {
    /**
     * `getContext` is also how the floor's static layer bakes an offscreen
     * chunk - a fresh `document.createElement("canvas")` per bake, never
     * inserted into the document - so counting every call would drown the
     * one this suite cares about in bakes that have nothing to do with the
     * render loop restarting. Only a CONNECTED canvas is the one the loop's
     * own `get2dContext` opened on mount, once per effect activation - a
     * START. A restart is a START of a new loop AND a RELEASE of the old
     * layer's bitmap, so `OfficeStaticLayer.prototype.release` is spied on
     * too: a case that only checked one of the two could not tell "the loop
     * never restarted" from "the loop restarted without releasing anything",
     * which is its own way of losing a floor's memory.
     */
    let mainCanvasContextCalls = 0;
    let totalCanvasContextCalls = 0;
    let restoreMainCanvasGetContext: (() => void) | null = null;
    let releaseSpy: MockInstance<() => void>;

    beforeEach(() => {
      mainCanvasContextCalls = 0;
      totalCanvasContextCalls = 0;
      restoreMainCanvasGetContext = stubGetContext(
        function (this: HTMLCanvasElement) {
          if (this.isConnected) mainCanvasContextCalls += 1;
          totalCanvasContextCalls += 1;
          return createRecordingContext(calls);
        },
      );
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
     * Runs frames until the floor stops drawing, and PROVES it stopped.
     *
     * The office `renderLoop` builds is idle: despite the helper's name the
     * first sync seats both agents, so nothing walks and `isAnimating` is
     * false from the start. The gate still paints the first frame - its
     * last-drawn minute begins at -1 - and only then refuses, so a case that
     * measures straight after mount is measuring the settling frames, not a
     * parked office.
     *
     * "Draws nothing" has to mean the DRAW PATH did not run, not merely that
     * nothing got ALLOCATED: a frame built from an already-cached bitmap and
     * already-cached sprites allocates zero canvases either way, so
     * `totalCanvasContextCalls` alone cannot tell "refused" from "drew, had
     * nothing new to bake." `OfficeScene.prototype.frame` is the proxy for an
     * actual drawn frame - this suite's own `lastFramedRect` already commits
     * to that reading ("the world rect of the most recent frame, or `null` if
     * NONE WAS DRAWN"), and the call site sits at the one spot between the
     * gate's refusal and every downstream draw call that nothing skips: the
     * gate's `if (!draw) { … return; }` returns before camera work, shift,
     * auto-fit, `advanceCamera` and `worldRectOf` - all of
     * which run unconditionally on a drawn frame, ending in this one call.
     * `scene.isAnimating` is NOT this proxy: it is read as an argument to
     * `shouldDraw` itself, so it runs on a REFUSED frame too.
     *
     * The spy is the CALLER's, not this helper's: a shared helper that owned
     * its own spy would need either a fresh one per call (restored how?) or
     * one that outlives the office it was taken on, and a caller comparing
     * against the wrong office's call count would never know. Passed in, the
     * caller reads a `calls.length` DELTA across exactly the frames it cares
     * about - which is also why the returned allocation count is a courtesy
     * for callers that still want it, never a thing this helper asserts on
     * its own: mount already drew and baked before this runs.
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
     * A native wheel WITHOUT a modifier key pans; the camera it moves lives
     * on `runtime`, a `useState` initial value the render loop's effect does
     * not depend on, so this is a case where the real interaction and the
     * question "did the loop restart" are provably about two different
     * things - unlike a `view` prop rerender, which changes nothing the
     * component actually reads for panning and would only ever measure
     * itself.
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
     * A native wheel WITH a modifier key zooms about the cursor. `zoomAbout`
     * mutates the camera synchronously and reads no React state to do it, so
     * there is nothing left for this case to synchronize on before checking
     * for a restart - unlike the pan case above, a zoom needs no fake-timer
     * flush either.
     *
     * The two deltas below are chosen to cross both LOD-band thresholds (see
     * `office-lod.ts`) in turn, which used to be the highest-risk shape of
     * this gesture: it drove `syncLodBand`, a callback the render loop's
     * effect once depended on. That callback is gone - the loop now reads the
     * band straight off the camera inside the draw call - so nothing here
     * synchronizes on it any more either; the deltas are kept because a zoom
     * that crosses both bands still exercises `zoomAbout` more thoroughly
     * than a token wheel notch would.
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
     * `applyCanvasSize` reads the CONTAINER's measured rect, so the real
     * trigger is that rect actually reporting a new size before the resize
     * listener runs - the stubbed `getBoundingClientRect` this whole describe
     * installs never changes on its own, which is exactly why a bare
     * `dispatchEvent` proves nothing without it.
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

      // Precondition: the bitmap actually resized.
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
     * `peekScene` closes over `epicId` alone, so an `epicId` change is the
     * one thing that makes it return null for what `ensureScene` then treats
     * as a fresh epic - and that is exactly the case the render loop must
     * restart for: a scene swapped out from under a stale bitmap, with
     * nothing else about the effect's own dependencies moving.
     *
     * ONE `OfficeView` object, reused for both renders - its `plan` reads a
     * mutable flag rather than closing over a fixed layout, so `officeView`
     * keeps one identity across the swap. `officeView` is already, correctly,
     * a dependency of the render loop's effect; if the case handed it a new
     * object per epic (the obvious way to get a "different roster"), a
     * restart would prove nothing about `epicId` - the officeView change
     * alone would explain it, on the buggy code same as the fixed one.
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
      // A DIFFERENT roster of the same size, seated at different tiles - the
      // floor drawables genuinely differ, so this is a stale bitmap that
      // would otherwise survive the swap, not an empty scene that would hide
      // the bug either way.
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
     * A CUSTOM theme repaints the whole cascade without moving the mode or
     * the preset - `resolvedTheme` (the mocked hook above) never sees it, so
     * the ONLY signal that a repaint happened is `useThemeRevision()`, which
     * runs for real against the real applier (nothing in this file mocks it).
     * Verified directly before building this on it: a real
     * `useThemeLibraryStore.setState({ contrast: … })` does move
     * `getThemeRevision()` under jsdom.
     *
     * `themeRevision` sits in the static layer's KEY, read through
     * `useEffectEvent`, so the loop's own effect never restarts for it - the
     * rebuild happens inside the SAME effect instance, on the next drawn
     * frame's `sync()` call. That means neither of the two counters this
     * describe already has can see it directly:
     * `mainCanvasContextCalls` only counts `getContext` on the CONNECTED
     * canvas (the loop's own, opened once per effect activation), and
     * `releaseSpy` watches the PUBLIC `OfficeStaticLayer.release()`, which is
     * only ever called at effect cleanup - a key mismatch inside `sync()`
     * drops chunks through the class's PRIVATE `releaseChunks()` instead
     * (confirmed by reading `office-static-layer.ts`), so neither fires here
     * even on a genuine rebuild.
     *
     * What DOES change, confirmed empirically first: a dropped chunk with no
     * held survivor is baked fresh on the next `hold()`, which allocates a
     * brand-new offscreen canvas - one more `getContext` call, on a
     * DISCONNECTED canvas this time. `totalCanvasContextCalls` (every
     * `getContext` call, connected or not) is what makes that visible from
     * outside the component: a delta of exactly 1 there, with
     * `mainCanvasContextCalls` still 0, is "the layer rebuilt once and the
     * loop did not restart" - the actual pair this case has to prove, not
     * the release-spy pair the other positives use, since those restart the
     * whole effect and this deliberately does not.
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
      // The draw path itself ran exactly once for the bump - the allocation
      // count alone cannot distinguish "drew and rebuilt" from "drew and had
      // nothing to rebuild", and a gate defeated into always drawing would
      // still show a delta of 1 on the allocation count here by coincidence.
      expect(frames.mock.calls.length - drawnBefore).toBe(1);
      expect(mainCanvasContextCalls).toBe(0);
      expect(releaseSpy).not.toHaveBeenCalled();
    });

    /**
     * The control that stops the fix being "always draw".
     *
     * `invalidateFrame` on a revision change buys ONE frame. Nothing else may
     * buy any: if a parked office drew even one frame per rAF without a reason,
     * the case above would pass for the wrong reason and the tile would be
     * burning a bake a frame forever. Deliberately several flushes, not one.
     *
     * The allocation assertion is kept alongside the draw-path one, not in
     * place of it: a gate planted to always draw still allocates nothing once
     * the bitmap and sprites are cached, so the allocation count alone cannot
     * fail here even though the defect it is meant to guard would be live -
     * the draw-path delta is the one that actually carries this case.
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
    // ZOOM RAISED: Orchestrator's desk is two tiles, and at
    // zoom 1 that budget (32px) admits nothing readable - not even initials,
    // since "Orchestrator" is one word - so its tag is DROPPED there rather
    // than qualified. 1.5 is still inside LOD 1 (below the 1.6 close-up
    // threshold) and gives 48px, which fits the clip rung's longest reading,
    // "Orchest…" (7 kept characters).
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
    // See the "when selected" case above for why this is 1.5, not 1.
    //
    // Hit-testing reads the runtime's LAST DRAWN frame's hit regions - the
    // removed directory row's own `onPointerEnter` set hover state directly
    // with no hit region involved at all, so this case now needs a frame to
    // exist before it can hover anything. A hit region's rect is WORLD
    // (sprite) space, not screen space - the "feed it straight in as a
    // screen coordinate" trick the F6 double-click cases use only works
    // there because their camera is the identity (zoom 1, x/y 0), so world
    // and screen coordinates coincide by construction. This camera is
    // zoom 1.5 with a real x/y offset (`realTowersFocusedAtZoom` centres the
    // seat book's own focus on screen), so the hit region has to be run
    // through the actual camera transform - recovered here via
    // `cameraFromFrame` off the same real drawn frame - rather than handed
    // to `fireEvent` as-is.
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
    // PASSES FOR A DIFFERENT REASON now: at zoom 1 Orchestrator's
    // own tag is fitted to its two-tile seat and finds nothing readable to
    // keep (not even initials - "Orchestrator" is one word), so the tag is
    // DROPPED here and it is Find's own untruncated copy that names the
    // agent, not a qualified ordinary tag any more.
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
    // Reviewer, Bay lead and Bay member all fit their two-tile seat (64px)
    // whole. Orchestrator (12 chars, 72px) does not, and comes down to its
    // own clip rung, "Orchestra…" (9 kept characters) - fitted to its seat,
    // not truncated at the scene's flat 14-character cap.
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
    // Filtering recorded `fillText` calls for the four agents' FULL names is
    // vacuous: at office lod (zoom 1, below the close-up threshold) every
    // one of these seats is two-tile (Towers has no cubbies at all - see
    // the anchor describe below), so even an UNGUARDED tag would ladder
    // down to something short of the written name - "Bay" for `Bay lead`/
    // `Bay member`, nothing at all for the single-word `Orchestrator`/
    // `Reviewer` - never the full name either filter checks for. Confirmed:
    // deleting the LOD-1 `isNameTagCalledFor` guard block from the renderer
    // left the whole suite (all 72 cases) passing. So this asserts over the
    // TAG FACE instead - every reading the ladder could produce for these
    // names, not just the written one - via the same replay/box machinery
    // A.3 uses, which already separates tags from plates by the font the
    // call was made under. THIS is what pins the guard: with it deleted,
    // `Bay lead`/`Bay member` ladder down to "Bay" at the 32px office-lod
    // budget and this case reddens on that reading; with the guard present,
    // it stays green because nothing paints at all.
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
     * `office-scene.ts`'s real oblique geometry anchors a seated character's
     * label on the CHARACTER, and every Towers desk is two tiles wide with
     * `deskTile.col === chairTile.col` (`oblique-plan.ts`) - the character
     * sits on the desk's LEFT column, not the two-tile box's centre. A
     * maximal reading, sized to the full two-tile budget but centred on
     * that off-centre anchor, reaches a little past the desk's own left
     * edge and a little short of its right edge - never onto a NEIGHBOUR's
     * tag, because every desk in a row carries the identical offset, so a
     * row shifts together rather than colliding.
     *
     * `HOST_B_LEAD` and `HOST_B_MEMBER` do not land on one storey by
     * themselves - the lead settles alone as host-2's HQ and the member is
     * the only solo, so it gets a bullpen storey to itself. Towers has no
     * quiet path at all (`quietIds` returns `[]` for `mode === "towers"`,
     * so every desk here is already the two-tile shape this case needs) -
     * what is missing is a NEIGHBOUR, not the geometry. One extra solo on
     * the same host is enough: the bullpen packs same-host solos into one
     * storey together, so a second one lands adjacent to `HOST_B_MEMBER` at
     * the real two-tile pitch. `REAL_TOWERS_AGENTS` itself is untouched -
     * four other cases in this describe assert over exactly those four -
     * this extra agent exists only inside this case.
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
      // GUARD, not a red of its own: this case's whole premise is that
      // `HOST_B_MEMBER` and `EXTRA_SOLO` land in CONSECUTIVE two-tile bullpen
      // slots. That is a fixture accident, not something this test controls
      // - a plan change that seats them apart would leave the collision
      // assertion below green with two tags that were never neighbours,
      // which is a pass for the wrong reason. Pin the premise directly: same
      // storey (identical `y` and `height`) and exactly one two-tile pitch
      // apart on `x`, so a future plan change that breaks the adjacency
      // reddens HERE rather than silently voiding the case beneath it.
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
      // ANTI-VACUITY: both desk tags actually painted, not zero/one of them.
      expect(boxes.length).toBe(2);
      expect(collisions(boxes)).toEqual([]);
    });
  });
});

describe("CommGraphOfficeCanvas fixup 8 - the caught-up feed is not an input to the canvas's own first plan (H1)", () => {
  it("plans its first scene while ready and the feed is behind - the flag never reaches this seam", () => {
    // `officeElement`'s own defaults already carry `ready` and an
    // uncaught-up feed (`initialHistoryCaughtUp={false}`) - passed
    // explicitly here so the case reads as the fact under test rather than
    // an accident of the helper's defaults. The canvas used to gate its
    // own first plan on `ready`, which the TILE computed from
    // `inputsReady` (feed included); this seam proves the canvas's own plan
    // no longer needs the feed at all, only `ready` and eligibility.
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
    // THREE CHIPS HAVE STOOD HERE AND ALL THREE ARE GONE. Auto's measurement
    // and the zoom band went first; the catching-up line - "the
    // feed is still replaying, statuses may lag" - went next, asked for
    // by name ("why do we still have this Catching up label above the zoom
    // buttons? We were supposed to remove all those labels!").
    //
    // Pinned as an ABSENCE rather than simply deleted with the chip, because
    // the deletion of a component is not a decision anything can read: the
    // next person to want a status line in this corner should meet a red test
    // and this comment, not an empty div. The state it described is real and
    // transient; the ruling is that a drawn office settling behind its feed is
    // not worth a sentence of chrome over the drawing.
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
   * Unattributed on purpose. Mission control's civic seats are authored with
   * `hostId: null`, and `firstFreeSeat` will not hand a bed to a host-1
   * agent - the Floor roster would occupy nothing here and the beacon would
   * never leave frame 0.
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
   * How many flushes cross one siren period. Each successful frame after
   * the opening skip ticks `OFFICE_FRAME_INTERVAL_MS`; the +1 is that skip
   * plus a frame of slack so we are not sitting on the 250 ms boundary.
   */
  const FLUSHES_PER_SIREN_PERIOD =
    Math.ceil(OFFICE_SIREN_FRAME_MS / OFFICE_FRAME_INTERVAL_MS) + 1;

  /**
   * Measured: lowest differing lens pixel's bottom edge to the plate's
   * top, in CSS pixels (device coords from the CTM, then divided by dpr).
   * Screen-space chrome is exactly the dpr scale, so the round trip is
   * still 3 at both zooms; a world-space pair, or a local `scale(zoom)`
   * around the lamp alone, reports `3 × zoom`.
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
   * The lamp right-aligned above this plate, matched IN SCREEN SPACE.
   *
   * Both the plate and the lamp are chrome, painted under the same
   * screen-space transform, so the alignment the reader sees is the one in
   * CSS pixels - and `LAMP_SIZE` is the sprite's own CSS size, which is what
   * that transform makes of it.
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
   * ONE FRAME, ONE CONTEXT. Walks a single recording and pairs each MEDBAY
   * plate with the chrome blit that follows it, under the CTM in force at
   * each call. Returns the last pair so an earlier leftover frame cannot
   * supply the plate while a later one supplies the lamp. Callers clear
   * `calls` before the flush they measure; the pairing is what keeps that
   * property if they forget.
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
   * One `drawOfficeSprite` marker read back as a siren blit, or `null` for
   * every call that is not one. Its own function so the narrowing of an
   * `unknown` point stays out of the walk below.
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
   * The LAST medbay plate in one recording, paired with the chrome blit that
   * follows it, each under the CTM in force at its own call.
   *
   * Pairing rather than taking the last of each independently: a plate from an
   * earlier frame and a lamp from a later one would measure two drawings
   * against each other and read as a clean result. Callers still clear `calls`
   * before the flush they measure, so in practice there is one frame here -
   * this makes that a property of the capture rather than of the caller.
   *
   * The pair is assigned in the loop body rather than by a nested helper on
   * purpose: an assignment inside a closure is invisible to the narrowing, and
   * the `null` check below would then be reported as comparing two literals -
   * a guard that is real at runtime and dead to the analyzer. Keeping the
   * write where the analyzer can see it keeps the guard honest.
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
   * A box the RENDERER never drew as one call, in CSS pixels.
   *
   * Every recorded call already carries its own screen geometry, so this is
   * needed for exactly one thing: a single LENS PIXEL inside the lamp's
   * sprite, which is an offset from the blit's origin rather than anything
   * the renderer passed to the canvas. Its matrix is the blit's own.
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
    // Plate-versus-lamp GEOMETRY in screen space, not final visible
    // pixels. The oracle does not composite the frame, so a later opaque
    // draw covering the lamp would not redden here — that is a live
    // sitting. These two beacon cases are the only ones in this file that
    // read the CTM; every other screen-position assertion is still
    // pre-transform arguments.
    //
    // Premise: Mission control plans a roadless ward, so this sign is the
    // one that carries a beacon. A Floor case cannot witness this.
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
      // The chrome assertion belongs in BOTH states of BOTH themes, not only
      // in the clearance case's light pass. The clearance case pins the CTM
      // under light alone, so a scale applied to the lamp in the dark branch
      // only - or in the unoccupied branch only - would paint a wrong-sized
      // beacon that every other assertion here still accepts, because the
      // sprite name, the theme argument and the lens pixels are all
      // unchanged by a transform.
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
 * NO TWO READINGS ON THE SAME PIXELS, whichever channel drew them.
 *
 * A screenshot has an agent's tag printed through a board sign, and a
 * census over every view, four epic shapes, four populations, two seeds and
 * four zooms found the same defect in 129 of 768 cases and in seven distinct
 * pairs - `HOSPITAL` on `BUS STOP` and `LOUNGE` on `FRONT DESK` (two plates),
 * `POLICE STATION` and `FRONT DESK` on a host's floor sign, two host signs,
 * two pod plates. The floor letters itself through five channels and exactly
 * one of them - name tags - had ever resolved a collision, against exactly
 * itself.
 *
 * So the pin is not per channel either. Every painted reading in a real frame
 * goes in one bag and no two of them may overlap, which is the only shape of
 * assertion a SIXTH channel added later cannot sidestep: a new label that
 * skips {@link OfficeLabelSpace} reddens this without anyone remembering to
 * extend a list.
 *
 * WHICH CASES ARE LOAD-BEARING TODAY, measured rather than assumed: with the
 * collision pass ablated to "always accept", four of these twenty-four redden
 * - mission control at 1.6 (80 pairs, the screenshot's own tag-through-plate
 * family) and at 2.4, campus at 1.6 (a civic plate on a host's floor sign) and
 * city at 1.6 (`HOSPITAL` on `BUS STOP`). The other twenty are honest coverage
 * rather than proof: three views and three distinct families is what the
 * fixture reaches, and the rest of the grid is there to catch the NEXT one.
 * Do not delete a green row on the grounds that it passes without the feature.
 *
 * AND WHAT IT COSTS, measured the same way. Counting the readings actually
 * painted with the pass on and with it ablated, twenty-three of these
 * twenty-four frames draw the IDENTICAL number and campus at 1.6 draws one
 * fewer - eighty colliding pairs on mission control resolve by moving a label,
 * not by losing one. That is the answer to the only real objection to dropping
 * a label rather than drawing it: in practice almost nothing is dropped,
 * because almost everything finds a line to move into.
 *
 * COUNTING THE OUTLINE COSTS NOTHING FURTHER, measured the same way again
 * after the halo was folded into the reserved box: all twenty-four frames draw
 * exactly the reading count they drew when the box was the glyph run alone -
 * 2,108 across the grid, unchanged frame for frame. A two-pixel box is a
 * label that moves a line sooner, not one that runs out of lines.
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
    // A WIDER TILE THAN THE REST OF THIS FILE USES, on purpose. A frame is
    // culled to its viewport, so the 1200x800 stub everywhere else frames
    // perhaps a third of a real floor at close-up - and a pair of labels this
    // case never draws is a pair it cannot clear. The census's own viewport.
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
   * EVERY painted reading, plates INCLUDED.
   *
   * {@link tagBoxesFrom} drops the bold face on purpose - it answers questions
   * about name tags, and a plate is not one. That exclusion is also exactly
   * why the tag-on-plate collision survived three rounds of tests: the one
   * assertion in this file that looks for overlapping text could not see half
   * the text on the floor.
   *
   * THE BOX IS THE ONE THE RENDERER RESERVES, not the glyph run. For a plate
   * that means the BACKING - four padded pixels wider than the letters and
   * four taller - because the wash is what a reader sees as one label sitting
   * on another, and because reserving less here than `drawSignLabels` reserves
   * would let this case pass a frame the renderer itself considers crowded.
   * The bold face is exactly the plate face ({@link applySignPlateFont}) and
   * nothing else on the floor is set in it, so it is a sound discriminator.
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
      // THE TWO BACKINGS ARE DIFFERENT SHAPES, and each label carries its own.
      // A plate paints a filled rect `SIGN_PADDING` beyond its letters; every
      // other reading paints its own text once at each neighbouring pixel, so
      // its ink runs a halo past the glyph run on all four sides. Reserving
      // the glyph run alone here would let this case pass a frame whose
      // outlines print into each other - and since a lift lands a box flush
      // with the one it moved off, that is the ORDINARY outcome, not a corner.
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
        // ANTI-VACUITY, both halves. A frame that painted nothing, or one that
        // painted only name tags, satisfies "no overlaps" while proving
        // nothing at all - and the bold half is where the census found the
        // collisions, so its absence would void exactly the case being made.
        //
        // Building dropped its waiting room (oblique-plan.ts's shared
        // `buildPlazaCivic`), which costs it exactly one civic reading
        // relative to the other views at this population and zoom - so its
        // floor comes down by the one plate that left, not by an arbitrary
        // amount, and every other view keeps the original floor.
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
