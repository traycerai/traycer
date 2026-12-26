/**
 * `openTile` for callers that are not React components (decision C1).
 *
 * `useEpicTileNavigation` is the hook form and the one every component uses;
 * it delegates here. The non-React entry points - tab activation
 * (`lib/tab-navigation.ts`), drag-and-drop commits, the palette's opener
 * actions - already carry their own `navigateNested` seam, so they call this
 * directly rather than growing a hook they cannot use.
 */
import {
  selectMobileSecondaryTile,
  selectMobileTile,
  tileChatId,
} from "@/components/epic-canvas/mobile/mobile-tile-selection";
import { readAssistantTaskId } from "@/hooks/epic/use-is-assistant-task";
import { assistantChatRole } from "@/lib/bots-in-tasks/assistant-screen";
import { closeTileModal } from "@/lib/canvas/close-tile-modal";
import { readMobileTwoTilesFit } from "@/hooks/ui/use-mobile-layout-form";
import { isMobileViewport } from "@/hooks/ui/use-mobile-viewport";
import { isMobileApp } from "@/lib/mobile-app";
import { readEpicTabInTopLevelSplit } from "@/stores/tabs/tab-split-mode";
import type {
  NavigateNestedFocus,
  NestedFocusProvenance,
} from "@/lib/epic-nested-focus-navigation";
import type { NestedFocusTarget } from "@/lib/epic-nested-focus-route";
import { getOpenEpicRegistry } from "@/lib/registries/epic-session-registry";
import { isChatPendingMoveOnHost } from "@/stores/epics/open-epic/projection-helpers";
import { createEmptyCanvas } from "@/stores/epics/canvas/canvas-state";
import {
  useEpicCanvasStore,
  type PlacedFocusTarget,
} from "@/stores/epics/canvas/store";
import {
  TILE_AUTHORITY_REFUSED,
  TILE_NOT_PLACED,
  type TilePlacement,
} from "@/stores/epics/canvas/actions";
import {
  tilePlacementForCategory,
  useSettingsStore,
} from "@/stores/settings/settings-store";
import {
  releasePipForCanvas,
  type PipOrigin,
} from "@/lib/browser-view/pip/pip-store";
import {
  executeTileOpen,
  executeTileOpenReportingPlacement,
  type ExecuteTileOpenArgs,
} from "./execute-tile-open";
import {
  isBrowserSessionTileRef,
  type EpicCanvasState,
  type EpicCanvasTileRef,
} from "@/stores/epics/canvas/types";
import type {
  MobileTileOpenSlots,
  OneChatOpen,
  TileOpenIntent,
  TileOpenPlan,
} from "./intent";
import type { MobileTileOpenTarget } from "./mobile-tile-open-target-context";
import { replacePublishedCopyTabs } from "@/lib/canvas/tile-open/replace-published-copy-tabs";
import { dedupeStaleMovedChatBeforeOpen } from "@/lib/chats/chat-tab-ownership";
import { queryClient } from "@/lib/query-client";
import {
  addressHeldByOtherOwner,
  openTileHit,
  resolveTileOpen,
} from "./resolve-tile-open";
import { markTileOpenRequested } from "./tile-open-provenance";

/**
 * Runs the prepared focus target without a route write. For the two callers
 * that legitimately have no navigation to do: tab ACTIVATION, which folds the
 * returned target into the navigation envelope it is already building, and a
 * command dispatch whose router adapter carries no nested-focus seam.
 */
export const commitWithoutNavigation: NavigateNestedFocus = (
  _epicId,
  _tabId,
  prepare,
) => prepare();

export interface OpenTileOptions {
  /**
   * Whether an `{ epicId }` target may MINT a header tab. False for a host
   * push: a tab the user never opened must not appear (and activate) because
   * an agent opened a browser tab in it - with no tab, the open is dropped.
   */
  readonly createTab: boolean;
  /**
   * Who a `pip` plan floats on behalf of. `manual` is a user gesture and is
   * what `isManualPipActive` refuses to replace, so a host push MUST say
   * `agent` or it wedges every later agent float.
   */
  readonly pipOrigin: PipOrigin;
  /**
   * Who asked for this open, for the nested-focus commit the plan goes through.
   * Separate from `pipOrigin` on purpose: that one answers the pip gate's
   * question about floats and is only consulted for a `pip` plan, while this
   * decides whether the commit claims a person's authority over a pending
   * artifact request. See `NestedFocusProvenance`.
   */
  readonly provenance: NestedFocusProvenance;
  /**
   * Which of the phone shell's two tiles the open comes from wants it, for a
   * surface inside one of them; `null` from anywhere else.
   */
  readonly mobileTarget: MobileTileOpenTarget | null;
}

/**
 * The values an in-app gesture carries APART from who asked: a tab may be
 * minted, a pip floats as the person's, and no phone slot is named.
 *
 * `provenance` is deliberately NOT one of them, so this constant cannot be
 * handed to `openTileWithNavigation` whole. It used to say `"user"`, which
 * made a human's authority the default for every caller that reached for the
 * shared shape - including the route's own auto-open and a replayed queue
 * - and a commit claiming the person acted retires an artifact request the
 * route is still waiting on. Spread it and name the claim:
 * `{ ...MANUAL_TILE_OPEN, provenance: "user" }`.
 */
export const MANUAL_TILE_OPEN: Omit<OpenTileOptions, "provenance"> = {
  createTab: true,
  pipOrigin: "manual",
  mobileTarget: null,
};

/**
 * The slots, where two tiles fit, of the task on screen: an open into a task
 * behind another tab has to bring its tile forward there, and has no pair on
 * screen to keep. A surface's target speaks for its own task's canvas only;
 * an open from anywhere else (the phone's sheet, a palette) takes the first
 * tile, as it always has.
 */
function mobileSlotsForOpen(
  canvas: EpicCanvasState,
  tabId: string,
  mobileTarget: MobileTileOpenTarget | null,
): MobileTileOpenSlots | null {
  const store = useEpicCanvasStore.getState();
  if (store.activeTabId !== tabId || !readMobileTwoTilesFit()) return null;
  const primary = selectMobileTile(canvas);
  const secondary = selectMobileSecondaryTile(
    canvas,
    store.mobileSecondaryTileByTabId[tabId],
    primary,
  );
  return {
    target: mobileTarget?.tabId === tabId ? mobileTarget.slot : "primary",
    primaryInstanceId: primary?.ref.instanceId ?? null,
    secondaryInstanceId: secondary?.ref.instanceId ?? null,
  };
}

export function openTileWithNavigation(
  intent: TileOpenIntent,
  navigateNested: NavigateNestedFocus,
  options: OpenTileOptions,
): NestedFocusTarget | null {
  return intent.addressAuthority === undefined
    ? openTileThrough(intent, navigateNested, options, executeTileOpen)
    : openTileReportingPlacement(intent, navigateNested, options).target;
}

/**
 * {@link openTileWithNavigation}, also returning the placement the canvas
 * reducer decided: the instance the open created, under the id it landed with
 * (a pane open mints its own), or the tile already open that it resolved to.
 * An open refused before the canvas, or one that placed nothing, is
 * `not-placed`.
 */
export function openTileReportingPlacement(
  intent: TileOpenIntent,
  navigateNested: NavigateNestedFocus,
  options: OpenTileOptions,
): PlacedFocusTarget {
  let placement: TilePlacement = TILE_NOT_PLACED;
  if (intent.addressAuthority?.isCurrent() === false) {
    return { target: null, placement: TILE_AUTHORITY_REFUSED };
  }
  const target = openTileThrough(intent, navigateNested, options, (args) =>
    executeTileOpenReportingPlacement(args, (reported) => {
      placement = reported;
    }),
  );
  return {
    target,
    placement:
      intent.addressAuthority?.focusOnly === true &&
      placement === TILE_NOT_PLACED
        ? TILE_AUTHORITY_REFUSED
        : placement,
  };
}

/**
 * Whether {@link openTileWithNavigation} of `intent`, run now, lands on a
 * tile already open instead of placing one: the header tab it targets (a tab
 * not open yet holds no tile, and none is minted here) and the placement's own
 * dedupe step on that tab's canvas ({@link openTileHit}). A tile open only in
 * another header tab is not one this open lands on.
 */
export function openTileLandsOnOpenTile(intent: TileOpenIntent): boolean {
  return openTileExistingInstanceId(intent) !== null;
}

export function openTileExistingInstanceId(
  intent: TileOpenIntent,
): string | null {
  const tabId = resolveHeaderTabId(intent, false);
  if (tabId === null) return null;
  const state = useEpicCanvasStore.getState();
  if (!state.openTabOrder.includes(tabId)) return null;
  const { canvas } = openScreen(tabId, intent, true);
  return openTileHit(intent, canvas)?.instanceId ?? null;
}

/**
 * The canvas an open is decided on, and what the open is on a screen of one
 * chat (`null` for every task but the assistant's).
 */
function openScreen(
  tabId: string,
  intent: TileOpenIntent,
  byPerson: boolean,
): { readonly canvas: EpicCanvasState; readonly oneChat: OneChatOpen | null } {
  const state = useEpicCanvasStore.getState();
  const canvas = state.canvasByTabId[tabId] ?? createEmptyCanvas();
  const epicId = state.tabsById[tabId]?.epicId;
  if (epicId === undefined || epicId !== readAssistantTaskId()) {
    return { canvas, oneChat: null };
  }
  const oneChat = oneChatOpen(epicId, intent.node, byPerson);
  return {
    canvas:
      oneChat === "modal"
        ? (state.modalCanvasByTabId[tabId] ?? createEmptyCanvas())
        : canvas,
    oneChat,
  };
}

function oneChatOpen(
  epicId: string,
  node: EpicCanvasTileRef,
  byPerson: boolean,
): OneChatOpen {
  const chatId = tileChatId(node);
  if (chatId !== null && assistantChatRole(epicId, chatId) === "own") {
    return "chat";
  }
  // The installed mobile app draws a computer's browser itself. Anywhere else
  // the live page is painted under the app's dialogs, so a modal cannot hold it.
  if (isBrowserSessionTileRef(node) && !isMobileApp()) {
    const floats =
      byPerson ||
      tilePlacementForCategory(
        useSettingsStore.getState().tilePlacement,
        "browser",
      ) === "pip";
    return floats ? "float" : "nothing";
  }
  if (!byPerson || node.type === "blank" || node.type === "chat-draft") {
    return "nothing";
  }
  return "modal";
}

function maybeDedupeStaleMovedChat(
  epicId: string | null,
  tabId: string,
  intent: TileOpenIntent,
): void {
  if (
    epicId === null ||
    intent.node.type !== "chat" ||
    !intent.dedupe ||
    intent.modifiers?.middle === true
  ) {
    return;
  }
  dedupeStaleMovedChatBeforeOpen({
    queryClient,
    epicId,
    tabId,
    node: intent.node,
  });
  const canvas = useEpicCanvasStore.getState().canvasByTabId[tabId];
  // The resolver refuses this open, so it must not take over a copy either.
  if (canvas !== undefined && addressHeldByOtherOwner(intent, canvas)) return;
  replacePublishedCopyTabs(tabId, intent.node);
}

function isSingleTileCanvas(tabId: string): boolean {
  return isMobileViewport() || readEpicTabInTopLevelSplit(tabId);
}

function openTileThrough(
  intent: TileOpenIntent,
  navigateNested: NavigateNestedFocus,
  options: OpenTileOptions,
  execute: (args: ExecuteTileOpenArgs) => NestedFocusTarget | null,
): NestedFocusTarget | null {
  if (opensPendingMove(intent)) return null;
  // Resolve the header tab FIRST: for an `{ epicId }` target this can create
  // one, and the resolver needs THAT tab's canvas.
  const tabId = resolveHeaderTabId(
    intent,
    options.createTab && intent.addressAuthority?.focusOnly !== true,
  );
  if (tabId === null) return null;
  // Recorded here rather than inside the executor because THIS is the seam a
  // request comes through - the executor also runs for placements that reuse
  // a tile, and the fact being recorded is that something asked for this tile
  // in this session, not what the placement decided. A tile the persisted
  // layout restored never reaches this line, which is the whole distinction.
  // See `tile-open-provenance.ts`.
  if (intent.addressAuthority === undefined)
    markTileOpenRequested(intent.node.instanceId);
  const store = useEpicCanvasStore.getState();
  const epicId = store.tabsById[tabId]?.epicId ?? null;
  // When opening a moved chat on its current host, swap any remaining stale
  // tab for the same bot on an old host in place so one bot never has two open
  // tabs on different hosts, and a saved published copy of the chat likewise.
  maybeDedupeStaleMovedChat(epicId, tabId, intent);
  const latestStore = useEpicCanvasStore.getState();
  const byPerson = options.provenance === "user" || intent.followed === true;
  const { canvas, oneChat } = openScreen(tabId, intent, byPerson);
  const plan = resolveTileOpen({
    intent,
    settings: useSettingsStore.getState().tilePlacement,
    canvas,
    resolveTargetTabForEpic: () => tabId,
    // Imperative reads: a placement decision is command-time, so it must not
    // pin this call to a viewport snapshot. Side-by-side tasks merge all tabs
    // into a single pane, so opens never create intra-task splits there either.
    singleTileViewport: isSingleTileCanvas(tabId),
    mobileSlots: mobileSlotsForOpen(canvas, tabId, options.mobileTarget),
    oneChat,
  });
  // A float is painted under the app's dialogs, so the modal it was opened
  // from makes way for it too.
  if (
    (oneChat === "chat" || oneChat === "float") &&
    byPerson &&
    !closeTileModal(tabId)
  ) {
    return null;
  }
  if (intent.addressAuthority === undefined) markExistingOpenRequested(plan);
  releaseFloatClaimedByCanvas(intent, epicId);
  const target = execute({
    plan,
    node: intent.node,
    source: intent.source,
    store: latestStore,
    navigateNested,
    epicId,
    pipOrigin: options.pipOrigin,
    provenance: options.provenance,
    adoptHtmlVersion: intent.adoptHtmlVersion === true,
    addressAuthority: intent.addressAuthority,
  });
  // And again on the id it landed under: into a pane, the canvas mints one of
  // its own, because a row's ref outlives one open.
  if (target?.tileInstanceId !== undefined) {
    markTileOpenRequested(target.tileInstanceId);
  }
  return target;
}

/** Ordinary focus wakes its existing instance. Address opens wait for validation. */
function markExistingOpenRequested(plan: TileOpenPlan): void {
  if (plan.kind === "focus-existing") {
    markTileOpenRequested(plan.instanceId);
  } else if (
    plan.kind === "show-in-mobile-secondary" &&
    plan.existingInstanceId !== null
  ) {
    markTileOpenRequested(plan.existingInstanceId);
  }
}

/**
 * Whether the intent opens an agent the host is still converting from a
 * terminal agent into a chat. Such an open is refused without creating or
 * focusing anything, so no caller - a row, a link, a graph node, a
 * notification, the palette - can start a session on it.
 *
 * Read from the epic's open session, the projection the sidebar renders. An
 * epic with no open session yet is left to the chat tile's own gate, which
 * holds a pending chat's session closed once the tile mounts.
 */
export function opensPendingMove(intent: TileOpenIntent): boolean {
  const { node } = intent;
  if (node.type !== "chat") return false;
  const epicId =
    "epicId" in intent.target
      ? intent.target.epicId
      : useEpicCanvasStore.getState().tabsById[intent.target.tabId]?.epicId;
  if (epicId === undefined) return false;
  return isOpenEpicChatPendingMove(epicId, node.id, node.hostId);
}

/**
 * Whether the epic's open session lists this agent as pending its move into
 * chats, on the host the open names. A same-id agent moving on another host
 * is not this one, so it refuses nothing here. `hostId: null` and a record
 * with no host match any host. `false` when the epic has no open session: the
 * chat tile's own gate holds a pending chat's session closed once the tile
 * mounts.
 */
export function isOpenEpicChatPendingMove(
  epicId: string,
  chatId: string,
  hostId: string | null,
): boolean {
  const handle = getOpenEpicRegistry().peek(epicId);
  if (handle === null) return false;
  return isChatPendingMoveOnHost(handle.store.getState().chats, chatId, hostId);
}

/**
 * A tab an open claims for the canvas leaves its float: a float of it, or one
 * still converting, would otherwise take it back off the canvas once its
 * first frame lands. A tab still being created has no float to leave.
 */
function releaseFloatClaimedByCanvas(
  intent: TileOpenIntent,
  epicId: string | null,
): void {
  const { node } = intent;
  if (
    intent.landsOnCanvas !== true ||
    epicId === null ||
    !isBrowserSessionTileRef(node) ||
    node.sessionId === null
  ) {
    return;
  }
  releasePipForCanvas(epicId, node);
}

function resolveHeaderTabId(
  intent: TileOpenIntent,
  createTab: boolean,
): string | null {
  if ("tabId" in intent.target) return intent.target.tabId;
  const store = useEpicCanvasStore.getState();
  return createTab
    ? store.resolveTargetTabForEpic(intent.target.epicId, undefined)
    : store.resolveTabIdForEpic(intent.target.epicId);
}
