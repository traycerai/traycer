/**
 * Runs one {@link TileOpenPlan}. The resolver decides,
 * this dispatches - no placement logic lives here.
 *
 * Every plan except `pip` commits through `navigateNested`, so the canvas
 * mutation and the route's `focusPaneId` / `focusTileInstanceId` are written in
 * one step (the nested-focus boundary; see
 * `traycer/eslint/traycer-nested-focus-boundary-rules.mjs`). `pip` moves the
 * tab out of the tile tree entirely, so it has no focus target to commit.
 */
import { toast } from "sonner";
import type { AnalyticsSource } from "@/lib/analytics";
import {
  convertBrowserTabToPip,
  type PipOrigin,
} from "@/lib/browser-view/pip/pip-store";
import type {
  NavigateNestedFocus,
  NestedFocusProvenance,
} from "@/lib/epic-nested-focus-navigation";
import type { NestedFocusTarget } from "@/lib/epic-nested-focus-route";
import {
  trackOpenedCanvasTile,
  useEpicCanvasStore,
  type EpicCanvasStore,
  type PlacedFocusTarget,
} from "@/stores/epics/canvas/store";
import type { TilePlacement } from "@/stores/epics/canvas/actions";
import {
  isBrowserSessionTileRef,
  type EpicCanvasTileRef,
} from "@/stores/epics/canvas/types";
import type { TileOpenPlan } from "./intent";

export interface ExecuteTileOpenArgs {
  readonly plan: TileOpenPlan;
  readonly node: EpicCanvasTileRef;
  readonly source: AnalyticsSource;
  readonly store: EpicCanvasStore;
  readonly navigateNested: NavigateNestedFocus;
  /** {@link OpenTileOptions.provenance}, forwarded to every commit below. */
  readonly provenance: NestedFocusProvenance;
  /**
   * The epic behind `plan.tabId` - the header tab may have just been created.
   * `null` for a tab id the store does not know: the canvas mutation still
   * runs, it just has no route to write (the pre-existing `openTileInTab`
   * fallback), and `pip` becomes a no-op.
   */
  readonly epicId: string | null;
  /**
   * Who a `pip` plan floats on behalf of. `manual` is the user's own gesture;
   * `agent` is a host push, and it MATTERS - `isManualPipActive` refuses to
   * replace a `manual` float, so mislabelling one wedges every later agent
   * float (L4).
   */
  readonly pipOrigin: PipOrigin;
  /** {@link TileOpenIntent.adoptHtmlVersion}. */
  readonly adoptHtmlVersion: boolean;
}

/**
 * `<kind>Opened` analytics for the split path, which has no `FromSource`
 * variant of its own. Identity of the tab's canvas IS the "did anything
 * happen" signal every `FromSource` wrapper already uses.
 */
function trackIfCanvasChanged(
  tabId: string,
  node: EpicCanvasTileRef,
  source: AnalyticsSource,
  run: () => NestedFocusTarget | null,
): NestedFocusTarget | null {
  const before = useEpicCanvasStore.getState().canvasByTabId[tabId];
  const target = run();
  if (before !== useEpicCanvasStore.getState().canvasByTabId[tabId]) {
    trackOpenedCanvasTile(node, source);
  }
  return target;
}

/**
 * The chat's inline Expand wants the bundle its card shows on screen, so the
 * tile it lands on adopts that version, or Latest when the card shows the
 * artifact's current version, instead of staying on whatever it was showing.
 * Any other open (the sidebar row) leaves the tile's choice alone.
 */
function adoptIntentHtmlVersion(
  args: Pick<ExecuteTileOpenArgs, "node" | "store" | "adoptHtmlVersion">,
  tabId: string,
  instanceId: string,
): void {
  const { node, store } = args;
  if (args.adoptHtmlVersion && node.type === "html") {
    store.updateHtmlArtifactVersionInTab(
      tabId,
      instanceId,
      node.htmlVersion ?? null,
    );
  }
}

/**
 * No focus to commit: the activation, and so the route, stays on the tile the
 * person is reading. `openTileInBackgroundTab` keeps the intent's instance id,
 * which is what the slot then names. A tile already in the slot keeps how it got
 * there.
 */
function showInMobileSecondary(
  plan: Extract<TileOpenPlan, { kind: "show-in-mobile-secondary" }>,
  args: Pick<
    ExecuteTileOpenArgs,
    "node" | "source" | "store" | "adoptHtmlVersion"
  >,
  report: PlacementReport | null,
): void {
  const { node, source, store } = args;
  const { existingInstanceId, tabId } = plan;
  if (existingInstanceId === null) {
    if (report === null) {
      store.prepareOpenTileInBackgroundTabFocusTargetFromSource(
        tabId,
        node,
        source,
      );
    } else {
      report(
        store.placeTileInBackgroundTabFromSource(tabId, node, source).placement,
      );
    }
  } else {
    report?.({ kind: "focused-existing", instanceId: existingInstanceId });
    adoptIntentHtmlVersion(args, tabId, existingInstanceId);
    if (
      store.mobileSecondaryTileByTabId[tabId]?.instanceId === existingInstanceId
    ) {
      return;
    }
  }
  store.setMobileSecondaryTile(tabId, {
    instanceId: existingInstanceId ?? node.instanceId,
    transient: plan.transient,
  });
}

/** Receives the placement a canvas reducer reported for one open. */
type PlacementReport = (placement: TilePlacement) => void;

export function executeTileOpen(
  args: ExecuteTileOpenArgs,
): NestedFocusTarget | null {
  return runTileOpen(args, null);
}

/**
 * {@link executeTileOpen}, also handing `report` the placement each canvas
 * reducer it ran decided; the last one is the open's. A plan that runs no
 * reducer (`noop`, `pip`) reports nothing.
 */
export function executeTileOpenReportingPlacement(
  args: ExecuteTileOpenArgs,
  report: PlacementReport,
): NestedFocusTarget | null {
  return runTileOpen(args, report);
}

function runTileOpen(
  args: ExecuteTileOpenArgs,
  report: PlacementReport | null,
): NestedFocusTarget | null {
  const { epicId, navigateNested, node, plan, source, store } = args;

  if (plan.kind === "noop") return null;

  if (plan.kind === "pip") {
    if (
      epicId === null ||
      !isBrowserSessionTileRef(node) ||
      node.pending !== undefined
    )
      return null;
    convertBrowserTabToPip({
      epicId,
      hostId: node.hostId,
      sessionId: node.sessionId,
      tabId: node.tabId,
      origin: args.pipOrigin,
      onReady: () => {},
      onError: (message) => {
        // Silent for a host push by design: a failed auto-PiP leaves the tab
        // reachable in the sidebar instead of toasting about background
        // automation.
        if (args.pipOrigin === "agent") return;
        toast.error(message);
      },
    });
    return null;
  }

  const tabId = plan.tabId;

  if (plan.kind === "show-in-mobile-secondary") {
    showInMobileSecondary(plan, args, report);
    return null;
  }

  const commit = (
    prepare: () => NestedFocusTarget | null,
  ): NestedFocusTarget | null =>
    epicId === null
      ? prepare()
      : navigateNested(epicId, tabId, prepare, args.provenance);

  // A store opener: its `prepare*` form, or with `report` its `place*` twin,
  // which runs the same reducer and also returns the placement.
  const open = (
    prepare: () => NestedFocusTarget | null,
    place: () => PlacedFocusTarget,
  ): NestedFocusTarget | null => {
    if (report === null) return prepare();
    const placed = place();
    report(placed.placement);
    return placed.target;
  };

  if (plan.kind === "focus-existing") {
    adoptIntentHtmlVersion(args, tabId, plan.instanceId);
    report?.({ kind: "focused-existing", instanceId: plan.instanceId });
    // No `<kind>Opened` here: nothing entered the canvas, and counting a
    // focus as an open inflates every open metric.
    const target = commit(() =>
      store.prepareSetActiveTileTabFocusTarget(
        tabId,
        plan.paneId,
        plan.instanceId,
      ),
    );
    // Preview membership is not part of `NestedFocusTarget`, so the promotion
    // needs no route write of its own (same as the preview split below).
    if (plan.promote) store.promotePreviewInTab(tabId, plan.paneId);
    return target;
  }

  if (plan.kind === "split") {
    const target = trackIfCanvasChanged(tabId, node, source, () =>
      commit(() =>
        open(
          () =>
            store.prepareSplitPaneWithNodeFocusTarget(
              tabId,
              plan.paneId,
              plan.edge,
              node,
            ),
          () =>
            store.placeSplitPaneWithNode(tabId, plan.paneId, plan.edge, node),
        ),
      ),
    );
    if (target === null) {
      // The split was refused (`MAX_TREE_DEPTH`, or a pane that has since
      // gone). Land the tile as a tab in the pane we would have split rather
      // than dropping the open on the floor.
      const fallback = { mode: plan.mode, index: null, source };
      return commit(() =>
        open(
          () =>
            store.prepareOpenTileInPaneFocusTargetFromSource(
              tabId,
              plan.paneId,
              node,
              fallback,
            ),
          () =>
            store.placeTileInPaneFromSource(tabId, plan.paneId, node, fallback),
        ),
      );
    }
    // `splitPaneAtEdge` always lands the node as a permanent tab, so a preview
    // split claims the fresh pane's (still empty) preview slot afterwards.
    // Preview membership is not part of `NestedFocusTarget`, so this needs no
    // route write of its own.
    const splitInstanceId = target.tileInstanceId;
    if (plan.mode === "preview" && splitInstanceId !== undefined) {
      store.restorePreviewInTab(tabId, target.paneId, splitInstanceId);
    }
    return target;
  }

  const paneId = plan.paneId;
  if (paneId === null) {
    // Nothing to open INTO: the whole-canvas openers seed a root pane.
    return commit(() => {
      if (plan.mode === "background") {
        return open(
          () =>
            store.prepareOpenTileInBackgroundTabFocusTargetFromSource(
              tabId,
              node,
              source,
            ),
          () => store.placeTileInBackgroundTabFromSource(tabId, node, source),
        );
      }
      if (plan.mode === "preview") {
        return open(
          () =>
            store.prepareOpenTilePreviewInTabFocusTargetFromSource(
              tabId,
              node,
              source,
            ),
          () => store.placeTileInTabFromSource(tabId, node, source, true),
        );
      }
      return open(
        () =>
          store.prepareOpenTileInTabFocusTargetFromSource(tabId, node, source),
        () => store.placeTileInTabFromSource(tabId, node, source, false),
      );
    });
  }

  const paneOptions = { mode: plan.mode, index: plan.index, source };
  return commit(() =>
    open(
      () =>
        store.prepareOpenTileInPaneFocusTargetFromSource(
          tabId,
          paneId,
          node,
          paneOptions,
        ),
      () => store.placeTileInPaneFromSource(tabId, paneId, node, paneOptions),
    ),
  );
}
