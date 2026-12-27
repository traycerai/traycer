import { withKnownChatTilePublicId } from "@/lib/chats/chat-open-tile-ref";
import { mayLeaveStartupTile } from "@/lib/composer/startup-keys";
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
import { notePersonTileOpening } from "@/lib/browser-view/tiles/person-tile-opening";
import type { AnalyticsSource } from "@/lib/analytics";
import {
  convertBrowserTabToPip,
  type PipOrigin,
} from "@/lib/browser-view/pip/pip-store";
import type {
  NavigateNestedFocus,
  NestedFocusProvenance,
} from "@/lib/epic-nested-focus-navigation";
import {
  isNestedFocusTargetValid,
  type NestedFocusTarget,
} from "@/lib/epic-nested-focus-route";
import {
  fillChatTilePublicId,
  trackOpenedCanvasTile,
  useEpicCanvasStore,
  type CanvasTiles,
  type EpicCanvasStore,
  type PlacedFocusTarget,
} from "@/stores/epics/canvas/store";
import {
  TILE_AUTHORITY_REFUSED,
  TILE_NOT_PLACED,
  type TilePlacement,
} from "@/stores/epics/canvas/actions";
import type { ChatPlacementAuthority } from "@/lib/chats/chat-placement-authority";
import type { ChatOpenAddress } from "@/lib/chats/chat-open-expectations";
import { markTileOpenRequested } from "./tile-open-provenance";
import { markExplicitNestedFocusIntent } from "@/lib/nested-focus-navigation-intent";
import {
  isBrowserSessionTileRef,
  isChatTabTileRef,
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
  readonly addressAuthority?: ChatPlacementAuthority;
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
export function adoptIntentHtmlVersion(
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
    "node" | "source" | "store" | "adoptHtmlVersion" | "addressAuthority"
  >,
): TilePlacement {
  const { node, source, store, addressAuthority } = args;
  const { existingInstanceId, tabId } = plan;
  if (existingInstanceId !== null) {
    if (
      !permitExistingFocus(addressAuthority, tabId, existingInstanceId, null)
    ) {
      return TILE_AUTHORITY_REFUSED;
    }
    fillFocusedChatPublicId(args, tabId, existingInstanceId);
    adoptIntentHtmlVersion(args, tabId, existingInstanceId);
    return selectMobileSecondary(plan, args, existingInstanceId, undefined)
      ? { kind: "focused-existing", instanceId: existingInstanceId }
      : TILE_AUTHORITY_REFUSED;
  }

  const { placement, receipt } = store.placeTileInBackgroundTabFromSource(
    tabId,
    node,
    source,
    addressAuthority,
  );
  if (
    placement.kind === "authority-refused" ||
    (addressAuthority !== undefined && placement.kind === "not-placed")
  ) {
    return placement;
  }
  const instanceId =
    placement.kind === "created" ||
    (addressAuthority !== undefined && placement.kind === "focused-existing")
      ? placement.instanceId
      : node.instanceId;
  return selectMobileSecondary(plan, args, instanceId, receipt)
    ? placement
    : TILE_AUTHORITY_REFUSED;
}

function selectMobileSecondary(
  plan: Extract<TileOpenPlan, { kind: "show-in-mobile-secondary" }>,
  args: Pick<ExecuteTileOpenArgs, "store" | "addressAuthority">,
  instanceId: string,
  receipt: PlacedFocusTarget["receipt"],
): boolean {
  const { tabId, existingInstanceId, transient } = plan;
  const { addressAuthority, store } = args;
  const state = useEpicCanvasStore.getState();
  if (
    addressAuthority !== undefined &&
    (!currentAddressTile(
      state,
      tabId,
      instanceId,
      receipt?.address ?? addressAuthority.address,
    ) ||
      !canCompleteAddressPlacement(addressAuthority, instanceId, receipt))
  ) {
    return false;
  }
  const held = state.mobileSecondaryTileByTabId[tabId];
  if (existingInstanceId === null || held?.instanceId !== instanceId) {
    store.setMobileSecondaryTile(tabId, { instanceId, transient });
  }
  if (addressAuthority !== undefined) markTileOpenRequested(instanceId);
  return true;
}

function canCompleteAddressPlacement(
  authority: ChatPlacementAuthority,
  instanceId: string,
  receipt: PlacedFocusTarget["receipt"],
): boolean {
  // Deferred filings required an empty address when they entered the reducer.
  // Completing a create requires the token that was published with that tile.
  if (receipt === undefined) return authority.isCurrent();
  return receipt.instanceId === instanceId && receipt.isCurrent();
}

function currentAddressTile(
  state: CanvasTiles,
  tabId: string,
  instanceId: string,
  address: ChatOpenAddress,
): boolean {
  const tile = state.canvasByTabId[tabId]?.tilesByInstanceId[instanceId];
  const { epicId, chatId, hostId } = address;
  return (
    state.openTabOrder.includes(tabId) &&
    state.tabsById[tabId]?.epicId === epicId &&
    tile?.type === "chat" &&
    tile.id === chatId &&
    tile.hostId === hostId
  );
}

function permitExistingFocus(
  authority: ChatPlacementAuthority | undefined,
  tabId: string,
  instanceId: string,
  paneId: string | null,
): boolean {
  if (authority === undefined) return true;
  const state = useEpicCanvasStore.getState();
  const canvas = state.canvasByTabId[tabId];
  return (
    authority.isCurrent() &&
    currentAddressTile(state, tabId, instanceId, authority.address) &&
    canvas !== undefined &&
    (paneId === null ||
      isNestedFocusTargetValid(canvas, {
        paneId,
        tileInstanceId: instanceId,
      })) &&
    authority.allows(state, tabId, {
      kind: "focused-existing",
      instanceId,
    })
  );
}

/** Record the exact identity on the instance admitted for focus. */
function fillFocusedChatPublicId(
  args: Pick<ExecuteTileOpenArgs, "node" | "addressAuthority">,
  tabId: string,
  instanceId: string,
): void {
  const state = useEpicCanvasStore.getState();
  const taskId = state.tabsById[tabId]?.epicId;
  const tile = state.canvasByTabId[tabId]?.tilesByInstanceId[instanceId];
  if (taskId === undefined || tile === undefined || !isChatTabTileRef(tile))
    return;
  if (typeof tile.publicId === "string") return;
  const identified = withKnownChatTilePublicId(taskId, tile, undefined, state);
  const checkedId =
    args.addressAuthority !== undefined && args.node.type === "chat"
      ? args.node.publicId
      : null;
  const publicId = identified.publicId ?? checkedId;
  if (typeof publicId === "string") fillChatTilePublicId(tabId, tile, publicId);
}

/** Receives the placement a canvas reducer reported for one open. */
type PlacementReport = (placement: TilePlacement) => void;

export function executeTileOpen(
  args: ExecuteTileOpenArgs,
): NestedFocusTarget | null {
  return notePersonOpening(args, runTileOpen(args, null));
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
  return notePersonOpening(args, runTileOpen(args, report));
}

/** A background open has no target: the person stays on another tile. */
function notePersonOpening(
  args: ExecuteTileOpenArgs,
  target: NestedFocusTarget | null,
): NestedFocusTarget | null {
  if (args.provenance === "user" && target?.tileInstanceId !== undefined) {
    notePersonTileOpening(target.tileInstanceId);
  }
  return target;
}

function runTileOpen(
  args: ExecuteTileOpenArgs,
  report: PlacementReport | null,
): NestedFocusTarget | null {
  const { plan } = args;
  // A blocked navigation must stop before the split fallback. Retrying as
  // a tab would attempt the very same refused draft twice in one gesture.
  if (
    (plan.kind === "split" ||
      (plan.kind === "open-in-pane" && plan.mode !== "background")) &&
    !mayLeaveStartupTile(plan.tabId, () => true)
  ) {
    report?.(TILE_NOT_PLACED);
    return null;
  }

  return applyTileOpen(args, report);
}

function applyTileOpen(
  args: ExecuteTileOpenArgs,
  report: PlacementReport | null,
): NestedFocusTarget | null {
  const {
    epicId,
    navigateNested,
    node,
    plan,
    source,
    store,
    addressAuthority,
  } = args;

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

  const markAcceptedIntent = (placement: TilePlacement): void => {
    if (
      (placement.kind === "created" || placement.kind === "focused-existing") &&
      addressAuthority !== undefined &&
      epicId !== null &&
      args.provenance === "user"
    ) {
      markExplicitNestedFocusIntent(epicId, tabId);
    }
  };

  if (plan.kind === "show-in-mobile-secondary") {
    const placement = showInMobileSecondary(plan, args);
    markAcceptedIntent(placement);
    report?.(placement);
    return null;
  }

  const commit = (
    prepare: () => NestedFocusTarget | null,
  ): NestedFocusTarget | null =>
    epicId === null
      ? prepare()
      : navigateNested(
          epicId,
          tabId,
          prepare,
          addressAuthority === undefined ? args.provenance : "automatic",
        );

  // A store opener: its `prepare*` form, or with `report` its `place*` twin,
  // which runs the same reducer and also returns the placement.
  const decision = { authorityRefused: false };
  const open = (
    prepare: () => NestedFocusTarget | null,
    place: () => PlacedFocusTarget,
  ): NestedFocusTarget | null => {
    if (report === null && addressAuthority === undefined) return prepare();
    const placed = place();
    decision.authorityRefused = placed.placement.kind === "authority-refused";
    markAcceptedIntent(placed.placement);
    if (addressAuthority !== undefined && placed.placement.kind === "created") {
      markTileOpenRequested(placed.placement.instanceId);
    }
    report?.(placed.placement);
    return placed.target;
  };

  if (plan.kind === "focus-existing") {
    const target = commit(() => {
      if (
        !permitExistingFocus(
          addressAuthority,
          tabId,
          plan.instanceId,
          plan.paneId,
        )
      ) {
        report?.(TILE_AUTHORITY_REFUSED);
        return null;
      }
      fillFocusedChatPublicId(args, tabId, plan.instanceId);
      adoptIntentHtmlVersion(args, tabId, plan.instanceId);
      const focused = store.prepareSetActiveTileTabFocusTarget(
        tabId,
        plan.paneId,
        plan.instanceId,
      );
      if (focused !== null) {
        const placement = {
          kind: "focused-existing",
          instanceId: plan.instanceId,
        } as const;
        markAcceptedIntent(placement);
        if (plan.promote) store.promotePreviewInTab(tabId, plan.paneId);
        if (addressAuthority !== undefined)
          markTileOpenRequested(plan.instanceId);
        report?.(placement);
      }
      return focused;
    });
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
            store.placeSplitPaneWithNode(tabId, plan.paneId, plan.edge, {
              node,
              authority: addressAuthority,
            }),
        ),
      ),
    );
    if (decision.authorityRefused) return null;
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
            store.placeTileInPaneFromSource(tabId, plan.paneId, node, {
              ...fallback,
              authority: addressAuthority,
            }),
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
          () =>
            store.placeTileInBackgroundTabFromSource(
              tabId,
              node,
              source,
              addressAuthority,
            ),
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
          () =>
            store.placeTileInTabFromSource(tabId, node, source, {
              preview: true,
              authority: addressAuthority,
            }),
        );
      }
      return open(
        () =>
          store.prepareOpenTileInTabFocusTargetFromSource(tabId, node, source),
        () =>
          store.placeTileInTabFromSource(tabId, node, source, {
            preview: false,
            authority: addressAuthority,
          }),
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
      () =>
        store.placeTileInPaneFromSource(tabId, paneId, node, {
          ...paneOptions,
          authority: addressAuthority,
        }),
    ),
  );
}
