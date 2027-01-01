/**
 * The `comm-graph` tile body: the per-epic communication graph CANVAS.
 *
 * Cloud history is authoritative. One relay carries the epic's events,
 * preferring the epic session host among available relay candidates.
 *
 * CANVAS PLUS TRANSPORT. The graph fills the tile and a media-player bar is
 * docked under it: play/pause, speed, and a scrubber over the held messages. The
 * bar shows where the person or play wants to be, and the canvas the picture
 * (`comm-graph-picture.ts`) at the last such position whose messages are held.
 *
 * The cursor itself is per-epic shared state, so closing and reopening the tile
 * does not rewind the epic's playback position.
 */
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import {
  DEFAULT_COMM_GRAPH_VIEW,
  isNeutralCamera,
} from "@/stores/epics/canvas/tile-schema/comm-graph-tile";
import type {
  CommGraphTileCamera,
  CommGraphTileRef,
  CommGraphTileViewState,
  OfficeViewChoice,
} from "@/stores/epics/canvas/types";
import { CommGraphCanvas } from "@/components/epic-canvas/comm-graph/comm-graph-canvas";
import { CommGraphOfficeCanvas } from "@/components/epic-canvas/comm-graph/office/comm-graph-office-canvas";
import { OFFICE_VIEWS } from "@/lib/comm-graph/office/views/office-view";
import { useEpicHasChats } from "@/lib/epic-selectors";
import type { OfficeViewId } from "@/lib/comm-graph/office/office-types";
import { officeBenchOverride } from "@/components/epic-canvas/comm-graph/office/office-bench";
import { OfficeViewPicker } from "@/components/epic-canvas/comm-graph/office/office-view-picker";
import { useSettingsStore } from "@/stores/settings/settings-store";
import { CommGraphViewModeToggle } from "@/components/epic-canvas/comm-graph/comm-graph-view-mode-toggle";
import {
  useCommGraphAgents,
  useCommGraphKnownAgents,
} from "@/components/epic-canvas/comm-graph/use-comm-graph-agents";
import { useCommGraphJump } from "@/components/epic-canvas/comm-graph/use-comm-graph-jump";
import { useCommGraphHeldFeed } from "@/components/epic-canvas/comm-graph/use-comm-graph-held-feed";
import { useCommGraphPlayback } from "@/components/epic-canvas/comm-graph/use-comm-graph-playback";
import { useEpicSessionHostId } from "@/hooks/epic/use-epic-session-host-id";
import { useTaskHostsView } from "@/hooks/epic/use-task-hosts-view";
import {
  useCommGraphPictureRows,
  useCommGraphTimelineProjection,
} from "@/components/epic-canvas/comm-graph/use-comm-graph-timeline";
import { CommGraphTileLayout } from "@/components/epic-canvas/comm-graph/comm-graph-layout";
import {
  CommGraphDetailsContext,
  CommGraphPairSourceContext,
  CommGraphSelectionScopeContext,
} from "@/components/epic-canvas/comm-graph/comm-graph-details-context";
import { CommGraphTransportBar } from "@/components/epic-canvas/comm-graph/comm-graph-transport-bar";
import {
  CommGraphNotice,
  CommGraphNoticeFrame,
} from "@/components/epic-canvas/comm-graph/comm-graph-notice";
import {
  createCommGraphFindAdapter,
  type CommGraphFindRenderer,
} from "@/components/epic-canvas/comm-graph/comm-graph-find-adapter";
import { useRegisterTileFindAdapter } from "@/components/epic-canvas/tile-find/tile-find-adapter-context";

export interface CommGraphTileProps {
  readonly node: CommGraphTileRef;
  readonly viewTabId: string;
}

/**
 * The framing a tile gets when the office under it changes out from under the
 * camera. Pan and zoom are in the ARRIVING view's coordinates, and a Floor's
 * numbers read as empty space in a Building, so they are not carried across.
 */
const NEUTRAL_CAMERA: CommGraphTileCamera = {
  x: DEFAULT_COMM_GRAPH_VIEW.x,
  y: DEFAULT_COMM_GRAPH_VIEW.y,
  zoom: DEFAULT_COMM_GRAPH_VIEW.zoom,
};

/**
 * A saved stamp cannot establish whether this mount saw the default move.
 * Track that here. A mode switch can replace the view object without an
 * office write, and an old stamp can already name the arriving view.
 *
 * Use an explicit flag. A null camera can be armed and equal writes can
 * preserve object identity, so neither value nor identity proves release.
 */
interface OfficeCameraWitness {
  readonly view: OfficeViewId | null;
  readonly defaultChoice: OfficeViewChoice;
  readonly armed: boolean;
}

/**
 * A view pick writes its camera immediately. A settings change moves the
 * resolved view before its reset effect runs, so arm on that transition.
 */
function nextArmed(
  witness: OfficeCameraWitness,
  resolvedViewId: OfficeViewId,
  defaultChoice: OfficeViewChoice,
): boolean {
  if (witness.view === resolvedViewId) return witness.armed;
  return witness.defaultChoice !== defaultChoice;
}

/**
 * The witness after a render at `resolvedViewId`, or the SAME OBJECT when
 * nothing about it moved - the identity is what keeps the render-phase update
 * below conditional rather than a loop.
 */
function nextOfficeCameraWitness(
  witness: OfficeCameraWitness,
  resolvedViewId: OfficeViewId,
  defaultChoice: OfficeViewChoice,
): OfficeCameraWitness {
  const armed = nextArmed(witness, resolvedViewId, defaultChoice);
  if (
    witness.view === resolvedViewId &&
    witness.defaultChoice === defaultChoice &&
    witness.armed === armed
  ) {
    return witness;
  }
  return { view: resolvedViewId, defaultChoice, armed };
}

/**
 * The replacement canvas initializes its runtime from the first camera.
 * An effect would run too late and render cannot read a ref. Adjust state
 * during render so React retries before committing the new canvas.
 */
function useWitnessedOfficeViewMove(
  resolvedViewId: OfficeViewId,
  defaultChoice: OfficeViewChoice,
): { readonly witnessedMove: boolean; readonly releaseWitness: () => void } {
  const [witness, setWitness] = useState<OfficeCameraWitness>(() => ({
    view: resolvedViewId,
    defaultChoice,
    // A fresh mount watched nothing happen: what its camera frames is the
    // record's question, and the resolver answers a `null` one by keeping the framing.
    armed: false,
  }));
  const next = nextOfficeCameraWitness(witness, resolvedViewId, defaultChoice);
  if (next !== witness) setWitness(next);
  // Writers release after the write even if the store elides an equal value.
  const releaseWitness = useCallback(() => {
    setWitness((current) =>
      current.armed ? { ...current, armed: false } : current,
    );
  }, []);
  return { witnessedMove: next.armed, releaseWitness };
}

/**
 * The keyed canvas seeds its runtime once. If the camera belongs to
 * another view, project a neutral one before mount. A later reset can
 * leave the next wheel event saving out-of-bounds coordinates.
 *
 * A mismatched stamp catches a default change while closed. A witnessed
 * move matters independently, even when the stamp is absent or already
 * matches. Preserve unstamped cameras otherwise. Only project in office
 * mode because the graph owns the top-level camera fields.
 */
function officeViewForCanvas(
  view: CommGraphTileViewState,
  resolvedViewId: OfficeViewId,
  witnessedMove: boolean,
): CommGraphTileViewState {
  // The Graph reads `x`, `y`, `zoom` as its own, which since the camera split is exactly
  // what they are. Nothing to project.
  if (view.mode !== "office") return view;
  const framesAnotherView =
    witnessedMove ||
    (view.officeCameraView !== null &&
      view.officeCameraView !== resolvedViewId);
  if (framesAnotherView) {
    // Clear both representations in the projection so they agree. The
    // effect updates the store separately.
    return {
      ...view,
      ...NEUTRAL_CAMERA,
      officeCamera: null,
      officeCameraView: resolvedViewId,
    };
  }
  // The canvas reads a plain camera. A neutral camera asks it to choose
  // the opening framing after it has measured the floor and viewport.
  return { ...view, ...(view.officeCamera ?? NEUTRAL_CAMERA) };
}

const EMPTY_COMM_GRAPH_FIND_RENDERER: CommGraphFindRenderer = {
  getNodes: () => [],
  showMatches: () => undefined,
  frameMatches: () => undefined,
  focusMatch: () => undefined,
  clear: () => undefined,
};

function EmptyCommGraph(props: {
  readonly tileInstanceId: string;
  readonly notice: ReactNode;
}) {
  const findAdapter = useMemo(
    () =>
      createCommGraphFindAdapter({
        tileInstanceId: props.tileInstanceId,
        renderer: EMPTY_COMM_GRAPH_FIND_RENDERER,
      }),
    [props.tileInstanceId],
  );
  useRegisterTileFindAdapter(findAdapter);

  return (
    <CommGraphNoticeFrame notice={props.notice}>
      <div className="flex min-h-0 flex-1 items-center justify-center p-6 text-center text-ui-sm text-muted-foreground">
        <p
          data-testid="comm-graph-empty"
          data-comm-graph-empty=""
          tabIndex={-1}
          className="outline-hidden"
        >
          No agents in this task yet. The communication graph fills in as agents
          are created and start talking to each other.
        </p>
      </div>
    </CommGraphNoticeFrame>
  );
}

export function CommGraphTile(props: CommGraphTileProps) {
  const { node, viewTabId } = props;
  const listed = useCommGraphAgents();
  const hasChats = useEpicHasChats();
  // The Epic SESSION's host - the machine this epic tab rides. NOT
  // `useTabHostId()`: this tile's own binding is the inert placeholder.
  const tabHostId = useEpicSessionHostId();
  const taskHosts = useTaskHostsView(node.epicId);
  const hostIds = useMemo(() => {
    if (taskHosts.kind !== "hosts") return listed.hostIds;
    const live = taskHosts.hosts.flatMap(({ hostId, sandboxEnd }) =>
      sandboxEnd === null ? [hostId] : [],
    );
    return [...new Set([...listed.hostIds, ...live])].sort();
  }, [listed.hostIds, taskHosts]);
  const held = useCommGraphHeldFeed(node.epicId, hostIds, tabHostId);
  useCommGraphPlayback(node.epicId, held);
  const rows = useCommGraphPictureRows(held);
  const known = useCommGraphKnownAgents(listed, held, {
    placedEvents: rows.placedEvents,
    // Only the office draws a model; the node graph asks no host for one.
    readsModels: node.view.mode === "office",
  });
  // THE DEV BENCH, substituted as far upstream as there is: everything below -
  // the timeline projection, the visible set, the partition, the plan - runs on
  // whatever this is, so a benched office is the office. `null` in production,
  // where the whole thing folds away. The SUBSCRIPTIONS stay on the real epic's
  // hosts: a synthetic agent's host is a label, not a machine to dial.
  const bench = officeBenchOverride();
  const epicAgents = bench ?? known.nodes;
  const projection = useCommGraphTimelineProjection(node.epicId, held, rows, {
    nodes: bench ?? known.placeableNodes,
    namedOnlyIds: known.namedOnlyIds,
    foreignEndOf: known.foreignEndOf,
  });
  const updateView = useEpicCanvasStore((s) => s.updateCommGraphTileViewInTab);
  const updateCamera = useEpicCanvasStore(
    (s) => s.updateCommGraphTileCameraInTab,
  );
  const updateOfficeCamera = useEpicCanvasStore(
    (s) => s.updateCommGraphTileOfficeCameraInTab,
  );
  // The detail panels jump to source exactly like the timeline rows do - same
  // resolver, same degrade for `origin: null`.
  const {
    canJump,
    jump,
    canJumpToSender,
    jumpToSender,
    canJumpToCreated,
    jumpToCreated,
    openerOf,
  } = useCommGraphJump(node.epicId, epicAgents);

  // The CAMERA, patched. A renderer knows where it has been panned to and
  // nothing else, and its write lands on a debounce - so a whole-value write
  // from one would put back whatever mode and view choice that renderer last
  // rendered, undoing a pick made while the pan was settling.
  const handleCameraChange = useCallback(
    (camera: CommGraphTileCamera) => {
      updateCamera(viewTabId, node.id, camera);
    },
    [node.id, updateCamera, viewTabId],
  );

  // The default for a tile nobody has chosen a view for. A CHANGE to it moves
  // this tile only while `officeView` is still null - which is what makes it a
  // default rather than a setting every office follows.
  const settingsDefaultView = useSettingsStore(
    (state) => state.agentOfficeDefaultView,
  );
  const choice: OfficeViewChoice = node.view.officeView ?? settingsDefaultView;
  const resolvedViewId: OfficeViewId = choice;

  // The live half of the evidence below: a `null` record cannot carry a
  // default change this tile is watching happen, so the tile remembers it.
  // The raw Settings value, not `choice`: a tile with its own pick does not
  // resolve through the default, so a default that moves under one never
  // reaches the branch that arms this.
  const { witnessedMove, releaseWitness } = useWitnessedOfficeViewMove(
    resolvedViewId,
    settingsDefaultView,
  );

  // Capture the resolved view despite the 150 ms debounce. A view change
  // remounts the canvas and unmount cancels the pending write.
  const handleOfficeCameraChange = useCallback(
    (camera: CommGraphTileCamera) => {
      updateOfficeCamera(viewTabId, node.id, camera, resolvedViewId);
      releaseWitness();
    },
    [node.id, releaseWitness, resolvedViewId, updateOfficeCamera, viewTabId],
  );

  const canvasKey = `${node.view.mode}:${resolvedViewId}`;
  const agents = projection.placedAgents;
  const drawReady = agents.length > 0 && node.view.mode === "office";

  // Only the cloud relay can declare its initial history caught up.
  const feedSettled = held.opened;

  const viewForCanvas = useMemo(
    () => officeViewForCanvas(node.view, resolvedViewId, witnessedMove),
    [node.view, resolvedViewId, witnessedMove],
  );

  /**
   * Persist the reset already projected for this render. Only an office
   * still following the default should reset when that default changes.
   * An explicit pick owns its framing.
   */
  const followedDefaultRef = useRef<OfficeViewChoice>(settingsDefaultView);
  useEffect(() => {
    const previous = followedDefaultRef.current;
    if (previous === settingsDefaultView) return;
    followedDefaultRef.current = settingsDefaultView;
    if (node.view.officeView !== null) return;
    if (node.view.mode !== "office") return;
    const before = previous;
    if (before === settingsDefaultView) return;
    updateView(viewTabId, node.id, {
      ...node.view,
      officeCamera: null,
      officeCameraView: settingsDefaultView,
    });
    releaseWitness();
  }, [
    node.id,
    node.view,
    releaseWitness,
    settingsDefaultView,
    updateView,
    viewTabId,
  ]);

  /**
   * On reopen only the stamp can reveal a changed default. Reset a mismatch
   * and stamp the new view in the same write so it settles in one pass.
   * Preserve unstamped cameras unless a move was witnessed. This can keep
   * stale framing until the next office write, but avoids discarding every
   * legacy camera on upgrade.
   */
  useEffect(() => {
    // These fields belong only to the office, so clear stale office framing
    // even while the graph is visible. Its camera remains independent.
    const recordNamesAnotherView =
      node.view.officeCameraView !== null &&
      node.view.officeCameraView !== resolvedViewId;
    const witnessDistrustsTheCamera =
      witnessedMove && node.view.officeCamera !== null;
    if (!recordNamesAnotherView && !witnessDistrustsTheCamera) return;
    updateOfficeCamera(viewTabId, node.id, NEUTRAL_CAMERA, resolvedViewId);
    // Release even if the store collapses an equal camera write.
    releaseWitness();
  }, [
    node.id,
    node.view,
    releaseWitness,
    resolvedViewId,
    updateOfficeCamera,
    viewTabId,
    witnessedMove,
  ]);

  const handleOfficeViewChange = useCallback(
    (next: OfficeViewChoice) => {
      if (next === node.view.officeView) return;
      const recordVouchesForTheCamera =
        node.view.officeCameraView === null ||
        node.view.officeCameraView === next;
      const camera: CommGraphTileCamera | null =
        next === resolvedViewId && recordVouchesForTheCamera && !witnessedMove
          ? node.view.officeCamera
          : null;
      updateView(viewTabId, node.id, {
        ...node.view,
        officeCamera: camera,
        officeView: next,
        officeCameraView: next,
      });
      releaseWitness();
    },
    [
      node.id,
      node.view,
      releaseWitness,
      resolvedViewId,
      updateView,
      viewTabId,
      witnessedMove,
    ],
  );

  // The office canvas registers a way to TAKE its pending, debounced framing
  // here (see `onRegisterFlush` on the canvas); `null` whenever the office is
  // not mounted or has nothing pending. A ref, not state: it is read only from
  // an event handler, and holding it in state would re-render on every
  // register.
  const officeFlushRef = useRef<(() => CommGraphTileCamera | null) | null>(
    null,
  );
  const registerOfficeFlush = useCallback(
    (take: (() => CommGraphTileCamera | null) | null) => {
      officeFlushRef.current = take;
    },
    [],
  );

  const handleModeChange = useCallback(
    (mode: CommGraphTileViewState["mode"]) => {
      // Pressing the mode you are already in is not a mode change.
      if (mode === node.view.mode) return;
      const pending =
        mode === "graph" ? (officeFlushRef.current?.() ?? null) : null;
      updateView(viewTabId, node.id, {
        ...node.view,
        ...(pending === null
          ? {}
          : {
              officeCamera: isNeutralCamera(pending) ? null : pending,
              officeCameraView: resolvedViewId,
            }),
        mode,
      });
    },
    [node.id, node.view, resolvedViewId, updateView, viewTabId],
  );

  const notice = <CommGraphNotice epicId={node.epicId} held={held} />;
  const hasMessages =
    held.events.length > 0 || held.older === "more" || held.newer === "more";
  // Not `agents`: where nobody has a place, the canvas still holds an open
  // detail panel, and the bar leads to a position that shows somebody.
  if (epicAgents.length === 0 && !hasChats && !hasMessages) {
    return (
      <CommGraphTileLayout bar={null}>
        <EmptyCommGraph tileInstanceId={node.instanceId} notice={notice} />
      </CommGraphTileLayout>
    );
  }

  // ONE props object for both renderings: they are two drawings of the same
  // projection, so anything that reached only one of them would be a way for
  // them to disagree about what happened.
  const canvasProps = {
    epicId: node.epicId,
    // Find is registered per tile INSTANCE, by whichever renderer is mounted:
    // both speak the same adapter contract, so switching mode re-registers
    // rather than leaving the tile without a find surface.
    tileInstanceId: node.instanceId,
    epicAgents,
    agents,
    agentIds: projection.visibleAgentIds,
    events: rows.drawnEvents,
    placedEvents: rows.placedEvents,
    asOfEvents: rows.asOfEvents,
    foreignEndOf: known.foreignEndOf,
    held,
    hosts: held.hosts,
    initialHistoryCaughtUp: feedSettled,
    position: held.position,
    playing: projection.playing,
    pulse: projection.pulse,
    pulseKey: projection.pulseEventKey,
    // Owned here (the view state is written here) but POSITIONED by the
    // renderer, which is the only thing that knows where its canvas ends and a
    // detail panel begins.
    modeToggle: (
      <CommGraphViewModeToggle
        mode={node.view.mode}
        onModeChange={handleModeChange}
      />
    ),
    notice,
    // NOT `node.view`: a camera framed under another office is neutralised
    // before the canvas is built from it, never after.
    view: viewForCanvas,
    onCameraChange: handleCameraChange,
    canJump,
    onJump: jump,
    canJumpToSender,
    onJumpToSender: jumpToSender,
    canJumpToCreated,
    onJumpToCreated: jumpToCreated,
    openerOf,
  };

  return (
    <CommGraphTileLayout
      bar={<CommGraphTransportBar epicId={node.epicId} held={held} />}
    >
      <CommGraphSelectionScopeContext value={held.selectionScope}>
        <CommGraphDetailsContext value={held.readDetails}>
          <CommGraphPairSourceContext value={held.pairSource}>
            {node.view.mode === "office" ? (
              <CommGraphOfficeCanvas
                key={canvasKey}
                {...canvasProps}
                onCameraChange={handleOfficeCameraChange}
                officeView={OFFICE_VIEWS[resolvedViewId]}
                ready={drawReady}
                onRegisterFlush={registerOfficeFlush}
                viewPicker={
                  <OfficeViewPicker
                    choice={choice}
                    onChoose={handleOfficeViewChange}
                  />
                }
              />
            ) : (
              <CommGraphCanvas {...canvasProps} />
            )}
          </CommGraphPairSourceContext>
        </CommGraphDetailsContext>
      </CommGraphSelectionScopeContext>
    </CommGraphTileLayout>
  );
}
