import { mayLeaveStartupTile } from "@/lib/composer/startup-keys";
import type {
  ChatPlacementAuthority,
  ChatPlacementReceipt,
} from "@/lib/chats/chat-placement-authority";
import type { HtmlArtifactVersionSelection } from "@traycer/protocol/host/epic/html-artifact-versions";
import type { FileArtifactVersion } from "@traycer/protocol/host/epic/file-artifact-versions";
import { readTabStripLayout } from "@/stores/tabs/store";
import {
  forgetUnrestorableTileInstances,
  markTileInstancesUnrestorable,
} from "@/lib/canvas/unrestorable-tile-instances";
import { captureHeaderLocation } from "@/lib/tab-recovery/header-layout";
import {
  recordClosedHeaderTab,
  pruneRecoveryEpics,
  pruneRecoveryTiles,
  discardRecoveryTab,
} from "@/lib/tab-recovery/history";
// This file owns the store interface, the zustand store creation (header-tab
// + canvas actions), and the persistence/desktop-bridge wiring. The
// supporting layers live in sibling modules:
//
// - `canvas-persistence.ts`  persisted-state sanitization
// - `canvas-desktop-projection.ts`  desktop snapshot/patch builders
// - `canvas-title-timers.ts`  title-pending timers + visibility predicates
// - `canvas-selectors.ts`  the selector/hook layer (re-exported below)
import { create } from "zustand";
import { useAuthStore } from "@/stores/auth/auth-store";
import { finishClosedDraft } from "@/lib/bots-in-tasks/finish-closed-draft";
import {
  closeChatDraft,
  keepClosedDraft,
  sweepClosedChatDrafts,
  useChatDrafts,
} from "@/stores/task-bots/chat-draft-store";
import {
  createJSONStorage,
  persist,
  type StateStorage,
} from "zustand/middleware";
import { v4 as uuidv4 } from "uuid";
import type { OfficeViewId } from "@/lib/comm-graph/office/office-types";
import type { PlainTerminalProjection } from "@traycer/protocol/host/terminal/plain-schemas";
import type { BrowserViewViewportPresetId } from "@traycer-clients/shared/platform/browser-view";
import { basePersistOptions, epicCanvasKey } from "@/lib/persist";
import { appLogger } from "@/lib/logger";
import { whenIdle } from "@/lib/when-idle";
import {
  DEFAULT_EPIC_NODE_NAMES,
  type EpicNodeKind,
  type EpicNodeRecord,
} from "@/lib/artifacts/node-display";
import {
  areNestedFocusTargetsEqual,
  getCurrentNestedFocusTarget,
  resolveNestedFocusTarget,
  type NestedFocusTarget,
} from "@/lib/epic-nested-focus-route";
import { UNTITLED_EPIC_TITLE } from "@/lib/display-title";
import { createEpicName } from "@/lib/epic-name";
import {
  Analytics,
  AnalyticsEvent,
  analyticsArtifactKindForCanvasTileType,
  analyticsTargetForCanvasTileType,
  type AnalyticsSource,
} from "@/lib/analytics";
import type {
  DesktopJsonValue,
  DesktopPerWindowSnapshot,
  DesktopPerWindowStatePatch,
} from "@/lib/windows/types";
import type { DesktopPerWindowProjectionBridge } from "@/lib/windows/per-window-projection-debounce";
import { evictDrawnTabPins } from "./artifact-tab-pin-cache";
import {
  evictChatTabState,
  exactChatTabState,
  seedChatTabView,
  type SavedChatTabScrollState,
} from "@/stores/chats/chat-tab-state-cache";
import { evictChatTabReadings } from "@/stores/chats/chat-tab-reading";
import { evictChatTileLoadEpisodes } from "@/stores/chats/chat-tile-load-waits";
import {
  evictPendingHydrationRestores,
  pendingHydrationRestore,
  rememberPendingHydrationRestore,
} from "@/stores/chats/chat-tab-pending-hydration-restore";
import { flushChatTabViewportHandoff } from "@/stores/chats/chat-tab-viewport-handoff";
import type { ActivityGroupOpenChoices } from "@/stores/chats/activity-group-open-store-context";
import {
  evictActivityGroupOpenStores,
  readActivityGroupChoices,
  restoreActivityGroupChoices,
} from "@/stores/chats/activity-group-open-store-core";
import {
  type A2AOpenSnapshot,
  evictA2AOpenStores,
  readA2AChoices,
  restoreA2AChoices,
} from "@/stores/chats/a2a-open-store-context";
import {
  toolOpenInitializedScopes,
  useToolOpenStore,
} from "@/stores/chats/tool-open-store";
import {
  subagentOpenInitializedScopes,
  useSubagentOpenStore,
} from "@/stores/chats/subagent-open-store";
import {
  tileWithUnsentWords,
  useAnchoredDraftStore,
} from "@/stores/comments/anchored-draft-store";
import { useCommentThreadsStore } from "@/stores/comments/comment-threads-store";
import { evictTileFindUi, resetFind } from "@/stores/tile-find/tile-find-store";
import { promoteChatTabPersistenceToDurable } from "@/stores/chats/chat-tab-persistence-eviction";
import {
  chatViewTabKeys,
  chatViewPersistenceIdentity,
  courierTabKey,
  type ChatTabPersistenceIdentity,
} from "@/stores/chats/chat-tab-persistence-key";
import { selectMobileTile } from "@/components/epic-canvas/mobile/mobile-tile-selection";
import {
  closeAllTabs,
  closeOtherTabs as closeOtherTileTabs,
  closePane,
  closeRightTabs,
  closeTab as closeTileTab,
  cloneEpicCanvasState,
  createSingleTileCanvas,
  dropOnTabStrip,
  openBlankTabInPane as openBlankTabInPaneCanvas,
  ensureEmptyCanvasPane,
  withoutSeededOpener,
  openTile,
  openTileInSidePane,
  openTileInBotsPane,
  seedBotTabs,
  withFixedChatPane,
  withLegacyTaskPaneRoles,
  evictTileWithoutClosing,
  opensBesideTab,
  promotePreviewTile,
  placeAtPaneEdge,
  placeTile,
  placeTileInBackgroundTab,
  placeTileInPane,
  TILE_AUTHORITY_REFUSED,
  TILE_NOT_PLACED,
  type PlacedCanvas,
  type TilePlacement,
  findPaneTabForRef,
  findPaneTabForRefExcept,
  promotePreview,
  restorePreview,
  renameArtifact,
  renameTerminalTiles,
  replaceTab,
  adoptHostTerminalProjection,
  removeTerminalTiles,
  restoreTilePreview as restoreTilePreviewCanvas,
  resizeSplit,
  setActivePane,
  setActiveTab as setActiveTileTabCanvas,
  splitPaneAtEdge,
  splitPaneEmpty,
  toggleGitDiffBundleFileCollapsed,
  toggleSnapshotDiffBundleFileCollapsed,
  rebindPendingBrowserTile,
  showDashboardTileTab,
  updateBrowserTileViewportPreset,
  updateHtmlArtifactVersion,
  updateFileArtifactVersion,
  updateCommGraphTileCamera,
  updateCommGraphTileOfficeCamera,
  updateCommGraphTileView,
  updateGitDiffTileView,
  updateSnapshotDiffTileView,
  updateSnapshotDiffTilePayload,
  updatePrDiffTileView,
  togglePrDiffFileCollapsed,
} from "@/stores/epics/canvas/actions";
import {
  EMPTY_CANVAS,
  collectLiveTileInstanceIds,
  createEmptyCanvas,
} from "@/stores/epics/canvas/canvas-state";
import {
  collectPanes,
  findPaneById,
  findPaneHoldingTile,
  paneRemovalDissolveHandoffTargets,
  replacePane,
  resolveActivePaneTab,
  type TilePaneRole,
} from "@/stores/epics/canvas/tile-tree";
import {
  isChatOpeningTileRef,
  isPublishedChatTileRef,
  type PublishedChatTileRef,
  isUnsupportedEpicTerminalRef,
  isOpenableEpicNodeKind,
  makeOpenableNodeRef,
  type ChatTabTileRef,
  type EpicArtifactRef,
  type EdgeDropPosition,
  type EpicCanvasTileRef,
  type MobileSecondaryTile,
  type EpicCanvasState,
  type CommGraphTileCamera,
  type CommGraphTileViewState,
  type EpicPipGeometry,
  type EpicViewTab,
  type GitDiffTileViewState,
  type PrDiffTileViewState,
  type SnapshotDiffTilePayload,
  type SplitDirection,
  type TilesByInstanceId,
} from "@/stores/epics/canvas/types";
import {
  EMPTY_TREES,
  sanitizePersistedCanvasState,
} from "@/stores/epics/canvas/canvas-persistence";
import {
  buildDesktopProjectionPatch,
  projectCanvasByTabIdForDesktop,
  projectTabsForDesktop,
} from "@/stores/epics/canvas/canvas-desktop-projection";
import { serializeEpicCanvasState } from "@/stores/epics/canvas/migrate-canvas";
import {
  sameChatModelLook,
  type ChatModelLook,
} from "@/stores/epics/canvas/tile-schema/chat-model-look";
import type { ChatTileMark } from "@/stores/epics/canvas/tile-schema/chat-tile-mark";
import {
  isTabCloseLocked,
  isTabStructurallyLocked,
} from "@/stores/tabs/tab-structural-lock";
import {
  chatTitleTimers,
  clearAllScheduledTitlePending,
  clearScheduledTitlePending,
  epicTitleTimers,
  scheduleTitlePendingClear,
  type PendingTitleEntry,
} from "@/stores/epics/canvas/canvas-title-timers";
import {
  collectTileIdentityRegistry,
  enforceTileIdentityInvariant,
} from "@/stores/epics/canvas/tile-identity-invariant";
import { requestEpicTerminalClose } from "@/lib/terminals/epic-terminal-close-coordinator";
import {
  purgeEpicTerminalDurableCreatesForEpic,
  shouldPreserveEpicTerminalPendingCreate,
} from "@/lib/terminals/epic-terminal-durable-create-coordinator";
import {
  hasTerminalPendingCreate,
  withTerminalPendingCreate,
  withoutTerminalPendingCreate,
} from "@/lib/terminals/pending-create-identity";
import {
  isIssuedCopyReplacement,
  type CopyReplacement,
} from "@/lib/canvas/tile-open/chat-placement";
import type { PaneTileOpenOptions } from "@/lib/canvas/tile-open/intent";
export { parseEpicNodeRef as parseArtifactRef } from "@/stores/epics/canvas/tile-schema/artifact-tile";

/**
 * `<kind>Opened` analytics for a tile that just entered the canvas. Exported
 * for `execute-tile-open.ts`, whose split path is the one prepare* action with
 * no `FromSource` variant of its own.
 */
export function trackOpenedCanvasTile(
  node: EpicCanvasTileRef,
  source: AnalyticsSource,
): void {
  if (node.type === "chat") {
    Analytics.getInstance().track(AnalyticsEvent.ChatOpened, {
      source,
    });
    return;
  }
  if (node.type === "terminal") {
    Analytics.getInstance().track(AnalyticsEvent.TerminalOpened, {
      source,
      kind: "shell",
    });
    return;
  }
  if (node.type === "workspace-file") {
    Analytics.getInstance().track(AnalyticsEvent.WorkspaceFileOpened, {
      source,
    });
    return;
  }
  if (node.type === "git-diff" || node.type === "snapshot-diff") {
    const bundle =
      node.diff.kind === "bundle" ||
      node.diff.kind === "snapshot-cumulative-bundle";
    Analytics.getInstance().track(AnalyticsEvent.DiffOpened, {
      source,
      scope: bundle ? "all" : "file",
    });
    return;
  }
  const artifactKind = analyticsArtifactKindForCanvasTileType(node.type);
  if (artifactKind !== null) {
    Analytics.getInstance().track(AnalyticsEvent.ArtifactOpened, {
      source,
      kind: artifactKind,
    });
  }
}

/**
 * Emits `tab_closed` for every tile a close GESTURE actually removed, by
 * diffing the tab canvas' tile registry around the update (every close path
 * prunes `tilesByInstanceId`, including last-tab pane collapse). Only the
 * user-facing close actions call this, so programmatic tile removal - e.g. a
 * cross-tab move, which routes through different actions - never counts.
 */
function trackClosedCanvasTiles(
  before: EpicCanvasState | undefined,
  after: EpicCanvasState | undefined,
): void {
  if (before === undefined) return;
  Object.entries(before.tilesByInstanceId).forEach(([instanceId, tile]) => {
    if (tile === undefined) return;
    if (after !== undefined && instanceId in after.tilesByInstanceId) return;
    if (tile.type === "chat-draft") {
      const userId = useAuthStore.getState().profile?.userId;
      const open = Object.values(
        useEpicCanvasStore.getState().canvasByTabId,
      ).some(
        (canvas) =>
          canvas &&
          Object.values(canvas.tilesByInstanceId).some(
            (other) => other?.id === tile.id,
          ),
      );
      if (userId && !open)
        void closeChatDraft(userId, tile.id)
          .then((kept) =>
            kept === undefined ? undefined : finishClosedDraft(kept),
          )
          .catch(() =>
            appLogger.warn("[chat-draft] local cleanup failed", {
              operation: "close",
            }),
          );
      return;
    }
    const target = analyticsTargetForCanvasTileType(tile.type);
    if (target === null) return;
    Analytics.getInstance().track(AnalyticsEvent.TabClosed, { target });
  });
}

function requestedLocalCloseIds(
  canvas: EpicCanvasState,
  instanceIds: readonly string[],
): readonly string[] {
  const refs = instanceIds.flatMap((instanceId) => {
    const ref = canvas.tilesByInstanceId[instanceId];
    return ref === undefined ? [] : [ref];
  });
  return requestEpicTerminalClose(refs).localInstanceIds;
}

function closeRequestedTabs(
  canvas: EpicCanvasState,
  paneId: string,
  requestedIds: readonly string[],
  closeAllRequested: (state: EpicCanvasState) => EpicCanvasState,
): EpicCanvasState {
  const localIds = requestedLocalCloseIds(canvas, requestedIds);
  if (localIds.length === requestedIds.length) return closeAllRequested(canvas);
  if (localIds.length === 0) return canvas;
  return localIds.reduce(
    (current, instanceId) => closeTileTab(current, paneId, instanceId),
    canvas,
  );
}

/** Call-local source prepared for a guarded draft replacement. */
export interface GuardedEpicTabClaim {
  readonly tab: EpicViewTab;
  readonly canvas: EpicCanvasState;
}

export function prepareGuardedEpicTab(
  tabId: string,
  epicId: string,
  name: string | undefined,
): GuardedEpicTabClaim {
  return {
    tab: { tabId, epicId, name: name ?? UNTITLED_EPIC_TITLE },
    canvas: createEmptyCanvas(),
  };
}

export interface TabMoveArgs {
  readonly sourcePaneId: string;
  // Tab instanceId (per-tab identity), not the content id.
  readonly tabId: string;
  readonly targetPaneId: string;
  readonly targetIndex: number;
}

export interface TabSplitArgs {
  readonly sourcePaneId: string;
  // Tab instanceId (per-tab identity), not the content id.
  readonly tabId: string;
  readonly targetPaneId: string;
  readonly position: EdgeDropPosition;
}

export interface ClosedTilePayload {
  readonly node: EpicCanvasTileRef;
  // Back returns to this exact instance. A new tile of the same chat
  // starts with its own cards and the shared reading position.
  readonly courier?: {
    readonly identity: ChatTabPersistenceIdentity;
    readonly pending: SavedChatTabScrollState | null;
    readonly exact: SavedChatTabScrollState | null;
    readonly sentAndReceived: A2AOpenSnapshot | undefined;
    readonly groups: ActivityGroupOpenChoices | undefined;
  };
  readonly pendingCreate: boolean;
}

/** {@link PaneTileOpenOptions} plus the analytics source the `*FromSource`
 * pane opener reports the open under. */
export interface PaneTileOpenOptionsFromSource extends PaneTileOpenOptions {
  readonly source: AnalyticsSource;
}

/** A focus target and the placement the canvas reducer reported for it. */
export interface PlacedFocusTarget {
  readonly target: NestedFocusTarget | null;
  readonly placement: TilePlacement;
  readonly receipt?: Omit<ChatPlacementReceipt, "filing">;
}

export interface EpicCanvasStore {
  /**
   * Durable tab records keyed by tab id. A tab can remain here even when it is
   * not visible in the header strip, which lets reopen restore its canvas.
   */
  readonly tabsById: Readonly<Record<string, EpicViewTab | undefined>>;
  /**
   * Per-tab canvas snapshot, keyed by `tabId`, kept PARALLEL to `tabsById`
   * rather than embedded in the tab record. Canvas mutations (tile open,
   * active-tab switch, split, resize) touch only this map, so the `tabsById`
   * record identity stays stable for tab-metadata consumers (header strip,
   * command palette). Every entry is created/cloned/removed in lockstep with
   * its `tabsById` entry.
   */
  readonly canvasByTabId: Readonly<Record<string, EpicCanvasState | undefined>>;
  /**
   * Payloads of tiles closed out of a tab's canvas, keyed by `tabId` then by
   * the closed tile's (now-defunct) `instanceId`. Lets back/forward reopen a
   * closed sub-tab as a preview (`openTilePreviewInTab`) even though
   * `tilesByInstanceId` itself discards the payload on close - the href/search
   * params alone don't carry enough to reconstruct a tile node. Session-only
   * (not in `partialize`) and bounded per tab (`captureClosedTilePayloads`),
   * so a stale miss just falls back to the existing stale-route restore.
   */
  readonly closedTilePayloadsByTabId: Readonly<
    Record<
      string,
      Readonly<Record<string, ClosedTilePayload | undefined>> | undefined
    >
  >;
  /**
   * Header-strip order for tabs currently visible in this window. Removing an
   * id from this list closes the visible tab without necessarily discarding its
   * stored canvas state.
   */
  readonly openTabOrder: ReadonlyArray<string>;
  readonly activeTabId: string | null;
  /**
   * Per-epic restore pointer. When reopening an epic, prefer this tab id over
   * creating a fresh tab so duplicate tabs and recent focus behave predictably.
   */
  readonly mostRecentTabIdByEpicId: Readonly<
    Record<string, string | undefined>
  >;
  readonly artifactTreeByEpicId: Readonly<
    Record<string, ReadonlyArray<EpicNodeRecord> | undefined>
  >;
  readonly selfDeletedArtifactIds: ReadonlySet<string>;
  /**
   * The tile the phone shell shows beside its current one, per tab. The first
   * slot is the canvas's own activation (`selectMobileTile`); this is the second,
   * kept off `canvasByTabId` so a phone's pair never reaches the persisted
   * desktop layout. Session-only (not in `partialize`).
   */
  readonly mobileSecondaryTileByTabId: Readonly<
    Record<string, MobileSecondaryTile | undefined>
  >;
  readonly pendingCreateArtifactIds: ReadonlySet<string>;
  /**
   * Terminal pending-create identities, keyed by canonical
   * `plainTerminalFleetIdentityKey` (`JSON.stringify([hostId, terminalId])`).
   * Separate from `pendingCreateArtifactIds` so a chat/artifact id cannot be
   * claimed as a terminal marker. Not persisted.
   */
  readonly pendingCreateTerminalIdentities: ReadonlySet<string>;
  readonly preAckRootCreatesByEpic: Readonly<
    Record<string, ReadonlyArray<{ tempId: string; name: string }> | undefined>
  >;
  readonly pendingRootCreatesByEpic: Readonly<
    Record<string, ReadonlyArray<{ id: string; name: string }> | undefined>
  >;
  readonly pendingEpicTitles: Readonly<Record<string, PendingTitleEntry>>;
  readonly pendingChatTitles: Readonly<Record<string, PendingTitleEntry>>;
  /**
   * Per-epic PiP position/size. Survives relaunch; dismissals and phase
   * do not.
   */
  readonly pipGeometryByEpicId: Readonly<
    Record<string, EpicPipGeometry | undefined>
  >;
  setPipGeometry: (epicId: string, geometry: EpicPipGeometry) => void;

  openEpicTab: (epicId: string, name: string | undefined) => string;
  /** Coordinator-only stable-id source creation. */
  openEpicTabWithId: (
    tabId: string,
    epicId: string,
    name: string | undefined,
  ) => string;
  /** Coordinator-only source whose insertion can be compensated exactly. */
  openGuardedEpicTab: (claim: GuardedEpicTabClaim) => boolean;
  discardGuardedEpicTab: (claim: GuardedEpicTabClaim) => boolean;
  /**
   * The record a task's surface draws from while its create is unanswered:
   * readable by tab id, but not open, so no session subscribes for it, and
   * never persisted. `false` when the tab id is already taken.
   */
  reserveEpicTab: (claim: GuardedEpicTabClaim) => boolean;
  /** Opens the exact reserved record, with the layout drawn into it since. */
  adoptReservedEpicTab: (tab: EpicViewTab) => boolean;
  /** Drops the exact reserved record unless it was opened. */
  releaseReservedEpicTab: (tab: EpicViewTab) => boolean;
  /** Coordinator-only stable-id source creation for a Phase migration tab. */
  openPhaseMigrationTabWithId: (
    tabId: string,
    phaseId: string,
    name: string | undefined,
  ) => string;
  /**
   * Open an epic tab in the header strip WITHOUT activating it - the active
   * tab and current route are left untouched. Reuses an existing tab for the
   * epic when one is already open (returns its id, makes no change). Used by
   * the history "Open in Background" action so a row can be opened behind the
   * current surface (e.g. without dismissing the History overlay).
   */
  openEpicTabInBackground: (epicId: string, name: string | undefined) => string;
  /** Coordinator-only restoration of an exact saved task view. */
  restoreTabForRecovery: (tab: EpicViewTab, canvas: EpicCanvasState) => void;
  /**
   * Close the tab as a user-visible header action: remove it from
   * `openTabOrder`, update active/recent pointers, and keep `tabsById[tabId]`
   * available for reopen. Use `discardTabState` when the tab record must be
   * permanently deleted.
   */
  closeTab: (
    request:
      | string
      | { readonly tabId: string; readonly nextActiveTabId: string | null },
  ) => void;
  /**
   * Permanently remove all tabs for deleted or inaccessible epics, including
   * hidden preserved tabs that are no longer in `openTabOrder`.
   */
  closeTabsForEpics: (epicIds: ReadonlyArray<string>) => void;
  /**
   * Keep one visible tab in the header strip and hide the rest. Hidden tabs
   * remain in `tabsById` so reopening their epics can restore their canvases.
   */
  closeOtherTabs: (tabId: string) => void;
  moveOpenTab: (tabId: string, targetIndex: number) => void;
  duplicateTab: (tabId: string) => string | null;
  /**
   * Open `node` as the sole tile of a fresh header tab for `epicId`,
   * inserted at `insertIndex` in the header strip (`null` appends). The new
   * tab becomes active. Single store write - callers must not follow up with
   * a `moveOpenTab` to position it.
   */
  openTileInNewTab: (
    epicId: string,
    node: EpicCanvasTileRef,
    insertIndex: number | null,
  ) => string | null;
  tearOffTabIntoNewHeaderTab: (args: {
    readonly sourceTabId: string;
    readonly sourcePaneId: string;
    readonly sourceTileTabId: string;
    readonly insertIndex: number;
  }) => string | null;
  /**
   * Activate an existing tab. If the tab was previously hidden by `closeTab`,
   * reinsert it into `openTabOrder` so it becomes visible again.
   */
  setActiveTab: (tabId: string) => void;
  renameTab: (tabId: string, name: string) => void;
  /**
   * Permanently delete a tab record and its canvas state. This is for true
   * discard flows such as moving a tab to another desktop window or rejecting
   * a duplicate desktop ownership claim.
   */
  discardTabState: (tabId: string) => DesktopPerWindowStatePatch | null;
  /**
   * Resolve the tab to show for an epic. Reuses the active/recent/preserved tab
   * when one exists; otherwise creates a new tab with the provided name.
   */
  resolveTargetTabForEpic: (epicId: string, name: string | undefined) => string;
  /**
   * Return the best existing tab id for an epic using the same active/recent
   * preference as reopen, without creating a new tab.
   */
  resolveTabIdForEpic: (epicId: string) => string | null;

  /**
   * Open a tile in `tabId`'s canvas as a permanent tab (dedup-aware: focuses
   * the tab if the content is already open anywhere). All tile kinds -
   * artifacts, terminals, workspace files, git/snapshot diffs - flow through
   * this one action.
   */
  openTileInTab: (tabId: string, node: EpicCanvasTileRef) => TilePlacement;
  /**
   * Open `node` in the tab's threads pane, creating that pane to the right
   * of the bots pane when it is absent. Same dedup as `openTileInTab`: an
   * id already open is focused where it is.
   */
  openSidePaneTileInTab: (tabId: string, node: EpicCanvasTileRef) => void;
  prepareOpenSidePaneTileFocusTarget: (
    tabId: string,
    node: EpicCanvasTileRef,
  ) => NestedFocusTarget | null;
  /**
   * Open `node` in the tab's bots pane, creating that pane on the left when
   * it is absent. Same dedup as `openTileInTab`: an id already open is
   * focused where it is.
   */
  openBotsPaneTileInTab: (tabId: string, node: EpicCanvasTileRef) => void;
  prepareOpenBotsPaneTileFocusTarget: (
    tabId: string,
    node: EpicCanvasTileRef,
  ) => NestedFocusTarget | null;
  /**
   * Fill `paneId` (or a new root pane) with bot tabs. No-op when that pane
   * already holds tabs, so a saved layout is not rewritten.
   */
  seedBotTabsInTab: (
    tabId: string,
    paneId: string | null,
    nodes: ReadonlyArray<EpicCanvasTileRef>,
  ) => void;
  prepareSeedBotTabsFocusTarget: (
    tabId: string,
    paneId: string | null,
    nodes: ReadonlyArray<EpicCanvasTileRef>,
  ) => NestedFocusTarget | null;
  /**
   * Give a layout saved before bots and threads panes their roles
   * (`withLegacyTaskPaneRoles`). No-op once any pane has one.
   */
  stampLegacyTaskPanesInTab: (
    tabId: string,
    roleOfChat: (chatId: string) => TilePaneRole | null,
  ) => void;
  /** Put the chat `node` names in the tab's fixed pane (`withFixedChatPane`). */
  fixChatPaneInTab: (
    tabId: string,
    node: EpicCanvasTileRef,
    isBot: (chatId: string) => boolean,
  ) => void;
  prepareOpenTileInTabFocusTarget: (
    tabId: string,
    node: EpicCanvasTileRef,
  ) => NestedFocusTarget | null;
  prepareOpenTileInTabFocusTargetFromSource: (
    tabId: string,
    node: EpicCanvasTileRef,
    source: AnalyticsSource,
  ) => NestedFocusTarget | null;
  /**
   * Open a tile in preview mode (italic tab), replacing the destination
   * pane's existing preview. Same dedup as `openTileInTab`.
   */
  openTilePreviewInTab: (
    tabId: string,
    node: EpicCanvasTileRef,
  ) => TilePlacement;
  prepareOpenTilePreviewInTabFocusTargetFromSource: (
    tabId: string,
    node: EpicCanvasTileRef,
    source: AnalyticsSource,
  ) => NestedFocusTarget | null;
  /**
   * Reopens a preserved `closedTilePayloadsByTabId` entry as a preview,
   * preferring `preferredPaneId` (the history entry's original pane) when it
   * still exists and falling back to the active pane otherwise. `node` keeps
   * its ORIGINAL `instanceId` (not a fresh one) so a landing history href
   * addressing that exact instanceId resolves directly after the reopen.
   * Evicts the now-live entry from `closedTilePayloadsByTabId` - a later
   * close re-captures it - and restores its pending-create marker while the
   * optimistic record is still projecting. Shared by back/forward navigation
   * and notification jumps to closed tiles.
   */
  restoreClosedTilePreview: (
    tabId: string,
    preferredPaneId: string | null,
    node: EpicCanvasTileRef,
  ) => void;
  /**
   * Drops one entry from `closedTilePayloadsByTabId` without reopening it.
   * Back/forward's preview-reopen path calls this when a preserved payload's
   * backing record has since been permanently deleted (checked via
   * `isTileRefRecordLive`) - the entry is unusable, so it's discarded and the
   * landing treats it as a cache miss (existing stale-target fallback takes
   * over) rather than resurrecting a tile the record-sync effect would
   * immediately close again.
   */
  discardClosedTilePayload: (tabId: string, instanceId: string) => void;
  /**
   * Add `node` as a tab in the active pane without changing the active
   * tab/pane (persists a server-created terminal as a saved tab without
   * stealing focus). Idempotent.
   */
  openTileInBackgroundTab: (
    tabId: string,
    node: EpicCanvasTileRef,
  ) => TilePlacement;
  /**
   * Fill the phone shell's second slot, or empty it with `null`. A `transient`
   * tile it held leaves the canvas, unless it is what the slot still names or
   * the current tile by now.
   */
  setMobileSecondaryTile: (
    tabId: string,
    next: MobileSecondaryTile | null,
  ) => void;
  prepareOpenTileInBackgroundTabFocusTargetFromSource: (
    tabId: string,
    node: EpicCanvasTileRef,
    source: AnalyticsSource,
  ) => NestedFocusTarget | null;
  /**
   * Opener-only path: open `ref` into the explicit `paneId` as a fresh tab
   * instance, bypassing dedup. A second view of an already-open content id is
   * allowed (distinct `instanceId`). `mode` picks pinned / preview /
   * membership-only semantics and `index` the strip position (`null`
   * appends). See {@link placeTileInPane}.
   */
  openTileInPane: (
    tabId: string,
    paneId: string,
    ref: EpicCanvasTileRef,
    options: PaneTileOpenOptions,
  ) => TilePlacement;
  prepareOpenTileInPaneFocusTargetFromSource: (
    tabId: string,
    paneId: string,
    ref: EpicCanvasTileRef,
    options: PaneTileOpenOptionsFromSource,
  ) => NestedFocusTarget | null;
  /**
   * The `prepare*FromSource` openers above, also returning the placement the
   * canvas reducer reported: the instance the open created, under the id it
   * landed with (the pane opener mints its own), or the tile already open
   * that it resolved to.
   */
  placeTileInTabFromSource: (
    tabId: string,
    node: EpicCanvasTileRef,
    source: AnalyticsSource,
    options: {
      readonly preview: boolean;
      readonly authority: ChatPlacementAuthority | undefined;
    },
  ) => PlacedFocusTarget;
  placeTileInBackgroundTabFromSource: (
    tabId: string,
    node: EpicCanvasTileRef,
    source: AnalyticsSource,
    authority: ChatPlacementAuthority | undefined,
  ) => PlacedFocusTarget;
  placeTileInPaneFromSource: (
    tabId: string,
    paneId: string,
    ref: EpicCanvasTileRef,
    options: PaneTileOpenOptionsFromSource & {
      readonly authority: ChatPlacementAuthority | undefined;
    },
  ) => PlacedFocusTarget;
  /** Create the seeded opener pane when no saved layout exists. */
  ensureEmptyPaneInTab: (tabId: string) => void;
  /** Stop treating a tab's seeded opener pane as an unanswered landing, for good. */
  retireSeededOpenerPane: (tabId: string) => void;
  /** Open the pane picker, reusing any blank tab in a populated pane. */
  openBlankTabInPane: (tabId: string, paneId: string) => void;
  prepareOpenBlankTabInPaneFocusTarget: (
    tabId: string,
    paneId: string,
  ) => NestedFocusTarget | null;
  updateGitDiffTileViewInTab: (
    tabId: string,
    tileId: string,
    view: GitDiffTileViewState,
  ) => void;
  updateSnapshotDiffTileViewInTab: (
    tabId: string,
    tileId: string,
    view: GitDiffTileViewState,
  ) => void;
  /**
   * Rewrite a snapshot-diff tile's payload. Today's one caller refreshes a
   * segment tile's captured endpoints once the edit behind it settles, so a
   * tile opened mid-stream does not keep a half-written capture as its durable
   * fallback. See `updateSnapshotDiffTilePayload`.
   */
  updateSnapshotDiffTilePayloadInTab: (
    tabId: string,
    tileId: string,
    diff: SnapshotDiffTilePayload,
  ) => void;
  rebindPendingBrowserTile: (
    requestId: string,
    opened: { readonly sessionId: string; readonly tabId: string },
  ) => boolean;
  updateHtmlArtifactVersionInTab: (
    tabId: string,
    tileInstanceId: string,
    selection: HtmlArtifactVersionSelection | null,
  ) => void;
  updateFileArtifactVersionInTab: (
    tabId: string,
    tileInstanceId: string,
    version: FileArtifactVersion | null,
  ) => void;
  updateBrowserTileViewportPresetInTab: (
    tabId: string,
    tileInstanceId: string,
    viewportPreset: BrowserViewViewportPresetId,
  ) => void;
  /** Turns the open dashboard tile, if there is one, to a tab or the first. */
  showDashboardTileTabInTab: (
    tabId: string,
    tileId: string,
    dashboardTabId: string | null,
  ) => void;
  updateCommGraphTileViewInTab: (
    tabId: string,
    tileId: string,
    view: CommGraphTileViewState,
  ) => void;
  /**
   * The viewport alone. Both canvases write their camera through this rather
   * than through the whole-value action above, so a debounced pan cannot carry
   * a stale mode or office view back over a pick made while it was in flight.
   */
  updateCommGraphTileCameraInTab: (
    tabId: string,
    tileId: string,
    camera: CommGraphTileCamera,
  ) => void;
  /**
   * The office's own camera write, carrying the view the numbers are about.
   * The graph canvas uses the plain one above and cannot reach this field.
   */
  updateCommGraphTileOfficeCameraInTab: (
    tabId: string,
    tileId: string,
    camera: CommGraphTileCamera,
    framedView: OfficeViewId | null,
  ) => void;
  updatePrDiffTileViewInTab: (
    tabId: string,
    tileId: string,
    view: PrDiffTileViewState,
  ) => void;
  toggleGitDiffBundleFileCollapsedInTab: (
    tabId: string,
    tileId: string,
    filePath: string,
  ) => void;
  toggleSnapshotDiffBundleFileCollapsedInTab: (
    tabId: string,
    tileId: string,
    filePath: string,
  ) => void;
  // `fileKey` is a tagged canonical key (`prLocalDiffFileKey`), never a bare
  // path - PR collapse entries live in their own key space (`PrDiffTileViewState`).
  togglePrDiffFileCollapsedInTab: (
    tabId: string,
    tileId: string,
    fileKey: string,
  ) => void;
  promotePreviewInTab: (tabId: string, paneId: string) => void;
  /** Inverse of `promotePreviewInTab`, for a cancelled preview-tile drag. */
  readonly restorePreviewInTab: (
    tabId: string,
    paneId: string,
    previewTabId: string,
  ) => void;
  applyNestedRouteFocus: (tabId: string, target: NestedFocusTarget) => boolean;
  setActiveTileTab: (tabId: string, paneId: string, tileTabId: string) => void;
  prepareSetActiveTileTabFocusTarget: (
    tabId: string,
    paneId: string,
    tileTabId: string,
  ) => NestedFocusTarget | null;
  setActiveTilePane: (tabId: string, paneId: string) => void;
  prepareSetActiveTilePaneFocusTarget: (
    tabId: string,
    paneId: string,
  ) => NestedFocusTarget | null;
  insertNodeOnTabStrip: (
    tabId: string,
    targetPaneId: string,
    targetIndex: number,
    node: EpicCanvasTileRef,
  ) => void;
  moveTabOnTabStrip: (tabId: string, args: TabMoveArgs) => void;
  prepareMoveActiveTabOnTabStripFocusTarget: (
    tabId: string,
    args: TabMoveArgs,
  ) => NestedFocusTarget | null;
  splitPaneWithNode: (
    tabId: string,
    targetPaneId: string,
    position: EdgeDropPosition,
    node: EpicCanvasTileRef,
  ) => TilePlacement;
  prepareSplitPaneWithNodeFocusTarget: (
    tabId: string,
    targetPaneId: string,
    position: EdgeDropPosition,
    node: EpicCanvasTileRef,
  ) => NestedFocusTarget | null;
  /** {@link prepareSplitPaneWithNodeFocusTarget}, also returning the placement. */
  placeSplitPaneWithNode: (
    tabId: string,
    targetPaneId: string,
    position: EdgeDropPosition,
    input: {
      readonly node: EpicCanvasTileRef;
      readonly authority: ChatPlacementAuthority | undefined;
    },
  ) => PlacedFocusTarget;
  splitPaneWithTab: (tabId: string, args: TabSplitArgs) => void;
  prepareSplitPaneWithTabFocusTarget: (
    tabId: string,
    args: TabSplitArgs,
  ) => NestedFocusTarget | null;
  /**
   * Split into a trailing empty pane. Returns the new empty pane's id (which
   * `splitPaneEmpty` makes active) so callers can bind the opener to it, or
   * `null` when the split was a no-op.
   */
  splitPaneEmptyInTab: (
    tabId: string,
    targetPaneId: string,
    direction: SplitDirection,
  ) => string | null;
  prepareSplitPaneEmptyFocusTarget: (
    tabId: string,
    targetPaneId: string,
    direction: SplitDirection,
  ) => NestedFocusTarget | null;
  /** Convenience for the explicit far-right split button (horizontal). */
  splitPaneEmptyRightInTab: (
    tabId: string,
    targetPaneId: string,
  ) => string | null;
  closeCanvasTab: (tabId: string, paneId: string, tileTabId: string) => void;
  closeConfirmedDeletedAgentTiles: (
    epicId: string,
    agentId: string,
    hostId: string,
  ) => void;
  /**
   * Retires the tile instances a refusal names, in every tab and pane of the
   * task. They are marked unrestorable before any write, then one state write
   * takes them off every canvas and discards their Back/Forward payloads, and
   * only then are their reopen entries pruned and the marks forgotten: the
   * first notification any subscriber sees has no member left to copy, move
   * or restore. Only these instances: a tile opened at the address since is
   * another open's. Returns `focusTabId`'s focus target after it.
   */
  retireRefusedChatTiles: (
    epicId: string,
    members: ReadonlySet<string>,
    focusTabId: string,
  ) => NestedFocusTarget | null;
  /**
   * Retires closed tile instances of a task, as a confirmed deletion retires
   * an agent's: their reopen and Back/Forward entries go. Closes nothing.
   */
  retireChatTileInstances: (
    epicId: string,
    instanceIds: ReadonlySet<string>,
  ) => void;
  /**
   * Closes every open tile bound to one of these hosts, in every tab, and
   * retires their reopen and Back/Forward entries; returns how many closed.
   * A removed team member's tiles on the team's hosts.
   */
  closeTilesOnHosts: (hostIds: ReadonlySet<string>) => number;
  /**
   * Swaps a tab for `node` in its own slot. The replaced tab is NOT captured
   * as a closed tile: a reopen gesture or Back/Forward entry that resurrected
   * it over what took its place would recreate the trap this replaces. No-op
   * when the instance is not a tab of that pane, and on a published copy's
   * tab: only {@link replacePublishedChatTileInTab} takes that one's place.
   */
  replaceTileInTab: (
    tabId: string,
    paneId: string,
    instanceId: string,
    node: EpicCanvasTileRef,
  ) => void;
  /**
   * {@link replaceTileInTab} for a published copy's tab, which gives way only
   * with the chat placement's leave. No-op without one, and when the tab no
   * longer holds the copy the placement saw.
   */
  replacePublishedChatTileInTab: (
    tabId: string,
    paneId: string,
    replacement: CopyReplacement,
  ) => void;
  /**
   * Has the open copy `copy` is of say which id its chat's live tab is under,
   * as `copy` names it: it may have been opened before that was known.
   */
  nameCopysFirstChat: (tabId: string, copy: PublishedChatTileRef) => void;
  /** Retires the refusal-only live tab in favor of the copy that was opened. */
  replaceLiveTabWithOpenCopy: (
    tabId: string,
    live: EpicArtifactRef,
    copyInstanceId: string,
  ) => void;
  /**
   * Swap an open artifact tile (for example a file taken over by a page) in
   * place for its live successor without stealing focus from another active
   * tab and without recording the superseded tile in closed-tab recovery.
   */
  replaceArtifactTileInTab: (
    tabId: string,
    paneId: string,
    instanceId: string,
    replacementRef: EpicCanvasTileRef,
  ) => void;
  /** Retarget an open top-level chat-draft tile's host in place without remounting. */
  updateChatDraftTileHost: (
    epicId: string,
    draftId: string,
    hostId: string,
  ) => void;
  prepareCloseCanvasTabFocusTarget: (
    tabId: string,
    paneId: string,
    tileTabId: string,
  ) => NestedFocusTarget | null;
  closeOtherCanvasTabs: (
    tabId: string,
    paneId: string,
    tileTabId: string,
  ) => void;
  prepareCloseOtherCanvasTabsFocusTarget: (
    tabId: string,
    paneId: string,
    tileTabId: string,
  ) => NestedFocusTarget | null;
  closeRightCanvasTabs: (
    tabId: string,
    paneId: string,
    tileTabId: string,
  ) => void;
  prepareCloseRightCanvasTabsFocusTarget: (
    tabId: string,
    paneId: string,
    tileTabId: string,
  ) => NestedFocusTarget | null;
  closeAllCanvasTabs: (tabId: string, paneId: string) => void;
  prepareCloseAllCanvasTabsFocusTarget: (
    tabId: string,
    paneId: string,
  ) => NestedFocusTarget | null;
  closeCanvasTabs: (tabId: string, instanceIds: ReadonlyArray<string>) => void;
  prepareCloseCanvasTabsFocusTarget: (
    tabId: string,
    instanceIds: ReadonlyArray<string>,
  ) => NestedFocusTarget | null;
  closeCanvasPane: (tabId: string, paneId: string) => void;
  prepareCloseCanvasPaneFocusTarget: (
    tabId: string,
    paneId: string,
  ) => NestedFocusTarget | null;
  /** Commit a group's child fractions (clamped + normalized) on pointer-up. */
  resizeSplitInTab: (
    tabId: string,
    groupId: string,
    sizes: ReadonlyArray<number>,
  ) => void;
  prepareResizeSplitFocusTarget: (
    tabId: string,
    groupId: string,
    sizes: ReadonlyArray<number>,
  ) => NestedFocusTarget | null;
  renameArtifactInTab: (
    tabId: string,
    artifactId: string,
    name: string,
    hostId: string | null,
  ) => void;
  /**
   * Refresh the persisted fallback `name` of every terminal tile bound to
   * (hostId, sessionId) across ALL view tabs after a successful host rename.
   * Durable-snapshot fan-out only - live titles render from the host's
   * `terminal.list` rows.
   */
  updateTerminalNameSnapshots: (
    hostId: string,
    sessionId: string,
    name: string,
  ) => void;
  /** Rewrite matching legacy refs only after capable-host acknowledgement. */
  adoptHostTerminalProjection: (
    hostId: string,
    terminal: PlainTerminalProjection,
  ) => void;
  /** Apply an authoritative host deletion to every matching local ref. */
  removeHostTerminalRefs: (hostId: string, terminalId: string) => void;

  seedEpic: (
    epicId: string,
    tab: Pick<EpicViewTab, "tabId" | "name">,
    artifacts: ReadonlyArray<EpicNodeRecord>,
  ) => void;
  createEpicFromPrompt: (prompt: string) => {
    epicId: string;
    name: string;
    tabId: string;
  };
  addRootArtifact: (
    tabId: string,
    type: EpicNodeKind,
    hostId: string,
  ) => string;
  addChildArtifact: (
    epicId: string,
    parentId: string,
    type: EpicNodeKind,
    hostId: string,
  ) => string | null;
  markArtifactSelfDeleted: (artifactId: string) => void;
  unmarkArtifactSelfDeleted: (artifactId: string) => void;
  markArtifactPendingCreate: (artifactId: string) => void;
  unmarkArtifactPendingCreate: (artifactId: string) => void;
  markTerminalPendingCreate: (hostId: string, terminalId: string) => void;
  unmarkTerminalPendingCreate: (hostId: string, terminalId: string) => void;
  beginPreAckRootCreate: (epicId: string, tempId: string, name: string) => void;
  endPreAckRootCreate: (epicId: string, tempId: string) => void;
  registerPendingRootCreate: (
    epicId: string,
    pendingId: string,
    name: string,
  ) => void;
  clearPendingRootCreate: (epicId: string, pendingId: string) => void;
  markEpicTitlePending: (epicId: string, expectedTitle: string) => void;
  clearEpicTitlePending: (epicId: string) => void;
  markChatTitlePending: (chatId: string, expectedTitle: string) => void;
  clearChatTitlePending: (chatId: string) => void;
  clearAllTitleGenerationPending: () => void;
}

export { createEpicName } from "@/lib/epic-name";

let localPersistenceEnabled = true;
let browserPersistenceStorage: StateStorage | null = null;
let browserPersistenceHydrating = false;
let desktopProjectionBridge: DesktopPerWindowProjectionBridge | null = null;
let applyingDesktopProjection = false;
// Declared before the store is created: its first hydration may merge.
let canvasWriteRule: CanvasWriteRule | null = null;
const retiredChatTileInstances = new Set<string>();
/** The ruling a hydration merged in, run once the hydration is published. */
let hydrationRulingOwed: (() => void) | null = null;
/** The last load of the saved layout was taken, not refused. */
let savedLayoutShown = false;
/** Told of every chat tile a by-reference placement created under its token. */
let createdChatPlacementListener:
  | ((receipt: Omit<ChatPlacementReceipt, "filing" | "isCurrent">) => void)
  | null = null;
const serializedCanvasByReference = new WeakMap<
  EpicCanvasState,
  DesktopJsonValue
>();

function serializeCanvasForLocalPersist(
  canvas: EpicCanvasState,
): DesktopJsonValue {
  const cached = serializedCanvasByReference.get(canvas);
  if (cached !== undefined) return cached;
  const serialized = serializeEpicCanvasState(canvas);
  serializedCanvasByReference.set(canvas, serialized);
  return serialized;
}

function serializeCanvasByTabIdForLocalPersist(
  canvasByTabId: Readonly<Record<string, EpicCanvasState | undefined>>,
): Readonly<Record<string, DesktopJsonValue>> {
  if (!localPersistenceEnabled) return {};
  return Object.fromEntries(
    Object.entries(canvasByTabId).flatMap(([tabId, canvas]) =>
      canvas === undefined
        ? []
        : [[tabId, serializeCanvasForLocalPersist(canvas)]],
    ),
  );
}

const epicCanvasStorage: StateStorage = {
  getItem: (name) =>
    browserPersistenceStorage === null
      ? window.localStorage.getItem(name)
      : browserPersistenceStorage.getItem(name),
  setItem: (name, value) => {
    if (!localPersistenceEnabled || browserPersistenceHydrating) return;
    if (browserPersistenceStorage === null) {
      window.localStorage.setItem(name, value);
    } else {
      return browserPersistenceStorage.setItem(name, value);
    }
  },
  removeItem: (name) => {
    if (browserPersistenceStorage === null) {
      window.localStorage.removeItem(name);
    } else {
      return browserPersistenceStorage.removeItem(name);
    }
  },
};

export function setEpicCanvasBrowserPersistenceStorage(
  storage: StateStorage | null,
): void {
  browserPersistenceStorage = storage;
}

export function setEpicCanvasBrowserPersistenceHydrating(
  hydrating: boolean,
): void {
  browserPersistenceHydrating = hydrating;
}

export function setEpicCanvasLocalPersistenceEnabled(enabled: boolean): void {
  localPersistenceEnabled = enabled;
}

export function setEpicCanvasDesktopProjectionBridge(
  bridge: DesktopPerWindowProjectionBridge | null,
): void {
  desktopProjectionBridge = bridge;
  if (bridge !== null) {
    browserPersistenceStorage = null;
    browserPersistenceHydrating = false;
  }
  setEpicCanvasLocalPersistenceEnabled(bridge === null);
}

function withId(set: ReadonlySet<string>, id: string): ReadonlySet<string> {
  if (set.has(id)) return set;
  const next = new Set(set);
  next.add(id);
  return next;
}

function withoutId(set: ReadonlySet<string>, id: string): ReadonlySet<string> {
  if (!set.has(id)) return set;
  const next = new Set(set);
  next.delete(id);
  return next;
}

function firstTabIdForEpicInState(
  state: Pick<EpicCanvasStore, "openTabOrder" | "tabsById">,
  epicId: string,
): string | null {
  return (
    state.openTabOrder.find(
      (tabId) => state.tabsById[tabId]?.epicId === epicId,
    ) ?? null
  );
}

export function resolveTabIdForEpic(
  state: Pick<
    EpicCanvasStore,
    "activeTabId" | "mostRecentTabIdByEpicId" | "openTabOrder" | "tabsById"
  >,
  epicId: string,
): string | null {
  const activeTab =
    state.activeTabId === null ? null : state.tabsById[state.activeTabId];
  if (activeTab?.epicId === epicId) return activeTab.tabId;
  const recentId = state.mostRecentTabIdByEpicId[epicId];
  if (recentId !== undefined && state.tabsById[recentId]?.epicId === epicId) {
    return recentId;
  }
  return firstTabIdForEpicInState(state, epicId);
}

export function resolveTabIdForPhaseMigration(
  state: Pick<EpicCanvasStore, "tabsById">,
  phaseId: string,
): string | null {
  const tab = Object.values(state.tabsById).find(
    (candidate) =>
      candidate?.surfaceMode?.kind === "phase-migration" &&
      candidate.surfaceMode.phaseId === phaseId,
  );
  return tab?.tabId ?? null;
}

function createEpicViewTab(
  epicId: string,
  name: string | undefined,
): EpicViewTab {
  return { tabId: uuidv4(), epicId, name: name ?? UNTITLED_EPIC_TITLE };
}

/**
 * Shared `set()` payload for appending a freshly-created epic tab to the strip:
 * registers the tab + an empty canvas, pushes it onto `openTabOrder`, points
 * the epic's most-recent pointer at it, and seeds an empty artifact tree if the
 * epic has none. Activation is layered on by the caller (`openEpicTab` makes it
 * active; `openEpicTabInBackground` leaves `activeTabId` untouched).
 */
function appendedEpicTabState(state: EpicCanvasStore, tab: EpicViewTab) {
  const { tabId, epicId } = tab;
  return {
    tabsById: { ...state.tabsById, [tabId]: tab },
    canvasByTabId: { ...state.canvasByTabId, [tabId]: createEmptyCanvas() },
    openTabOrder: [...state.openTabOrder, tabId],
    mostRecentTabIdByEpicId: {
      ...state.mostRecentTabIdByEpicId,
      [epicId]: tabId,
    },
    artifactTreeByEpicId:
      epicId in state.artifactTreeByEpicId
        ? state.artifactTreeByEpicId
        : { ...state.artifactTreeByEpicId, [epicId]: [] },
  };
}

function epicTabNames(
  tabsById: Readonly<Record<string, EpicViewTab | undefined>>,
  epicId: string,
): ReadonlyArray<string> {
  return Object.values(tabsById).flatMap((tab) =>
    tab !== undefined && tab.epicId === epicId ? [tab.name] : [],
  );
}

function withoutTabIds(
  record: Readonly<Record<string, EpicViewTab | undefined>>,
  ids: ReadonlySet<string>,
): Readonly<Record<string, EpicViewTab | undefined>> {
  if (ids.size === 0) return record;
  return Object.fromEntries(
    Object.entries(record).filter(([id]) => !ids.has(id)),
  );
}

/** Drop `ids` from the parallel `canvasByTabId` map (permanent tab deletes). */
function withoutCanvasByTabIds(
  record: Readonly<Record<string, EpicCanvasState | undefined>>,
  ids: ReadonlySet<string>,
): Readonly<Record<string, EpicCanvasState | undefined>> {
  if (ids.size === 0) return record;
  return Object.fromEntries(
    Object.entries(record).filter(([id]) => !ids.has(id)),
  );
}

/**
 * Tab ids whose record stands in for a task whose create is unanswered
 * (`reserveEpicTab`). A reload must not bring back a task that may never
 * exist, so such a record is written to storage only once it is open.
 */
const reservedEpicTabIds = new Set<string>();

function withoutReservedEpicTabs<T>(
  record: Readonly<Record<string, T | undefined>>,
  openTabOrder: ReadonlyArray<string>,
): Readonly<Record<string, T | undefined>> {
  if (reservedEpicTabIds.size === 0) return record;
  const unopened = new Set(reservedEpicTabIds);
  for (const id of openTabOrder) unopened.delete(id);
  if (unopened.size === 0) return record;
  return Object.fromEntries(
    Object.entries(record).filter(([id]) => !unopened.has(id)),
  );
}

/** Drop `ids` from `closedTilePayloadsByTabId` (permanent tab deletes). */
function withoutClosedTilePayloadsByTabIds(
  record: EpicCanvasStore["closedTilePayloadsByTabId"],
  ids: ReadonlySet<string>,
): EpicCanvasStore["closedTilePayloadsByTabId"] {
  if (ids.size === 0) return record;
  return Object.fromEntries(
    Object.entries(record).filter(([id]) => !ids.has(id)),
  );
}

/**
 * Per-tab cap on preserved closed-tile payloads. Bounds
 * `closedTilePayloadsByTabId` memory growth across a long session of
 * open/close churn; a payload evicted before its history entry is just a
 * cache miss - the preview-reopen lookup falls back to the existing
 * stale-route restore.
 */
const MAX_CLOSED_TILE_PAYLOADS_PER_TAB = 20;

function capClosedTilePayloads<T extends Partial<EpicCanvasStore>>(
  previous: EpicCanvasStore,
  next: T,
): T {
  const payloads = next.closedTilePayloadsByTabId;
  if (
    payloads === undefined ||
    payloads === previous.closedTilePayloadsByTabId
  ) {
    return next;
  }
  let bounded = payloads;
  for (const [tabId, items] of Object.entries(payloads)) {
    if (
      items === undefined ||
      items === previous.closedTilePayloadsByTabId[tabId]
    )
      continue;
    const entries = Object.entries(items);
    if (entries.length > MAX_CLOSED_TILE_PAYLOADS_PER_TAB) {
      bounded = {
        ...bounded,
        [tabId]: Object.fromEntries(
          entries.slice(-MAX_CLOSED_TILE_PAYLOADS_PER_TAB),
        ),
      };
    }
  }
  return bounded === payloads
    ? next
    : { ...next, closedTilePayloadsByTabId: bounded };
}

/** Drops a single `instanceId` entry from a tab's closed-tile payload map -
 * used once `restoreClosedTilePreview` brings it back to life. */
function withoutClosedTilePayload(
  forTab: Readonly<Record<string, ClosedTilePayload | undefined>>,
  instanceId: string,
): Readonly<Record<string, ClosedTilePayload | undefined>> {
  return Object.fromEntries(
    Object.entries(forTab).filter(([id]) => id !== instanceId),
  );
}

/** Prunes reopenable supported refs after a conclusive host deletion. */
function withoutDeletedTerminalPayloads(
  record: EpicCanvasStore["closedTilePayloadsByTabId"],
  hostId: string,
  terminalId: string,
): EpicCanvasStore["closedTilePayloadsByTabId"] {
  const entries = Object.entries(record).map(([tabId, forTab]) => {
    if (forTab === undefined) {
      return { entry: [tabId, forTab] as const, changed: false };
    }
    const retained = Object.entries(forTab).filter(([, payload]) => {
      const node = payload?.node;
      return !(
        node?.type === "terminal" &&
        !isUnsupportedEpicTerminalRef(node) &&
        node.hostId === hostId &&
        node.id === terminalId
      );
    });
    const changed = retained.length !== Object.keys(forTab).length;
    return {
      entry: [tabId, changed ? Object.fromEntries(retained) : forTab] as const,
      changed,
    };
  });
  return entries.some((entry) => entry.changed)
    ? Object.fromEntries(entries.map((entry) => entry.entry))
    : record;
}

/**
 * Diffs a tab's `tilesByInstanceId` before/after a canvas update and folds
 * every removed tile's payload into `closedTilePayloadsByTabId`, so a later
 * back/forward navigation can reopen it as a preview
 * (`openTilePreviewInTab`). Returns the SAME map reference when nothing was
 * removed, matching the no-op-skips-the-write convention `updateTabCanvas`
 * relies on.
 */
function pendingCreateForClosedRef(
  state: EpicCanvasStore,
  ref: EpicCanvasTileRef,
): boolean {
  if (ref.type === "terminal") {
    return hasTerminalPendingCreate(
      state.pendingCreateTerminalIdentities,
      ref.hostId,
      ref.id,
    );
  }
  return state.pendingCreateArtifactIds.has(ref.id);
}

function closedCourier(
  node: EpicCanvasTileRef,
  epicId: string | undefined,
): ClosedTilePayload["courier"] {
  if (node.type !== "chat" || epicId === undefined) return undefined;
  const identity = chatViewPersistenceIdentity(
    {
      tileInstanceId: node.instanceId,
      chatId: node.id,
      hostId: node.hostId,
      epicId,
    },
    true,
  );
  const sentAndReceived = readA2AChoices(identity.tileInstanceId);
  const groups = readActivityGroupChoices(identity.tileInstanceId);
  const pending = pendingHydrationRestore(identity);
  const exact = exactChatTabState(identity);
  if (!sentAndReceived && !groups && !pending && !exact) return undefined;
  return { identity, sentAndReceived, groups, pending, exact };
}

// The close sweep precedes layout cleanup. Keep the final DOM measurement
// with the bounded history entry, without reviving an evicted view.
const finalReading = new WeakMap<
  NonNullable<ClosedTilePayload["courier"]>,
  SavedChatTabScrollState
>();

export function rememberClosedCourierPosition(
  instanceId: string,
  identity: ChatTabPersistenceIdentity,
  place: SavedChatTabScrollState,
): void {
  if (identity.tileInstanceId !== courierTabKey(instanceId)) return;
  for (const entries of Object.values(
    useEpicCanvasStore.getState().closedTilePayloadsByTabId,
  )) {
    const saved = entries?.[instanceId]?.courier;
    if (
      saved &&
      saved.identity.chatId === identity.chatId &&
      saved.identity.hostId === identity.hostId &&
      saved.identity.epicId === identity.epicId
    ) {
      finalReading.set(saved, place);
      return;
    }
  }
}

function captureClosedTilePayloads(
  state: EpicCanvasStore,
  tabId: string,
  before: TilesByInstanceId,
  after: TilesByInstanceId,
): EpicCanvasStore["closedTilePayloadsByTabId"] {
  const removed = Object.entries(before).flatMap(([instanceId, ref]) =>
    ref !== undefined &&
    (ref.type !== "chat-draft" || keepClosedDraftTile(ref.id)) &&
    !isChatOpeningTileRef(ref) &&
    after[instanceId] === undefined &&
    !(ref.type === "browser-session" && ref.pending !== undefined)
      ? [ref]
      : [],
  );
  if (removed.length === 0) return state.closedTilePayloadsByTabId;
  const payloads = new Map(
    Object.entries(state.closedTilePayloadsByTabId[tabId] ?? {}),
  );
  for (const ref of removed) {
    payloads.delete(ref.instanceId);
    const courier = closedCourier(ref, state.tabsById[tabId]?.epicId);
    payloads.set(ref.instanceId, {
      node: ref,
      pendingCreate: pendingCreateForClosedRef(state, ref),
      ...(courier ? { courier } : {}),
    });
  }
  return {
    ...state.closedTilePayloadsByTabId,
    [tabId]: Object.fromEntries(payloads),
  };
}

// Seed fresh stores only after a successful placement and before the canvas
// publishes it. A new instance of this chat has no history payload to read.
function restoreClosedCourier(
  saved: ClosedTilePayload | undefined,
  node: EpicCanvasTileRef,
): void {
  if (
    !saved?.courier ||
    saved.node.type !== "chat" ||
    node.type !== "chat" ||
    node.id !== saved.node.id ||
    node.hostId !== saved.node.hostId
  )
    return;
  const { identity, sentAndReceived, groups, pending, exact } = saved.courier;
  const place = pending ?? finalReading.get(saved.courier) ?? exact;
  if (place) seedChatTabView(identity, place);
  if (pending) rememberPendingHydrationRestore(identity, pending);
  const key = courierTabKey(node.instanceId);
  if (sentAndReceived) restoreA2AChoices(key, sentAndReceived);
  if (groups) restoreActivityGroupChoices(key, groups);
}

function clearClosedTilePendingCreate(
  closedTilePayloadsByTabId: EpicCanvasStore["closedTilePayloadsByTabId"],
  artifactId: string,
  hostId: string | null,
): EpicCanvasStore["closedTilePayloadsByTabId"] {
  const entries = Object.entries(closedTilePayloadsByTabId).map(
    ([tabId, forTab]) => {
      if (forTab === undefined) {
        return { entry: [tabId, forTab] as const, changed: false };
      }
      const payloads = Object.entries(forTab).map(([instanceId, payload]) => {
        if (
          payload === undefined ||
          !payload.pendingCreate ||
          payload.node.id !== artifactId ||
          (hostId !== null &&
            (payload.node.type !== "terminal" ||
              payload.node.hostId !== hostId))
        ) {
          return {
            entry: [instanceId, payload] as const,
            changed: false,
          };
        }
        return {
          entry: [instanceId, { ...payload, pendingCreate: false }] as const,
          changed: true,
        };
      });
      const changed = payloads.some((payload) => payload.changed);
      const nextForTab = changed
        ? Object.fromEntries(payloads.map((payload) => payload.entry))
        : forTab;
      return { entry: [tabId, nextForTab] as const, changed };
    },
  );
  return entries.some((entry) => entry.changed)
    ? Object.fromEntries(entries.map((entry) => entry.entry))
    : closedTilePayloadsByTabId;
}

function withoutRecentTabIds(
  record: Readonly<Record<string, string | undefined>>,
  removedTabIds: ReadonlySet<string>,
): Readonly<Record<string, string | undefined>> {
  if (removedTabIds.size === 0) return record;
  return Object.fromEntries(
    Object.entries(record).filter(
      (entry) => entry[1] === undefined || !removedTabIds.has(entry[1]),
    ),
  );
}

function nextOpenTabAfterClose(
  openTabOrder: ReadonlyArray<string>,
  closingTabId: string,
): string | null {
  const index = openTabOrder.indexOf(closingTabId);
  if (index === -1) return openTabOrder.at(-1) ?? null;
  const remaining = openTabOrder.filter((id) => id !== closingTabId);
  if (remaining.length === 0) return null;
  const targetIndex = index > 0 ? index - 1 : 0;
  return remaining[Math.min(targetIndex, remaining.length - 1)] ?? null;
}

function nextOpenTabAfterBulkClose(
  openTabOrder: ReadonlyArray<string>,
  activeTabId: string | null,
  closingTabIds: ReadonlySet<string>,
): string | null {
  if (activeTabId === null || !closingTabIds.has(activeTabId)) {
    return activeTabId;
  }
  const index = openTabOrder.indexOf(activeTabId);
  const remaining = openTabOrder.filter((id) => !closingTabIds.has(id));
  if (remaining.length === 0) return null;
  if (index === -1) return remaining.at(-1) ?? null;
  const targetIndex = index > 0 ? index - 1 : 0;
  return remaining[Math.min(targetIndex, remaining.length - 1)] ?? null;
}

function stripCopySuffix(name: string): string {
  return name.replace(/ \(copy(?: \d+)?\)$/, "");
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function nextCopyName(
  sourceName: string,
  siblingNames: ReadonlyArray<string>,
): string {
  const base = stripCopySuffix(sourceName);
  const seen = new Set(siblingNames);
  const first = `${base} (copy)`;
  if (!seen.has(first)) return first;
  const copyRe = new RegExp(`^${escapeRegExp(base)} \\(copy (\\d+)\\)$`);
  const max = siblingNames.reduce((acc, name) => {
    if (name === first) return Math.max(acc, 1);
    const match = copyRe.exec(name);
    if (match === null) return acc;
    const parsed = Number(match[1]);
    return Number.isFinite(parsed) ? Math.max(acc, parsed) : acc;
  }, 1);
  return `${base} (copy ${max + 1})`;
}

function moveId(
  items: ReadonlyArray<string>,
  id: string,
  targetIndex: number,
): ReadonlyArray<string> {
  const fromIndex = items.indexOf(id);
  if (fromIndex === -1) return items;
  const clampedIndex = Math.max(0, Math.min(targetIndex, items.length));
  const insertIndex =
    fromIndex < clampedIndex ? clampedIndex - 1 : clampedIndex;
  if (fromIndex === insertIndex) return items;
  const withoutItem = [
    ...items.slice(0, fromIndex),
    ...items.slice(fromIndex + 1),
  ];
  return [
    ...withoutItem.slice(0, insertIndex),
    id,
    ...withoutItem.slice(insertIndex),
  ];
}

function updateTabCanvas(
  state: EpicCanvasStore,
  tabId: string,
  updater: (canvas: EpicCanvasState) => EpicCanvasState,
): Partial<EpicCanvasStore> {
  // No-ops return `state` itself: zustand's set() short-circuits on
  // Object.is, so listeners (selectors, the desktop projection subscriber)
  // never fire. Returning `{}` would still create a fresh state object.
  if (state.tabsById[tabId] === undefined) return state;
  const current = state.canvasByTabId[tabId] ?? EMPTY_CANVAS;
  const next = updater(current);
  if (next === current) return state;
  return {
    canvasByTabId: {
      ...state.canvasByTabId,
      [tabId]: next,
    },
    closedTilePayloadsByTabId: captureClosedTilePayloads(
      state,
      tabId,
      current.tilesByInstanceId,
      next.tilesByInstanceId,
    ),
  };
}

/** A replacement already on the canvas stays under its selected instance. */
function closeLiveTabForCopy(
  canvas: EpicCanvasState,
  paneId: string,
  instanceId: string,
  copyInstanceId: string,
): EpicCanvasState {
  const pane = findPaneById(canvas.root, paneId);
  const copyPane = findPaneHoldingTile(canvas.root, copyInstanceId);
  if (pane === null || pane.fixed === true || copyPane === undefined)
    return canvas;
  const closed = closeTileTab(canvas, paneId, instanceId);
  return canvas.activePaneId === paneId && pane.activeTabId === instanceId
    ? setActiveTileTabCanvas(closed, copyPane.id, copyInstanceId)
    : closed;
}

/**
 * The phone's second slots once `removedInstanceId` has given way to
 * `liveRef` on `canvas`: a slot that named it names the tile that took over,
 * so the split stays. A tile already on the canvas was asked for, so it is not
 * the slot's own preview.
 */
function secondaryTilesAfterReplace(
  state: EpicCanvasStore,
  canvas: EpicCanvasState | undefined,
  replaced: {
    readonly tabId: string;
    readonly removedInstanceId: string;
    readonly liveRef: EpicCanvasTileRef;
    readonly openCopyInstanceId?: string;
  },
): EpicCanvasStore["mobileSecondaryTileByTabId"] {
  const slots = state.mobileSecondaryTileByTabId;
  const held = slots[replaced.tabId];
  if (
    canvas === undefined ||
    held?.instanceId !== replaced.removedInstanceId ||
    canvas.tilesByInstanceId[replaced.removedInstanceId] !== undefined
  )
    return slots;
  const instanceId =
    replaced.openCopyInstanceId ??
    findPaneTabForRef(canvas, replaced.liveRef)?.instanceId;
  if (instanceId === undefined) return slots;
  const wasOpen =
    state.canvasByTabId[replaced.tabId]?.tilesByInstanceId[instanceId] !==
    undefined;
  return {
    ...slots,
    [replaced.tabId]: {
      instanceId,
      transient: held.transient && !wasOpen,
    },
  };
}

function removeClosedTilePendingCreate(
  args: Readonly<{
    state: EpicCanvasStore;
    updated: Partial<EpicCanvasStore>;
    tabId: string;
    tileTabId: string;
    tile: EpicCanvasTileRef | null;
  }>,
): Partial<EpicCanvasStore> {
  const { state, updated, tabId, tileTabId, tile } = args;
  if (tile === null) return updated;
  const tileRemoved =
    updated.canvasByTabId?.[tabId]?.tilesByInstanceId[tileTabId] === undefined;
  if (!tileRemoved) return updated;
  if (tile.type === "terminal") {
    if (shouldPreserveEpicTerminalPendingCreate(tile.hostId, tile.id)) {
      return updated;
    }
    const pendingCreateTerminalIdentities = withoutTerminalPendingCreate(
      state.pendingCreateTerminalIdentities,
      tile.hostId,
      tile.id,
    );
    return pendingCreateTerminalIdentities ===
      state.pendingCreateTerminalIdentities
      ? updated
      : { ...updated, pendingCreateTerminalIdentities };
  }
  const pendingCreateArtifactIds = withoutId(
    state.pendingCreateArtifactIds,
    tile.id,
  );
  return pendingCreateArtifactIds === state.pendingCreateArtifactIds
    ? updated
    : { ...updated, pendingCreateArtifactIds };
}

/**
 * Every chat tile instance at an address, with its tab and pane, snapshotted
 * before any is closed: a close can dissolve its pane and rewrite the
 * surrounding tree. The host is part of the address, so a same-id chat on
 * another machine is not one of them.
 */
function chatTilesAtAddress(
  state: Pick<EpicCanvasStore, "tabsById" | "canvasByTabId">,
  epicId: string,
  chatId: string,
  hostId: string,
): ReadonlyArray<{
  readonly tabId: string;
  readonly paneId: string;
  readonly instanceId: string;
}> {
  const targets: Array<{
    readonly tabId: string;
    readonly paneId: string;
    readonly instanceId: string;
  }> = [];
  Object.entries(state.tabsById).forEach(([tabId, tab]) => {
    if (tab?.epicId !== epicId) return;
    const canvas = state.canvasByTabId[tabId];
    if (canvas === undefined) return;
    collectPanes(canvas.root).forEach((pane) => {
      pane.tabInstanceIds.forEach((instanceId) => {
        const tile = canvas.tilesByInstanceId[instanceId];
        if (
          tile?.type === "chat" &&
          tile.id === chatId &&
          tile.hostId === hostId
        ) {
          targets.push({ tabId, paneId: pane.id, instanceId });
        }
      });
    });
  });
  return targets;
}

/**
 * Closes `targets` and retires every tile of the task that `retires` picks:
 * its reopen entries are pruned and its Back/Forward payloads, including the
 * ones these closes capture, are discarded, so none comes back.
 */
function closeRetiringTiles(
  get: () => EpicCanvasStore,
  epicId: string,
  targets: ReadonlyArray<{
    readonly tabId: string;
    readonly paneId: string;
    readonly instanceId: string;
  }>,
  retires: (tile: EpicCanvasTileRef) => boolean,
): void {
  pruneRecoveryTiles(
    (tile, ownerEpicId) => ownerEpicId === epicId && retires(tile),
  );
  targets.forEach(({ tabId, paneId, instanceId }) => {
    get().closeCanvasTab(tabId, paneId, instanceId);
  });
  const afterClose = get();
  for (const [tabId, tab] of Object.entries(afterClose.tabsById)) {
    if (tab?.epicId !== epicId) continue;
    for (const [instanceId, payload] of Object.entries(
      afterClose.closedTilePayloadsByTabId[tabId] ?? {},
    )) {
      if (payload !== undefined && retires(payload.node)) {
        afterClose.discardClosedTilePayload(tabId, instanceId);
      }
    }
  }
}

/**
 * The chats whose pane every member closes would remove, flushed before the
 * write as a single close flushes them: the dissolve can remount a sibling.
 */
function emptiedPaneHandoffTargets(
  state: EpicCanvasStore,
  epicId: string,
  members: ReadonlySet<string>,
): string[] {
  return Object.entries(state.tabsById).flatMap(([tabId, tab]) => {
    const canvas = state.canvasByTabId[tabId];
    if (tab?.epicId !== epicId || canvas === undefined) return [];
    return collectPanes(canvas.root)
      .filter(
        (pane) =>
          pane.tabInstanceIds.length > 0 &&
          pane.tabInstanceIds.every((id) => members.has(id)),
      )
      .flatMap((pane) =>
        paneRemovalDissolveHandoffTargets(canvas.root, pane.id),
      );
  });
}

/** `state` with `members` closed in one pane of `tabId`, or `null` when none is open there. */
function withMembersClosedInOnePane(
  state: EpicCanvasStore,
  tabId: string,
  members: ReadonlySet<string>,
): EpicCanvasStore | null {
  const canvas = state.canvasByTabId[tabId];
  const pane =
    canvas === undefined
      ? undefined
      : collectPanes(canvas.root).find((candidate) =>
          candidate.tabInstanceIds.some((id) => members.has(id)),
        );
  if (canvas === undefined || pane === undefined) return null;
  const ids = pane.tabInstanceIds.filter((id) => members.has(id));
  // A fixed pane goes with its chat: a close leaves it, with nothing to draw.
  const closable =
    canvas.root === null || pane.fixed !== true
      ? canvas
      : {
          ...canvas,
          root: replacePane(canvas.root, pane.id, (current) => ({
            ...current,
            fixed: undefined,
          })),
        };
  const after = closeRequestedTabs(closable, pane.id, ids, (requested) =>
    ids.reduce((next, id) => closeTileTab(next, pane.id, id), requested),
  );
  if (after === canvas) return null;
  // A retired member is never captured for Back/Forward, so it takes no
  // place in the tab's bounded cache and evicts no other tile's payload.
  // Any other tile this close removes is captured as an ordinary close is.
  const capturable = Object.fromEntries(
    Object.entries(canvas.tilesByInstanceId).filter(([id]) => !members.has(id)),
  );
  const updated: Partial<EpicCanvasStore> = {
    canvasByTabId: { ...state.canvasByTabId, [tabId]: after },
    closedTilePayloadsByTabId: captureClosedTilePayloads(
      state,
      tabId,
      capturable,
      after.tilesByInstanceId,
    ),
  };
  return ids.reduce<EpicCanvasStore>(
    (next, id) => ({
      ...next,
      ...removeClosedTilePendingCreate({
        state: next,
        updated: next,
        tabId,
        tileTabId: id,
        tile: canvas.tilesByInstanceId[id] ?? null,
      }),
    }),
    { ...state, ...updated },
  );
}

/**
 * `state` with every tile in `members` and its Back/Forward payloads removed.
 * A null epic filters all canvases by the globally unique instance IDs.
 */
function withoutRetiredMembers(
  state: EpicCanvasStore,
  epicId: string | null,
  members: ReadonlySet<string>,
): EpicCanvasStore {
  let next = state;
  for (const [tabId, tab] of Object.entries(state.tabsById)) {
    if (tab === undefined || (epicId !== null && tab.epicId !== epicId))
      continue;
    let closed = withMembersClosedInOnePane(next, tabId, members);
    while (closed !== null) {
      next = closed;
      closed = withMembersClosedInOnePane(next, tabId, members);
    }
    const canvas = next.canvasByTabId[tabId];
    if (canvas !== undefined) {
      const tiles = Object.entries(canvas.tilesByInstanceId);
      const remaining = tiles.filter(([id]) => !members.has(id));
      if (remaining.length !== tiles.length) {
        next = {
          ...next,
          canvasByTabId: {
            ...next.canvasByTabId,
            [tabId]: {
              ...canvas,
              tilesByInstanceId: Object.fromEntries(remaining),
            },
          },
        };
      }
    }
    const payloads = next.closedTilePayloadsByTabId[tabId];
    if (
      payloads === undefined ||
      !Object.keys(payloads).some((id) => members.has(id))
    ) {
      continue;
    }
    next = {
      ...next,
      closedTilePayloadsByTabId: {
        ...next.closedTilePayloadsByTabId,
        [tabId]: Object.fromEntries(
          Object.entries(payloads).filter(([id]) => !members.has(id)),
        ),
      },
    };
  }
  return next;
}

function canvasForExistingTab(
  state: EpicCanvasStore,
  tabId: string,
): EpicCanvasState | null {
  if (state.tabsById[tabId] === undefined) return null;
  return state.canvasByTabId[tabId] ?? EMPTY_CANVAS;
}

function currentNestedFocusTargetForTab(
  state: EpicCanvasStore,
  tabId: string,
): NestedFocusTarget | null {
  const canvas = canvasForExistingTab(state, tabId);
  return canvas === null ? null : getCurrentNestedFocusTarget(canvas);
}

function exactNestedFocusTargetForTab(
  state: EpicCanvasStore,
  tabId: string,
  target: NestedFocusTarget,
): NestedFocusTarget | null {
  const canvas = canvasForExistingTab(state, tabId);
  return canvas === null ? null : resolveNestedFocusTarget(canvas, target);
}

function changedNestedFocusTarget(
  before: NestedFocusTarget | null,
  after: NestedFocusTarget | null,
): NestedFocusTarget | null {
  return areNestedFocusTargetsEqual(before, after) ? null : after;
}

function changedCanvasFocusTarget(
  before: EpicCanvasState | null,
  after: EpicCanvasState | null,
): NestedFocusTarget | null {
  if (before === null || after === null || before === after) return null;
  return getCurrentNestedFocusTarget(after);
}

interface AppendArtifactRecordArgs {
  readonly state: EpicCanvasStore;
  readonly epicId: string;
  readonly parentId: string | null;
  readonly type: EpicNodeKind;
  readonly hostId: string;
}

function appendArtifactRecord(args: AppendArtifactRecordArgs): {
  patch: Partial<EpicCanvasStore>;
  id: string;
  node: EpicCanvasTileRef | null;
} | null {
  const { state, epicId, parentId, type, hostId } = args;
  const records = state.artifactTreeByEpicId[epicId] ?? [];
  if (parentId !== null && !records.some((r) => r.id === parentId)) {
    return null;
  }
  const id = uuidv4();
  const name = DEFAULT_EPIC_NODE_NAMES[type];
  const newRecord: EpicNodeRecord = { id, parentId, name, type, hostId };
  const patch = {
    artifactTreeByEpicId: {
      ...state.artifactTreeByEpicId,
      [epicId]: [...records, newRecord],
    },
  };
  return {
    patch,
    id,
    node: isOpenableEpicNodeKind(type)
      ? makeOpenableNodeRef({ id, instanceId: uuidv4(), type, name, hostId })
      : null,
  };
}

/**
 * Options for `guardCanvasMutation`. This guard is always strict: the sole
 * sanctioned epicId resolution (`resolveTabEpicIdentity`) does not call it at
 * all - it commits through the module-private raw setter directly, so
 * provenance is enforced by module privacy rather than a parameter every
 * ingress has to thread and every caller of this function has to reason
 * about.
 */
interface CanvasMutationGuardOptions {
  readonly ingressContext: string;
  readonly throwOnViolation: boolean;
}

/**
 * Shared identity guard for every canvas-mutation ingress: the closure-local
 * `set` below (which delegates to the guarded public `setState` wrapper) and
 * persisted hydration. `epicId` lives on `tabsById`, not `canvasByTabId`, so
 * a candidate must be checked whenever EITHER map changes - a
 * `tabsById`-only patch can repoint every tile in a tab without ever
 * touching `canvasByTabId`.
 */
function guardCanvasMutation(
  state: EpicCanvasStore,
  resolved: Partial<EpicCanvasStore>,
  options: CanvasMutationGuardOptions,
): boolean {
  const { ingressContext, throwOnViolation } = options;
  const nextCanvasByTabId = resolved.canvasByTabId ?? state.canvasByTabId;
  const nextTabsById = resolved.tabsById ?? state.tabsById;
  if (
    nextCanvasByTabId === state.canvasByTabId &&
    nextTabsById === state.tabsById
  ) {
    return true;
  }
  return enforceTileIdentityInvariant(
    collectTileIdentityRegistry(
      state.canvasByTabId,
      (tabId) => state.tabsById[tabId]?.epicId ?? null,
    ),
    {
      canvasByTabId: nextCanvasByTabId,
      epicIdForTabId: (tabId) => nextTabsById[tabId]?.epicId ?? null,
      ingressContext,
    },
    throwOnViolation,
  );
}

export const useEpicCanvasStore = create<EpicCanvasStore>()(
  persist(
    (_rawSet, get) => {
      // Single choke point for every internal canvas mutation (all ~60 call
      // sites below funnel through this closure's `set`, including the ones
      // that write `canvasByTabId` directly rather than via `updateTabCanvas`
      // - e.g. `tearOffTabIntoNewHeaderTab`, `duplicateTab`). Delegates to
      // the guarded public `setState` wrapper (defined after this store is
      // created) rather than duplicating its guard logic - persisted
      // hydration is the only other ingress point, since it runs through the
      // `merge` option below instead of this closure.
      const set = (
        partial:
          | Partial<EpicCanvasStore>
          | ((state: EpicCanvasStore) => Partial<EpicCanvasStore>),
      ): boolean => setGuardedCanvasState(partial, undefined, undefined);
      // Puts `node` in the slot of the tab `instanceId`, which is gone for good.
      const swapTile = (swap: {
        readonly tabId: string;
        readonly paneId: string;
        readonly instanceId: string;
        readonly node: EpicCanvasTileRef;
        readonly openCopyInstanceId?: string;
      }): void => {
        const { tabId, paneId, instanceId, node, openCopyInstanceId } = swap;
        // The dedup path of `replaceTab` CLOSES the tab rather than swapping
        // it; if it was its pane's only one, that pane goes and can dissolve
        // its parent group, remounting a sibling's painted chat. Predict it
        // before `set()`, as `closeCanvasTab` does.
        const before = canvasForExistingTab(get(), tabId);
        const pane = before === null ? null : findPaneById(before.root, paneId);
        if (
          before !== null &&
          pane !== null &&
          pane.tabInstanceIds.length === 1 &&
          pane.tabInstanceIds[0] === instanceId &&
          (openCopyInstanceId !== undefined ||
            findPaneTabForRefExcept(before, node, instanceId) !== null)
        ) {
          flushChatTabViewportHandoff(
            paneRemovalDissolveHandoffTargets(before.root, paneId),
          );
        }
        set((state) => {
          const updated = updateTabCanvas(state, tabId, (canvas) =>
            openCopyInstanceId === undefined
              ? replaceTab(canvas, paneId, instanceId, node)
              : closeLiveTabForCopy(
                  canvas,
                  paneId,
                  instanceId,
                  openCopyInstanceId,
                ),
          );
          if (updated === state) return state;
          // The one tile this removes must not come back: keep the
          // closed-tile ledger as it was.
          return {
            ...updated,
            mobileSecondaryTileByTabId: secondaryTilesAfterReplace(
              state,
              updated.canvasByTabId?.[tabId],
              {
                tabId,
                removedInstanceId: instanceId,
                liveRef: node,
                ...(openCopyInstanceId === undefined
                  ? {}
                  : { openCopyInstanceId }),
              },
            ),
            closedTilePayloadsByTabId: state.closedTilePayloadsByTabId,
          };
        });
      };
      // One placing reducer applied to `tabId`'s canvas, returning the
      // placement it reported. Holds only for the canvas the store now has:
      // a tab the store does not know, or a write the canvas guard refused,
      // places nothing.
      const placeInTabCanvas = (
        tabId: string,
        place: (canvas: EpicCanvasState) => PlacedCanvas,
        authority: ChatPlacementAuthority | undefined,
      ): Omit<PlacedFocusTarget, "target"> => {
        const ran: {
          placed: PlacedCanvas | null;
          receipt: ChatPlacementReceipt | null | undefined;
        } = { placed: null, receipt: undefined };
        const accepted = setGuardedCanvasState(
          (state) =>
            updateTabCanvas(state, tabId, (canvas) => {
              const placed = place(canvas);
              ran.placed = placed;
              return placed.canvas;
            }),
          undefined,
          authority === undefined
            ? undefined
            : (state) => {
                ran.receipt = placementReceipt(
                  state,
                  tabId,
                  ran.placed,
                  authority,
                );
                return ran.receipt;
              },
        );
        if (!accepted && authority !== undefined) {
          return { placement: TILE_AUTHORITY_REFUSED };
        }
        const { placed, receipt } = ran;
        const placement = placed?.placement;
        if (
          !accepted ||
          placement === undefined ||
          placement.kind === "not-placed" ||
          !Object.hasOwn(
            get().canvasByTabId[tabId]?.tilesByInstanceId ?? {},
            placement.instanceId,
          )
        ) {
          return { placement: TILE_NOT_PLACED };
        }
        if (receipt === null || receipt === undefined) return { placement };
        const { address, token, instanceId, isCurrent } = receipt;
        if (placement.kind === "created") {
          createdChatPlacementListener?.({ address, token, instanceId });
        }
        return {
          placement,
          receipt: { address, token, instanceId, isCurrent },
        };
      };
      const splitPaneNode = (
        tabId: string,
        targetPaneId: string,
        position: EdgeDropPosition,
        input: {
          readonly node: EpicCanvasTileRef;
          readonly authority: ChatPlacementAuthority | undefined;
        },
      ): Omit<PlacedFocusTarget, "target"> => {
        if (!mayLeaveStartupTile(tabId, () => true))
          return { placement: TILE_NOT_PLACED };
        const { node, authority } = input;
        const before = canvasForExistingTab(get(), tabId);
        // When the target pane's parent group runs perpendicular to
        // `position`, inserting beside it WRAPS the target instead of a flat
        // insertion (`insertPaneAtEdge`) - the target's own painted chat
        // remounts even though this call never touches its content. Flushing
        // its active tab's viewport unconditionally is cheap and correct
        // either way (a flat insertion and a split of the bare root pane
        // leave it mounted, and the flush is simply harmless there).
        //
        // Separately: `splitPaneAtEdge` (actions.ts) resolves a `node`
        // source whose content is ALREADY OPEN somewhere into a `tab`-kind
        // move BEFORE doing anything else - the same "already open"
        // resolution `insertNodeOnTabStrip`/`dropOnTabStrip` perform, but
        // this call creates a BRAND NEW pane for the moved tab unconditionally
        // (`createPaneWithTab`), regardless of whether the existing tab's
        // source pane is the same as `targetPaneId` - so the moved instance
        // always remounts, not just on a genuine cross-pane move. When its
        // source pane empties (and isn't the target itself - the
        // `splitsIntoItself` case deliberately keeps that pane alive as the
        // split's other half instead of dissolving it), flush the promoted
        // dissolve survivors too.
        if (before !== null) {
          const targetPane = findPaneById(before.root, targetPaneId);
          const targetInstanceId =
            targetPane === null
              ? null
              : resolveActivePaneTab(
                  targetPane.activeTabId,
                  targetPane.tabInstanceIds,
                );
          const existing = findPaneTabForRef(before, node);
          flushChatTabViewportHandoff([
            ...(targetInstanceId === null ? [] : [targetInstanceId]),
            ...(existing !== null ? [existing.instanceId] : []),
            ...(existing !== null &&
            existing.pane.tabInstanceIds.length === 1 &&
            existing.pane.id !== targetPaneId
              ? paneRemovalDissolveHandoffTargets(before.root, existing.pane.id)
              : []),
          ]);
        }
        const placed = placeInTabCanvas(
          tabId,
          (canvas) =>
            placeAtPaneEdge(canvas, targetPaneId, position, {
              kind: "node",
              node,
            }),
          authority,
        );
        const after = canvasForExistingTab(get(), tabId);
        const analyticsTarget = analyticsTargetForCanvasTileType(node.type);
        if (before !== after && analyticsTarget !== null) {
          Analytics.getInstance().track(AnalyticsEvent.TabSplit, {
            target: analyticsTarget,
          });
        }
        return placed;
      };
      return {
        tabsById: {},
        canvasByTabId: {},
        closedTilePayloadsByTabId: {},
        openTabOrder: [],
        activeTabId: null,
        mostRecentTabIdByEpicId: {},
        artifactTreeByEpicId: EMPTY_TREES,
        selfDeletedArtifactIds: new Set<string>(),
        mobileSecondaryTileByTabId: {},
        pendingCreateArtifactIds: new Set<string>(),
        pendingCreateTerminalIdentities: new Set<string>(),
        preAckRootCreatesByEpic: {},
        pendingRootCreatesByEpic: {},
        pendingEpicTitles: {},
        pendingChatTitles: {},
        pipGeometryByEpicId: {},

        setPipGeometry: (epicId, geometry) => {
          set((state) => ({
            pipGeometryByEpicId: {
              ...state.pipGeometryByEpicId,
              [epicId]: geometry,
            },
          }));
        },

        openEpicTab: (epicId, name) => {
          const tab = createEpicViewTab(epicId, name);
          set((state) => ({
            ...appendedEpicTabState(state, tab),
            activeTabId: tab.tabId,
          }));
          return tab.tabId;
        },

        openEpicTabWithId: (tabId, epicId, name) => {
          // `closeTab` preserves the record in `tabsById` so the tab can be
          // reopened, which means an existing record is NOT the same thing as an
          // open tab. Returning the id without revealing it hands the caller a
          // ref that `tabSourceRefs()` does not back, and strip reconciliation
          // then deletes the layout item the caller just placed. `setActiveTab`
          // re-pushes onto `openTabOrder` and no-ops when already open + active.
          if (get().tabsById[tabId] !== undefined) {
            get().setActiveTab(tabId);
            return tabId;
          }
          const tab: EpicViewTab = {
            tabId,
            epicId,
            name: name ?? UNTITLED_EPIC_TITLE,
          };
          set((state) => ({
            ...appendedEpicTabState(state, tab),
            activeTabId: tab.tabId,
          }));
          return tab.tabId;
        },

        openGuardedEpicTab: (claim) => {
          const { tab, canvas } = claim;
          const inserted = { current: false };
          set((state) => {
            if (
              state.tabsById[tab.tabId] !== undefined ||
              state.openTabOrder.includes(tab.tabId)
            )
              return state;
            const next = appendedEpicTabState(state, tab);
            inserted.current = true;
            return {
              ...next,
              canvasByTabId: { ...next.canvasByTabId, [tab.tabId]: canvas },
            };
          });
          return inserted.current;
        },

        discardGuardedEpicTab: (claim) => {
          const tab = claim.tab;
          const canvas = claim.canvas;
          const result: {
            tabs: Readonly<Record<string, EpicViewTab | undefined>> | null;
          } = { tabs: null };
          set((state) => {
            if (
              state.tabsById[tab.tabId] !== tab ||
              state.canvasByTabId[tab.tabId] !== canvas ||
              !state.openTabOrder.includes(tab.tabId) ||
              isTabStructurallyLocked({ kind: "epic", id: tab.tabId })
            )
              return state;
            const removed = new Set([tab.tabId]);
            const nextTabs = withoutTabIds(state.tabsById, removed);
            result.tabs = nextTabs;
            return {
              tabsById: nextTabs,
              canvasByTabId: withoutCanvasByTabIds(
                state.canvasByTabId,
                removed,
              ),
              closedTilePayloadsByTabId: withoutClosedTilePayloadsByTabIds(
                state.closedTilePayloadsByTabId,
                removed,
              ),
              openTabOrder: state.openTabOrder.filter((id) => id !== tab.tabId),
              activeTabId:
                state.activeTabId === tab.tabId
                  ? nextOpenTabAfterClose(state.openTabOrder, tab.tabId)
                  : state.activeTabId,
              mostRecentTabIdByEpicId: withoutRecentTabIds(
                state.mostRecentTabIdByEpicId,
                removed,
              ),
            };
          });
          if (result.tabs === null) return false;
          if (get().tabsById === result.tabs) discardRecoveryTab(tab.tabId);
          return true;
        },

        reserveEpicTab: (claim) => {
          const { tab, canvas } = claim;
          const state = get();
          if (
            state.tabsById[tab.tabId] !== undefined ||
            state.openTabOrder.includes(tab.tabId)
          )
            return false;
          // Before the write, which persists every record not listed here.
          reservedEpicTabIds.add(tab.tabId);
          set((current) => ({
            tabsById: { ...current.tabsById, [tab.tabId]: tab },
            canvasByTabId: { ...current.canvasByTabId, [tab.tabId]: canvas },
          }));
          return true;
        },

        adoptReservedEpicTab: (tab) => {
          const state = get();
          if (
            !reservedEpicTabIds.has(tab.tabId) ||
            state.tabsById[tab.tabId] !== tab ||
            state.openTabOrder.includes(tab.tabId)
          )
            return false;
          reservedEpicTabIds.delete(tab.tabId);
          set((current) => ({
            openTabOrder: [...current.openTabOrder, tab.tabId],
            mostRecentTabIdByEpicId: {
              ...current.mostRecentTabIdByEpicId,
              [tab.epicId]: tab.tabId,
            },
            artifactTreeByEpicId:
              tab.epicId in current.artifactTreeByEpicId
                ? current.artifactTreeByEpicId
                : { ...current.artifactTreeByEpicId, [tab.epicId]: [] },
          }));
          return true;
        },

        releaseReservedEpicTab: (tab) => {
          const state = get();
          if (!reservedEpicTabIds.has(tab.tabId)) return false;
          if (
            state.tabsById[tab.tabId] !== tab ||
            state.openTabOrder.includes(tab.tabId)
          ) {
            // Opened by an ordinary placement, or already gone: it is no
            // longer this reservation's to keep out of storage.
            reservedEpicTabIds.delete(tab.tabId);
            return false;
          }
          const removed = new Set([tab.tabId]);
          set((current) => ({
            tabsById: withoutTabIds(current.tabsById, removed),
            canvasByTabId: withoutCanvasByTabIds(
              current.canvasByTabId,
              removed,
            ),
            closedTilePayloadsByTabId: withoutClosedTilePayloadsByTabIds(
              current.closedTilePayloadsByTabId,
              removed,
            ),
          }));
          reservedEpicTabIds.delete(tab.tabId);
          return true;
        },

        openPhaseMigrationTabWithId: (tabId, phaseId, name) => {
          const existingId = resolveTabIdForPhaseMigration(get(), phaseId);
          if (existingId !== null) {
            get().setActiveTab(existingId);
            return existingId;
          }
          const existing = get().tabsById[tabId];
          if (existing !== undefined) return existing.tabId;
          const tab: EpicViewTab = {
            tabId,
            epicId: phaseId,
            name: name ?? UNTITLED_EPIC_TITLE,
            surfaceMode: { kind: "phase-migration", phaseId },
          };
          set((state) => ({
            ...appendedEpicTabState(state, tab),
            activeTabId: tab.tabId,
          }));
          return tab.tabId;
        },

        openEpicTabInBackground: (epicId, name) => {
          const existing = resolveTabIdForEpic(get(), epicId);
          if (existing !== null) {
            // Reveal a preserved-but-hidden tab in the strip without activating
            // it; an already-visible tab is left exactly where it is. The
            // functional updater is the single guard - it no-ops (returns the
            // same state, which Zustand bails on) when the tab is already shown.
            set((current) =>
              current.openTabOrder.includes(existing)
                ? current
                : { openTabOrder: [...current.openTabOrder, existing] },
            );
            return existing;
          }
          const tab = createEpicViewTab(epicId, name);
          // activeTabId is intentionally left untouched - the tab opens behind
          // the current surface and never steals focus.
          set((current) => appendedEpicTabState(current, tab));
          return tab.tabId;
        },

        restoreTabForRecovery: (tab, canvas) => {
          set((state) => ({
            tabsById:
              state.tabsById[tab.tabId] === undefined
                ? { ...state.tabsById, [tab.tabId]: tab }
                : state.tabsById,
            canvasByTabId: { ...state.canvasByTabId, [tab.tabId]: canvas },
            openTabOrder: state.openTabOrder.includes(tab.tabId)
              ? state.openTabOrder
              : [...state.openTabOrder, tab.tabId],
          }));
        },
        closeTab: (request) => {
          const tabId = typeof request === "string" ? request : request.tabId;
          if (isTabCloseLocked({ kind: "epic", id: tabId })) return;
          const prior = get();
          const closing = prior.tabsById[tabId];
          const epicIndex = prior.openTabOrder.indexOf(tabId);
          const location = captureHeaderLocation(
            readTabStripLayout(),
            { kind: "epic", id: tabId },
            epicIndex,
          );
          if (closing !== undefined && epicIndex >= 0) {
            const canvas = prior.canvasByTabId[tabId] ?? EMPTY_CANVAS;
            const anchored = useAnchoredDraftStore.getState();
            const draft = anchored.byEpicId[closing.epicId];
            // Recovery reuses the tile IDs, but a closed tab retires its draft.
            if (
              draft !== undefined &&
              canvas.tilesByInstanceId[draft.tileId] !== undefined
            )
              anchored.clearDraft(closing.epicId, draft.draftId);
            recordClosedHeaderTab({
              kind: "epic",
              tab: closing,
              canvas,
              ...location,
            });
          }
          set((state) => {
            const tab = state.tabsById[tabId];
            if (tab === undefined) return state;
            const openTabOrder = state.openTabOrder.filter(
              (id) => id !== tabId,
            );
            let activeTabId = state.activeTabId;
            if (activeTabId === tabId) {
              if (typeof request === "string") {
                activeTabId = nextOpenTabAfterClose(state.openTabOrder, tabId);
              } else {
                const next = request.nextActiveTabId;
                activeTabId =
                  next !== null && openTabOrder.includes(next) ? next : null;
              }
            }
            // The tab record stays untouched in `tabsById` (preserved for reopen);
            // hiding only updates order/active/recent pointers.
            return {
              openTabOrder,
              activeTabId,
              mostRecentTabIdByEpicId: {
                ...state.mostRecentTabIdByEpicId,
                [tab.epicId]: tabId,
              },
            };
          });
        },

        closeTabsForEpics: (epicIds) => {
          pruneRecoveryEpics(epicIds);
          const targetEpicIds = new Set(epicIds);
          if (targetEpicIds.size === 0) return;
          // Cancel any in-flight epic-title backstop timers so a deletion
          // can't strand a 30s no-op timer in the map.
          for (const epicId of targetEpicIds) {
            clearScheduledTitlePending(epicTitleTimers, epicId);
          }
          const purgedCreates = epicIds.flatMap((epicId) => [
            ...purgeEpicTerminalDurableCreatesForEpic(epicId),
          ]);
          set((state) => {
            const removedTabIds = new Set(
              Object.keys(state.tabsById).filter((tabId) => {
                const tab = state.tabsById[tabId];
                return tab !== undefined && targetEpicIds.has(tab.epicId);
              }),
            );
            if (removedTabIds.size === 0 && purgedCreates.length === 0) {
              return state;
            }
            let pendingCreateTerminalIdentities =
              state.pendingCreateTerminalIdentities;
            for (const job of purgedCreates) {
              pendingCreateTerminalIdentities = withoutTerminalPendingCreate(
                pendingCreateTerminalIdentities,
                job.hostId,
                job.terminalId,
              );
            }
            if (removedTabIds.size === 0) {
              return pendingCreateTerminalIdentities ===
                state.pendingCreateTerminalIdentities
                ? state
                : { pendingCreateTerminalIdentities };
            }
            const openTabOrder = state.openTabOrder.filter(
              (tabId) => !removedTabIds.has(tabId),
            );
            return {
              tabsById: withoutTabIds(state.tabsById, removedTabIds),
              canvasByTabId: withoutCanvasByTabIds(
                state.canvasByTabId,
                removedTabIds,
              ),
              closedTilePayloadsByTabId: withoutClosedTilePayloadsByTabIds(
                state.closedTilePayloadsByTabId,
                removedTabIds,
              ),
              openTabOrder,
              activeTabId: nextOpenTabAfterBulkClose(
                state.openTabOrder,
                state.activeTabId,
                removedTabIds,
              ),
              mostRecentTabIdByEpicId: withoutRecentTabIds(
                state.mostRecentTabIdByEpicId,
                removedTabIds,
              ),
              artifactTreeByEpicId: Object.fromEntries(
                Object.entries(state.artifactTreeByEpicId).filter(
                  ([epicId]) => !targetEpicIds.has(epicId),
                ),
              ),
              preAckRootCreatesByEpic: Object.fromEntries(
                Object.entries(state.preAckRootCreatesByEpic).filter(
                  ([epicId]) => !targetEpicIds.has(epicId),
                ),
              ),
              pendingRootCreatesByEpic: Object.fromEntries(
                Object.entries(state.pendingRootCreatesByEpic).filter(
                  ([epicId]) => !targetEpicIds.has(epicId),
                ),
              ),
              pendingEpicTitles: Object.fromEntries(
                Object.entries(state.pendingEpicTitles).filter(
                  ([epicId]) => !targetEpicIds.has(epicId),
                ),
              ),
              pendingCreateTerminalIdentities,
            };
          });
        },

        closeOtherTabs: (tabId) => {
          set((state) => {
            const keep = state.tabsById[tabId];
            if (keep === undefined) return state;
            // Hidden tabs stay in `tabsById` untouched (preserved for reopen);
            // only order/active/recent change.
            return {
              openTabOrder: [tabId],
              activeTabId: tabId,
              mostRecentTabIdByEpicId: {
                ...state.mostRecentTabIdByEpicId,
                [keep.epicId]: tabId,
              },
            };
          });
        },

        moveOpenTab: (tabId, targetIndex) => {
          if (isTabStructurallyLocked({ kind: "epic", id: tabId })) return;
          set((state) => {
            const next = moveId(state.openTabOrder, tabId, targetIndex);
            return next === state.openTabOrder ? state : { openTabOrder: next };
          });
        },

        duplicateTab: (tabId) => {
          if (isTabStructurallyLocked({ kind: "epic", id: tabId })) {
            return null;
          }
          const state = get();
          const source = state.tabsById[tabId];
          if (source === undefined) return null;
          if (source.surfaceMode?.kind === "phase-migration") return null;
          const newId = uuidv4();
          const siblingNames = epicTabNames(state.tabsById, source.epicId);
          const sourceCanvas =
            state.canvasByTabId[tabId] ?? createEmptyCanvas();
          const newTab: EpicViewTab = {
            tabId: newId,
            epicId: source.epicId,
            name: nextCopyName(source.name, siblingNames),
          };
          set((current) => {
            const insertAt = current.openTabOrder.indexOf(tabId) + 1;
            return {
              tabsById: { ...current.tabsById, [newId]: newTab },
              canvasByTabId: {
                ...current.canvasByTabId,
                [newId]: cloneEpicCanvasState(sourceCanvas),
              },
              openTabOrder: [
                ...current.openTabOrder.slice(0, insertAt),
                newId,
                ...current.openTabOrder.slice(insertAt),
              ],
              activeTabId: newId,
              mostRecentTabIdByEpicId: {
                ...current.mostRecentTabIdByEpicId,
                [newTab.epicId]: newId,
              },
            };
          });
          return newId;
        },

        openTileInNewTab: (epicId, node, insertIndex) => {
          const state = get();
          const sourceTabId = resolveTabIdForEpic(state, epicId);
          const sourceTab =
            sourceTabId === null ? null : (state.tabsById[sourceTabId] ?? null);
          const tabId = uuidv4();
          const siblingNames = epicTabNames(state.tabsById, epicId);
          const tabName =
            sourceTab === null
              ? node.name
              : nextCopyName(sourceTab.name, siblingNames);
          const tab: EpicViewTab = {
            tabId,
            epicId,
            name: tabName,
          };
          set((current) => {
            const insertAt =
              insertIndex === null
                ? current.openTabOrder.length
                : Math.max(
                    0,
                    Math.min(insertIndex, current.openTabOrder.length),
                  );
            return {
              tabsById: { ...current.tabsById, [tabId]: tab },
              canvasByTabId: {
                ...current.canvasByTabId,
                [tabId]: createSingleTileCanvas(node),
              },
              openTabOrder: [
                ...current.openTabOrder.slice(0, insertAt),
                tabId,
                ...current.openTabOrder.slice(insertAt),
              ],
              activeTabId: tabId,
              mostRecentTabIdByEpicId: {
                ...current.mostRecentTabIdByEpicId,
                [epicId]: tabId,
              },
            };
          });
          const analyticsTarget = analyticsTargetForCanvasTileType(node.type);
          if (analyticsTarget !== null) {
            Analytics.getInstance().track(AnalyticsEvent.TabCreated, {
              target: analyticsTarget,
            });
          }
          return tabId;
        },

        tearOffTabIntoNewHeaderTab: (args) => {
          const state = get();
          const sourceTab = state.tabsById[args.sourceTabId];
          if (sourceTab === undefined) return null;
          const sourceCanvas =
            state.canvasByTabId[args.sourceTabId] ?? EMPTY_CANVAS;
          const pane = findPaneById(sourceCanvas.root, args.sourcePaneId);
          const node =
            pane !== null && pane.tabInstanceIds.includes(args.sourceTileTabId)
              ? (sourceCanvas.tilesByInstanceId[args.sourceTileTabId] ?? null)
              : null;
          if (pane === null || node === null) return null;
          // The torn-off tile always remounts - it moves from the
          // source header tab's canvas root into a brand-new header tab's
          // canvas root, a completely different React parent chain (MOVE
          // semantics, same instanceId - see the corrected comment at
          // `commitHeaderStripDrop`'s call site). When it was its source
          // pane's only tab, `closeTileTab` below falls through to
          // `closePane`, which can also dissolve that pane's parent group and
          // remount a sibling. Flush both before `set()` commits the move.
          flushChatTabViewportHandoff([
            args.sourceTileTabId,
            ...(pane.tabInstanceIds.length === 1
              ? paneRemovalDissolveHandoffTargets(
                  sourceCanvas.root,
                  args.sourcePaneId,
                )
              : []),
          ]);
          const newId = uuidv4();
          const siblingNames = epicTabNames(state.tabsById, sourceTab.epicId);
          const newTab: EpicViewTab = {
            tabId: newId,
            epicId: sourceTab.epicId,
            name: nextCopyName(sourceTab.name, siblingNames),
          };
          set((current) => {
            const currentSource = current.tabsById[args.sourceTabId];
            if (currentSource === undefined) return current;
            const currentSourceCanvas =
              current.canvasByTabId[args.sourceTabId] ?? EMPTY_CANVAS;
            const insertAt = Math.max(
              0,
              Math.min(args.insertIndex, current.openTabOrder.length),
            );
            return {
              tabsById: {
                ...current.tabsById,
                [newId]: newTab,
              },
              canvasByTabId: {
                ...current.canvasByTabId,
                [args.sourceTabId]: closeTileTab(
                  currentSourceCanvas,
                  args.sourcePaneId,
                  args.sourceTileTabId,
                ),
                [newId]: createSingleTileCanvas(node),
              },
              openTabOrder: [
                ...current.openTabOrder.slice(0, insertAt),
                newId,
                ...current.openTabOrder.slice(insertAt),
              ],
              activeTabId: newId,
              mostRecentTabIdByEpicId: {
                ...current.mostRecentTabIdByEpicId,
                [newTab.epicId]: newId,
              },
            };
          });
          const analyticsTarget = analyticsTargetForCanvasTileType(node.type);
          if (analyticsTarget !== null) {
            Analytics.getInstance().track(AnalyticsEvent.TabMoved, {
              target: analyticsTarget,
            });
          }
          return newId;
        },

        setActiveTab: (tabId) => {
          set((state) => {
            const tab = state.tabsById[tabId];
            if (tab === undefined) return state;
            const isOpen = state.openTabOrder.includes(tabId);
            if (state.activeTabId === tabId && isOpen) return state;
            // Activation only moves order/active/recent pointers; the tab record
            // stays stable so header-strip / command-palette consumers (which read
            // tab metadata) don't re-render on every tab switch.
            return {
              openTabOrder: isOpen
                ? state.openTabOrder
                : [...state.openTabOrder, tabId],
              activeTabId: tabId,
              mostRecentTabIdByEpicId: {
                ...state.mostRecentTabIdByEpicId,
                [tab.epicId]: tabId,
              },
            };
          });
        },

        renameTab: (tabId, name) => {
          const trimmed = name.trim();
          if (trimmed.length === 0) return;
          set((state) => {
            const tab = state.tabsById[tabId];
            if (tab === undefined || tab.name === trimmed) return state;
            return {
              tabsById: {
                ...state.tabsById,
                [tabId]: { ...tab, name: trimmed },
              },
            };
          });
        },

        discardTabState: (tabId) => {
          if (isTabStructurallyLocked({ kind: "epic", id: tabId })) {
            return null;
          }
          const tab = get().tabsById[tabId];
          if (tab === undefined) return null;
          discardRecoveryTab(tabId);
          set((state) => {
            const removed = new Set([tabId]);
            return {
              tabsById: withoutTabIds(state.tabsById, removed),
              canvasByTabId: withoutCanvasByTabIds(
                state.canvasByTabId,
                removed,
              ),
              closedTilePayloadsByTabId: withoutClosedTilePayloadsByTabIds(
                state.closedTilePayloadsByTabId,
                removed,
              ),
              openTabOrder: state.openTabOrder.filter((id) => id !== tabId),
              activeTabId:
                state.activeTabId === tabId
                  ? nextOpenTabAfterClose(state.openTabOrder, tabId)
                  : state.activeTabId,
              mostRecentTabIdByEpicId: withoutRecentTabIds(
                state.mostRecentTabIdByEpicId,
                removed,
              ),
            };
          });
          return {
            epicTabs: projectTabsForDesktop(get()),
            activeTabId: get().activeTabId,
            canvasByTabId: { [tabId]: null },
          };
        },

        resolveTargetTabForEpic: (epicId, name) => {
          const state = get();
          const existing = resolveTabIdForEpic(state, epicId);
          if (existing !== null) {
            if (!state.openTabOrder.includes(existing)) {
              state.setActiveTab(existing);
            }
            return existing;
          }
          // Caller-supplied name comes from the row the user clicked on
          // (history list, command palette, deep link). Falls back to
          // "Untitled task" only when the caller has no title in hand.
          return state.openEpicTab(epicId, name ?? UNTITLED_EPIC_TITLE);
        },

        resolveTabIdForEpic: (epicId) => resolveTabIdForEpic(get(), epicId),

        openTileInTab: (tabId, node) => {
          if (!mayLeaveStartupTile(tabId, () => true)) return TILE_NOT_PLACED;
          return placeInTabCanvas(
            tabId,
            (canvas) => placeTile(canvas, node, false, null),
            undefined,
          ).placement;
        },

        openSidePaneTileInTab: (tabId, node) => {
          if (!mayLeaveStartupTile(tabId, () => true)) return;
          set((state) =>
            updateTabCanvas(state, tabId, (canvas) =>
              openTileInSidePane(canvas, node),
            ),
          );
        },

        prepareOpenSidePaneTileFocusTarget: (tabId, node) => {
          if (!mayLeaveStartupTile(tabId, () => true)) return null;
          get().openSidePaneTileInTab(tabId, node);
          return currentNestedFocusTargetForTab(get(), tabId);
        },

        openBotsPaneTileInTab: (tabId, node) => {
          if (!mayLeaveStartupTile(tabId, () => true)) return;
          set((state) =>
            updateTabCanvas(state, tabId, (canvas) =>
              openTileInBotsPane(canvas, node),
            ),
          );
        },

        prepareOpenBotsPaneTileFocusTarget: (tabId, node) => {
          if (!mayLeaveStartupTile(tabId, () => true)) return null;
          get().openBotsPaneTileInTab(tabId, node);
          return currentNestedFocusTargetForTab(get(), tabId);
        },

        seedBotTabsInTab: (tabId, paneId, nodes) => {
          set((state) =>
            updateTabCanvas(state, tabId, (canvas) =>
              seedBotTabs(canvas, paneId, nodes),
            ),
          );
        },

        prepareSeedBotTabsFocusTarget: (tabId, paneId, nodes) => {
          get().seedBotTabsInTab(tabId, paneId, nodes);
          return currentNestedFocusTargetForTab(get(), tabId);
        },

        stampLegacyTaskPanesInTab: (tabId, roleOfChat) => {
          set((state) =>
            updateTabCanvas(state, tabId, (canvas) =>
              withLegacyTaskPaneRoles(canvas, roleOfChat),
            ),
          );
        },

        fixChatPaneInTab: (tabId, node, isBot) => {
          set((state) =>
            updateTabCanvas(state, tabId, (canvas) =>
              withFixedChatPane(canvas, node, isBot),
            ),
          );
        },

        prepareOpenTileInTabFocusTarget: (tabId, node) => {
          if (get().openTileInTab(tabId, node).kind === "not-placed")
            return null;
          const after = currentNestedFocusTargetForTab(get(), tabId);
          return after;
        },

        prepareOpenTileInTabFocusTargetFromSource: (tabId, node, source) =>
          get().placeTileInTabFromSource(tabId, node, source, {
            preview: false,
            authority: undefined,
          }).target,

        placeTileInTabFromSource: (
          tabId,
          node,
          source,
          { preview, authority },
        ) => {
          if (!mayLeaveStartupTile(tabId, () => true))
            return { target: null, placement: TILE_NOT_PLACED };
          const before = canvasForExistingTab(get(), tabId);
          const placed = placeInTabCanvas(
            tabId,
            (canvas) => placeTile(canvas, node, preview, null),
            authority,
          );
          const canvas = canvasForExistingTab(get(), tabId);
          if (before !== canvas) trackOpenedCanvasTile(node, source);
          return {
            target:
              placed.placement.kind === "authority-refused"
                ? null
                : currentNestedFocusTargetForTab(get(), tabId),
            ...placed,
          };
        },

        openTilePreviewInTab: (tabId, node) => {
          if (!mayLeaveStartupTile(tabId, () => true)) return TILE_NOT_PLACED;
          return placeInTabCanvas(
            tabId,
            (canvas) => placeTile(canvas, node, true, null),
            undefined,
          ).placement;
        },

        prepareOpenTilePreviewInTabFocusTargetFromSource: (
          tabId,
          node,
          source,
        ) =>
          get().placeTileInTabFromSource(tabId, node, source, {
            preview: true,
            authority: undefined,
          }).target,

        restoreClosedTilePreview: (tabId, preferredPaneId, node) => {
          if (!mayLeaveStartupTile(tabId, () => true)) return;
          set((state) => {
            const forTab = state.closedTilePayloadsByTabId[tabId];
            const restoredPayload = forTab?.[node.instanceId];
            const withoutRestored =
              forTab === undefined || restoredPayload === undefined
                ? state.closedTilePayloadsByTabId
                : {
                    ...state.closedTilePayloadsByTabId,
                    [tabId]: withoutClosedTilePayload(forTab, node.instanceId),
                  };
            const pendingCreateArtifactIds =
              restoredPayload?.pendingCreate && node.type !== "terminal"
                ? withId(state.pendingCreateArtifactIds, node.id)
                : state.pendingCreateArtifactIds;
            const pendingCreateTerminalIdentities =
              restoredPayload?.pendingCreate && node.type === "terminal"
                ? withTerminalPendingCreate(
                    state.pendingCreateTerminalIdentities,
                    node.hostId,
                    node.id,
                  )
                : state.pendingCreateTerminalIdentities;
            // Strip the entry being restored BEFORE the canvas update runs its
            // own eviction-capture: capturing against a map that still counts
            // the restored entry can push a same-transaction preview eviction
            // (e.g. the destination pane's prior preview) past the per-tab FIFO
            // cap and needlessly evict an unrelated payload.
            const baseState = {
              ...state,
              closedTilePayloadsByTabId: withoutRestored,
              pendingCreateArtifactIds,
              pendingCreateTerminalIdentities,
            };
            const canvasUpdate = updateTabCanvas(baseState, tabId, (canvas) =>
              restoreTilePreviewCanvas(canvas, node, preferredPaneId),
            );
            if (canvasUpdate === baseState) {
              return withoutRestored === state.closedTilePayloadsByTabId
                ? state
                : { closedTilePayloadsByTabId: withoutRestored };
            }
            restoreClosedCourier(restoredPayload, node);
            const pendingUnchanged =
              pendingCreateArtifactIds === state.pendingCreateArtifactIds &&
              pendingCreateTerminalIdentities ===
                state.pendingCreateTerminalIdentities;
            return pendingUnchanged
              ? canvasUpdate
              : {
                  ...canvasUpdate,
                  pendingCreateArtifactIds,
                  pendingCreateTerminalIdentities,
                };
          });
        },

        discardClosedTilePayload: (tabId, instanceId) => {
          set((state) => {
            const forTab = state.closedTilePayloadsByTabId[tabId];
            if (forTab === undefined || forTab[instanceId] === undefined) {
              return state;
            }
            return {
              closedTilePayloadsByTabId: {
                ...state.closedTilePayloadsByTabId,
                [tabId]: withoutClosedTilePayload(forTab, instanceId),
              },
            };
          });
        },

        openTileInBackgroundTab: (tabId, node) =>
          placeInTabCanvas(
            tabId,
            (canvas) => placeTileInBackgroundTab(canvas, node),
            undefined,
          ).placement,

        setMobileSecondaryTile: (tabId, next) => {
          set((state) => {
            const held = state.mobileSecondaryTileByTabId[tabId];
            const { [tabId]: _replaced, ...others } =
              state.mobileSecondaryTileByTabId;
            const slots = next === null ? others : { ...others, [tabId]: next };
            const canvas = state.canvasByTabId[tabId];
            const epicId = state.tabsById[tabId]?.epicId;
            const evicted =
              canvas !== undefined &&
              epicId !== undefined &&
              held?.transient === true &&
              held.instanceId !== next?.instanceId &&
              held.instanceId !== selectMobileTile(canvas)?.ref.instanceId &&
              !opensBesideTab(
                next === null
                  ? undefined
                  : canvas.tilesByInstanceId[next.instanceId],
                canvas.tilesByInstanceId[held.instanceId],
              ) &&
              // A comment half written in it would go too, so it stays open.
              held.instanceId !== tileWithUnsentWords(epicId)
                ? held.instanceId
                : null;
            return {
              ...updateTabCanvas(state, tabId, (current) => {
                const without =
                  evicted === null
                    ? current
                    : evictTileWithoutClosing(current, evicted);
                return next === null
                  ? without
                  : promotePreviewTile(without, next.instanceId);
              }),
              mobileSecondaryTileByTabId: slots,
            };
          });
        },

        prepareOpenTileInBackgroundTabFocusTargetFromSource: (
          tabId,
          node,
          source,
        ) =>
          get().placeTileInBackgroundTabFromSource(
            tabId,
            node,
            source,
            undefined,
          ).target,

        placeTileInBackgroundTabFromSource: (
          tabId,
          node,
          source,
          authority,
        ) => {
          const before = canvasForExistingTab(get(), tabId);
          const placed = placeInTabCanvas(
            tabId,
            (canvas) => placeTileInBackgroundTab(canvas, node),
            authority,
          );
          const after = canvasForExistingTab(get(), tabId);
          if (before !== after) trackOpenedCanvasTile(node, source);
          return { target: null, ...placed };
        },

        openTileInPane: (tabId, paneId, ref, options) => {
          if (
            options.mode !== "background" &&
            !mayLeaveStartupTile(tabId, () => true)
          )
            return TILE_NOT_PLACED;
          return placeInTabCanvas(
            tabId,
            (canvas) => placeTileInPane(canvas, paneId, ref, options),
            undefined,
          ).placement;
        },

        prepareOpenTileInPaneFocusTargetFromSource: (
          tabId,
          paneId,
          ref,
          options,
        ) =>
          get().placeTileInPaneFromSource(tabId, paneId, ref, {
            ...options,
            authority: undefined,
          }).target,

        placeTileInPaneFromSource: (tabId, paneId, ref, options) => {
          if (
            options.mode !== "background" &&
            !mayLeaveStartupTile(tabId, () => true)
          )
            return { target: null, placement: TILE_NOT_PLACED };
          const before = canvasForExistingTab(get(), tabId);
          const targetPane =
            before === null ? null : findPaneById(before.root, paneId);
          const placed = placeInTabCanvas(
            tabId,
            (canvas) => placeTileInPane(canvas, paneId, ref, options),
            options.authority,
          );
          const canvas = canvasForExistingTab(get(), tabId);
          if (before !== canvas) trackOpenedCanvasTile(ref, options.source);
          if (
            options.mode === "background" ||
            placed.placement.kind === "authority-refused"
          )
            return { target: null, ...placed };
          const after = currentNestedFocusTargetForTab(get(), tabId);
          return { target: targetPane === null ? null : after, ...placed };
        },

        ensureEmptyPaneInTab: (tabId) => {
          set((state) => updateTabCanvas(state, tabId, ensureEmptyCanvasPane));
        },

        retireSeededOpenerPane: (tabId) => {
          set((state) => updateTabCanvas(state, tabId, withoutSeededOpener));
        },

        openBlankTabInPane: (tabId, paneId) => {
          if (!mayLeaveStartupTile(tabId, () => true)) return;
          set((state) =>
            updateTabCanvas(state, tabId, (canvas) =>
              openBlankTabInPaneCanvas(canvas, paneId),
            ),
          );
        },

        prepareOpenBlankTabInPaneFocusTarget: (tabId, paneId) => {
          if (!mayLeaveStartupTile(tabId, () => true)) return null;
          const before = canvasForExistingTab(get(), tabId);
          const targetPane =
            before === null ? null : findPaneById(before.root, paneId);
          get().openBlankTabInPane(tabId, paneId);
          const after = currentNestedFocusTargetForTab(get(), tabId);
          const target = targetPane === null ? null : after;
          return target;
        },

        updateGitDiffTileViewInTab: (tabId, tileId, view) => {
          set((state) =>
            updateTabCanvas(state, tabId, (canvas) =>
              updateGitDiffTileView(canvas, tileId, view),
            ),
          );
        },

        updateSnapshotDiffTileViewInTab: (tabId, tileId, view) => {
          set((state) =>
            updateTabCanvas(state, tabId, (canvas) =>
              updateSnapshotDiffTileView(canvas, tileId, view),
            ),
          );
        },

        updateSnapshotDiffTilePayloadInTab: (tabId, tileId, diff) => {
          set((state) =>
            updateTabCanvas(state, tabId, (canvas) =>
              updateSnapshotDiffTilePayload(canvas, tileId, diff),
            ),
          );
        },

        rebindPendingBrowserTile: (requestId, opened) => {
          let rebound = false;
          set((state) => {
            const canvasByTabId = { ...state.canvasByTabId };
            for (const [tabId, canvas] of Object.entries(canvasByTabId)) {
              if (canvas === undefined) continue;
              const next = rebindPendingBrowserTile(canvas, requestId, opened);
              if (next === canvas) continue;
              canvasByTabId[tabId] = next;
              rebound = true;
            }
            return rebound ? { canvasByTabId } : state;
          });
          return rebound;
        },

        updateHtmlArtifactVersionInTab: (tabId, tileInstanceId, selection) => {
          set((state) =>
            updateTabCanvas(state, tabId, (canvas) =>
              updateHtmlArtifactVersion(canvas, tileInstanceId, selection),
            ),
          );
        },

        updateFileArtifactVersionInTab: (tabId, tileInstanceId, version) => {
          set((state) =>
            updateTabCanvas(state, tabId, (canvas) =>
              updateFileArtifactVersion(canvas, tileInstanceId, version),
            ),
          );
        },

        updateBrowserTileViewportPresetInTab: (
          tabId,
          tileInstanceId,
          viewportPreset,
        ) => {
          set((state) =>
            updateTabCanvas(state, tabId, (canvas) =>
              updateBrowserTileViewportPreset(
                canvas,
                tileInstanceId,
                viewportPreset,
              ),
            ),
          );
        },

        showDashboardTileTabInTab: (tabId, tileId, dashboardTabId) => {
          set((state) =>
            updateTabCanvas(state, tabId, (canvas) =>
              showDashboardTileTab(canvas, tileId, dashboardTabId),
            ),
          );
        },

        updateCommGraphTileViewInTab: (tabId, tileId, view) => {
          set((state) =>
            updateTabCanvas(state, tabId, (canvas) =>
              updateCommGraphTileView(canvas, tileId, view),
            ),
          );
        },

        updateCommGraphTileCameraInTab: (tabId, tileId, camera) => {
          set((state) =>
            updateTabCanvas(state, tabId, (canvas) =>
              updateCommGraphTileCamera(canvas, tileId, camera),
            ),
          );
        },

        updateCommGraphTileOfficeCameraInTab: (
          tabId,
          tileId,
          camera,
          framedView,
        ) => {
          set((state) =>
            updateTabCanvas(state, tabId, (canvas) =>
              updateCommGraphTileOfficeCamera(
                canvas,
                tileId,
                camera,
                framedView,
              ),
            ),
          );
        },

        updatePrDiffTileViewInTab: (tabId, tileId, view) => {
          set((state) =>
            updateTabCanvas(state, tabId, (canvas) =>
              updatePrDiffTileView(canvas, tileId, view),
            ),
          );
        },

        togglePrDiffFileCollapsedInTab: (tabId, tileId, fileKey) => {
          set((state) =>
            updateTabCanvas(state, tabId, (canvas) =>
              togglePrDiffFileCollapsed(canvas, tileId, fileKey),
            ),
          );
        },

        toggleGitDiffBundleFileCollapsedInTab: (tabId, tileId, filePath) => {
          set((state) =>
            updateTabCanvas(state, tabId, (canvas) =>
              toggleGitDiffBundleFileCollapsed(canvas, tileId, filePath),
            ),
          );
        },

        toggleSnapshotDiffBundleFileCollapsedInTab: (
          tabId,
          tileId,
          filePath,
        ) => {
          set((state) =>
            updateTabCanvas(state, tabId, (canvas) =>
              toggleSnapshotDiffBundleFileCollapsed(canvas, tileId, filePath),
            ),
          );
        },

        promotePreviewInTab: (tabId, paneId) => {
          set((state) =>
            updateTabCanvas(state, tabId, (canvas) =>
              promotePreview(canvas, paneId),
            ),
          );
        },

        restorePreviewInTab: (tabId, paneId, previewTabId) => {
          set((state) =>
            updateTabCanvas(state, tabId, (canvas) =>
              restorePreview(canvas, paneId, previewTabId),
            ),
          );
        },

        applyNestedRouteFocus: (tabId, target) => {
          if (!mayLeaveStartupTile(tabId, (id) => id !== target.tileInstanceId))
            return false;
          set((state) =>
            updateTabCanvas(state, tabId, (canvas) =>
              target.tileInstanceId === undefined
                ? setActivePane(canvas, target.paneId)
                : setActiveTileTabCanvas(
                    canvas,
                    target.paneId,
                    target.tileInstanceId,
                  ),
            ),
          );
          return true;
        },

        setActiveTileTab: (tabId, paneId, tileTabId) => {
          if (!mayLeaveStartupTile(tabId, (id) => id !== tileTabId)) return;
          set((state) =>
            updateTabCanvas(state, tabId, (canvas) =>
              setActiveTileTabCanvas(canvas, paneId, tileTabId),
            ),
          );
        },

        prepareSetActiveTileTabFocusTarget: (tabId, paneId, tileTabId) => {
          if (!mayLeaveStartupTile(tabId, (id) => id !== tileTabId))
            return null;
          get().setActiveTileTab(tabId, paneId, tileTabId);
          const target = exactNestedFocusTargetForTab(get(), tabId, {
            paneId,
            tileInstanceId: tileTabId,
          });
          return target;
        },

        setActiveTilePane: (tabId, paneId) => {
          if (!mayActivateTilePane(tabId, paneId)) return;
          set((state) =>
            updateTabCanvas(state, tabId, (canvas) =>
              setActivePane(canvas, paneId),
            ),
          );
        },

        prepareSetActiveTilePaneFocusTarget: (tabId, paneId) => {
          get().setActiveTilePane(tabId, paneId);
          const target = currentNestedFocusTargetForTab(get(), tabId);
          const returned = target?.paneId === paneId ? target : null;
          return returned;
        },

        insertNodeOnTabStrip: (tabId, targetPaneId, targetIndex, node) => {
          if (!mayLeaveStartupTile(tabId, () => true)) return;
          // Mirrors `dropOnTabStrip`'s own node-kind resolution -
          // dropping a node already open in a DIFFERENT pane routes through
          // `moveTabAcrossPanes` there, remounting that pane's painted tile
          // exactly like an explicit cross-pane drag (and, if it empties its
          // source pane, can also dissolve a sibling's parent group). Flush
          // both before `set()` commits the move.
          const before = canvasForExistingTab(get(), tabId);
          if (before !== null) {
            const existing = findPaneTabForRef(before, node);
            if (existing !== null && existing.pane.id !== targetPaneId) {
              flushChatTabViewportHandoff([
                existing.instanceId,
                ...(existing.pane.tabInstanceIds.length === 1
                  ? paneRemovalDissolveHandoffTargets(
                      before.root,
                      existing.pane.id,
                    )
                  : []),
              ]);
            }
          }
          set((state) =>
            updateTabCanvas(state, tabId, (canvas) =>
              dropOnTabStrip(
                canvas,
                { kind: "node", node },
                targetPaneId,
                targetIndex,
              ),
            ),
          );
        },

        moveTabOnTabStrip: (tabId, args) => {
          if (!mayLeaveStartupTile(tabId, () => true)) return;
          const before = canvasForExistingTab(get(), tabId);
          const node = before?.tilesByInstanceId[args.tabId];
          // A cross-pane move remounts the dragged tab's painted
          // chat (the keyed layer moves from the source `TabGroupView` to the
          // target one - `moveTabAcrossPanes`). When the dragged tab was its
          // source pane's only tab, that pane also closes and can dissolve its
          // parent group, remounting a SIBLING pane too. Flush both before
          // `set()` commits. A same-pane reorder never remounts anything.
          if (before !== null && args.sourcePaneId !== args.targetPaneId) {
            const sourcePane = findPaneById(before.root, args.sourcePaneId);
            flushChatTabViewportHandoff([
              args.tabId,
              ...(sourcePane !== null && sourcePane.tabInstanceIds.length === 1
                ? paneRemovalDissolveHandoffTargets(
                    before.root,
                    args.sourcePaneId,
                  )
                : []),
            ]);
          }
          set((state) =>
            updateTabCanvas(state, tabId, (canvas) => {
              const sourcePane = findPaneById(canvas.root, args.sourcePaneId);
              const node = canvas.tilesByInstanceId[args.tabId];
              if (sourcePane === null || node === undefined) return canvas;
              return dropOnTabStrip(
                canvas,
                {
                  kind: "tab",
                  sourcePaneId: args.sourcePaneId,
                  tabId: args.tabId,
                  node,
                },
                args.targetPaneId,
                args.targetIndex,
              );
            }),
          );
          const after = canvasForExistingTab(get(), tabId);
          const analyticsTarget =
            node === undefined
              ? null
              : analyticsTargetForCanvasTileType(node.type);
          if (before !== after && analyticsTarget !== null) {
            Analytics.getInstance().track(AnalyticsEvent.TabMoved, {
              target: analyticsTarget,
            });
          }
        },

        prepareMoveActiveTabOnTabStripFocusTarget: (tabId, args) => {
          const beforeCanvas = canvasForExistingTab(get(), tabId);
          const before = currentNestedFocusTargetForTab(get(), tabId);
          get().moveTabOnTabStrip(tabId, args);
          const afterCanvas = canvasForExistingTab(get(), tabId);
          const after = currentNestedFocusTargetForTab(get(), tabId);
          const target =
            before?.tileInstanceId !== args.tabId ||
            beforeCanvas === null ||
            afterCanvas === null ||
            beforeCanvas === afterCanvas
              ? null
              : changedNestedFocusTarget(before, after);
          return target;
        },

        splitPaneWithNode: (tabId, targetPaneId, position, node) =>
          splitPaneNode(tabId, targetPaneId, position, {
            node,
            authority: undefined,
          }).placement,

        placeSplitPaneWithNode: (tabId, targetPaneId, position, input) => {
          const before = canvasForExistingTab(get(), tabId);
          const placed = splitPaneNode(tabId, targetPaneId, position, input);
          const after = canvasForExistingTab(get(), tabId);
          return { target: changedCanvasFocusTarget(before, after), ...placed };
        },

        prepareSplitPaneWithNodeFocusTarget: (
          tabId,
          targetPaneId,
          position,
          node,
        ) =>
          get().placeSplitPaneWithNode(tabId, targetPaneId, position, {
            node,
            authority: undefined,
          }).target,

        splitPaneWithTab: (tabId, args) => {
          if (!mayLeaveStartupTile(tabId, () => true)) return;
          const before = canvasForExistingTab(get(), tabId);
          const node = before?.tilesByInstanceId[args.tabId];
          // The dragged tab always lands in a brand-new pane
          // (`createPaneWithTab` inside `splitPaneAtEdge`) - it remounts
          // unconditionally, unlike a same-pane/same-axis flat split of a
          // DIFFERENT tab. The target pane can also wrap (see
          // `splitPaneWithNode`'s comment) and, when the drag emptied its
          // source pane, that pane's own close can dissolve a THIRD pane's
          // parent. Flush all three defensively before `set()`.
          if (before !== null) {
            const targetPane = findPaneById(before.root, args.targetPaneId);
            const targetInstanceId =
              targetPane === null
                ? null
                : resolveActivePaneTab(
                    targetPane.activeTabId,
                    targetPane.tabInstanceIds,
                  );
            const sourcePane = findPaneById(before.root, args.sourcePaneId);
            flushChatTabViewportHandoff([
              args.tabId,
              ...(targetInstanceId === null ? [] : [targetInstanceId]),
              ...(sourcePane !== null &&
              sourcePane.tabInstanceIds.length === 1 &&
              args.sourcePaneId !== args.targetPaneId
                ? paneRemovalDissolveHandoffTargets(
                    before.root,
                    args.sourcePaneId,
                  )
                : []),
            ]);
          }
          set((state) =>
            updateTabCanvas(state, tabId, (canvas) => {
              const sourcePane = findPaneById(canvas.root, args.sourcePaneId);
              const node = canvas.tilesByInstanceId[args.tabId];
              if (sourcePane === null || node === undefined) return canvas;
              return splitPaneAtEdge(canvas, args.targetPaneId, args.position, {
                kind: "tab",
                sourcePaneId: args.sourcePaneId,
                tabId: args.tabId,
                node,
              });
            }),
          );
          const after = canvasForExistingTab(get(), tabId);
          const analyticsTarget =
            node === undefined
              ? null
              : analyticsTargetForCanvasTileType(node.type);
          if (before !== after && analyticsTarget !== null) {
            Analytics.getInstance().track(AnalyticsEvent.TabSplit, {
              target: analyticsTarget,
            });
          }
        },

        prepareSplitPaneWithTabFocusTarget: (tabId, args) => {
          const before = canvasForExistingTab(get(), tabId);
          get().splitPaneWithTab(tabId, args);
          const after = canvasForExistingTab(get(), tabId);
          const target = changedCanvasFocusTarget(before, after);
          return target;
        },

        splitPaneEmptyInTab: (tabId, targetPaneId, direction) => {
          if (!mayLeaveStartupTile(tabId, () => true)) return null;
          let newPaneId: string | null = null;
          // An empty placeholder pane can still WRAP the target
          // (same `insertPaneAtEdge` mechanism as `splitPaneWithNode`), even
          // though this action opens no content of its own.
          const before = canvasForExistingTab(get(), tabId);
          if (before !== null) {
            const targetPane = findPaneById(before.root, targetPaneId);
            const targetInstanceId =
              targetPane === null
                ? null
                : resolveActivePaneTab(
                    targetPane.activeTabId,
                    targetPane.tabInstanceIds,
                  );
            if (targetInstanceId !== null) {
              flushChatTabViewportHandoff([targetInstanceId]);
            }
          }
          set((state) => {
            const tab = state.tabsById[tabId];
            if (tab === undefined) return state;
            const canvas = state.canvasByTabId[tabId] ?? EMPTY_CANVAS;
            const nextCanvas = splitPaneEmpty(canvas, targetPaneId, direction);
            if (nextCanvas === canvas) return state;
            newPaneId = nextCanvas.activePaneId;
            return {
              canvasByTabId: {
                ...state.canvasByTabId,
                [tabId]: nextCanvas,
              },
            };
          });
          return newPaneId;
        },

        prepareSplitPaneEmptyFocusTarget: (tabId, targetPaneId, direction) => {
          const paneId = get().splitPaneEmptyInTab(
            tabId,
            targetPaneId,
            direction,
          );
          const target =
            paneId === null ? null : { paneId, tileInstanceId: undefined };
          return target;
        },

        splitPaneEmptyRightInTab: (tabId, targetPaneId) =>
          get().splitPaneEmptyInTab(tabId, targetPaneId, "horizontal"),

        closeCanvasTab: (tabId, paneId, tileTabId) => {
          const beforeCanvas = get().canvasByTabId[tabId];
          // Closing a pane's LAST tab removes the pane itself
          // (`closeTab` falls through to `closePane`), which can dissolve its
          // parent group and remount a sibling's painted chat. Predict this
          // BEFORE `set()`, from the state as it stands right now.
          if (beforeCanvas !== undefined) {
            const pane = findPaneById(beforeCanvas.root, paneId);
            if (pane !== null && pane.tabInstanceIds.length === 1) {
              flushChatTabViewportHandoff(
                paneRemovalDissolveHandoffTargets(beforeCanvas.root, paneId),
              );
            }
          }
          // `tileTabId` is a tab instanceId; pendingCreate tracking is keyed by
          // content id, so resolve the closed tab's content id before clearing.
          set((state) => {
            const canvas = state.canvasByTabId[tabId] ?? EMPTY_CANVAS;
            const pane = findPaneById(canvas.root, paneId);
            const tile =
              pane !== null && pane.tabInstanceIds.includes(tileTabId)
                ? (canvas.tilesByInstanceId[tileTabId] ?? null)
                : null;
            const updated = updateTabCanvas(state, tabId, (canvas) =>
              closeRequestedTabs(canvas, paneId, [tileTabId], (current) =>
                closeTileTab(current, paneId, tileTabId),
              ),
            );
            return removeClosedTilePendingCreate({
              state,
              updated,
              tabId,
              tileTabId,
              tile,
            });
          });
          trackClosedCanvasTiles(beforeCanvas, get().canvasByTabId[tabId]);
        },

        closeConfirmedDeletedAgentTiles: (epicId, agentId, hostId) => {
          // A confirmed deletion also retires older closed instances.
          closeRetiringTiles(
            get,
            epicId,
            chatTilesAtAddress(get(), epicId, agentId, hostId),
            (tile) =>
              tile.type === "chat" &&
              tile.id === agentId &&
              tile.hostId === hostId,
          );
        },

        retireRefusedChatTiles: (epicId, members, focusTabId) => {
          markTileInstancesUnrestorable(members);
          const before = get();
          const focusBefore = currentNestedFocusTargetForTab(
            before,
            focusTabId,
          );
          // Captures reading positions into the reading-position service
          // only; it writes neither this store nor tab recovery.
          flushChatTabViewportHandoff(
            emptiedPaneHandoffTargets(before, epicId, members),
          );
          markRetiredChatTileInstances(members);
          try {
            set((state) => withoutRetiredMembers(state, epicId, members));
          } finally {
            try {
              pruneRecoveryTiles(
                (tile, ownerEpicId) =>
                  ownerEpicId === epicId && members.has(tile.instanceId),
              );
            } finally {
              forgetUnrestorableTileInstances(members);
            }
          }
          const after = get();
          for (const [tabId, tab] of Object.entries(before.tabsById)) {
            if (tab?.epicId !== epicId) continue;
            trackClosedCanvasTiles(
              before.canvasByTabId[tabId],
              after.canvasByTabId[tabId],
            );
          }
          return changedNestedFocusTarget(
            focusBefore,
            currentNestedFocusTargetForTab(after, focusTabId),
          );
        },

        retireChatTileInstances: (epicId, instanceIds) => {
          closeRetiringTiles(get, epicId, [], (tile) =>
            instanceIds.has(tile.instanceId),
          );
          forgetUnrestorableTileInstances(instanceIds);
        },

        closeTilesOnHosts: (hostIds) => {
          if (hostIds.size === 0) return 0;
          // Snapshot every target before closing any: a close can dissolve
          // its pane and rewrite the surrounding tree.
          const targets: Array<{
            readonly tabId: string;
            readonly paneId: string;
            readonly instanceId: string;
          }> = [];
          const state = get();
          Object.keys(state.tabsById).forEach((tabId) => {
            const canvas = state.canvasByTabId[tabId];
            if (canvas === undefined) return;
            collectPanes(canvas.root).forEach((pane) => {
              pane.tabInstanceIds.forEach((instanceId) => {
                const tile = canvas.tilesByInstanceId[instanceId];
                if (tile !== undefined && hostIds.has(tile.hostId)) {
                  targets.push({ tabId, paneId: pane.id, instanceId });
                }
              });
            });
          });
          pruneRecoveryTiles((tile) => hostIds.has(tile.hostId));
          targets.forEach(({ tabId, paneId, instanceId }) => {
            get().closeCanvasTab(tabId, paneId, instanceId);
          });
          // Closing captures Back/Forward payloads; none may reopen a tile on
          // a host the person can no longer use.
          const afterClose = get();
          for (const tabId of Object.keys(afterClose.tabsById)) {
            for (const [instanceId, payload] of Object.entries(
              afterClose.closedTilePayloadsByTabId[tabId] ?? {},
            )) {
              if (payload !== undefined && hostIds.has(payload.node.hostId)) {
                afterClose.discardClosedTilePayload(tabId, instanceId);
              }
            }
          }
          return targets.length;
        },

        replaceTileInTab: (tabId, paneId, instanceId, node) => {
          const held =
            get().canvasByTabId[tabId]?.tilesByInstanceId[instanceId];
          if (held !== undefined && isPublishedChatTileRef(held)) return;
          swapTile({ tabId, paneId, instanceId, node });
        },

        replacePublishedChatTileInTab: (tabId, paneId, replacement) => {
          const { copy, chat: node } = replacement;
          const { instanceId } = copy;
          const held =
            get().canvasByTabId[tabId]?.tilesByInstanceId[instanceId];
          if (held !== copy || !isIssuedCopyReplacement(replacement)) return;
          swapTile({ tabId, paneId, instanceId, node });
        },

        replaceLiveTabWithOpenCopy: (tabId, live, copyInstanceId) => {
          const canvas = get().canvasByTabId[tabId];
          const copy = canvas?.tilesByInstanceId[copyInstanceId];
          if (
            canvas?.tilesByInstanceId[live.instanceId] !== live ||
            copy === undefined ||
            !isPublishedChatTileRef(copy)
          )
            return;
          const pane = findPaneHoldingTile(canvas.root, live.instanceId);
          if (pane === undefined || pane.fixed === true) return;
          swapTile({
            tabId,
            paneId: pane.id,
            instanceId: live.instanceId,
            node: copy,
            openCopyInstanceId: copyInstanceId,
          });
        },

        nameCopysFirstChat: (tabId, copy) => {
          const { instanceId, firstChatId } = copy;
          set((state) =>
            updateTabCanvas(state, tabId, (canvas) => {
              const held = canvas.tilesByInstanceId[instanceId];
              if (
                held === undefined ||
                !isPublishedChatTileRef(held) ||
                held.firstChatId === firstChatId
              )
                return canvas;
              return {
                ...canvas,
                tilesByInstanceId: {
                  ...canvas.tilesByInstanceId,
                  [instanceId]: { ...held, firstChatId },
                },
              };
            }),
          );
        },

        replaceArtifactTileInTab: (
          tabId,
          paneId,
          instanceId,
          replacementRef,
        ) => {
          get().replaceTileInTab(tabId, paneId, instanceId, replacementRef);
        },

        updateChatDraftTileHost: (epicId, draftId, hostId) => {
          set((state) => {
            let nextCanvasByTabId: Record<
              string,
              EpicCanvasState | undefined
            > | null = null;
            for (const [tabId, canvas] of Object.entries(state.canvasByTabId)) {
              if (
                canvas === undefined ||
                state.tabsById[tabId]?.epicId !== epicId
              ) {
                continue;
              }
              let changed = false;
              const nextTiles: Record<string, EpicCanvasTileRef> = {};
              for (const [instanceId, tile] of Object.entries(
                canvas.tilesByInstanceId,
              )) {
                if (tile === undefined) continue;
                if (
                  tile.type === "chat-draft" &&
                  tile.id === draftId &&
                  tile.hostId !== hostId
                ) {
                  nextTiles[instanceId] = { ...tile, hostId };
                  changed = true;
                } else {
                  nextTiles[instanceId] = tile;
                }
              }
              if (!changed) continue;
              nextCanvasByTabId ??= { ...state.canvasByTabId };
              nextCanvasByTabId[tabId] = {
                ...canvas,
                tilesByInstanceId: nextTiles,
              };
            }
            return nextCanvasByTabId === null
              ? state
              : { canvasByTabId: nextCanvasByTabId };
          });
        },

        prepareCloseCanvasTabFocusTarget: (tabId, paneId, tileTabId) => {
          if (!mayLeaveStartupTile(tabId, (id) => id === tileTabId))
            return null;
          const before = currentNestedFocusTargetForTab(get(), tabId);
          get().closeCanvasTab(tabId, paneId, tileTabId);
          const after = currentNestedFocusTargetForTab(get(), tabId);
          const target = changedNestedFocusTarget(before, after);
          return target;
        },

        prepareCloseOtherCanvasTabsFocusTarget: (tabId, paneId, tileTabId) => {
          if (
            !mayLeaveStartupTile(
              tabId,
              (id) =>
                id !== tileTabId &&
                findPaneById(
                  get().canvasByTabId[tabId]?.root ?? null,
                  paneId,
                )?.tabInstanceIds.includes(id) === true,
            )
          )
            return null;
          const before = currentNestedFocusTargetForTab(get(), tabId);
          get().closeOtherCanvasTabs(tabId, paneId, tileTabId);
          const after = currentNestedFocusTargetForTab(get(), tabId);
          const target = changedNestedFocusTarget(before, after);
          return target;
        },

        closeOtherCanvasTabs: (tabId, paneId, tileTabId) => {
          const beforeCanvas = get().canvasByTabId[tabId];
          set((state) =>
            updateTabCanvas(state, tabId, (canvas) => {
              const pane = findPaneById(canvas.root, paneId);
              if (pane === null) return canvas;
              const requestedIds = pane.tabInstanceIds.filter(
                (instanceId) => instanceId !== tileTabId,
              );
              return closeRequestedTabs(
                canvas,
                paneId,
                requestedIds,
                (current) => closeOtherTileTabs(current, paneId, tileTabId),
              );
            }),
          );
          trackClosedCanvasTiles(beforeCanvas, get().canvasByTabId[tabId]);
        },

        closeRightCanvasTabs: (tabId, paneId, tileTabId) => {
          const beforeCanvas = get().canvasByTabId[tabId];
          set((state) =>
            updateTabCanvas(state, tabId, (canvas) => {
              const pane = findPaneById(canvas.root, paneId);
              if (pane === null) return canvas;
              const index = pane.tabInstanceIds.indexOf(tileTabId);
              if (index === -1) return canvas;
              const requestedIds = pane.tabInstanceIds.slice(index + 1);
              return closeRequestedTabs(
                canvas,
                paneId,
                requestedIds,
                (current) => closeRightTabs(current, paneId, tileTabId),
              );
            }),
          );
          trackClosedCanvasTiles(beforeCanvas, get().canvasByTabId[tabId]);
        },

        prepareCloseRightCanvasTabsFocusTarget: (tabId, paneId, tileTabId) => {
          if (
            !mayLeaveStartupTile(tabId, (id) => {
              const tabs =
                findPaneById(get().canvasByTabId[tabId]?.root ?? null, paneId)
                  ?.tabInstanceIds ?? [];
              return tabs.indexOf(id) > tabs.indexOf(tileTabId);
            })
          )
            return null;
          const before = currentNestedFocusTargetForTab(get(), tabId);
          get().closeRightCanvasTabs(tabId, paneId, tileTabId);
          const after = currentNestedFocusTargetForTab(get(), tabId);
          const target = changedNestedFocusTarget(before, after);
          return target;
        },

        closeAllCanvasTabs: (tabId, paneId) => {
          const beforeCanvas = get().canvasByTabId[tabId];
          // `closeAllTabs` always falls through to `closePane` for
          // a non-empty pane - same dissolve risk as `closeCanvasTab`.
          if (beforeCanvas !== undefined) {
            const pane = findPaneById(beforeCanvas.root, paneId);
            if (pane !== null && pane.tabInstanceIds.length > 0) {
              flushChatTabViewportHandoff(
                paneRemovalDissolveHandoffTargets(beforeCanvas.root, paneId),
              );
            }
          }
          set((state) =>
            updateTabCanvas(state, tabId, (canvas) => {
              const pane = findPaneById(canvas.root, paneId);
              if (pane === null) return canvas;
              return closeRequestedTabs(
                canvas,
                paneId,
                pane.tabInstanceIds,
                (current) => closeAllTabs(current, paneId),
              );
            }),
          );
          trackClosedCanvasTiles(beforeCanvas, get().canvasByTabId[tabId]);
        },

        prepareCloseAllCanvasTabsFocusTarget: (tabId, paneId) => {
          if (
            !mayLeaveStartupTile(
              tabId,
              (id) =>
                findPaneById(
                  get().canvasByTabId[tabId]?.root ?? null,
                  paneId,
                )?.tabInstanceIds.includes(id) === true,
            )
          )
            return null;
          const before = currentNestedFocusTargetForTab(get(), tabId);
          get().closeAllCanvasTabs(tabId, paneId);
          const after = currentNestedFocusTargetForTab(get(), tabId);
          const target = changedNestedFocusTarget(before, after);
          return target;
        },

        closeCanvasTabs: (tabId, instanceIds) => {
          if (instanceIds.length === 0) return;
          const beforeCanvas = get().canvasByTabId[tabId];
          if (beforeCanvas === undefined || beforeCanvas.root === null) return;
          const requestedSet = new Set(instanceIds);
          for (const pane of collectPanes(beforeCanvas.root)) {
            if (
              pane.tabInstanceIds.length > 0 &&
              pane.tabInstanceIds.every((id) => requestedSet.has(id))
            ) {
              flushChatTabViewportHandoff(
                paneRemovalDissolveHandoffTargets(beforeCanvas.root, pane.id),
              );
            }
          }
          set((state) =>
            updateTabCanvas(state, tabId, (canvas) => {
              const localIds = requestedLocalCloseIds(canvas, instanceIds);
              if (localIds.length === 0) return canvas;
              return localIds.reduce((current, instanceId) => {
                const owner = collectPanes(current.root).find((pane) =>
                  pane.tabInstanceIds.includes(instanceId),
                );
                if (owner === undefined) return current;
                return closeTileTab(current, owner.id, instanceId);
              }, canvas);
            }),
          );
          trackClosedCanvasTiles(beforeCanvas, get().canvasByTabId[tabId]);
        },

        prepareCloseCanvasTabsFocusTarget: (tabId, instanceIds) => {
          if (!mayLeaveStartupTile(tabId, (id) => instanceIds.includes(id)))
            return null;
          const before = currentNestedFocusTargetForTab(get(), tabId);
          get().closeCanvasTabs(tabId, instanceIds);
          const after = currentNestedFocusTargetForTab(get(), tabId);
          const target = changedNestedFocusTarget(before, after);
          return target;
        },

        closeCanvasPane: (tabId, paneId) => {
          const beforeCanvas = get().canvasByTabId[tabId];
          // Same dissolve risk as `closeCanvasTab`/`closeAllCanvasTabs`
          // - `closePane` always removes the whole pane.
          if (beforeCanvas !== undefined) {
            flushChatTabViewportHandoff(
              paneRemovalDissolveHandoffTargets(beforeCanvas.root, paneId),
            );
          }
          set((state) =>
            updateTabCanvas(state, tabId, (canvas) => {
              const pane = findPaneById(canvas.root, paneId);
              if (pane === null) return canvas;
              return closeRequestedTabs(
                canvas,
                paneId,
                pane.tabInstanceIds,
                (current) => closePane(current, paneId),
              );
            }),
          );
          trackClosedCanvasTiles(beforeCanvas, get().canvasByTabId[tabId]);
        },

        prepareCloseCanvasPaneFocusTarget: (tabId, paneId) => {
          if (
            !mayLeaveStartupTile(
              tabId,
              (id) =>
                findPaneById(
                  get().canvasByTabId[tabId]?.root ?? null,
                  paneId,
                )?.tabInstanceIds.includes(id) === true,
            )
          )
            return null;
          const before = currentNestedFocusTargetForTab(get(), tabId);
          get().closeCanvasPane(tabId, paneId);
          const after = currentNestedFocusTargetForTab(get(), tabId);
          const target = changedNestedFocusTarget(before, after);
          return target;
        },

        resizeSplitInTab: (tabId, groupId, sizes) => {
          set((state) =>
            updateTabCanvas(state, tabId, (canvas) =>
              resizeSplit(canvas, groupId, sizes),
            ),
          );
        },

        prepareResizeSplitFocusTarget: (tabId, groupId, sizes) => {
          get().resizeSplitInTab(tabId, groupId, sizes);
          return null;
        },

        renameArtifactInTab: (tabId, artifactId, name, hostId) => {
          const trimmed = name.trim();
          if (trimmed.length === 0) return;
          set((state) => {
            const tab = state.tabsById[tabId];
            if (tab === undefined) return state;
            const canvasPatch = updateTabCanvas(state, tabId, (canvas) =>
              renameArtifact(canvas, artifactId, trimmed, hostId),
            );
            const records = state.artifactTreeByEpicId[tab.epicId] ?? [];
            const matches = (r: EpicNodeRecord) =>
              r.id === artifactId && (hostId === null || r.hostId === hostId);
            const target = records.find(matches);
            if (target === undefined || target.name === trimmed) {
              return canvasPatch;
            }
            return {
              ...canvasPatch,
              artifactTreeByEpicId: {
                ...state.artifactTreeByEpicId,
                [tab.epicId]: records.map((r) =>
                  matches(r) ? { ...r, name: trimmed } : r,
                ),
              },
            };
          });
        },

        updateTerminalNameSnapshots: (hostId, sessionId, name) => {
          const trimmed = name.trim();
          if (trimmed.length === 0) return;
          set((state) => {
            const entries = Object.entries(state.canvasByTabId).map(
              ([tabId, canvas]) =>
                [
                  tabId,
                  canvas === undefined
                    ? canvas
                    : renameTerminalTiles(canvas, hostId, sessionId, trimmed),
                ] as const,
            );
            if (
              entries.every(
                ([tabId, canvas]) => canvas === state.canvasByTabId[tabId],
              )
            ) {
              return state;
            }
            return { canvasByTabId: Object.fromEntries(entries) };
          });
        },

        adoptHostTerminalProjection: (hostId, terminal) => {
          set((state) => {
            const entries = Object.entries(state.canvasByTabId).map(
              ([tabId, canvas]) =>
                [
                  tabId,
                  canvas === undefined
                    ? canvas
                    : adoptHostTerminalProjection(canvas, hostId, terminal),
                ] as const,
            );
            if (
              entries.every(
                ([tabId, canvas]) => canvas === state.canvasByTabId[tabId],
              )
            ) {
              return state;
            }
            return { canvasByTabId: Object.fromEntries(entries) };
          });
        },

        removeHostTerminalRefs: (hostId, terminalId) => {
          pruneRecoveryTiles(
            (tile) =>
              tile.type === "terminal" &&
              !isUnsupportedEpicTerminalRef(tile) &&
              tile.hostId === hostId &&
              tile.id === terminalId,
          );
          set((state) => {
            const entries = Object.entries(state.canvasByTabId).map(
              ([tabId, canvas]) =>
                [
                  tabId,
                  canvas === undefined
                    ? canvas
                    : removeTerminalTiles(canvas, hostId, terminalId),
                ] as const,
            );
            const closedTilePayloadsByTabId = withoutDeletedTerminalPayloads(
              state.closedTilePayloadsByTabId,
              hostId,
              terminalId,
            );
            const pendingCreateTerminalIdentities =
              withoutTerminalPendingCreate(
                state.pendingCreateTerminalIdentities,
                hostId,
                terminalId,
              );
            const canvasesUnchanged = entries.every(
              ([tabId, canvas]) => canvas === state.canvasByTabId[tabId],
            );
            const canvasByTabId = canvasesUnchanged
              ? state.canvasByTabId
              : Object.fromEntries(entries);
            if (
              canvasesUnchanged &&
              closedTilePayloadsByTabId === state.closedTilePayloadsByTabId &&
              pendingCreateTerminalIdentities ===
                state.pendingCreateTerminalIdentities
            ) {
              return state;
            }
            return {
              canvasByTabId,
              closedTilePayloadsByTabId,
              pendingCreateTerminalIdentities,
            };
          });
        },

        seedEpic: (epicId, tab, artifacts) => {
          set((state) => {
            const existing = state.tabsById[tab.tabId];
            if (existing !== undefined) {
              return {
                artifactTreeByEpicId: {
                  ...state.artifactTreeByEpicId,
                  [epicId]: artifacts,
                },
                activeTabId: tab.tabId,
                mostRecentTabIdByEpicId: {
                  ...state.mostRecentTabIdByEpicId,
                  [epicId]: tab.tabId,
                },
              };
            }
            const viewTab: EpicViewTab = {
              tabId: tab.tabId,
              epicId,
              name: tab.name,
            };
            return {
              tabsById: { ...state.tabsById, [viewTab.tabId]: viewTab },
              canvasByTabId: {
                ...state.canvasByTabId,
                [viewTab.tabId]: createEmptyCanvas(),
              },
              openTabOrder: [...state.openTabOrder, viewTab.tabId],
              activeTabId: viewTab.tabId,
              mostRecentTabIdByEpicId: {
                ...state.mostRecentTabIdByEpicId,
                [epicId]: viewTab.tabId,
              },
              artifactTreeByEpicId: {
                ...state.artifactTreeByEpicId,
                [epicId]: artifacts,
              },
            };
          });
        },

        createEpicFromPrompt: (prompt) => {
          const epicId = uuidv4();
          // `createEpicName` yields "" for an empty/whitespace prompt; this create
          // path bakes a non-empty stored tab name, so apply the "Untitled task"
          // fallback here.
          const name = createEpicName(prompt) || UNTITLED_EPIC_TITLE;
          const tabId = uuidv4();
          const tab: EpicViewTab = {
            tabId,
            epicId,
            name,
          };
          set((state) => ({
            tabsById: { ...state.tabsById, [tabId]: tab },
            canvasByTabId: {
              ...state.canvasByTabId,
              [tabId]: createEmptyCanvas(),
            },
            openTabOrder: [...state.openTabOrder, tabId],
            activeTabId: tabId,
            mostRecentTabIdByEpicId: {
              ...state.mostRecentTabIdByEpicId,
              [epicId]: tabId,
            },
            artifactTreeByEpicId: {
              ...state.artifactTreeByEpicId,
              [epicId]: [],
            },
          }));
          return { epicId, name, tabId };
        },

        addRootArtifact: (tabId, type, hostId) => {
          let createdId = "";
          set((state) => {
            const tab = state.tabsById[tabId];
            if (tab === undefined) return state;
            const result = appendArtifactRecord({
              state,
              epicId: tab.epicId,
              parentId: null,
              type,
              hostId,
            });
            if (result === null) return state;
            createdId = result.id;
            if (result.node === null) return result.patch;
            const node = result.node;
            return {
              ...result.patch,
              ...updateTabCanvas(state, tabId, (canvas) =>
                openTile(canvas, node, false, null),
              ),
            };
          });
          return createdId;
        },

        addChildArtifact: (epicId, parentId, type, hostId) => {
          let createdId: string | null = null;
          set((state) => {
            const result = appendArtifactRecord({
              state,
              epicId,
              parentId,
              type,
              hostId,
            });
            if (result === null) return state;
            createdId = result.id;
            return result.patch;
          });
          return createdId;
        },

        markArtifactSelfDeleted: (artifactId) => {
          // Pending-title map is id-keyed so a stale spinner anchor would
          // orphan the 30s backstop timer until it fires as a no-op.
          // `clearScheduledTitlePending` is a no-op when the id isn't present.
          clearScheduledTitlePending(chatTitleTimers, artifactId);
          set((s) => {
            const next = withId(s.selfDeletedArtifactIds, artifactId);
            const nextChat = Object.hasOwn(s.pendingChatTitles, artifactId)
              ? (() => {
                  const c = { ...s.pendingChatTitles };
                  delete c[artifactId];
                  return c;
                })()
              : s.pendingChatTitles;
            if (
              next === s.selfDeletedArtifactIds &&
              nextChat === s.pendingChatTitles
            ) {
              return s;
            }
            return {
              selfDeletedArtifactIds: next,
              pendingChatTitles: nextChat,
            };
          });
        },

        unmarkArtifactSelfDeleted: (artifactId) => {
          set((s) => {
            const next = withoutId(s.selfDeletedArtifactIds, artifactId);
            return next === s.selfDeletedArtifactIds
              ? s
              : { selfDeletedArtifactIds: next };
          });
        },

        markArtifactPendingCreate: (artifactId) => {
          set((s) => {
            const next = withId(s.pendingCreateArtifactIds, artifactId);
            return next === s.pendingCreateArtifactIds
              ? s
              : { pendingCreateArtifactIds: next };
          });
        },

        unmarkArtifactPendingCreate: (artifactId) => {
          set((s) => {
            const next = withoutId(s.pendingCreateArtifactIds, artifactId);
            const nextClosedTilePayloads = clearClosedTilePendingCreate(
              s.closedTilePayloadsByTabId,
              artifactId,
              null,
            );
            return next === s.pendingCreateArtifactIds &&
              nextClosedTilePayloads === s.closedTilePayloadsByTabId
              ? s
              : {
                  pendingCreateArtifactIds: next,
                  closedTilePayloadsByTabId: nextClosedTilePayloads,
                };
          });
        },

        markTerminalPendingCreate: (hostId, terminalId) => {
          set((s) => {
            const next = withTerminalPendingCreate(
              s.pendingCreateTerminalIdentities,
              hostId,
              terminalId,
            );
            return next === s.pendingCreateTerminalIdentities
              ? s
              : { pendingCreateTerminalIdentities: next };
          });
        },

        unmarkTerminalPendingCreate: (hostId, terminalId) => {
          set((s) => {
            const next = withoutTerminalPendingCreate(
              s.pendingCreateTerminalIdentities,
              hostId,
              terminalId,
            );
            const nextClosedTilePayloads = clearClosedTilePendingCreate(
              s.closedTilePayloadsByTabId,
              terminalId,
              hostId,
            );
            return next === s.pendingCreateTerminalIdentities &&
              nextClosedTilePayloads === s.closedTilePayloadsByTabId
              ? s
              : {
                  pendingCreateTerminalIdentities: next,
                  closedTilePayloadsByTabId: nextClosedTilePayloads,
                };
          });
        },

        beginPreAckRootCreate: (epicId, tempId, name) => {
          set((s) => {
            const cur = s.preAckRootCreatesByEpic[epicId] ?? [];
            return {
              preAckRootCreatesByEpic: {
                ...s.preAckRootCreatesByEpic,
                [epicId]: [...cur, { tempId, name }],
              },
            };
          });
        },

        endPreAckRootCreate: (epicId, tempId) => {
          set((s) => {
            const cur = s.preAckRootCreatesByEpic[epicId];
            if (cur === undefined) return s;
            return {
              preAckRootCreatesByEpic: {
                ...s.preAckRootCreatesByEpic,
                [epicId]: cur.filter((e) => e.tempId !== tempId),
              },
            };
          });
        },

        registerPendingRootCreate: (epicId, pendingId, name) => {
          set((s) => {
            const cur = s.pendingRootCreatesByEpic[epicId] ?? [];
            return {
              pendingRootCreatesByEpic: {
                ...s.pendingRootCreatesByEpic,
                [epicId]: [...cur, { id: pendingId, name }],
              },
            };
          });
        },

        clearPendingRootCreate: (epicId, pendingId) => {
          set((s) => {
            const cur = s.pendingRootCreatesByEpic[epicId];
            if (cur === undefined || !cur.some((e) => e.id === pendingId)) {
              return s;
            }
            return {
              pendingRootCreatesByEpic: {
                ...s.pendingRootCreatesByEpic,
                [epicId]: cur.filter((e) => e.id !== pendingId),
              },
            };
          });
        },

        markEpicTitlePending: (epicId, expectedTitle) => {
          scheduleTitlePendingClear(epicTitleTimers, epicId, () =>
            get().clearEpicTitlePending(epicId),
          );
          set((s) => ({
            pendingEpicTitles: {
              ...s.pendingEpicTitles,
              [epicId]: { expectedTitle, startedAt: Date.now() },
            },
          }));
        },

        clearEpicTitlePending: (epicId) => {
          clearScheduledTitlePending(epicTitleTimers, epicId);
          set((s) => {
            if (!Object.hasOwn(s.pendingEpicTitles, epicId)) return s;
            const next = { ...s.pendingEpicTitles };
            delete next[epicId];
            return { pendingEpicTitles: next };
          });
        },

        markChatTitlePending: (chatId, expectedTitle) => {
          scheduleTitlePendingClear(chatTitleTimers, chatId, () =>
            get().clearChatTitlePending(chatId),
          );
          set((s) => ({
            pendingChatTitles: {
              ...s.pendingChatTitles,
              [chatId]: { expectedTitle, startedAt: Date.now() },
            },
          }));
        },

        clearChatTitlePending: (chatId) => {
          clearScheduledTitlePending(chatTitleTimers, chatId);
          set((s) => {
            if (!Object.hasOwn(s.pendingChatTitles, chatId)) return s;
            const next = { ...s.pendingChatTitles };
            delete next[chatId];
            return { pendingChatTitles: next };
          });
        },

        clearAllTitleGenerationPending: () => {
          clearAllScheduledTitlePending(epicTitleTimers);
          clearAllScheduledTitlePending(chatTitleTimers);
          set({
            pendingEpicTitles: {},
            pendingChatTitles: {},
          });
        },
      };
    },
    {
      ...basePersistOptions(epicCanvasKey(null)),
      storage: createJSONStorage(() => epicCanvasStorage),
      partialize: (state) => ({
        tabsById: withoutReservedEpicTabs(state.tabsById, state.openTabOrder),
        canvasByTabId: serializeCanvasByTabIdForLocalPersist(
          withoutReservedEpicTabs(state.canvasByTabId, state.openTabOrder),
        ),
        openTabOrder: state.openTabOrder,
        activeTabId: state.activeTabId,
        mostRecentTabIdByEpicId: state.mostRecentTabIdByEpicId,
        artifactTreeByEpicId: state.artifactTreeByEpicId,
        pipGeometryByEpicId: state.pipGeometryByEpicId,
      }),
      merge: (persistedState, currentState) => {
        savedLayoutShown = false;
        const sanitized = sanitizePersistedCanvasState(persistedState);
        // Never throw here, even in dev/test: zustand's `hydrate()` swallows
        // a `merge()` throw internally and never rethrows, which also skips
        // `set(stateFromStorage, true)` - so `hasHydrated`/`onFinishHydration`
        // never fire and consumers waiting on hydration (history-prune-
        // provider.tsx, epic-tab-existence-reconciler.tsx) hang forever. Fail
        // closed by rejecting the candidate and returning normally instead;
        // the diagnostic below is the surfaced signal in every mode.
        const accepted = guardCanvasMutation(currentState, sanitized, {
          ingressContext: "persisted-migration",
          throwOnViolation: false,
        });
        if (!accepted) return currentState;
        const ruled = ruledCanvasWrite(currentState, sanitized, undefined);
        if (ruled === "refused") return currentState;
        savedLayoutShown = true;
        if (ruled === null) {
          return {
            ...currentState,
            ...sanitized,
          };
        }
        hydrationRulingOwed = ruled.afterPublish;
        return ruled.next;
      },
    },
  ),
);

const rawPublicSetState = useEpicCanvasStore.setState.bind(useEpicCanvasStore);

/** The tab records, canvases and visibility a canvas write rule reads. */
export type CanvasTiles = Pick<
  EpicCanvasStore,
  "tabsById" | "canvasByTabId" | "openTabOrder"
>;

/** What a rule on a canvas write closes in that write, before it is published. */
export interface CanvasWriteRuling {
  /** Tile instances to take off a task's canvases with their Back/Forward payloads. */
  readonly retire: ReadonlyArray<{
    readonly epicId: string;
    readonly members: ReadonlySet<string>;
  }>;
  /** Runs once the ruled write is published. */
  readonly afterPublish: () => void;
}

type CanvasWriteRule = (
  previous: CanvasTiles,
  candidate: CanvasTiles,
  receipt: ChatPlacementReceipt | undefined,
) => CanvasWriteRuling | "refused" | null;

/** One listener: the chat open expectations', which records what it created. */
export function noteCreatedChatPlacementsWith(
  listener: (
    receipt: Omit<ChatPlacementReceipt, "filing" | "isCurrent">,
  ) => void,
): void {
  createdChatPlacementListener = listener;
}

/** Updates the saved fallback for the chat whose title the strip resolved. */
export function persistChatTileTitle(
  tabId: string,
  observed: EpicCanvasTileRef,
  name: string,
): void {
  if (observed.type !== "chat") return;
  setGuardedCanvasState(
    (state) =>
      updateTabCanvas(state, tabId, (canvas) => {
        const current = canvas.tilesByInstanceId[observed.instanceId];
        if (
          current?.type !== "chat" ||
          current.id !== observed.id ||
          current.hostId !== observed.hostId ||
          current.ownerUserId !== observed.ownerUserId ||
          current.name === name
        )
          return canvas;
        return {
          ...canvas,
          tilesByInstanceId: {
            ...canvas.tilesByInstanceId,
            [current.instanceId]: { ...current, name },
          },
        };
      }),
    undefined,
    undefined,
  );
}

/** A display hint belongs to the tab that saw the exact catalog row. */
export function saveChatModelLabel(
  scope: {
    readonly tabId: string;
    readonly instanceId: string;
    readonly chatId: string;
    readonly hostId: string;
    readonly owner: string;
  },
  modelLabel: ChatModelLook | undefined,
): void {
  const { tabId, instanceId, chatId, hostId, owner } = scope;
  setGuardedCanvasState(
    (state) => {
      const canvas = state.canvasByTabId[tabId];
      const tile = canvas?.tilesByInstanceId[instanceId];
      if (
        !canvas ||
        tile?.type !== "chat" ||
        tile.id !== chatId ||
        tile.hostId !== hostId ||
        (tile.ownerUserId !== undefined && tile.ownerUserId !== owner)
      )
        return state;
      if (sameChatModelLook(tile.modelLabel, modelLabel)) return state;
      return {
        canvasByTabId: {
          ...state.canvasByTabId,
          [tabId]: {
            ...canvas,
            tilesByInstanceId: {
              ...canvas.tilesByInstanceId,
              [instanceId]: { ...tile, modelLabel },
            },
          },
        },
      };
    },
    undefined,
    undefined,
  );
}

/** Marks learnt since the last save, by the tile instance that wears them. */
const learntChatMarks = new Map<
  string,
  { readonly tile: ChatTabTileRef; readonly mark: ChatTileMark | null }
>();

/**
 * Saves the mark `tile`'s tab wears, or forgets it (`null`). Marks learnt
 * together go out as one write once the app is idle, so opening a chat waits
 * for none.
 */
export function saveChatTileMark(
  tile: ChatTabTileRef,
  mark: ChatTileMark | null,
): void {
  if (learntChatMarks.size === 0) whenIdle(saveLearntChatMarks);
  learntChatMarks.set(tile.instanceId, { tile, mark });
}

function saveLearntChatMarks(): void {
  const learnt = [...learntChatMarks.values()];
  learntChatMarks.clear();
  setGuardedCanvasState(
    (state) => {
      const saved: Record<string, EpicCanvasState> = {};
      for (const [tabId, canvas] of Object.entries(state.canvasByTabId)) {
        if (canvas === undefined) continue;
        const worn: Record<string, EpicCanvasTileRef> = {};
        for (const { tile, mark } of learnt) {
          // A tile replaced since its mark was learnt is skipped: its tab
          // learns the mark again for the tile it now has.
          if (canvas.tilesByInstanceId[tile.instanceId] !== tile) continue;
          worn[tile.instanceId] = { ...tile, chatMark: mark ?? undefined };
        }
        if (Object.keys(worn).length === 0) continue;
        saved[tabId] = {
          ...canvas,
          tilesByInstanceId: { ...canvas.tilesByInstanceId, ...worn },
        };
      }
      return Object.keys(saved).length === 0
        ? state
        : { canvasByTabId: { ...state.canvasByTabId, ...saved } };
    },
    undefined,
    undefined,
  );
}

/**
 * Tags the untagged chat tile `instanceId`, created under the expectation
 * `token`, with the owner its own pool read matched, in one guarded write the
 * expectation admits by receipt. From then on it is an ordinary owner-tagged
 * tile. `false` when the tile is gone, already tagged, or the token moved.
 */
export function tagMatchedChatTile(input: {
  readonly address: ChatPlacementReceipt["address"];
  readonly token: string;
  readonly instanceId: string;
  readonly ownerUserId: string;
  readonly isCurrent: () => boolean;
}): boolean {
  const { address, token, instanceId, ownerUserId, isCurrent } = input;
  return tagChatTile({ address, instanceId, ownerUserId }, () =>
    isCurrent() ? { address, token, instanceId, isCurrent } : null,
  );
}

/**
 * Tags the untagged chat tile `instanceId` with the owner its chat's own record
 * names, while no open by address expects anything of that chat.
 */
export function tagRecordedChatTile(input: {
  readonly address: ChatPlacementReceipt["address"];
  readonly instanceId: string;
  readonly ownerUserId: string;
}): boolean {
  return tagChatTile(input, undefined);
}

function tagChatTile(
  input: {
    readonly address: ChatPlacementReceipt["address"];
    readonly instanceId: string;
    readonly ownerUserId: string;
  },
  authorize: AuthorizeChatPlacement | undefined,
): boolean {
  const { address, instanceId, ownerUserId } = input;
  const state = useEpicCanvasStore.getState();
  const tabId = Object.keys(state.canvasByTabId).find(
    (id) =>
      state.canvasByTabId[id]?.tilesByInstanceId[instanceId] !== undefined,
  );
  if (tabId === undefined) return false;
  const tile = state.canvasByTabId[tabId]?.tilesByInstanceId[instanceId];
  if (
    tile?.type !== "chat" ||
    tile.ownerUserId !== undefined ||
    tile.id !== address.chatId ||
    tile.hostId !== address.hostId ||
    state.tabsById[tabId]?.epicId !== address.epicId
  ) {
    return false;
  }
  return setGuardedCanvasState(
    (current) =>
      updateTabCanvas(current, tabId, (canvas) => {
        const held = canvas.tilesByInstanceId[instanceId];
        if (held?.type !== "chat" || held.ownerUserId !== undefined) {
          return canvas;
        }
        return {
          ...canvas,
          tilesByInstanceId: {
            ...canvas.tilesByInstanceId,
            // Learnt before the owner was known, so perhaps another's chat.
            [instanceId]: { ...held, ownerUserId, chatMark: undefined },
          },
        };
      }),
    undefined,
    authorize,
  );
}

/** Persist the local draft's owner on the exact tab instance that proved it. */
export function recordLocalChatDraftOwner(input: {
  readonly tabId: string;
  readonly epicId: string;
  readonly instanceId: string;
  readonly chatId: string;
  readonly hostId: string;
  readonly ownerUserId: string;
}): void {
  const { tabId, epicId, instanceId, chatId, hostId, ownerUserId } = input;
  setGuardedCanvasState(
    (state) =>
      state.tabsById[tabId]?.epicId !== epicId
        ? state
        : updateTabCanvas(state, tabId, (canvas) => {
            const tile = canvas.tilesByInstanceId[instanceId];
            if (
              tile?.type !== "chat" ||
              tile.id !== chatId ||
              tile.hostId !== hostId ||
              tile.localDraftOwnerUserId === ownerUserId
            )
              return canvas;
            return {
              ...canvas,
              tilesByInstanceId: {
                ...canvas.tilesByInstanceId,
                [instanceId]: { ...tile, localDraftOwnerUserId: ownerUserId },
              },
            };
          }),
    undefined,
    undefined,
  );
}

/**
 * Puts every accepted canvas write, from any ingress (an action, a desktop
 * snapshot, a hydration, a tab's epic identity), to `rule` before it is
 * published. One rule: the chat open expectations'.
 */
export function ruleCanvasWritesWith(rule: CanvasWriteRule): void {
  canvasWriteRule = rule;
}

export function markRetiredChatTileInstances(
  instances: Iterable<string>,
): void {
  for (const id of instances) retiredChatTileInstances.add(id);
}

export function __resetRetiredChatTileInstancesForTests(): void {
  retiredChatTileInstances.clear();
}

function canvasVisibilityChanged(
  before: CanvasTiles,
  after: CanvasTiles,
): boolean {
  return (
    before.canvasByTabId !== after.canvasByTabId ||
    before.tabsById !== after.tabsById ||
    before.openTabOrder !== after.openTabOrder
  );
}

/**
 * The accepted write `resolved` as the canvas rule leaves it, with what to run
 * once it is published, or `null` when the rule changes nothing. Reject any
 * previously retired instance before running the rule on the incoming state.
 * Revealing a preserved canvas counts as an arrival. Retired tiles are marked
 * unrestorable first and leave every canvas without a Back/Forward capture in
 * this one write; their reopen entries are pruned and their marks forgotten
 * after it is published, as {@link EpicCanvasStore.retireRefusedChatTiles}
 * does. Focus stays where the write put it.
 */
function ruledCanvasWrite(
  state: EpicCanvasStore,
  resolved: Partial<EpicCanvasStore>,
  receipt: ChatPlacementReceipt | undefined,
):
  | {
      readonly next: EpicCanvasStore;
      readonly afterPublish: () => void;
    }
  | "refused"
  | null {
  const placement = {
    canvasByTabId: resolved.canvasByTabId ?? state.canvasByTabId,
    tabsById: resolved.tabsById ?? state.tabsById,
    openTabOrder: resolved.openTabOrder ?? state.openTabOrder,
  };
  if (canvasWriteRule === null || !canvasVisibilityChanged(state, placement)) {
    return null;
  }
  let filtered: EpicCanvasStore | null = null;
  if (
    retiredChatTileInstances.size > 0 &&
    placement.canvasByTabId !== state.canvasByTabId
  ) {
    const incoming = { ...state, ...resolved };
    const withoutRetired = withoutRetiredMembers(
      incoming,
      null,
      retiredChatTileInstances,
    );
    if (withoutRetired !== incoming) filtered = withoutRetired;
  }
  const ruling = canvasWriteRule(state, filtered ?? placement, receipt);
  if (ruling === "refused") return ruling;
  if (ruling === null) {
    return filtered === null
      ? null
      : {
          next: capClosedTilePayloads(state, filtered),
          afterPublish: () => {},
        };
  }
  const candidate = filtered ?? { ...state, ...resolved };
  let next = candidate;
  for (const { epicId, members } of ruling.retire) {
    markTileInstancesUnrestorable(members);
    // Captures reading positions into the reading-position service only.
    flushChatTabViewportHandoff(
      emptiedPaneHandoffTargets(next, epicId, members),
    );
    next = withoutRetiredMembers(next, epicId, members);
  }
  return {
    next: capClosedTilePayloads(state, next),
    afterPublish: () => {
      for (const { epicId, members } of ruling.retire) {
        pruneRecoveryTiles(
          (tile, ownerEpicId) =>
            ownerEpicId === epicId && members.has(tile.instanceId),
        );
        forgetUnrestorableTileInstances(members);
      }
      // Counted as the refusal path counts its retired tiles: the ruled
      // write's own closes, read from the two states this ruling made.
      const retiredEpics = new Set(ruling.retire.map(({ epicId }) => epicId));
      for (const [tabId, tab] of Object.entries(candidate.tabsById)) {
        if (tab === undefined || !retiredEpics.has(tab.epicId)) continue;
        trackClosedCanvasTiles(
          candidate.canvasByTabId[tabId],
          next.canvasByTabId[tabId],
        );
      }
      ruling.afterPublish();
    },
  };
}

function keepClosedDraftTile(id: string): boolean {
  const draft = useChatDrafts.getState().get(id);
  return draft !== undefined && keepClosedDraft(draft);
}

function openChatDraftTileIds(): Set<string> {
  const ids = new Set<string>();
  for (const canvas of Object.values(
    useEpicCanvasStore.getState().canvasByTabId,
  )) {
    if (!canvas) continue;
    for (const tile of Object.values(canvas.tilesByInstanceId)) {
      if (tile?.type === "chat-draft") ids.add(tile.id);
    }
  }
  return ids;
}

/**
 * Removes `userId`'s drafts whose tab this window has closed.
 * `showsSavedTabs` says whether the canvas still holds `userId`'s saved tabs.
 * It is asked as each draft is judged, so once the account changes or its tabs
 * leave the canvas every draft not judged yet is kept. Returns false when
 * nothing was started.
 */
export function reconcileLocalChatDrafts(
  userId: string,
  showsSavedTabs: () => boolean,
): boolean {
  if (
    useAuthStore.getState().profile?.userId !== userId ||
    !showsSavedTabs() ||
    typeof indexedDB === "undefined"
  )
    return false;
  void sweepClosedChatDrafts(userId, () =>
    useAuthStore.getState().profile?.userId === userId && showsSavedTabs()
      ? openChatDraftTileIds()
      : null,
  )
    .then((owed) => Promise.all(owed.map(finishClosedDraft)))
    .catch(() =>
      appLogger.warn("[chat-draft] local cleanup failed", {
        operation: "hydrate",
      }),
    );
  return true;
}

useEpicCanvasStore.persist.onFinishHydration(() => {
  const owed = hydrationRulingOwed;
  hydrationRulingOwed = null;
  owed?.();
  const userId = useAuthStore.getState().profile?.userId;
  if (userId === undefined) return;
  // Where the desktop's per-window snapshot holds the saved tabs, a finished
  // read of this store's own storage has not loaded them. On the web, the
  // layout loaded can also be refused, or be that of the account signed out of.
  reconcileLocalChatDrafts(
    userId,
    () =>
      desktopProjectionBridge === null &&
      savedLayoutShown &&
      useEpicCanvasStore.persist.getOptions().name === epicCanvasKey(userId),
  );
});
function placementReceipt(
  state: CanvasTiles,
  tabId: string,
  result: PlacedCanvas | null,
  authority: ChatPlacementAuthority,
): ChatPlacementReceipt | null | undefined {
  if (!authority.isCurrent()) return null;
  const placement = result?.placement;
  if (placement === undefined || placement.kind === "not-placed")
    return undefined;
  const { address } = authority;
  const tile = result?.canvas.tilesByInstanceId[placement.instanceId];
  if (
    !state.openTabOrder.includes(tabId) ||
    state.tabsById[tabId]?.epicId !== address.epicId ||
    tile?.type !== "chat" ||
    tile.id !== address.chatId ||
    tile.hostId !== address.hostId ||
    !authority.allows(state, tabId, placement)
  )
    return null;
  if (placement.kind !== "created") return undefined;
  return receiptForCreatedChat(state, authority, placement.instanceId);
}

function receiptForCreatedChat(
  state: CanvasTiles,
  authority: ChatPlacementAuthority,
  instanceId: string,
): ChatPlacementReceipt | null | undefined {
  const { address, token, deferredFiling } = authority;
  if (deferredFiling !== undefined) {
    const filing = deferredFiling.seat(state);
    return filing === null
      ? null
      : {
          address,
          token: deferredFiling.token,
          instanceId,
          isCurrent: filing.isCurrent,
          filing,
        };
  }
  return token === null
    ? undefined
    : { address, token, instanceId, isCurrent: authority.isCurrent };
}

type AuthorizeChatPlacement = (
  state: CanvasTiles,
) => ChatPlacementReceipt | null | undefined;

/** Rules the candidate while any newly seated token can still be rolled back. */
function prepareGuardedCanvasWrite(
  state: EpicCanvasStore,
  resolved: Partial<EpicCanvasStore>,
  authorize: AuthorizeChatPlacement | undefined,
) {
  const receipt = authorize?.(state);
  if (receipt === null) return null;
  const filing = receipt?.filing;
  try {
    if (authorize !== undefined && useEpicCanvasStore.getState() !== state) {
      filing?.rollback();
      return null;
    }
    const ruled = ruledCanvasWrite(state, resolved, receipt);
    if (ruled === "refused") {
      filing?.rollback();
      return null;
    }
    return {
      published: ruled?.next ?? capClosedTilePayloads(state, resolved),
      ruled,
      filing,
    };
  } catch (error) {
    filing?.rollback();
    throw error;
  }
}

/**
 * Guards every PUBLIC-API canvas mutation. The closure-local `set` above
 * delegates here; anything else reaching the store through the public API -
 * `applyEpicCanvasDesktopProjection`, or a future caller - goes through this
 * wrapper too. Reassigning `setState` itself - rather than adding a guard at
 * each known call site - means a caller added later is covered too. This
 * path is always strict: `resolveTabEpicIdentity` below is the one function
 * that changes a tab's epicId, and it bypasses this wrapper entirely,
 * committing straight through `rawPublicSetState` - provenance is enforced
 * by that module privacy, not by a parameter threaded through this guard.
 */
function setGuardedCanvasState(
  partial:
    | EpicCanvasStore
    | Partial<EpicCanvasStore>
    | ((state: EpicCanvasStore) => EpicCanvasStore | Partial<EpicCanvasStore>),
  replace: boolean | undefined,
  authorize: AuthorizeChatPlacement | undefined,
): boolean {
  const state = useEpicCanvasStore.getState();
  const resolved = typeof partial === "function" ? partial(state) : partial;
  if (
    resolved !== state &&
    !guardCanvasMutation(state, resolved, {
      ingressContext: "public-setstate",
      throwOnViolation: import.meta.env.DEV,
    })
  ) {
    return false;
  }
  const write = prepareGuardedCanvasWrite(state, resolved, authorize);
  if (write === null) return false;
  const { published, ruled, filing } = write;
  try {
    if (replace === true) {
      // The replacement overload expects a full state.
      rawPublicSetState(published as EpicCanvasStore, true);
    } else {
      rawPublicSetState(published);
    }
  } finally {
    // Zustand publishes the state before writing it to storage. Persist
    // failures still leave subscribers, receipts and recoverable tiles to settle.
    try {
      ruled?.afterPublish();
    } finally {
      filing?.announce();
    }
  }
  return true;
}

useEpicCanvasStore.setState = (partial, replace): void => {
  setGuardedCanvasState(partial, replace, undefined);
};

/**
 * The ONLY function authorized to change a tab's `epicId` for an
 * already-live tile set. It bypasses the guarded public `setState` wrapper
 * above (which is always strict) and commits through `rawPublicSetState`
 * directly - provenance is enforced by this function being the sole caller
 * of that module-private raw setter, not by a parameter every guarded
 * ingress has to understand. `tab-command-coordinator.ts`'s
 * `resolveMigratedEpicActivation` and `completePhaseMigration` are its only
 * two callers; both publish success from a POST-commit `getState()`
 * read-back rather than trusting this function's return, because a
 * synchronous subscriber can re-enter and move the same tab's epicId again
 * before the outer caller regains control (see their own doc comments) - so
 * this function reports nothing about outcome.
 *
 * Also owns the `mostRecentTabIdByEpicId` reindex (move the entry from the
 * prior epicId to the resolved one) - both call sites needed the exact same
 * bookkeeping, so it lives here once instead of twice.
 *
 * Preconditions, enforced here rather than trusted from the caller:
 * - the tab exists;
 * - `resolvedEpicId` actually differs from the tab's current epicId (a
 *   same-value call is a silent no-op, not an error - safe for an
 *   idempotent retry);
 * - the tab's CURRENT epicId equals `expectedCurrentEpicId`. This is the
 *   strongest precondition genuinely available to BOTH real callers today:
 *   `resolveMigratedEpicActivation` already checks the tab's epicId against
 *   `target.sourceEpicId` before calling, and `completePhaseMigration`
 *   already checks it against `command.phaseId` (via `surfaceMode.phaseId`).
 *   A tab-level `surfaceMode.kind === "phase-migration"` check was
 *   considered and REJECTED as a UNIVERSAL precondition here:
 *   `resolveMigratedEpicActivation`'s own existing check never examines
 *   `surfaceMode` at all (its target is a more general "migrated-epic"
 *   activation, not necessarily a phase-migration tab), so requiring it
 *   would incorrectly narrow this action to serve only
 *   `completePhaseMigration`. Each coordinator call site keeps its own
 *   additional, shape-specific precondition (surfaceMode+phaseId, or
 *   sourceEpicId-or-already-resolved) before ever calling this action - this
 *   action's `expectedCurrentEpicId` check is a second, independent layer
 *   against a stale/racing caller, not a replacement for those.
 */
export function resolveTabEpicIdentity(
  tabId: string,
  expectedCurrentEpicId: string,
  resolvedEpicId: string,
): void {
  const state = useEpicCanvasStore.getState();
  const current = state.tabsById[tabId];
  if (current === undefined) return;
  if (current.epicId === resolvedEpicId) return;
  if (current.epicId !== expectedCurrentEpicId) {
    appLogger.error(
      "resolveTabEpicIdentity precondition failed: tab's current epicId does not match the caller's expectation",
      {
        tabId,
        expectedCurrentEpicId,
        actualCurrentEpicId: current.epicId,
        resolvedEpicId,
      },
      new Error("resolveTabEpicIdentity precondition failed"),
    );
    return;
  }
  const nextMostRecentTabIdByEpicId = {
    ...state.mostRecentTabIdByEpicId,
    [resolvedEpicId]: tabId,
  };
  if (nextMostRecentTabIdByEpicId[expectedCurrentEpicId] === tabId) {
    delete nextMostRecentTabIdByEpicId[expectedCurrentEpicId];
  }
  const resolved: Partial<EpicCanvasStore> = {
    tabsById: {
      ...state.tabsById,
      [tabId]: { ...current, epicId: resolvedEpicId },
    },
    mostRecentTabIdByEpicId: nextMostRecentTabIdByEpicId,
  };
  const ruled = ruledCanvasWrite(state, resolved, undefined);
  if (ruled === "refused") return;
  try {
    rawPublicSetState(ruled === null ? resolved : ruled.next);
  } finally {
    ruled?.afterPublish();
  }
}

export function applyEpicCanvasDesktopProjection(
  snapshot: DesktopPerWindowSnapshot,
): boolean {
  const wasApplyingDesktopProjection = applyingDesktopProjection;
  applyingDesktopProjection = true;
  try {
    if (snapshot.landingAccountChanged === true) resetFind();
    return setGuardedCanvasState(
      (state) => {
        // Hidden tabs, pending titles and closed tile payloads are personal too.
        if (snapshot.landingAccountChanged !== true)
          return buildDesktopProjectionPatch(state, snapshot);
        const initial = useEpicCanvasStore.getInitialState();
        return {
          ...initial,
          ...buildDesktopProjectionPatch(initial, snapshot),
        };
      },
      undefined,
      undefined,
    );
  } finally {
    // Always release the suppression flag, even when the dev/test guard
    // throws mid-`setState` - otherwise every later outbound projection is
    // silently dropped by the subscriber below for the module's lifetime.
    applyingDesktopProjection = wasApplyingDesktopProjection;
  }
}

useEpicCanvasStore.subscribe((state, previous) => {
  if (applyingDesktopProjection || desktopProjectionBridge === null) return;
  // Local writes queue the displayed open canvases. A silent inbound apply
  // leaves queued patches intact. Removed retained canvases need explicit nulls.
  const canvasByTabId = { ...projectCanvasByTabIdForDesktop(state) };
  for (const [tabId, canvas] of Object.entries(previous.canvasByTabId)) {
    if (canvas !== undefined && state.canvasByTabId[tabId] === undefined) {
      canvasByTabId[tabId] = null;
    }
  }
  void desktopProjectionBridge.update({
    epicTabs: projectTabsForDesktop(state),
    activeTabId: state.activeTabId,
    canvasByTabId,
  });
});

/**
 * Resolves the `(epicId, chatId)` identity a
 * removed tile HAD, using the canvas/tab snapshots as they stood just
 * BEFORE this update - `tilesByInstanceId` lives on `canvasByTabId`, but
 * `epicId` lives on the PARALLEL `tabsById` map (`tabsById[tabId].epicId`),
 * and a whole-tab close/delete can clear both together in the SAME update,
 * so a removed tile's tab record can already be gone from the CURRENT
 * state by the time this runs - both snapshots must be the prior ones.
 * `null` for a non-chat tile (diff/terminal/workspace-file tiles have no
 * dual-key persistence family) or if either snapshot is missing the entry.
 */
function resolveClosedChatIdentity(
  priorCanvasByTabId: Readonly<Record<string, EpicCanvasState | undefined>>,
  priorTabsById: Readonly<Record<string, EpicViewTab | undefined>>,
  tileInstanceId: string,
): ChatTabPersistenceIdentity | null {
  for (const [tabId, canvas] of Object.entries(priorCanvasByTabId)) {
    if (canvas === undefined) continue;
    const node = canvas.tilesByInstanceId[tileInstanceId];
    if (node === undefined) continue;
    if (!("type" in node) || node.type !== "chat") return null;
    const epicId = priorTabsById[tabId]?.epicId;
    if (epicId === undefined) return null;
    return {
      tileInstanceId,
      epicId,
      chatId: node.id,
      hostId: node.hostId,
    };
  }
  return null;
}

// Evict session scroll anchors for tile instanceIds removed from the canvas.
// `useScrollRestoration` also checks tile liveness before unmount persistence,
// so a close cannot clear an anchor here and then have the unmount cleanup
// re-save it.
let previousTileInstanceIds: ReadonlySet<string> = new Set<string>();
let previousCanvasByTabId: Readonly<
  Record<string, EpicCanvasState | undefined>
> | null = null;
let previousTabsById: Readonly<Record<string, EpicViewTab | undefined>> | null =
  null;
useEpicCanvasStore.subscribe((state) => {
  // `tabsById` (epicId) and `canvasByTabId` (the
  // tile tree) can update in SEPARATE `set()` calls (e.g. `openEpicTab`
  // creates the tab record before any tile is opened into it) - tracking
  // this UNCONDITIONALLY, not gated behind the `canvasByTabId` equality
  // check below, is what keeps it from going stale relative to whichever
  // `canvasByTabId` snapshot this sweep ends up diffing against.
  const priorTabsById = previousTabsById;
  previousTabsById = state.tabsById;
  // Tile membership only changes when the canvas map itself changes; skip the
  // live-id scan for unrelated writes (active tab, titles, pane sizes, ...).
  if (state.canvasByTabId === previousCanvasByTabId) return;
  const priorCanvasByTabId = previousCanvasByTabId;
  previousCanvasByTabId = state.canvasByTabId;
  const current = collectLiveTileInstanceIds(state.canvasByTabId);
  const removed = [...previousTileInstanceIds].filter(
    (instanceId) => !current.has(instanceId),
  );
  previousTileInstanceIds = current;
  if (removed.length > 0) {
    // The ONE close-commit choke point: promote
    // each removed chat tile's live tab-side state to durable BEFORE any
    // of the eviction calls below run - this is the only place that can
    // commit for an INACTIVE (never-mounted) view's close, since it reads
    // store state directly rather than depending on a component's own
    // unmount lifecycle firing (which, for an inactive tab, never does).
    if (priorCanvasByTabId !== null && priorTabsById !== null) {
      for (const instanceId of removed) {
        const identity = resolveClosedChatIdentity(
          priorCanvasByTabId,
          priorTabsById,
          instanceId,
        );
        if (identity !== null) promoteChatTabPersistenceToDurable(identity);
      }
    }
    // A tile may have been read in both views. Each owns its open cards
    // and pending restore, while the load episode belongs to the tile.
    const removedViews = chatViewTabKeys(removed);
    evictChatTabState(removed);
    evictChatTileLoadEpisodes(removed);
    evictChatTabReadings(removed);
    evictPendingHydrationRestores(removedViews);
    evictActivityGroupOpenStores(removedViews);
    evictA2AOpenStores(removedViews);
    // Tile-find serves every tile kind, not just chat -
    // a tile whose adapter unregistered while still live (switched-away, not
    // closed) is skipped by scheduleUiReclaim's own liveness check and never
    // revisited if it is later closed without remounting. This sweep is that
    // revisit.
    evictTileFindUi(removed);
    evictDrawnTabPins(removed);
    // Logical removal also retires a draft whose editor was already unmounted.
    const comments = useCommentThreadsStore.getState();
    for (const [epicId, draft] of Object.entries(comments.draftByEpicId)) {
      if (draft !== null && removed.includes(draft.tileId)) {
        comments.clearDraft(epicId);
      }
    }
    const anchored = useAnchoredDraftStore.getState();
    for (const [epicId, draft] of Object.entries(anchored.byEpicId)) {
      if (draft !== undefined && removed.includes(draft.tileId)) {
        anchored.clearDraft(epicId, draft.draftId);
      }
    }
    removedViews.forEach((instanceId) => {
      useToolOpenStore.getState().reset(instanceId);
      useSubagentOpenStore.getState().reset(instanceId);
      // A restored tile initializes its new stores on first use.
      toolOpenInitializedScopes.delete(instanceId);
      subagentOpenInitializedScopes.delete(instanceId);
    });
  }
});

/**
 * A preview gives its place to the next one opened, and a comment half written
 * in it would go too. So a tab that was written in stays, like one that was
 * double-clicked.
 */
function keepTileWithUnsentWords(epicId: string): void {
  const written = tileWithUnsentWords(epicId);
  if (written === null) return;
  const { canvasByTabId, promotePreviewInTab } = useEpicCanvasStore.getState();
  for (const [tabId, canvas] of Object.entries(canvasByTabId)) {
    const pane = collectPanes(canvas?.root ?? null).find(
      (candidate) => candidate.previewTabId === written,
    );
    if (pane !== undefined) promotePreviewInTab(tabId, pane.id);
  }
}
useAnchoredDraftStore.subscribe(({ byEpicId }) =>
  Object.keys(byEpicId).forEach(keepTileWithUnsentWords),
);

export {
  pendingTitleVisible,
  pendingTitleVisibleAutoPurge,
} from "@/stores/epics/canvas/canvas-title-timers";
export {
  collectOpenEpicIds,
  epicTabName,
  findOpenArtifactInTab,
  findOpenTileInTab,
  getCanvasRootForTab,
  isTileRefRecordLive,
  makeSelectActiveEpicArtifactId,
  makeSelectActiveEpicArtifactRef,
  makeSelectActiveTileRef,
  makeSelectEpicArtifactRecords,
  makeSelectEpicCanvas,
  makeSelectEpicTab,
  makeSelectIsActiveEpicArtifact,
  makeSelectIsActivePane,
  makeSelectIsActiveTile,
  makeSelectTabActivation,
  selectOpenChatDraftKeys,
  useActiveEpicArtifactId,
  useActiveEpicArtifactRef,
  useActiveEpicId,
  useActiveTabId,
  useActiveTileRef,
  useEpicArtifactRecords,
  useEpicCanvas,
  useEpicTab,
  useIsActiveEpicArtifact,
  useIsActivePane,
  useIsActiveTile,
  useOpenChatDraftKeys,
  useOpenEpicTabs,
  useOpenTileContentIds,
  taskTiles,
  useTaskTiles,
  usePaneTabRefs,
  useTabActivation,
} from "@/stores/epics/canvas/canvas-selectors";

export function mayActivateTilePane(tabId: string, paneId: string): boolean {
  return mayLeaveStartupTile(tabId, (id) => {
    const canvas = useEpicCanvasStore.getState().canvasByTabId[tabId];
    return !findPaneById(canvas?.root ?? null, paneId)?.tabInstanceIds.includes(
      id,
    );
  });
}
