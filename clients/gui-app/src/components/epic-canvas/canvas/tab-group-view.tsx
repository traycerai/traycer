import { DocumentSignInRequired } from "@/components/host/host-sign-in-again";
import {
  useHostNeedsSignIn,
  useThisComputerNeedsSignIn,
} from "@/hooks/host/use-host-credential-status";
import { useLandingHeader } from "../first-landing-state";
import { useMergedActivePane } from "./merged-active-selection";
import { resolveMergedActiveSelection } from "./merged-active-selection";
import { FirstChatControls, FirstChatPane } from "../first-chat-wait";
import { useInlineAnswer } from "../first-chat-pending";
import { notePersonTileOpening } from "@/lib/browser-view/tiles/person-tile-opening";
import { EpicSessionPresentationContext } from "@/lib/registries/epic-session-registry";
import { useChatLiveMove } from "@/lib/chats/chat-live-move-state";
import {
  replaceMovedChatTabsInEpic,
  resolveMovedChatOwnerHostId,
} from "@/lib/chats/chat-tab-ownership";
import { useEnvironmentArmChats } from "@/hooks/environment/use-environment-arms";
import { useChatTileComposing } from "@/components/chat/composer/composer-composition";
import { useChatTileKeepsScreen } from "@/lib/chats/chat-tile-flag";
import { useServingPeerHostId } from "@/lib/host/serving-decision";
import { isMarkdownArtifactKind } from "@/lib/artifacts/node-display";
import { holdsItselfReadOnly } from "@/components/epic-canvas/canvas/tile-read-only";
import { tabRemoval, useArtifactTabAnswer } from "./use-artifact-tab-answer";
import { useArtifactIndexDisplaySession } from "@/stores/epics/artifact-index/artifact-index-session-context";
import type { FatalErrorDetails } from "@traycer/protocol/framework/ws-protocol";
import {
  isPoolHostDirectoryEntry,
  POOL_HOST_ID,
} from "@traycer-clients/shared/host-client/host-directory";
import { readChatOwnerPoolState } from "@/lib/chats/chat-owner-pool-state";
import { usePublishedChatOwner } from "@/lib/chats/published-chat-owner";
import { useChatPeer, type ChatPeerState } from "@/lib/chats/chat-peer-state";
import {
  freshPoolChatStreamHandshake,
  poolChatSupportsWindows,
  type PoolChatCopyRefusal,
  type PoolChatStreamHandshake,
} from "@/lib/chats/pool-chat-copy-fallback";
import { subscribeRemoteSessionReadiness } from "@traycer-clients/shared/host-transport/remote";
import { useEpicParked } from "@/lib/epics/epic-parking";
import { readReadyDurablePoolHandshake } from "@traycer-clients/shared/host-transport/remote/create-remote-transport";
import { useHostBinding } from "@/lib/host";
import type { RequestContext } from "@traycer/protocol/auth/request-context";
import { useHostLease } from "@/hooks/host/use-host-lease";
import { useAuthStore } from "@/stores/auth/auth-store";
import type { ChatSessionStoreHandle } from "@/stores/chats/chat-session-store";
import {
  holdsRefusedReader,
  recordRefusedReader,
} from "@/stores/chats/chat-tile-load-waits";
import { browserSessionTileId } from "@/stores/epics/canvas/tile-schema/browser-tile";
import { requestPaneOpenerFocus } from "@/lib/canvas/focus-pane-opener";
import { mayCloseTiles } from "@/lib/canvas/may-close-tiles";
import type { NestedFocusTarget } from "@/lib/epic-nested-focus-route";
import {
  memo,
  use,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type ComponentProps,
  type Dispatch,
  type ReactNode,
  type SetStateAction,
} from "react";
import { CHAT_TRANSCRIPT_COLUMN_CLASS } from "@/components/chat/chat-transcript-column";
import { Button } from "@/components/ui/button";
import {
  ChatOriginalComputerRetryButton,
  ChatOriginalComputerRetryRow,
} from "@/components/epic-canvas/renderers/chat-tile-runtime-gate";
import { useReadingWidthStyle } from "@/lib/layout-overrides";
import { useChatOriginalComputerRetryAction } from "@/components/epic-canvas/renderers/use-chat-original-computer-retry";
import type { ChatRecordRemovalReason } from "@traycer/protocol/host/epic/chat-records";
import { useCanvasHostId } from "@/components/epic-canvas/hooks/use-canvas-host-id";
import { useHeldArtifactRecordIds } from "@/components/epic-canvas/hooks/use-held-artifact-record-ids";
import { useEpicSessionHostClient } from "@/hooks/epic/use-epic-session-host-client";
import { useHostReachability } from "@/hooks/agent/use-host-reachability";
import { UNKNOWN_HOST_PLACEHOLDER } from "@/lib/host/constants";
import { makeBoundChatTileRef } from "@/lib/chats/chat-open-tile-ref";
import { verifiedPublishedCloneSource } from "@/hooks/chats/use-clone-source-listing";
import {
  ChatDeadTileBannerContainer,
  SubstitutedCatchingUpBanner,
} from "@/components/epic-canvas/renderers/chat-tile";
import { useChatTileHostLabel } from "@/components/epic-canvas/renderers/use-chat-tile-host-label";
import {
  ChatDeadTileBanner,
  type ChatDeadTileBannerReason,
} from "@/components/epic-canvas/renderers/dead-tile-banner";
import type { ChatCatchingUpReason } from "@traycer/protocol/host/chat-serving/index";
import { useChatServing } from "@/lib/chats/chat-serving-witness";
import {
  chatTileSessionStillServes,
  useChatTileSessionBinding,
  useExistingChatSessionClosure,
  type ChatSessionClosure,
  type CopyOwnerRead,
  useChatHostCannotOpen,
  useExistingChatSessionHandle,
  useTileSessionAddress,
  useChatSessionHandle,
  useOwnerProbeStoreRefusal,
  useOwnerStreamVerdict,
  usePoolChatLeaseTakenOver,
} from "@/lib/registries/chat-session-registry";
import {
  readChatPowers,
  usePublishedChatSetAside,
} from "@/lib/bots-in-tasks/use-chat-powers";
import { useSetAsideChat } from "@/lib/bots-in-tasks/use-set-aside-chat";
import {
  useAdmittedChatOpenMember,
  useChatOpenExpectation,
  useConfirmedChatOpenMember,
  QualifiedPublishedCopyContext,
  type ChatOpenExpectationEntry,
} from "@/lib/chats/chat-open-expectations";
import { useReconfirmedAddressOwner } from "@/hooks/agent/use-agent-reference-query";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import { readProcessHostRpcTierPlan } from "@traycer-clients/shared/host-client/host-rpc-routing";
import type { HostRpcRegistry } from "@/lib/host";
import { useCloseRefusedAddressOpen } from "@/components/chat/use-close-refused-address-open";
import { useChatTileCopySurface } from "@/lib/chats/chat-tile-surface-owner";
import { SubstitutedChatOccurrenceContext } from "../renderers/use-chat-tile-load-wait";
import { PublishedCloneListingContext } from "../renderers/published-clone-listing-context";
import { isRemoteHostDirectoryEntry } from "@traycer-clients/shared/host-client/remote-fetcher";
import { useTileBodyVisible } from "@/components/epic-canvas/hooks/use-tile-body-visible";
import {
  isDocumentVisible,
  subscribeDocumentVisibility,
} from "@/lib/dom/document-visibility";
import { useHoldStartedRemoteSession } from "@/hooks/host/use-hold-nobody-signed-in-session";
import { useHostDirectoryEntry } from "@/hooks/host/use-host-directory-entry";
import { useHostRefusesEpicStore } from "@/hooks/chats/use-host-refuses-epic-store";
import {
  cloudChatListAuthorizesRecordSweep,
  useCloudChatHasCloudAuthorization,
  useCloudChatList,
} from "@/hooks/chats/use-cloud-chat-queries";
import {
  cloudRowIsViewersOwn,
  cloudRowKeepsChatTileLive,
} from "@/lib/chats/unified-chat-list";
import type { CloudChatSummary } from "@traycer/protocol/host/epic/cloud-chat";
import {
  PaneActivationFocusIntentContext,
  registerHostedPaneActivationClaim,
  usePaneActivationOwnership,
} from "@/components/epic-canvas/pane-activation";
import { cn } from "@/lib/utils";
import {
  epicTerminalUiIdentityKey,
  hasTerminalPendingCreate,
} from "@/lib/terminals/pending-create-identity";
import {
  useEpicCanvasStore,
  useIsActivePane,
  usePaneTabRefs,
} from "@/stores/epics/canvas/store";
import { useMergedPaneTabRefs } from "@/stores/epics/canvas/canvas-selectors";
import { useMobileTaskPanelStore } from "@/stores/layout/mobile-task-panel-store";
import {
  useEpicTabInTopLevelSplit,
  usesModalTaskPanel,
} from "@/stores/tabs/tab-split-mode";
import { PaneEmphasis } from "@/components/epic-canvas/canvas/pane-emphasis";
import { PaneOpener } from "@/components/epic-canvas/canvas/pane-opener";
import {
  useEpicArtifact,
  useEpicChatRetraction,
  useEpicPermissionRole,
  useEpicSnapshotLoaded,
  type EpicArtifactProjection,
  type EpicChatProjection,
} from "@/lib/epic-selectors";
import { EpicNodeTile } from "@/components/epic-canvas/renderers/epic-node-tile";
import { MobileDrawerVisibleTilePaintReporter } from "@/components/layout/shell/mobile-drawer-history-gate";
import { PaneDropZone } from "@/components/epic-canvas/dnd/pane-drop-zone";
import {
  concealsWithoutCollapsing,
  useMountedPaneTabs,
} from "@/components/epic-canvas/canvas/use-mounted-pane-tabs";
import {
  PaneFocusProbeContext,
  usePaneFocusProbe,
  usePaneVisible,
} from "@/components/epic-tabs/pane-visibility-context";
import { TabBodySelectedContext } from "@/components/epic-canvas/canvas/tab-body-selected-context";
import type {
  EpicCanvasTileRef,
  EpicNodeRef,
  PublishedChatTileRef,
  SplitDirection,
  TileLayoutNode,
  TilePane,
} from "@/stores/epics/canvas/types";
import { WORKSPACE_FILE_TAB_KIND } from "@/stores/epics/canvas/types";
import { isHostAuthoritativeRef } from "@/stores/epics/canvas/canvas-selectors";
import { isTileRefRecordBacked } from "@/stores/epics/canvas/tile-schema";
import { isWorkspaceFileRef } from "@/stores/epics/canvas/types";
import { requestFileTreeReveal } from "@/stores/file-tree/file-tree-reveal-store";
import { requestSidebarNodeReveal } from "@/stores/epics/sidebar-node-reveal-store";
import {
  collectPanes,
  resolveActivePaneTab,
} from "@/stores/epics/canvas/tile-tree";
import { surfaceOwnerFor } from "@/components/epic-canvas/surface-host/surface-owner";
import { TileSurfaceSlot } from "@/components/epic-canvas/surface-host/tile-surface-slot";
import { reportChatRemoteDeletionState } from "@/components/epic-canvas/surface-host/remote-deleted-chat-registry";
import { resolveHostedTileOwnership } from "@/components/epic-canvas/surface-host/hosted-tile-resolver";
import { HOSTED_TILE_RECORD_SELECTOR } from "@/components/epic-canvas/surface-host/hosted-tile-dom";
import {
  TILE_KIND_BROWSER_SESSION,
  TILE_KIND_GIT_DIFF,
  TILE_KIND_PR_DETAIL,
  TILE_KIND_PR_DIFF,
  TILE_KIND_SIMULATOR,
} from "@/stores/epics/canvas/tile-kinds";
import { BotAvatarMenu } from "@/components/task-bots/bot-avatar-menu";
import {
  OpenTaskPanelButton,
  TabStrip,
  type MergedTabStripState,
  type TabStripProps,
} from "@/components/epic-canvas/canvas/tab-strip";
import { useChatGoneFact } from "@/hooks/chats/use-chat-lookups";
import { useMaybeOpenEpicHandle } from "@/providers/use-open-epic-handle";
import {
  chatFactClosesTab,
  type ChatGoneFact,
} from "@/lib/chats/ensure-chats-held";
import type { OpenEpicStoreHandle } from "@/stores/epics/open-epic/store";
import {
  revealChatInTaskPanel,
  revealedPanelRowOf,
} from "@/components/task-bots/task-panel/task-panel-reveal";
import { useRenameCanvasTab } from "@/components/epic-canvas/canvas/use-rename-canvas-tab";
import { useLeftPanelStore } from "@/stores/epics/left-panel-store";
import { type RailPanelId } from "@/lib/left-panel-ids";
import { isEditableRole } from "@/lib/epic-permissions";
import { useEpicNestedFocusNavigation } from "@/hooks/epic/use-epic-nested-focus-navigation";
import { prDetailTileId } from "@/lib/pr/pr-detail-tile";
import { useChatTitleKind } from "@/lib/bots-in-tasks/use-chat-title-kind";

interface TabGroupViewProps {
  readonly epicId: string;
  readonly tabId: string;
  readonly pane: TilePane;
}

function positionFor(
  axis: SplitDirection,
  leading: boolean,
): "left" | "right" | "top" | "bottom" {
  if (axis === "horizontal") return leading ? "left" : "right";
  return leading ? "top" : "bottom";
}

function panelIdForTabType(tabType: EpicCanvasTileRef["type"]): RailPanelId {
  // A terminal's row is with the task's terminals, under Open.
  if (tabType === "terminal") {
    return "terminals";
  }
  if (tabType === TILE_KIND_GIT_DIFF) return "git-diff";
  if (tabType === WORKSPACE_FILE_TAB_KIND) return "file-tree";
  if (tabType === TILE_KIND_PR_DETAIL) return "pull-requests";
  if (tabType === TILE_KIND_PR_DIFF) return "pull-requests";
  if (tabType === TILE_KIND_BROWSER_SESSION) return "browsers";
  if (tabType === TILE_KIND_SIMULATOR) return "simulators";
  return "artifacts";
}

function sidebarRevealNodeIdForTab(tab: EpicCanvasTileRef): string | null {
  if (isTileRefRecordBacked(tab)) return tab.id;
  switch (tab.type) {
    case TILE_KIND_BROWSER_SESSION:
      return tab.pending === undefined ? browserSessionTileId(tab) : null;
    case "terminal":
      return epicTerminalUiIdentityKey("session", tab.hostId, tab.id);
    case TILE_KIND_PR_DETAIL:
    case TILE_KIND_PR_DIFF:
      return prDetailTileId({
        hostId: tab.hostId,
        githubHost: tab.githubHost,
        owner: tab.owner,
        repo: tab.repo,
        prNumber: tab.prNumber,
      });
    case TILE_KIND_GIT_DIFF:
      return tab.diff.kind === "file" ? tab.id : null;
    case TILE_KIND_SIMULATOR:
      return tab.id;
    default:
      return null;
  }
}

/**
 * Renders one VS Code-style tab group (a tree pane): tab strip on top, body
 * for the active tab below. Owns the body-edge DnD: drops on body edges
 * split the pane; drops on body center add the tab to this pane.
 *
 * Memoized: `pane` identity is structurally shared by the tree ops, so a
 * mutation elsewhere in the canvas leaves this view's props identity-equal
 * and it bails out entirely. Tab payloads are subscribed per-pane via
 * `usePaneTabRefs`.
 */
export const TabGroupView = memo(function TabGroupView(
  props: TabGroupViewProps,
) {
  const { epicId, tabId, pane } = props;
  const presentation = use(EpicSessionPresentationContext);
  const readOnly =
    presentation?.kind === "establishing" || presentation?.kind === "failed";
  const tabs = usePaneTabRefs(tabId, pane);
  const navigateNested = useEpicNestedFocusNavigation();
  const prepareSetActiveTileTabFocusTarget = useEpicCanvasStore(
    (s) => s.prepareSetActiveTileTabFocusTarget,
  );
  const prepareSetActiveTilePaneFocusTarget = useEpicCanvasStore(
    (s) => s.prepareSetActiveTilePaneFocusTarget,
  );
  const prepareCloseCanvasTabFocusTarget = useEpicCanvasStore(
    (s) => s.prepareCloseCanvasTabFocusTarget,
  );
  const prepareCloseCanvasPaneFocusTarget = useEpicCanvasStore(
    (s) => s.prepareCloseCanvasPaneFocusTarget,
  );
  const prepareCloseOtherCanvasTabsFocusTarget = useEpicCanvasStore(
    (s) => s.prepareCloseOtherCanvasTabsFocusTarget,
  );
  const prepareCloseRightCanvasTabsFocusTarget = useEpicCanvasStore(
    (s) => s.prepareCloseRightCanvasTabsFocusTarget,
  );
  const prepareCloseAllCanvasTabsFocusTarget = useEpicCanvasStore(
    (s) => s.prepareCloseAllCanvasTabsFocusTarget,
  );
  const promotePreviewInTab = useEpicCanvasStore((s) => s.promotePreviewInTab);
  const prepareSplitPaneEmptyFocusTarget = useEpicCanvasStore(
    (s) => s.prepareSplitPaneEmptyFocusTarget,
  );
  const prepareSplitPaneWithTabFocusTarget = useEpicCanvasStore(
    (s) => s.prepareSplitPaneWithTabFocusTarget,
  );
  const prepareOpenBlankTabInPaneFocusTarget = useEpicCanvasStore(
    (s) => s.prepareOpenBlankTabInPaneFocusTarget,
  );
  const setActivePanelIdAndExpand = useLeftPanelStore(
    (s) => s.setActivePanelIdAndExpand,
  );
  const epicHandle = useMaybeOpenEpicHandle();
  const renameTab = useRenameCanvasTab(epicId, tabId);
  const permissionRole = useEpicPermissionRole();
  const canRenameTabs = isEditableRole(permissionRole);

  // Per-pane boolean (not the raw `activePaneId`) so switching the active
  // pane re-renders only the two panes whose active state flips, not all of
  // them. See `makeSelectIsActivePane`.
  const globallyActive = useIsActivePane(tabId, pane.id);
  // Whether the canvas root is a group - i.e. more than one pane exists.
  const canvasIsSplit = useEpicCanvasStore(
    (s) => s.canvasByTabId[tabId]?.root?.kind === "group",
  );
  const taskPane = pane.role === "bots" || pane.role === "threads";
  // Hide the strip only for a lone, empty root pane - there is nothing to
  // act on. Every other pane keeps its strip with the split + close
  // buttons; an empty pane inside a split still needs them. A fixed pane
  // offers neither tabs nor a place to drop one.
  const fixed = pane.fixed === true;
  const showTabStrip =
    !fixed && (pane.tabInstanceIds.length > 0 || canvasIsSplit);

  const handleSelectTab = useCallback(
    (groupId: string, tileTabId: string) => {
      notePersonTileOpening(tileTabId);
      navigateNested(
        epicId,
        tabId,
        () => prepareSetActiveTileTabFocusTarget(tabId, groupId, tileTabId),
        "user",
      );
    },
    [epicId, navigateNested, prepareSetActiveTileTabFocusTarget, tabId],
  );

  const closeTiles = useCallback(
    (
      closing: readonly string[],
      prepareClose: () => NestedFocusTarget | null,
    ) => {
      if (mayCloseTiles(tabId, closing))
        navigateNested(epicId, tabId, prepareClose, "user");
    },
    [epicId, navigateNested, tabId],
  );

  const handleCloseTab = useCallback(
    (groupId: string, tileTabId: string) => {
      closeTiles([tileTabId], () =>
        prepareCloseCanvasTabFocusTarget(tabId, groupId, tileTabId),
      );
    },
    [closeTiles, prepareCloseCanvasTabFocusTarget, tabId],
  );

  const handlePromotePreview = useCallback(
    (groupId: string) => {
      promotePreviewInTab(tabId, groupId);
    },
    [promotePreviewInTab, tabId],
  );

  const handleSplit = useCallback(
    (groupId: string, direction: SplitDirection) => {
      // The new empty pane self-renders the inline opener (PaneOpener); no
      // explicit trigger needed.
      navigateNested(
        epicId,
        tabId,
        () => prepareSplitPaneEmptyFocusTarget(tabId, groupId, direction),
        "user",
      );
    },
    [epicId, navigateNested, prepareSplitPaneEmptyFocusTarget, tabId],
  );

  const handleCloseGroup = useCallback(
    (groupId: string) => {
      closeTiles(pane.tabInstanceIds, () =>
        prepareCloseCanvasPaneFocusTarget(tabId, groupId),
      );
    },
    [closeTiles, pane.tabInstanceIds, prepareCloseCanvasPaneFocusTarget, tabId],
  );

  const handleOpenBlankTab = useCallback(
    (groupId: string) => {
      navigateNested(
        epicId,
        tabId,
        () => prepareOpenBlankTabInPaneFocusTarget(tabId, groupId),
        "user",
      );
      requestPaneOpenerFocus(tabId, groupId);
    },
    [epicId, navigateNested, prepareOpenBlankTabInPaneFocusTarget, tabId],
  );

  const activatePane = useCallback(() => {
    if (globallyActive) return;
    navigateNested(
      epicId,
      tabId,
      () => prepareSetActiveTilePaneFocusTarget(tabId, pane.id),
      "user",
    );
  }, [
    epicId,
    globallyActive,
    navigateNested,
    pane.id,
    prepareSetActiveTilePaneFocusTarget,
    tabId,
  ]);
  const paneRootRef = useRef<HTMLDivElement | null>(null);
  const paneActivation = usePaneActivationOwnership({
    active: globallyActive,
    activate: activatePane,
  });
  const { claimFocus, claimPointerDown } = paneActivation;
  const parentPaneFocusProbe = usePaneFocusProbe();
  const isPaneFocused = useCallback(
    () =>
      parentPaneFocusProbe() && paneRootRef.current?.dataset.active === "true",
    [parentPaneFocusProbe],
  );

  useLayoutEffect(
    () =>
      registerHostedPaneActivationClaim(tabId, pane.id, {
        claimFocus,
        claimPointerDown,
      }),
    [claimFocus, claimPointerDown, pane.id, tabId],
  );

  useEffect(() => {
    const claimHostedFocus = (event: globalThis.FocusEvent): void => {
      const { target } = event;
      if (!(target instanceof Element)) return;
      const ownership = resolveHostedTileOwnership(target);
      if (ownership?.paneId !== pane.id) return;
      claimFocus({
        defaultPrevented: event.defaultPrevented,
        scope: target.closest(HOSTED_TILE_RECORD_SELECTOR),
        target,
      });
    };
    // Hosted records are physical siblings of the pane root, so its React
    // focus capture handler cannot see them. Pointer claims are dispatched
    // from the surface plane's capture handler; focus keeps this document
    // bridge because focus ownership has no gesture-ordering dependency.
    document.addEventListener("focusin", claimHostedFocus);
    return () => {
      document.removeEventListener("focusin", claimHostedFocus);
    };
  }, [claimFocus, pane.id]);
  const handleSplitFromMenu = useCallback(
    (
      groupId: string,
      tileTabId: string,
      axis: SplitDirection,
      leading: boolean,
    ) => {
      const position = positionFor(axis, leading);
      if (!pane.tabInstanceIds.includes(tileTabId)) return;
      navigateNested(
        epicId,
        tabId,
        () =>
          prepareSplitPaneWithTabFocusTarget(tabId, {
            sourcePaneId: groupId,
            tabId: tileTabId,
            targetPaneId: groupId,
            position,
          }),
        "user",
      );
    },
    [
      epicId,
      navigateNested,
      prepareSplitPaneWithTabFocusTarget,
      tabId,
      pane.tabInstanceIds,
    ],
  );

  const handleRevealInSidebar = useCallback(
    (tab: EpicCanvasTileRef) => {
      // The Chats / Artifacts trees light their active row on their own; the
      // workspace file tree cannot - its rows are lazily covered and the
      // panel may be showing another workspace - so it is TOLD which file to
      // show. Written BEFORE the panel switch so a panel that mounts on the
      // switch reads the request on its first render.
      if (isWorkspaceFileRef(tab)) {
        requestFileTreeReveal(tabId, {
          hostId: tab.hostId,
          workspacePath: tab.workspacePath,
          filePath: tab.filePath,
        });
      }
      const chatRow = revealedPanelRowOf(tab);
      if (chatRow !== null) {
        if (epicHandle !== null) {
          revealChatInTaskPanel(epicHandle, tabId, chatRow);
        }
        return;
      }
      const sidebarNodeId = sidebarRevealNodeIdForTab(tab);
      if (sidebarNodeId !== null) {
        requestSidebarNodeReveal(tabId, sidebarNodeId);
      }
      const targetPanelId = panelIdForTabType(tab.type);
      if (usesModalTaskPanel(tabId)) {
        useLeftPanelStore.getState().setActivePanelId(tabId, targetPanelId);
        useMobileTaskPanelStore.getState().setOpen(tabId, true);
        return;
      }
      setActivePanelIdAndExpand(tabId, targetPanelId);
    },
    [epicHandle, setActivePanelIdAndExpand, tabId],
  );

  const menuHandlers = useMemo<TabStripProps["menuHandlers"]>(
    () => ({
      onClose: handleCloseTab,
      onCloseOthers: (gid, tid) =>
        closeTiles(
          pane.tabInstanceIds.filter((id) => id !== tid),
          () => prepareCloseOtherCanvasTabsFocusTarget(tabId, gid, tid),
        ),
      onCloseRight: (gid, tid) =>
        closeTiles(
          pane.tabInstanceIds.slice(pane.tabInstanceIds.indexOf(tid) + 1),
          () => prepareCloseRightCanvasTabsFocusTarget(tabId, gid, tid),
        ),
      onCloseAll: (gid) =>
        closeTiles(pane.tabInstanceIds, () =>
          prepareCloseAllCanvasTabsFocusTarget(tabId, gid),
        ),
      onSplit: handleSplitFromMenu,
      onRevealInSidebar: handleRevealInSidebar,
      onRename: renameTab,
    }),
    [
      closeTiles,
      handleCloseTab,
      handleRevealInSidebar,
      handleSplitFromMenu,
      pane.tabInstanceIds,
      prepareCloseAllCanvasTabsFocusTarget,
      prepareCloseOtherCanvasTabsFocusTarget,
      prepareCloseRightCanvasTabsFocusTarget,
      renameTab,
      tabId,
    ],
  );

  const activeTab = useMemo<EpicCanvasTileRef | null>(() => {
    if (tabs.length === 0) return null;
    const activeInstanceId = resolveActivePaneTab(
      pane.activeTabId,
      pane.tabInstanceIds,
    );
    const explicit =
      activeInstanceId === null
        ? undefined
        : tabs.find((t) => t.instanceId === activeInstanceId);
    return explicit ?? tabs[0];
  }, [pane.activeTabId, pane.tabInstanceIds, tabs]);

  const headerProps = useLandingHeader(activeTab?.instanceId, readOnly);
  return (
    <div className="relative h-full min-h-0 w-full bg-canvas">
      <PaneActivationFocusIntentContext.Provider
        value={paneActivation.focusIntent}
      >
        <PaneFocusProbeContext.Provider value={isPaneFocused}>
          <div
            ref={paneRootRef}
            data-testid="tab-group"
            data-group-id={pane.id}
            data-active={globallyActive ? "true" : "false"}
            tabIndex={-1}
            className="relative flex h-full min-h-0 w-full flex-col overflow-hidden bg-canvas"
            onFocusCapture={paneActivation.onFocusCapture}
            onPointerDownCapture={paneActivation.onPointerDownCapture}
            onPointerCancelCapture={paneActivation.onPointerCancelCapture}
          >
            {fixed ? (
              <div inert={readOnly}>
                <FixedPaneBar
                  epicId={epicId}
                  tabId={tabId}
                  chat={activeTab}
                  onOpenBlankTab={() => {
                    handleOpenBlankTab(pane.id);
                  }}
                />
              </div>
            ) : null}
            {showTabStrip ? (
              <div {...headerProps}>
                <TabStrip
                  epicId={epicId}
                  tabId={tabId}
                  groupId={pane.id}
                  onSelectTab={handleSelectTab}
                  onCloseTab={handleCloseTab}
                  onPromotePreview={handlePromotePreview}
                  onOpenBlankTab={handleOpenBlankTab}
                  canRenameTabs={canRenameTabs}
                  taskPane={taskPane}
                  menuHandlers={menuHandlers}
                  tabs={tabs}
                  activeTabId={pane.activeTabId}
                  onSplit={handleSplit}
                  onCloseGroup={handleCloseGroup}
                />
              </div>
            ) : null}
            <div
              data-testid="tab-group-body"
              className="relative flex min-h-0 flex-1 flex-col"
            >
              <FirstChatPane
                tile={activeTab}
                paneId={pane.id}
                engaged={globallyActive}
              />
              <FirstChatControls
                instanceId={activeTab?.instanceId}
                className="contents"
              >
                {activeTab === null ? (
                  <div inert={readOnly} className="flex min-h-0 flex-1">
                    <PaneOpener
                      epicId={epicId}
                      tabId={tabId}
                      groupId={pane.id}
                      active={globallyActive}
                    />
                  </div>
                ) : null}
                <PaneTabBodies
                  activeTab={activeTab}
                  epicId={epicId}
                  globallyActive={globallyActive}
                  pane={pane}
                  readOnly={readOnly}
                  tabId={tabId}
                  tabs={tabs}
                />
                {fixed ? null : (
                  <div inert={readOnly}>
                    <PaneDropZone
                      paneId={pane.id}
                      viewTabId={tabId}
                      tabCount={pane.tabInstanceIds.length}
                    />
                  </div>
                )}
              </FirstChatControls>
            </div>
          </div>
          <PaneEmphasis activeInstanceId={activeTab?.instanceId ?? null} />
        </PaneFocusProbeContext.Provider>
      </PaneActivationFocusIntentContext.Provider>
    </div>
  );
});

/**
 * Over a task's fixed chat, where another pane has its tabs: the bot's avatar
 * and, while the chat alone fills a side-by-side task, the button of the
 * task's panel. A double-click beside them opens a blank tab, as at the end of
 * a strip.
 */
export function FixedPaneBar(props: {
  readonly savedAvatar?: ReactNode;
  readonly epicId: string;
  readonly tabId: string;
  readonly chat: EpicCanvasTileRef | null;
  readonly onOpenBlankTab: () => void;
}): ReactNode {
  const { epicId, tabId, chat } = props;
  const inSideBySide = useEpicTabInTopLevelSplit(tabId);
  const alone = useEpicCanvasStore(
    (s) => s.canvasByTabId[tabId]?.root?.kind === "pane",
  );
  return (
    <div
      data-testid="fixed-pane-bar"
      className="relative flex h-12 shrink-0 items-center justify-center border-b border-canvas-border/70 bg-canvas"
      onDoubleClick={(event) => {
        if (event.target === event.currentTarget) props.onOpenBlankTab();
      }}
    >
      {props.savedAvatar}
      {props.savedAvatar === undefined && chat !== null && (
        <BotAvatarMenu epicId={epicId} tile={chat} size="lg" align="center" />
      )}
      {inSideBySide && alone ? (
        <div className="absolute inset-y-0 end-0 flex items-center px-1">
          <OpenTaskPanelButton
            onOpen={
              props.savedAvatar !== undefined
                ? undefined
                : () => {
                    useMobileTaskPanelStore.getState().setOpen(tabId, true);
                  }
            }
          />
        </div>
      ) : null}
    </div>
  );
}

interface MergedTabGroupViewProps {
  readonly epicId: string;
  readonly tabId: string;
  readonly root: TileLayoutNode;
  /** Drawn beside the task's fixed chat, which can be the active pane instead. */
  readonly besideFixed: boolean;
}

/**
 * Single-pane merged view for a task in desktop side-by-side mode: flattens
 * every open tab from every underlying pane into one tab strip and one body
 * slot, while leaving `root` and `sizesByGroupId` untouched in the store so
 * ungrouping restores the original multi-pane layout intact.
 */
export const MergedTabGroupView = memo(function MergedTabGroupView(
  props: MergedTabGroupViewProps,
) {
  const { epicId, tabId, root, besideFixed } = props;
  const presentation = use(EpicSessionPresentationContext);
  const readOnly =
    presentation?.kind === "establishing" || presentation?.kind === "failed";
  const panes = useMemo(() => collectPanes(root), [root]);
  const tabs = useMergedPaneTabRefs(tabId, panes);
  const activePaneId = useEpicCanvasStore(
    (s) => s.canvasByTabId[tabId]?.activePaneId ?? null,
  );
  const navigateNested = useEpicNestedFocusNavigation();
  const prepareSetActiveTileTabFocusTarget = useEpicCanvasStore(
    (s) => s.prepareSetActiveTileTabFocusTarget,
  );
  const prepareSetActiveTilePaneFocusTarget = useEpicCanvasStore(
    (s) => s.prepareSetActiveTilePaneFocusTarget,
  );
  const prepareCloseCanvasTabFocusTarget = useEpicCanvasStore(
    (s) => s.prepareCloseCanvasTabFocusTarget,
  );
  const prepareCloseCanvasTabsFocusTarget = useEpicCanvasStore(
    (s) => s.prepareCloseCanvasTabsFocusTarget,
  );
  const promotePreviewInTab = useEpicCanvasStore((s) => s.promotePreviewInTab);
  const prepareOpenBlankTabInPaneFocusTarget = useEpicCanvasStore(
    (s) => s.prepareOpenBlankTabInPaneFocusTarget,
  );
  const epicHandle = useMaybeOpenEpicHandle();
  const renameTab = useRenameCanvasTab(epicId, tabId);
  const permissionRole = useEpicPermissionRole();
  const canRenameTabs = isEditableRole(permissionRole);

  const { paneIdByInstanceId, indexInPaneByInstanceId, paneIds } =
    useMemo(() => {
      const byInstance = new Map<string, string>();
      const indexByInstance = new Map<string, number>();
      const ids = new Set<string>();
      for (const pane of panes) {
        ids.add(pane.id);
        pane.tabInstanceIds.forEach((instanceId, index) => {
          byInstance.set(instanceId, pane.id);
          indexByInstance.set(instanceId, index);
        });
      }
      return {
        paneIdByInstanceId: byInstance,
        indexInPaneByInstanceId: indexByInstance,
        paneIds: ids,
      };
    }, [panes]);

  const { shownPaneId, globallyActive } = useMergedActivePane(
    activePaneId,
    paneIds,
    besideFixed,
  );

  const activeSelection = useMemo(
    () =>
      resolveMergedActiveSelection(
        panes,
        tabs,
        shownPaneId,
        paneIdByInstanceId,
      ),
    [paneIdByInstanceId, panes, shownPaneId, tabs],
  );

  const anchorPane =
    activeSelection?.pane ??
    panes.find((pane) => pane.id === shownPaneId) ??
    panes[0];
  const activeTab = activeSelection?.tab ?? null;
  const activeId = activeTab?.instanceId ?? null;
  const lastPane = panes[panes.length - 1];
  const taskPane = panes.some(
    (pane) => pane.role === "bots" || pane.role === "threads",
  );

  const handleSelectTab = useCallback(
    (groupId: string, tileTabId: string) => {
      notePersonTileOpening(tileTabId);
      navigateNested(
        epicId,
        tabId,
        () => prepareSetActiveTileTabFocusTarget(tabId, groupId, tileTabId),
        "user",
      );
    },
    [epicId, navigateNested, prepareSetActiveTileTabFocusTarget, tabId],
  );

  const closeTiles = useCallback(
    (
      closing: readonly string[],
      prepareClose: () => NestedFocusTarget | null,
    ) => {
      if (mayCloseTiles(tabId, closing))
        navigateNested(epicId, tabId, prepareClose, "user");
    },
    [epicId, navigateNested, tabId],
  );

  const handleCloseTab = useCallback(
    (groupId: string, tileTabId: string) => {
      closeTiles([tileTabId], () =>
        prepareCloseCanvasTabFocusTarget(tabId, groupId, tileTabId),
      );
    },
    [closeTiles, prepareCloseCanvasTabFocusTarget, tabId],
  );

  const handlePromotePreview = useCallback(
    (groupId: string) => {
      promotePreviewInTab(tabId, groupId);
    },
    [promotePreviewInTab, tabId],
  );

  const handleOpenBlankTab = useCallback(() => {
    navigateNested(
      epicId,
      tabId,
      () => prepareOpenBlankTabInPaneFocusTarget(tabId, anchorPane.id),
      "user",
    );
    requestPaneOpenerFocus(tabId, anchorPane.id);
  }, [
    anchorPane.id,
    epicId,
    navigateNested,
    prepareOpenBlankTabInPaneFocusTarget,
    tabId,
  ]);

  const handleOpenTaskPanel = useCallback(() => {
    useMobileTaskPanelStore.getState().setOpen(tabId, true);
  }, [tabId]);

  const activateAnchorPane = useCallback(() => {
    if (activePaneId === anchorPane.id) return;
    navigateNested(
      epicId,
      tabId,
      () => prepareSetActiveTilePaneFocusTarget(tabId, anchorPane.id),
      "user",
    );
  }, [
    activePaneId,
    anchorPane.id,
    epicId,
    navigateNested,
    prepareSetActiveTilePaneFocusTarget,
    tabId,
  ]);
  const paneRootRef = useRef<HTMLDivElement | null>(null);
  const paneActivation = usePaneActivationOwnership({
    active: globallyActive,
    activate: activateAnchorPane,
  });
  const { claimFocus, claimPointerDown } = paneActivation;
  const parentPaneFocusProbe = usePaneFocusProbe();
  const isPaneFocused = useCallback(
    () =>
      parentPaneFocusProbe() &&
      (!besideFixed || paneRootRef.current?.dataset.active === "true"),
    [besideFixed, parentPaneFocusProbe],
  );

  useLayoutEffect(() => {
    const cleanups = panes.map((pane) =>
      registerHostedPaneActivationClaim(tabId, pane.id, {
        claimFocus,
        claimPointerDown,
      }),
    );
    return () => {
      for (const cleanup of cleanups) cleanup();
    };
  }, [claimFocus, claimPointerDown, panes, tabId]);

  useEffect(() => {
    const claimHostedFocus = (event: globalThis.FocusEvent): void => {
      const { target } = event;
      if (!(target instanceof Element)) return;
      const ownership = resolveHostedTileOwnership(target);
      if (ownership === null || !paneIds.has(ownership.paneId)) return;
      claimFocus({
        defaultPrevented: event.defaultPrevented,
        scope: target.closest(HOSTED_TILE_RECORD_SELECTOR),
        target,
      });
    };
    document.addEventListener("focusin", claimHostedFocus);
    return () => {
      document.removeEventListener("focusin", claimHostedFocus);
    };
  }, [claimFocus, paneIds]);

  const handleRevealInSidebar = useCallback(
    (tab: EpicCanvasTileRef) => {
      if (isWorkspaceFileRef(tab)) {
        requestFileTreeReveal(tabId, {
          hostId: tab.hostId,
          workspacePath: tab.workspacePath,
          filePath: tab.filePath,
        });
      }
      const chatRow = revealedPanelRowOf(tab);
      if (chatRow !== null) {
        if (epicHandle !== null) {
          revealChatInTaskPanel(epicHandle, tabId, chatRow);
        }
        return;
      }
      const sidebarNodeId = sidebarRevealNodeIdForTab(tab);
      if (sidebarNodeId !== null) {
        requestSidebarNodeReveal(tabId, sidebarNodeId);
      }
      useLeftPanelStore
        .getState()
        .setActivePanelId(tabId, panelIdForTabType(tab.type));
      useMobileTaskPanelStore.getState().setOpen(tabId, true);
    },
    [epicHandle, tabId],
  );

  const menuHandlers = useMemo<TabStripProps["menuHandlers"]>(
    () => ({
      onClose: handleCloseTab,
      onCloseOthers: (_gid, tid) => {
        const otherIds = tabs
          .filter((candidate) => candidate.instanceId !== tid)
          .map((candidate) => candidate.instanceId);
        if (otherIds.length === 0) return;
        closeTiles(otherIds, () =>
          prepareCloseCanvasTabsFocusTarget(tabId, otherIds),
        );
      },
      onCloseRight: (_gid, tid) => {
        const index = tabs.findIndex(
          (candidate) => candidate.instanceId === tid,
        );
        if (index === -1 || index >= tabs.length - 1) return;
        const rightIds = tabs
          .slice(index + 1)
          .map((candidate) => candidate.instanceId);
        closeTiles(rightIds, () =>
          prepareCloseCanvasTabsFocusTarget(tabId, rightIds),
        );
      },
      onCloseAll: () => {
        const allIds = tabs.map((candidate) => candidate.instanceId);
        if (allIds.length === 0) return;
        closeTiles(allIds, () =>
          prepareCloseCanvasTabsFocusTarget(tabId, allIds),
        );
      },
      onSplit: null,
      onRevealInSidebar: handleRevealInSidebar,
      onRename: renameTab,
    }),
    [
      closeTiles,
      handleCloseTab,
      handleRevealInSidebar,
      prepareCloseCanvasTabsFocusTarget,
      renameTab,
      tabId,
      tabs,
    ],
  );

  const mergedStrip = useMemo<MergedTabStripState>(
    () => ({
      paneIdByInstanceId,
      indexInPaneByInstanceId,
      activeTabId: activeId,
      endPaneId: lastPane.id,
      endPaneTabCount: lastPane.tabInstanceIds.length,
    }),
    [
      activeId,
      indexInPaneByInstanceId,
      lastPane.id,
      lastPane.tabInstanceIds.length,
      paneIdByInstanceId,
    ],
  );

  const headerProps = useLandingHeader(activeTab?.instanceId, readOnly);
  return (
    <div className="relative h-full min-h-0 w-full bg-canvas">
      <PaneActivationFocusIntentContext.Provider
        value={paneActivation.focusIntent}
      >
        <PaneFocusProbeContext.Provider value={isPaneFocused}>
          <div
            ref={paneRootRef}
            data-testid="tab-group"
            data-merged-pane="true"
            data-group-id={anchorPane.id}
            data-active={globallyActive ? "true" : "false"}
            tabIndex={-1}
            className="relative flex h-full min-h-0 w-full flex-col overflow-hidden bg-canvas"
            onFocusCapture={paneActivation.onFocusCapture}
            onPointerDownCapture={paneActivation.onPointerDownCapture}
            onPointerCancelCapture={paneActivation.onPointerCancelCapture}
          >
            <div {...headerProps}>
              <TabStrip
                epicId={epicId}
                tabId={tabId}
                groupId={anchorPane.id}
                tabs={tabs}
                activeTabId={activeId}
                onSelectTab={handleSelectTab}
                onCloseTab={handleCloseTab}
                onPromotePreview={handlePromotePreview}
                onSplit={null}
                onCloseGroup={null}
                onOpenTaskPanel={handleOpenTaskPanel}
                onOpenBlankTab={handleOpenBlankTab}
                canRenameTabs={canRenameTabs}
                taskPane={taskPane}
                merged={mergedStrip}
                menuHandlers={menuHandlers}
              />
            </div>
            <div
              data-testid="tab-group-body"
              className="relative flex min-h-0 flex-1 flex-col"
            >
              <FirstChatPane
                tile={activeTab}
                paneId={anchorPane.id}
                engaged={globallyActive}
              />
              <FirstChatControls
                instanceId={activeTab?.instanceId}
                className="contents"
              >
                {activeTab === null ? (
                  <div inert={readOnly} className="flex min-h-0 flex-1">
                    <PaneOpener
                      epicId={epicId}
                      tabId={tabId}
                      groupId={anchorPane.id}
                      active={globallyActive}
                    />
                  </div>
                ) : null}
                <PaneTabBodies
                  activeTab={activeTab}
                  epicId={epicId}
                  globallyActive={globallyActive}
                  pane={anchorPane}
                  retainedPanes={panes}
                  paneIdByInstanceId={paneIdByInstanceId}
                  readOnly={readOnly}
                  tabId={tabId}
                  tabs={tabs}
                />
                <div inert={readOnly}>
                  <PaneDropZone
                    paneId={anchorPane.id}
                    viewTabId={tabId}
                    tabCount={anchorPane.tabInstanceIds.length}
                  />
                </div>
              </FirstChatControls>
            </div>
          </div>
          <PaneEmphasis activeInstanceId={activeId} />
        </PaneFocusProbeContext.Provider>
      </PaneActivationFocusIntentContext.Provider>
    </div>
  );
});

interface PaneTabBodiesProps {
  readonly activeTab: EpicCanvasTileRef | null;
  readonly epicId: string;
  readonly globallyActive: boolean;
  readonly pane: TilePane;
  readonly retainedPanes?: ReadonlyArray<TilePane>;
  readonly paneIdByInstanceId?: ReadonlyMap<string, string>;
  readonly readOnly: boolean;
  readonly tabId: string;
  readonly tabs: ReadonlyArray<EpicCanvasTileRef>;
}

/**
 * The pane's mounted tab bodies. Its own component because the policy asks
 * whether the pane is shown, and asked in the pane it would draw the tab strip
 * in every task switch. Mounted for the pane's whole life, empty or not: the
 * policy's history of recent tabs lives here.
 */
function PaneTabBodies(props: PaneTabBodiesProps): ReactNode {
  const {
    activeTab,
    epicId,
    globallyActive,
    pane,
    retainedPanes,
    paneIdByInstanceId,
    readOnly,
    tabId,
    tabs,
  } = props;
  // Keep-alive mounting policy: pinned terminals ∪ LRU(cap 3) of recently
  // active tabs, with the active tab as the LRU head (so at most 3
  // non-terminal bodies are mounted, INCLUDING the active one), ∪ the pane's
  // retained chats; a hidden pane collapses the LRU to active-only
  // (+terminals, +chats). See use-mounted-pane-tabs.ts.
  const paneVisible = usePaneVisible();
  const mountedTabIds = useMountedPaneTabs({
    activeTabId: activeTab?.instanceId ?? null,
    pane,
    retainedPanes,
    tabs,
    paneVisible,
  });
  const mountedTabs = useMemo(
    () => tabs.filter((tab) => mountedTabIds.has(tab.instanceId)),
    [tabs, mountedTabIds],
  );
  if (activeTab === null) return null;
  return mountedTabs.map((tab) => {
    const selected = activeTab.instanceId === tab.instanceId;
    const owningPaneId = paneIdByInstanceId?.get(tab.instanceId) ?? pane.id;
    const bodyGloballyActive =
      globallyActive && (paneIdByInstanceId === undefined || selected);
    // Hidden terminals, retained chats, and HTML tabs conceal
    // via `visibility` so the concealed body keeps its box -
    // xterm needs its dimensions, a chat reflowed at zero width
    // republishes bogus item sizes, and Chromium drops an
    // iframe's scroll position under `display:none`. Hidden
    // LRU keep-alives use `display:none` so concealed heavy
    // bodies cost no layout or paint.
    const keepsBox = concealsWithoutCollapsing(tab);
    return (
      <div
        key={tab.instanceId}
        data-testid="pane-tab-layer"
        data-tab-instance-id={tab.instanceId}
        data-selected={selected ? "true" : "false"}
        tabIndex={-1}
        className={cn(
          "absolute inset-0 min-h-0",
          selected && "visible pointer-events-auto",
          !selected && keepsBox && "invisible pointer-events-none",
          !selected && !keepsBox && "hidden",
        )}
        aria-hidden={selected ? undefined : true}
        inert={readOnly ? !holdsItselfReadOnly(tab.type) : undefined}
      >
        <TabBodySelectedContext.Provider value={selected}>
          <ActiveTabBody
            activeTab={tab}
            epicId={epicId}
            groupId={owningPaneId}
            tabId={tabId}
            selected={selected}
            globallyActive={bodyGloballyActive}
          />
        </TabBodySelectedContext.Provider>
      </div>
    );
  });
}

export interface ActiveTabBodyProps {
  readonly activeTab: EpicCanvasTileRef;
  readonly epicId: string;
  readonly groupId: string;
  readonly tabId: string;
  readonly selected: boolean;
  readonly globallyActive: boolean;
}

// Mirrors `ChatSessionAccessError`'s code on the host
// (`traycer-host/src/domain/chat/chat-session-manager.ts`) - deliberately
// the SAME code for "this chat does not exist" and "you are not its owner"
// (an enumeration-oracle guard: a non-owner probing chat ids must not be
// able to tell the two apart). Matching on it here does not weaken that -
// both causes get the identical substitution below, exactly as the wire
// already refuses to distinguish them.
const CHAT_SESSION_NOT_VISIBLE_CODE = "CHAT_NOT_VISIBLE";

// A revoked chat has no recovery action.
const noopBannerAction = (): void => undefined;

/**
 * A tab may read a published transcript when its computer goes away.
 * Keep the hosted occurrence for a writer already editing here, even with
 * an empty box. Its reader can change without moving the editor or giving
 * the copy permission to send. A fresh read-only copy has no such editor.
 * The original ref still names the same chat on its own computer.
 *
 * ## Extended for a REACHABLE owner with a confirmed-absent chat
 *
 * The bound host can be perfectly reachable and still have nothing to serve
 * for this specific chat - a leased "machine" identity that never adopted
 * this chat's rows, or any other case where `chat.subscribe` genuinely
 * terminates `CHAT_NOT_VISIBLE`. There is deliberately NO separate
 * pre-check RPC for this (an existence probe distinct from the wire's own
 * collapsed signal would reopen the enumeration oracle noted above) - the
 * only source of truth is `chat.subscribe`'s own terminate, already
 * surfaced as `fatalClose` on the session store `chat-tile.tsx` creates via
 * `useChatSessionHandle`. `useExistingChatSessionClosure` peeks that
 * SAME session from here without acquiring a second one, so this is a
 * two-phase decision (render live first, substitute once the terminate
 * lands) rather than the reachability arm's upfront one - `chat-tile.tsx`
 * must attempt the open before this can possibly fire.
 *
 * ## Extended AGAIN for a SAME-host chat with no local record
 *
 * The `confirmedAbsent` arm above needs `chat-tile.tsx` to have already
 * attempted `chat.subscribe` - and at the time this arm was written
 * `chat-tile.tsx`'s own `enabled` gate was the doc record alone, so it never
 * even TRIED for a same-host tab with no local record and `fatalClose` never
 * fired for this case (the section below changed that).
 * Without this arm the tile fell through to
 * `computeIsRemoteDeleted`'s reap instead (a silent no-open, the
 * original bug report). `cloudChatRecord` reads the SAME already-fetched
 * `useCloudChatList` data `use-epic-route-synchronization.ts`'s reap
 * exemption reads (`epic.listCloudChats`'s host-side filter already
 * excludes anything this host's registry has tombstoned, so cloud presence
 * alone is trustworthy here - no local-tombstone check needed client-side).
 * `ownerUserId` comes off the cloud row instead of `liveArtifact` for this
 * arm specifically, since a chat this arm targets by definition has no
 * local projection to read it from.
 *
 * ## NARROWED for a REACHABLE same-host owner
 *
 * The arm above rested on "a same-host chat with no epic-doc record
 * is a chat this host genuinely does not hold". That equivalence was already
 * false when it landed: chat creation stopped projecting into the epic doc
 * (`chat-registry-writer.ts`) and `ChatDocEntrySweep` deletes
 * every entry whose publication it has proven, so "no doc
 * record" became the ORDINARY steady state of a healthy, owned,
 * fully-present chat. The renderer's record set is a shrinking set of
 * pre-upgrade entries converging on empty, and every chat the sweep had
 * migrated opened as the locked published copy on its own connected host -
 * no `chat.subscribe` ever dispatched, tree position and
 * rename/archive/delete affordances gone (live-found on staging
 * 2026-08-11).
 *
 * So cloud-known-and-record-less no longer substitutes on its own. It is now
 * the `ownerUserId` SOURCE for a same-host substitution, and the proof that
 * there IS a published copy to substitute with - never the trigger. The
 * triggers are:
 *
 * - the owner host is unreachable (nothing can be dialed), or
 * - `chat.subscribe` itself terminated `CHAT_NOT_VISIBLE`.
 *
 * The second is the honest absence detector for a REACHABLE owner, and it is
 * the only one there can be: there is deliberately no existence-probe RPC
 * (the enumeration-oracle guard noted above), so absence is something the
 * host SAYS, never something the client infers from its own missing
 * projection. That is why this fix has a second half in `chat-tile.tsx` -
 * its record gate has to let a cloud-known chat OPEN before any terminate
 * can be observed from here.
 *
 * The two shapes this narrowing deliberately leaves alone: a same-host chat
 * with no cloud row at all (nothing anywhere attests to it, so
 * `computeIsRemoteDeleted` still reaps it), and a same-host chat that HAS a
 * local record and still terminates `CHAT_NOT_VISIBLE` (a published copy to
 * swap it for is exactly what it does not have, so it keeps its live
 * generic-error surface).
 */
interface ChatFallbackDecision {
  readonly substitute: boolean;
  /** The banner the canvas mounts above the copy; `null` leaves it to the copy tile. */
  readonly bannerReason: ChatDeadTileBannerReason | null;
  readonly ownerUserId: string | null;
  /** Whether the copy is read through the pool. */
  readonly readsFromPool: boolean;
}

/**
 * The three substitution causes, resolved in one place and kept OUT of the
 * hook body below on purpose - `usePublishedChatFallbackRef` mixes React
 * hook calls with this decision, and folding the branching in with them is
 * what pushed its own complexity over this repo's lint ceiling. Pure
 * function, easy to reason about (and test) independently of the hooks that
 * feed it.
 */
function resolveChatFallbackDecision(args: {
  readonly isChat: boolean;
  readonly isSameHost: boolean;
  readonly hostUnreachable: boolean;
  /** The pool can answer a published-chat read. */
  readonly poolReady: boolean;
  readonly confirmedAbsent: boolean;
  /**
   * The serving pool cannot stream this chat. Read the copy on the same peer.
   */
  readonly poolCopy: boolean;
  readonly poolCopyOwnerUserId: string | null;
  readonly cloudChatOwnerUserId: string | null;
  readonly liveArtifactOwnerUserId: string | null;
  readonly openedOwnerUserId: string | null;
  readonly ownerRefusesStore: boolean;
  readonly holdingPoolRead: boolean;
}): ChatFallbackDecision {
  // A published copy exists for this chat and it is the viewer's own (the
  // caller only resolves this row for a same-host chat with no local record -
  // see `wantsCloudChatFallback`). Necessary for a same-host substitution,
  // never sufficient: post-sweep this is the steady state of a healthy
  // chat, not evidence of absence.
  const sameHostCloudCopyAvailable = args.cloudChatOwnerUserId !== null;
  // The two honest absence causes, shared by both host arms. `hostUnreachable`
  // is upfront; `confirmedAbsent` is the host's own `CHAT_NOT_VISIBLE`
  // terminate, which lands only after `chat-tile.tsx` has attempted the open.
  const absent = args.hostUnreachable || args.confirmedAbsent;
  // Same-host needs the copy in hand as well - a same-host chat with no cloud
  // fallback is a genuine local error, not a substitutable one (the earlier
  // rule, preserved). Cross-host keeps deriving its owner from the projection
  // or the ref, so it does not need the row.
  const sameHostFallback =
    args.isSameHost && sameHostCloudCopyAvailable && absent;
  const crossHostFallback = !args.isSameHost && absent;
  const ownerUserId =
    args.openedOwnerUserId ??
    args.liveArtifactOwnerUserId ??
    args.cloudChatOwnerUserId;
  if (args.isChat && args.poolCopy) {
    return {
      substitute: true,
      bannerReason: null,
      ownerUserId: args.poolCopyOwnerUserId,
      readsFromPool: true,
    };
  }
  if (args.isChat && args.ownerRefusesStore && !args.holdingPoolRead) {
    return {
      substitute: true,
      bannerReason: null,
      ownerUserId,
      readsFromPool: false,
    };
  }
  const substitute = args.isChat && (crossHostFallback || sameHostFallback);
  const bannerReason = substitutionBannerReason({
    hostUnreachable: args.hostUnreachable,
    isSameHost: args.isSameHost,
  });
  // The owner cannot answer; a ready pool can serve the published copy even
  // after a computer takes over the app.
  const readsFromPool = substitute && args.hostUnreachable && args.poolReady;
  return { substitute, bannerReason, ownerUserId, readsFromPool };
}

/**
 * The banner the canvas itself mounts above a substituted copy, or `null`.
 *
 * The published-chat tile under the substitution already reads the owner's
 * reachability for its own footer, and draws the unreachable-owner banner
 * from that same read - so for an unreachable
 * host the canvas draws nothing, or the reader gets the sentence twice with
 * two Clone buttons. Unreachability outranks a `CHAT_NOT_VISIBLE` terminate
 * on purpose: the terminate is a fact from an earlier moment, reachability is
 * the state right now, and a reader whose host has since gone away needs the
 * host sentence, not a report about a subscribe that is no longer possible.
 *
 * What the canvas alone knows is that a REACHABLE host answered "not here",
 * and whose machine spoke: a host that says so about ITSELF is reporting a
 * missing chat, not a device the reader has to go wake - picking the wrong
 * sentence there is how this surface came to name a healthy local machine as
 * unreachable on 2026-08-11.
 */
function substitutionBannerReason(input: {
  readonly hostUnreachable: boolean;
  readonly isSameHost: boolean;
}): ChatDeadTileBannerReason | null {
  if (input.hostUnreachable) return null;
  return input.isSameHost ? "chat-not-on-this-host" : "chat-not-visible";
}

/**
 * What the server says of a chat tab, read (and so retained) at canvas altitude
 * as well as in `chat-tile.tsx`, because a substitution unmounts that tile.
 */
function useChatTabServing(
  activeTab: EpicCanvasTileRef,
  epicId: string,
): {
  readonly hostUnreachable: boolean;
  readonly catchingUp: ChatCatchingUpReason | null;
  readonly witnessOwnerHostId: string | null;
} {
  const isChat = activeTab.type === "chat";
  const hostId = isChat ? activeTab.hostId : UNKNOWN_HOST_PLACEHOLDER;
  const serving = useChatServing({ hostId, epicId, chatId: activeTab.id });
  const reachability = useHostReachability(hostId);
  return {
    hostUnreachable: reachability.status === "unreachable",
    catchingUp: serving?.state === "catching-up" ? serving.catchingUp : null,
    witnessOwnerHostId: isChat ? (serving?.ownerHostId ?? null) : null,
  };
}

interface ScopedPoolChatFallback {
  readonly managed: boolean;
  readonly ownerUserId: string | null;
  readonly ownerState: ChatPeerState;
  readonly ownerRefusesStore: boolean;
  readonly confirmedToken: string | null;
}

function useReadyPoolChatHandshake(
  enabled: boolean,
  viewer: string | null,
): {
  readonly context: RequestContext | null | undefined;
  readonly handshake: PoolChatStreamHandshake | null;
} {
  const entry = useHostDirectoryEntry(enabled ? POOL_HOST_ID : null);
  const binding = useHostBinding();
  const pool =
    enabled && entry !== null && isPoolHostDirectoryEntry(entry) ? entry : null;
  const client =
    pool === null || viewer === null ? null : (binding?.hostClient ?? null);
  const context = useSyncExternalStore(
    useCallback(
      (listener: () => void) =>
        client === null || client.getRequestContext() === null
          ? () => undefined
          : client.onChange(listener),
      [client],
    ),
    () => client?.getRequestContext(),
    () => undefined,
  );
  const canRead =
    pool !== null &&
    context?.identity.userId === viewer &&
    !context.credentials.isReleased;
  const handshake = useSyncExternalStore(
    useCallback(
      (listener: () => void) =>
        canRead ? subscribeRemoteSessionReadiness(listener) : () => undefined,
      [canRead],
    ),
    () =>
      canRead
        ? readReadyDurablePoolHandshake(
            pool,
            context.identity.userId,
            context.credentials,
          )
        : null,
    () => null,
  );
  return { context, handshake };
}

interface PoolCopyEpisode {
  readonly id: number;
  readonly context: RequestContext | null;
  readonly evidence: PoolChatCopyRefusal;
}

interface PoolFallbackState {
  readonly scope: string;
  readonly lastEpisodeId: number;
  readonly episode: PoolCopyEpisode | null;
  readonly live: "owner" | PoolChatStreamHandshake | null;
}

function advancePoolCopyEpisode(args: {
  readonly nextId: number;
  readonly episode: PoolCopyEpisode | null;
  readonly context: RequestContext | null;
  readonly refusal: PoolChatCopyRefusal | null;
  readonly unsupported: PoolChatStreamHandshake | null;
}): PoolCopyEpisode | null {
  const { episode, context, refusal, unsupported } = args;
  const evidence =
    refusal ??
    (unsupported === null || episode?.evidence.handshake === unsupported
      ? (episode?.evidence ?? null)
      : { handshake: unsupported });
  if (evidence === null || episode?.evidence === evidence) return episode;
  return episode === null
    ? { id: args.nextId, context, evidence }
    : { ...episode, evidence };
}

function useRetryPoolChatOnFreshHandshake(
  handle: ChatSessionStoreHandle | null,
  candidate: PoolChatStreamHandshake | null,
  setAsideNow: () => boolean,
): void {
  const lastAttempt = useRef<{
    readonly handle: ChatSessionStoreHandle;
    readonly handshake: PoolChatStreamHandshake;
  } | null>(null);
  useEffect(() => {
    if (handle === null || candidate === null) return;
    const state = handle.store.getState();
    if (state.poolStreamHandshake === candidate) return;
    const prior = lastAttempt.current;
    if (prior?.handle === handle && prior.handshake === candidate) return;
    // A chat set aside reads nothing: its refused reader is not reopened.
    if (setAsideNow()) return;
    lastAttempt.current = { handle, handshake: candidate };
    try {
      state.retryPoolStream(candidate);
    } catch (error) {
      console.error("Could not reopen the pool chat stream", error);
    }
  }, [handle, candidate, setAsideNow]);
}

function boundPoolHandle(
  handle: ChatSessionStoreHandle | null,
  viewer: string | null,
  ownerUserId: string | null,
): ChatSessionStoreHandle | null {
  return handle?.servingHostId === POOL_HOST_ID &&
    handle.userId === viewer &&
    (handle.poolOwnerUserId ?? null) === ownerUserId
    ? handle
    : null;
}

function unsupportedPoolHandshake(
  handle: ChatSessionStoreHandle | null,
  handshake: PoolChatStreamHandshake | null,
): PoolChatStreamHandshake | null {
  if (handle !== null || handshake === null) return null;
  return poolChatSupportsWindows(handshake) ? null : handshake;
}

function useObservedPoolChat(args: {
  readonly epicId: string;
  readonly activeTab: EpicCanvasTileRef;
  readonly hostId: string | null;
  readonly scoped: ScopedPoolChatFallback;
  readonly viewer: string | null;
}): {
  readonly poolHandle: ChatSessionStoreHandle | null;
  readonly refusal: PoolChatCopyRefusal | null;
  readonly opened: PoolChatStreamHandshake | null;
  readonly identityMismatch: boolean;
  readonly hasTranscript: boolean;
} {
  const { epicId, activeTab, hostId, scoped, viewer } = args;
  const address =
    scoped.ownerUserId !== null
      ? { chatId: activeTab.id, tileInstanceId: activeTab.instanceId }
      : activeTab.id;
  const handle = useExistingChatSessionHandle(epicId, address, hostId);
  const candidate = boundPoolHandle(handle, viewer, scoped.ownerUserId);
  const poolHandle =
    candidate !== null &&
    hostId !== null &&
    (scoped.confirmedToken === null ||
      chatTileSessionStillServes({
        epicId,
        address,
        hostId,
        handle: candidate,
        expectationToken: scoped.confirmedToken,
      }))
      ? candidate
      : null;
  const subscribeToPool = useCallback(
    (listener: () => void) =>
      poolHandle?.store.subscribe(listener) ?? (() => undefined),
    [poolHandle],
  );
  const refusal = useSyncExternalStore(
    subscribeToPool,
    () => poolHandle?.store.getState().poolCopyRefusal ?? null,
    () => null,
  );
  const opened = useSyncExternalStore(
    subscribeToPool,
    () => {
      const state = poolHandle?.store.getState();
      return state?.connectionStatus === "open"
        ? state.poolStreamHandshake
        : null;
    },
    () => null,
  );
  const transcript = useSyncExternalStore(
    subscribeToPool,
    () => {
      const state = poolHandle?.store.getState();
      if (state?.poolChatIdentityMismatch === true) return "mismatch";
      return state?.snapshotLoaded === true ? "loaded" : "waiting";
    },
    () => "waiting",
  );
  return {
    poolHandle,
    refusal,
    opened,
    identityMismatch: transcript === "mismatch",
    hasTranscript: transcript === "loaded",
  };
}

function hasPoolCopyEpisode(state: PoolFallbackState | null): boolean {
  return state !== null && state.episode !== null;
}

function selectPoolCopyRoute(args: {
  readonly scoped: ScopedPoolChatFallback;
  readonly prior: PoolFallbackState | null;
  readonly observesPool: boolean;
  readonly ownerProven: boolean;
  readonly poolHandle: ChatSessionStoreHandle | null;
  readonly keepsOwner: boolean;
}): { readonly ownerWon: boolean; readonly readsPool: boolean } {
  const { scoped, prior, observesPool, ownerProven, poolHandle } = args;
  if (!observesPool || args.keepsOwner)
    return { ownerWon: false, readsPool: false };
  // A connecting lease can start the initial pool route. Once the owner has
  // served, its reconnect stays on that route until the owner goes away.
  const routedToPool =
    scoped.ownerState === "offline" ||
    scoped.ownerState === "dropped" ||
    (scoped.ownerState === "connecting" && prior?.live !== "owner");
  const ownerWon = ownerProven || (!routedToPool && prior?.live === "owner");
  return {
    ownerWon,
    readsPool:
      !ownerWon &&
      (routedToPool || poolHandle !== null || hasPoolCopyEpisode(prior)),
  };
}

function selectPoolCopyEpisode(args: {
  readonly readsPool: boolean;
  readonly prior: PoolCopyEpisode | null;
  readonly nextId: number;
  readonly context: RequestContext | null | undefined;
  readonly handshake: PoolChatStreamHandshake | null;
  readonly refusal: PoolChatCopyRefusal | null;
  readonly opened: PoolChatStreamHandshake | null;
  readonly poolHandle: ChatSessionStoreHandle | null;
}): {
  readonly episode: PoolCopyEpisode | null;
  readonly replacementOpened: PoolChatStreamHandshake | null;
} {
  const { prior, context, handshake, refusal, opened, poolHandle } = args;
  if (!args.readsPool) return { episode: null, replacementOpened: null };
  // A directory can momentarily lose the pool row during a refresh. A missing
  // lookup does not change the episode's auth scope.
  const episodeContext =
    context === undefined ? (prior?.context ?? null) : context;
  const retained = prior?.context === episodeContext ? prior : null;
  if (
    retained !== null &&
    handshake === opened &&
    freshPoolChatStreamHandshake(handshake, retained.evidence)
  ) {
    return { episode: null, replacementOpened: handshake };
  }
  return {
    episode: advancePoolCopyEpisode({
      nextId: args.nextId,
      episode: retained,
      context: episodeContext,
      refusal:
        retained !== prior && prior?.evidence === refusal ? null : refusal,
      unsupported: unsupportedPoolHandshake(poolHandle, handshake),
    }),
    replacementOpened: null,
  };
}

function selectPoolHandoff(args: {
  readonly readsPool: boolean;
  readonly managed: boolean;
  readonly episode: PoolCopyEpisode | null;
  readonly replacementOpened: PoolChatStreamHandshake | null;
  readonly priorLive: PoolFallbackState["live"];
}): PoolChatStreamHandshake | null {
  if (!args.managed || !args.readsPool || args.episode !== null) return null;
  return (
    args.replacementOpened ??
    (args.priorLive === "owner" ? null : args.priorLive)
  );
}

function setPoolFallbackPresentation(
  prior: PoolFallbackState | null,
  scope: string,
  episode: PoolCopyEpisode | null,
  live: PoolFallbackState["live"],
): PoolFallbackState | null {
  if (prior === null && episode === null && live === null) return null;
  if (
    prior?.scope === scope &&
    prior.episode === episode &&
    prior.live === live
  )
    return prior;
  return {
    scope,
    lastEpisodeId: episode?.id ?? prior?.lastEpisodeId ?? 0,
    episode,
    live,
  };
}

interface PoolCopyFallbackOptions {
  readonly activeTab: EpicCanvasTileRef;
  readonly epicId: string;
  readonly scoped: ScopedPoolChatFallback;
  readonly copyOwnerUserId: string | null;
  readonly admission: PoolCopyAdmission;
}

function observesPoolCopy(
  args: PoolCopyFallbackOptions,
  prior: PoolFallbackState | null,
): boolean {
  const { scoped, admission } = args;
  return (
    scoped.managed &&
    (admission === "open" ||
      admission === "index-closed" ||
      (admission === "unconfirmed" && hasPoolCopyEpisode(prior)))
  );
}

/**
 * Whether a chat's running host cannot open it now and the cloud refused its
 * copy: the tile stays with the host, which goes on trying.
 */
function useKeepsOwnerWithoutCopy(input: {
  readonly chat: {
    readonly epicId: string;
    readonly chatId: string;
    readonly hostId: string | null;
  };
  readonly ownerState: ChatPeerState;
  readonly refusal: PoolChatCopyRefusal | null;
  readonly prior: PoolFallbackState | null;
}): boolean {
  const cannotOpen = useChatHostCannotOpen(input.chat);
  return (
    cannotOpen &&
    input.ownerState === "ready" &&
    input.refusal !== null &&
    !hasPoolCopyEpisode(input.prior)
  );
}

function usePoolCopyFallback(args: PoolCopyFallbackOptions) {
  const { activeTab, epicId, scoped } = args;
  const viewer = useAuthStore((state) => state.profile?.userId ?? null);
  const scope = JSON.stringify([
    activeTab.instanceId,
    epicId,
    activeTab.hostId,
    activeTab.id,
    args.copyOwnerUserId,
    scoped.ownerUserId,
    scoped.confirmedToken,
    viewer,
  ]);
  const [saved, setSaved] = useState<PoolFallbackState | null>(null);
  const prior = saved?.scope === scope ? saved : null;
  const observesPool = observesPoolCopy(args, prior);
  const hostId = observesPool ? activeTab.hostId : null;
  const ownerProven = useCurrentOwnerProof({
    hostId,
    epicId,
    chatId: activeTab.id,
    viewer,
    copyOwnerUserId: args.copyOwnerUserId,
  });
  const { poolHandle, refusal, opened, identityMismatch, hasTranscript } =
    useObservedPoolChat({
      epicId,
      activeTab,
      hostId,
      scoped,
      viewer,
    });
  const keepsOwner = useKeepsOwnerWithoutCopy({
    chat: { epicId, chatId: activeTab.id, hostId },
    ownerState: scoped.ownerState,
    refusal,
    prior,
  });
  const { ownerWon, readsPool } = selectPoolCopyRoute({
    scoped,
    prior,
    observesPool,
    ownerProven,
    poolHandle,
    keepsOwner,
  });
  const { handshake, context } = useReadyPoolChatHandshake(readsPool, viewer);
  const epic = useMaybeOpenEpicHandle();
  const setAsideNow = useCallback(
    () =>
      epic !== null &&
      readChatPowers(epic, activeTab.id, hostId) === "set-aside",
    [activeTab.id, epic, hostId],
  );
  const { episode, replacementOpened } = selectPoolCopyEpisode({
    readsPool: readsPool && !identityMismatch,
    prior: prior?.episode ?? null,
    nextId: (saved?.lastEpisodeId ?? 0) + 1,
    context,
    handshake,
    refusal,
    opened,
    poolHandle,
  });
  const handoff = selectPoolHandoff({
    readsPool,
    managed: scoped.managed,
    episode,
    replacementOpened,
    priorLive: prior?.live ?? null,
  });
  const next = setPoolFallbackPresentation(
    saved,
    scope,
    episode,
    ownerWon ? "owner" : handoff,
  );
  if (next !== saved) setSaved(next);

  const presentation = usePoolCopyPresentation({
    next,
    scope,
    handshake,
    poolHandle,
    epicId,
    setSaved,
    setAsideNow,
  });
  return {
    ...presentation,
    identityMismatch,
    // An open stream without a snapshot has nothing to preserve when
    // the owner refuses the store. The published copy can serve that gap.
    holdingPoolRead: readsPool && hasTranscript,
  };
}

interface PoolCopyPresentation {
  readonly episode: PoolCopyEpisode | null;
  readonly handoff: PoolChatStreamHandshake | null;
  readonly attempt: PoolChatStreamHandshake | null;
  readonly onPoolAdopted: (handshake: PoolChatStreamHandshake) => void;
  readonly probeOwner: boolean;
}

function usePoolCopyPresentation(args: {
  readonly next: PoolFallbackState | null;
  readonly scope: string;
  readonly handshake: PoolChatStreamHandshake | null;
  readonly poolHandle: ChatSessionStoreHandle | null;
  readonly epicId: string;
  readonly setSaved: Dispatch<SetStateAction<PoolFallbackState | null>>;
  /** Whether the chat is set aside, read as a retry would start. */
  readonly setAsideNow: () => boolean;
}): PoolCopyPresentation {
  const { next, scope, handshake, poolHandle, epicId, setSaved, setAsideNow } =
    args;
  const episode = next?.episode ?? null;
  const live = next?.live ?? null;
  const handoff = live === "owner" ? null : live;
  function onPoolAdopted(adopted: PoolChatStreamHandshake): void {
    setSaved((current) =>
      current?.scope === scope && current.live === adopted
        ? { ...current, live: null }
        : current,
    );
  }
  const attempt =
    episode !== null &&
    freshPoolChatStreamHandshake(handshake, episode.evidence)
      ? handshake
      : null;
  const parked = useEpicParked(attempt === null ? null : epicId);
  useRetryPoolChatOnFreshHandshake(
    poolHandle,
    parked ? null : attempt,
    setAsideNow,
  );
  return {
    episode,
    handoff,
    attempt,
    onPoolAdopted,
    probeOwner: episode !== null,
  };
}

function openedChatOwnerUserId(activeTab: EpicCanvasTileRef): string | null {
  return activeTab.type === "chat" ? (activeTab.ownerUserId ?? null) : null;
}

function useScopedPoolChatFallback(
  activeTab: EpicCanvasTileRef,
  epicId: string,
  open: {
    readonly admitted: ChatOpenExpectationEntry | null;
    readonly confirmed: ChatOpenExpectationEntry | null;
    readonly recordedOwnerUserId: string | null;
  },
): Omit<ScopedPoolChatFallback, "ownerRefusesStore"> {
  const { admitted, confirmed } = open;
  // An untagged tile opened by reference routes by the owner its expectation
  // names from placement on, and any other by the owner the task's records
  // give its copy, as the tile body does.
  const openedOwnerUserId =
    openedChatOwnerUserId(activeTab) ??
    admitted?.expected.ownerUserId ??
    open.recordedOwnerUserId;
  const peer = useChatPeer({
    hostId:
      openedOwnerUserId === null ? UNKNOWN_HOST_PLACEHOLDER : activeTab.hostId,
    epicId,
    chatId: activeTab.id,
  });
  const ownerState = openedOwnerUserId === null ? "legacy" : peer.state;
  const managedPoolRead = ownerState !== "legacy";
  return {
    managed: managedPoolRead,
    ownerUserId: managedPoolRead
      ? openedOwnerUserId
      : (admitted?.expected.ownerUserId ?? null),
    ownerState,
    confirmedToken: confirmed?.token ?? null,
  };
}

function useOwnerStoreRefusal(input: {
  readonly activeTab: EpicCanvasTileRef;
  readonly epicId: string;
  readonly ownerState: ChatPeerState;
  readonly fatalCode: string | null;
  readonly expectation: ChatOpenExpectationEntry | null;
  readonly expectedOwner: string | null;
}) {
  const {
    activeTab,
    epicId,
    ownerState,
    fatalCode,
    expectation,
    expectedOwner,
  } = input;
  const managedHostId = ownerState === "legacy" ? null : activeTab.hostId;
  const ownerHostEntry = useHostDirectoryEntry(managedHostId);
  const recordedRefusal = useHostRefusesEpicStore(managedHostId, epicId);
  const ownerHandle = useExistingChatSessionHandle(
    epicId,
    activeTab.id,
    managedHostId,
  );
  const viewer = useAuthStore((state) => state.profile?.userId ?? null);
  const probe =
    managedHostId !== null &&
    ownerHandle?.servingHostId === managedHostId &&
    ownerHandle.userId === viewer &&
    chatTileSessionStillServes({
      epicId,
      address: activeTab.id,
      hostId: managedHostId,
      handle: ownerHandle,
      expectationToken: expectation?.token ?? null,
    })
      ? ownerHandle
      : null;
  const verdict = useOwnerStreamVerdict(
    probe,
    viewer,
    expectedOwner ?? undefined,
  );
  const ownerReady = ownerState === "ready";
  // A published fallback can replace the live reader after a refusal. The
  // tab still observes the admitted owner through an in-place upgrade.
  const retryUpgradedOwner = useOwnerProbeStoreRefusal({
    hostId: activeTab.hostId,
    epicId,
    hostVersion: ownerHostEntry?.version ?? null,
    handle: probe,
    verdict,
    observing: ownerReady,
    clearOnSnapshot: false,
    refusedCopyInstanceId: activeTab.instanceId,
  });
  const ownerRefusesStore = useHoldRefusedOwnerCopy({
    instanceId: activeTab.instanceId,
    probe,
    ownerState,
    refused:
      recordedRefusal ||
      fatalCode === "HOST_OLDER_THAN_DATA" ||
      (typeof verdict === "object" && verdict.code === "HOST_OLDER_THAN_DATA"),
    proven: verdict === "snapshot",
  });
  return {
    ownerRefusesStore,
    retryUpgradedOwner: recordedRefusal ? null : retryUpgradedOwner,
  };
}

function useHoldRefusedOwnerCopy(input: {
  readonly instanceId: string;
  readonly probe: ChatSessionStoreHandle | null;
  readonly ownerState: ChatPeerState;
  readonly refused: boolean;
  readonly proven: boolean;
}): boolean {
  const { instanceId, probe, ownerState, refused, proven } = input;
  const ready = ownerState === "ready";
  const readyRefusal = ready && refused;
  const generation = probe?.sessionGeneration ?? null;
  // Keep the copy through a reconnect or a lapse in the ready lease.
  // Returning needs both readiness and proof from the same store.
  const holding =
    generation !== null &&
    (readyRefusal ||
      (!(ready && proven) && holdsRefusedReader(instanceId, generation)));
  useLayoutEffect(() => {
    if (generation !== null)
      recordRefusedReader(instanceId, holding ? generation : null);
  }, [instanceId, generation, holding]);
  return (
    readyRefusal ||
    (holding &&
      (ready || ownerState === "holding" || ownerState === "connecting"))
  );
}

function useCurrentOwnerProof(args: {
  readonly hostId: string | null;
  readonly epicId: string;
  readonly chatId: string;
  readonly viewer: string | null;
  readonly copyOwnerUserId: string | null;
}): boolean {
  const { hostId, epicId, chatId, viewer, copyOwnerUserId } = args;
  const handle = useExistingChatSessionHandle(epicId, chatId, hostId);
  const lease = useHostLease(hostId);
  const snapshot = useSyncExternalStore(
    useCallback(
      (listener: () => void) =>
        handle === null ? () => undefined : handle.store.subscribe(listener),
      [handle],
    ),
    () => {
      const state = handle?.store.getState();
      return (
        handle !== null &&
        handle.servingHostId === hostId &&
        handle.userId === viewer &&
        handle.epicId === epicId &&
        handle.chatId === chatId &&
        state?.connectionStatus === "open" &&
        state.snapshotLoaded &&
        (copyOwnerUserId === null ||
          state.access?.ownerUserId === copyOwnerUserId) &&
        state.transcriptBaselineEpoch === state.connectionEpoch
      );
    },
  );
  return lease?.status === "ready" && snapshot;
}

function useCopyOwnerAvailable(node: PublishedChatTileRef): boolean {
  const parked = useEpicParked(node.taskId);
  // A chat set aside reads nothing: by its row, or by the copy's identity as
  // the published tile beside this reads it.
  const setAside = useSetAsideChat(node.chatId, node.ownerHostId);
  const copySetAside = usePublishedChatSetAside(node);
  return !parked && !setAside && !copySetAside;
}

function CopyOwnerRecovery({
  node,
  occurrenceId,
  probe,
  retry,
  inBanner,
}: {
  readonly node: PublishedChatTileRef;
  readonly occurrenceId: string;
  readonly probe: boolean;
  readonly retry: (() => void) | null;
  readonly inBanner: boolean;
}): ReactNode {
  if (probe) {
    return (
      <PoolCopyOwnerProbe
        node={node}
        occurrenceId={occurrenceId}
        inBanner={inBanner}
      />
    );
  }
  if (retry === null) return null;
  return <RetryUpgradedOwner node={node} retry={retry} inBanner={inBanner} />;
}

function RetryUpgradedOwner({
  node,
  retry,
  inBanner,
}: {
  readonly node: PublishedChatTileRef;
  readonly retry: () => void;
  readonly inBanner: boolean;
}): ReactNode {
  const readingWidth = useReadingWidthStyle();
  const directory = useHostBinding()?.directory ?? null;
  if (!useCopyOwnerAvailable(node)) return null;
  const button = (
    <Button
      type="button"
      variant="outline"
      size="sm"
      onClick={() => {
        if (readChatOwnerPoolState(node.ownerHostId, directory) === "ready") {
          retry();
        }
      }}
    >
      Retry loading chat
    </Button>
  );
  if (inBanner) return button;
  return (
    <div
      className={cn(
        CHAT_TRANSCRIPT_COLUMN_CLASS,
        "flex shrink-0 items-center gap-3 py-1.5",
        readingWidth.className,
      )}
      style={{ maxWidth: readingWidth.maxWidth }}
    >
      <span aria-hidden className="h-px min-w-0 flex-1 bg-border/60" />
      {button}
      <span aria-hidden className="h-px min-w-0 flex-1 bg-border/60" />
    </div>
  );
}

function useHoldCopyOwner(node: PublishedChatTileRef, active: boolean): void {
  // When another computer serves the task, the return watch lets go.
  // Keep the visible chat's own dial alive while its probe waits for ready.
  const visible = useTileBodyVisible();
  const viewer = useAuthStore((state) => state.profile?.userId);
  const foreground = useSyncExternalStore(
    subscribeDocumentVisibility,
    isDocumentVisible,
    isDocumentVisible,
  );
  const authorized = useCloudChatHasCloudAuthorization();
  const shown = foreground && visible && active;
  const ownCopy = shown && authorized && viewer === node.ownerUserId;
  const entry = useHostDirectoryEntry(ownCopy ? node.ownerHostId : null);
  const personal = entry?.owner?.kind === "user" && entry.owner.id === viewer;
  useHoldStartedRemoteSession(
    personal && isRemoteHostDirectoryEntry(entry) && !entry.sandbox
      ? entry
      : null,
    "chat-copy-owner",
  );
}

function PoolCopyOwnerProbe(props: {
  readonly node: PublishedChatTileRef;
  readonly occurrenceId: string;
  readonly inBanner: boolean;
}): ReactNode {
  const { node } = props;
  const directory = useHostBinding()?.directory ?? null;
  const ownerLease = useHostLease(node.ownerHostId);
  const available = useCopyOwnerAvailable(node);
  useHoldCopyOwner(node, available && ownerLease?.status !== "dead");
  const { retryOwnerProbe } = useChatTileSessionBinding(
    node.chatId,
    node.ownerHostId,
    {
      enabled: ownerLease?.status === "ready" && available,
      instanceId: node.instanceId,
      ownerUserId: node.ownerUserId,
      ownerProbe: true,
    },
  );
  const retry = useChatOriginalComputerRetryAction(
    {
      hostId: node.ownerHostId,
      instanceId: props.occurrenceId,
      epicId: node.taskId,
      chatId: node.chatId,
    },
    node.ownerUserId,
    available && retryOwnerProbe !== null
      ? () => {
          if (readChatOwnerPoolState(node.ownerHostId, directory) === "ready") {
            retryOwnerProbe();
          }
        }
      : null,
  );
  if (props.inBanner) {
    return retry === null ? null : (
      <ChatOriginalComputerRetryButton
        key={retry.hostId}
        action={retry}
        label="Retry"
        row={false}
      />
    );
  }
  return <ChatOriginalComputerRetryRow action={retry} />;
}

/** Mount the recovery lease only while its pool handshake is held. */
function poolCopyStreamProbe(props: {
  readonly liveTab: EpicCanvasTileRef;
  readonly epicId: string;
  readonly handshake: PoolChatStreamHandshake | null;
  readonly ownerUserId: string | undefined;
  readonly handingOff: boolean;
  readonly onAdopted: (handshake: PoolChatStreamHandshake) => void;
}): ReactNode {
  if (props.handshake === null) return null;
  return <PoolCopyStreamProbe {...props} handshake={props.handshake} />;
}

function PoolCopyStreamProbe(props: {
  readonly liveTab: EpicCanvasTileRef;
  readonly epicId: string;
  readonly handshake: PoolChatStreamHandshake;
  readonly ownerUserId: string | undefined;
  readonly handingOff: boolean;
  readonly onAdopted: (handshake: PoolChatStreamHandshake) => void;
}): null {
  const { liveTab, epicId, handshake, ownerUserId, handingOff, onAdopted } =
    props;
  const parked = useEpicParked(epicId);
  // A chat set aside reads nothing, from its own host or from the pool.
  const setAside = useSetAsideChat(liveTab.id, liveTab.hostId);
  const handle = useChatSessionHandle(liveTab.id, liveTab.hostId, {
    enabled: !parked && !setAside,
    instanceId: liveTab.instanceId,
    ownerUserId,
    poolRecoveryHandshake: handshake,
  });
  const adopted = usePoolChatLeaseTakenOver(
    epicId,
    { chatId: liveTab.id, tileInstanceId: liveTab.instanceId },
    liveTab.hostId,
    handingOff ? handle : null,
  );
  useLayoutEffect(() => {
    if (adopted) onAdopted(handshake);
  }, [adopted, handshake, onAdopted]);
  return null;
}

function useFallbackCloudChat(input: {
  readonly activeTab: EpicCanvasTileRef;
  readonly epicId: string;
  readonly wantsCloudChatFallback: boolean;
  readonly wantsMovedOwnerCheck: boolean;
  readonly expectedOwner: string | null;
}) {
  const {
    activeTab,
    epicId,
    wantsCloudChatFallback,
    wantsMovedOwnerCheck,
    expectedOwner,
  } = input;
  // The Epic SESSION's client - the same one the sidebar's tree fetches this
  // list on, so the TanStack cache is shared rather than split by host, and
  // the one host known to be serving this canvas.
  const sessionHostClient = useEpicSessionHostClient();
  const cloudChats = useCloudChatList({
    client: sessionHostClient,
    taskId: epicId,
    enabled: wantsCloudChatFallback || wantsMovedOwnerCheck,
  });
  // The verdict the list above was gated on, handed to the absence guard below
  // so the pair cannot disagree. Without it an `unverified` session - whose
  // list is DISABLED rather than answered - would read "no cloud row" as proof
  // that this chat is gone and let the tab be treated as absent.
  const cloudChatsCloudAuthorized = useCloudChatHasCloudAuthorization();
  const cloudChatRecord = wantsCloudChatFallback
    ? (cloudChats.data?.chats.find((chat) =>
        cloudRowStandsForTab(chat, activeTab, expectedOwner),
      ) ?? null)
    : null;
  const isCloudKnown =
    wantsCloudChatFallback &&
    (cloudChats.data?.chats.some(
      (chat) =>
        chat.identity.chatId === activeTab.id &&
        (expectedOwner === null ||
          cloudRowStandsForTab(chat, activeTab, expectedOwner)) &&
        cloudRowKeepsChatTileLive(chat, activeTab.hostId),
    ) ??
      false);
  return {
    sessionHostClient,
    cloudChatRecord,
    cloudChats,
    cloudChatsCloudAuthorized,
    isCloudKnown,
  };
}

function poolPublishedCopyOwner(args: {
  readonly openedOwnerUserId: string | null;
  readonly ownerHostId: string;
  readonly liveArtifact: EpicArtifactProjection | EpicChatProjection | null;
  readonly cloudChatRecord: CloudChatSummary | null;
}): string | null {
  const { openedOwnerUserId, ownerHostId, liveArtifact, cloudChatRecord } =
    args;
  if (openedOwnerUserId !== null) return openedOwnerUserId;
  if (
    liveArtifact !== null &&
    "hostId" in liveArtifact &&
    "userId" in liveArtifact &&
    liveArtifact.hostId === ownerHostId &&
    liveArtifact.userId !== null
  ) {
    return liveArtifact.userId;
  }
  return cloudChatRecord?.ownerHostId === ownerHostId
    ? cloudChatRecord.identity.ownerUserId
    : null;
}

/**
 * The owner of a chat tab's published copy. Under an open by address it is the
 * owner the open verified, never the tile's own tag.
 */
function tabCopyOwnerUserId(args: {
  readonly addressEntry: ChatOpenExpectationEntry | null;
  readonly activeTab: EpicCanvasTileRef;
  readonly liveArtifact: EpicArtifactProjection | EpicChatProjection | null;
  readonly cloudChatRecord: CloudChatSummary | null;
}): string | null {
  if (args.addressEntry !== null) return args.addressEntry.expected.ownerUserId;
  return poolPublishedCopyOwner({
    openedOwnerUserId: openedChatOwnerUserId(args.activeTab),
    ownerHostId: args.activeTab.hostId,
    liveArtifact: args.liveArtifact,
    cloudChatRecord: args.cloudChatRecord,
  });
}

/**
 * Whether a chat tab may read its published copy from the pool.
 *
 * - `open`: a tab with no open by address, or one this instance confirmed.
 * - `index-closed`: an open by address not yet confirmed, whose own session
 *   the pool closed `CHAT_INDEX_UNAVAILABLE`. The pool sends that close before
 *   any state, so no stream can confirm the open. The copy is read qualified
 *   at the expectation's owner and the tab's host, and that read's identity
 *   check stands for the confirmation: a head at another task, chat, owner or
 *   owner host is refused.
 * - `unconfirmed`: any other open by address not yet confirmed. It keeps a
 *   copy an index close admitted (a retry clears the close) and starts none:
 *   its close keeps the ordinary fatal surface.
 * - `closed`: no copy.
 */
type PoolCopyAdmission = "open" | "index-closed" | "unconfirmed" | "closed";

function poolCopyAdmission(args: {
  readonly isChat: boolean;
  readonly isRemoteDeleted: boolean;
  readonly retractedAsRevoked: boolean;
  readonly addressEntry: ChatOpenExpectationEntry | null;
  /** This instance's own confirmation, never a sibling's. */
  readonly instanceConfirmed: boolean;
  /** This instance's own session's fatal close. */
  readonly fatalClose: FatalErrorDetails | null;
  /** The owner the copy would be read qualified at. */
  readonly qualifiedOwner: string | null;
}): PoolCopyAdmission {
  if (!args.isChat || args.isRemoteDeleted || args.retractedAsRevoked) {
    return "closed";
  }
  if (args.addressEntry === null || args.instanceConfirmed) return "open";
  return args.fatalClose?.code === "CHAT_INDEX_UNAVAILABLE" &&
    args.fatalClose.retryable !== true &&
    args.qualifiedOwner === args.addressEntry.expected.ownerUserId
    ? "index-closed"
    : "unconfirmed";
}

type PublishedChatFallbackOptions = {
  readonly activeTab: EpicCanvasTileRef;
  readonly epicId: string;
  readonly liveArtifact: EpicArtifactProjection | EpicChatProjection | null;
  readonly activeHostId: string | null;
  readonly retractedAsRevoked: boolean;
  readonly deletion: Omit<
    ComputeIsRemoteDeletedArgs,
    | "leafArtifact"
    | "liveArtifact"
    | "projectionHostId"
    | "isCloudKnown"
    | "cloudListAuthorizesChatAbsence"
    | "cloudListAnswered"
  >;
};

function publishedBannerSourceListing(input: {
  readonly ref: PublishedChatTileRef | null;
  readonly reason: ChatDeadTileBannerReason | null;
  readonly cloudAuthorized: boolean;
  readonly data: { readonly chats: readonly CloudChatSummary[] } | undefined;
}): CloudChatSummary | null {
  const { ref, reason, cloudAuthorized, data } = input;
  if (ref === null || reason === null || !cloudAuthorized) return null;
  // The cross-host observer is disabled but may already hold the viewer's list.
  const source = {
    epicId: ref.taskId,
    chatId: ref.chatId,
    sourceHostId: ref.ownerHostId,
    sourceOwnerUserId: ref.ownerUserId,
  };
  return (
    data?.chats.find((row) => verifiedPublishedCloneSource(source, row)) ?? null
  );
}

function resolveNotVisibleMovedHost(input: {
  readonly activeTab: EpicCanvasTileRef;
  readonly epicId: string;
  readonly confirmedAbsent: boolean;
  readonly openEpicHandle: OpenEpicStoreHandle | null;
  readonly viewerUserId: string | null;
  readonly witnessOwnerHostId: string | null;
  readonly cloudChats: readonly CloudChatSummary[] | undefined;
  readonly cloudChatsFetching: boolean;
  readonly armChats: readonly CloudChatSummary[];
}): {
  readonly movedHostId: string | null;
  readonly projectedTitle: string | null;
} {
  if (!input.confirmedAbsent || input.activeTab.type !== "chat") {
    return { movedHostId: null, projectedTitle: null };
  }
  const epicState = input.openEpicHandle?.store.getState() ?? null;
  const projectedChat =
    epicState !== null &&
    Object.hasOwn(epicState.chats.byId, input.activeTab.id)
      ? epicState.chats.byId[input.activeTab.id]
      : null;
  const movedHostId = resolveMovedChatOwnerHostId({
    epicId: input.epicId,
    chatId: input.activeTab.id,
    publicId: input.activeTab.publicId,
    tileHostId: input.activeTab.hostId,
    tileOwnerUserId: openedChatOwnerUserId(input.activeTab) ?? undefined,
    viewerUserId: input.viewerUserId,
    projectedChat,
    chatRecordRefs: epicState?.chatRecordRefs.byKey,
    cloudChats: input.cloudChats,
    cloudChatsFetching: input.cloudChatsFetching,
    armChats: input.armChats,
    witnessOwnerHostId: input.witnessOwnerHostId,
  });
  return { movedHostId, projectedTitle: projectedChat?.title ?? null };
}

/**
 * Silently follows a moved bot when its stale tab receives `CHAT_NOT_VISIBLE`
 * before the task projection has caught up.
 *
 * Checks already-loaded ownership sources first (witness, epic projection,
 * cloud/arm rows); if none shows a new host yet, triggers a single bounded
 * refetch of `epic.listCloudChats` while holding off the `CHAT_NOT_VISIBLE`
 * published-copy / Clone fallback so a moved bot never flashes a Clone banner.
 * Only when the check settles with no new owning host does the ordinary
 * unavailable fallback surface.
 */
function useMovedChatRedirectOnNotVisible(input: {
  readonly activeTab: EpicCanvasTileRef;
  readonly epicId: string;
  readonly confirmedAbsent: boolean;
  readonly witnessOwnerHostId: string | null;
  readonly cloudChats: {
    readonly data: { readonly chats: readonly CloudChatSummary[] } | undefined;
    readonly isEnabled: boolean;
    readonly isFetching: boolean;
    readonly refetch?: (options: {
      readonly cancelRefetch: boolean;
    }) => Promise<unknown>;
  };
}): boolean {
  const { activeTab, epicId, confirmedAbsent, witnessOwnerHostId, cloudChats } =
    input;
  const openEpicHandle = useMaybeOpenEpicHandle();
  const viewerUserId = useAuthStore((state) => state.profile?.userId ?? null);
  const armChats = useEnvironmentArmChats(confirmedAbsent ? epicId : "");
  const scopeKey = `${activeTab.instanceId}:${activeTab.hostId}`;
  const [checkedKey, setCheckedKey] = useState<string | null>(null);
  const requestedKeyRef = useRef<string | null>(null);
  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);
  const { movedHostId, projectedTitle } = resolveNotVisibleMovedHost({
    activeTab,
    epicId,
    confirmedAbsent,
    openEpicHandle,
    viewerUserId,
    witnessOwnerHostId,
    cloudChats: cloudChats.data?.chats,
    cloudChatsFetching: cloudChats.isFetching,
    armChats,
  });
  const active = confirmedAbsent && activeTab.type === "chat";
  const refetch =
    typeof cloudChats.refetch === "function" ? cloudChats.refetch : null;
  const shouldCheckCloud =
    active &&
    movedHostId === null &&
    cloudChats.isEnabled &&
    refetch !== null &&
    checkedKey !== scopeKey;

  useEffect(() => {
    if (!active) return;
    if (movedHostId !== null) {
      replaceMovedChatTabsInEpic({
        epicId,
        chatId: activeTab.id,
        publicId: activeTab.publicId,
        ownerHostId: movedHostId,
        sourceHostId: activeTab.hostId,
        ownerUserId: openedChatOwnerUserId(activeTab) ?? undefined,
        name: projectedTitle ?? activeTab.name,
      });
      return;
    }
    if (!shouldCheckCloud || requestedKeyRef.current === scopeKey) {
      return;
    }
    requestedKeyRef.current = scopeKey;
    void refetch({ cancelRefetch: false }).finally(() => {
      if (mountedRef.current) setCheckedKey(scopeKey);
    });
  }, [
    active,
    activeTab,
    epicId,
    movedHostId,
    projectedTitle,
    refetch,
    scopeKey,
    shouldCheckCloud,
  ]);

  return active && (movedHostId !== null || shouldCheckCloud);
}

function useTabLiveMoveHold(
  activeTab: EpicCanvasTileRef,
  epicId: string,
): boolean {
  const liveMove = useChatLiveMove(epicId, activeTab.id);
  return (
    activeTab.type === "chat" &&
    liveMove?.phase === "moving" &&
    (liveMove.sourceHostId === activeTab.hostId ||
      liveMove.targetHostId === activeTab.hostId)
  );
}

function usePublishedChatFallbackRef(args: PublishedChatFallbackOptions): {
  /**
   * Narrowed to the published-chat shape (the only ref this hook ever
   * builds) so the substitution mount can thread `ownerUserId` - the owner
   * the OPENING ROW resolved - into the banner instead of leaving the
   * banner's container to re-derive it from a second cloud lookup that can
   * fail independently.
   */
  readonly fallbackRef: PublishedChatTileRef | null;
  readonly sourceListing: CloudChatSummary | null;
  readonly qualifiedCopy: boolean;
  readonly ownerHostLabel: string | null;
  readonly bannerReason: ChatDeadTileBannerReason | null;
  readonly isRemoteDeleted: boolean;
  /** Why the chat is catching up, shown above a substituted copy. */
  readonly catchingUp: ChatCatchingUpReason | null;
  readonly ownerRead: CopyOwnerRead;
  readonly probePoolCopyOwner: boolean;
  readonly retryUpgradedOwner: (() => void) | null;
  readonly poolProbeHandshake: PoolChatStreamHandshake | null;
  readonly poolRecoveryOwner: string | undefined;
  readonly poolCopyEpisodeId: number | null;
  readonly poolHandingOff: boolean;
  readonly onPoolAdopted: (handshake: PoolChatStreamHandshake) => void;
  /** The chat session's fatal close, for a chat tab. */
  readonly fatalClose: FatalErrorDetails | null;
  readonly poolIdentityMismatch: boolean;
  /** What this chat tab's open by address expects, while it is held. */
  readonly addressOpen: ChatOpenExpectationEntry | null;
} {
  const { activeTab, epicId, liveArtifact, activeHostId } = args;
  const isChat = activeTab.type === "chat";
  const isSameHost = activeHostId === activeTab.hostId;
  const reachability = useHostReachability(
    isChat ? activeTab.hostId : UNKNOWN_HOST_PLACEHOLDER,
  );
  const ownerHostLabel = useChatTileHostLabel(reachability, activeTab.hostId);
  const tabServing = useChatTabServing(activeTab, epicId);
  const identity = useFallbackIdentity(args, tabServing.hostUnreachable);
  const holdingForLiveMove = useTabLiveMoveHold(activeTab, epicId);
  const liveTileKeepsScreen = useChatTileKeepsScreen(activeTab.instanceId);
  const suppressNotVisibleForMove = useMovedChatRedirectOnNotVisible({
    activeTab,
    epicId,
    confirmedAbsent:
      isChat &&
      identity.confirmedAbsent &&
      !holdingForLiveMove &&
      identity.addressEntry === null,
    witnessOwnerHostId: tabServing.witnessOwnerHostId,
    cloudChats: identity.cloudChats,
  });
  const copyOwnerUserId = tabCopyOwnerUserId({
    addressEntry: identity.addressEntry,
    activeTab,
    liveArtifact:
      identity.liveArtifactOwnerUserId === null ? null : liveArtifact,
    cloudChatRecord: identity.cloudChatRecord,
  });
  const isRemoteDeleted =
    isTileRefRecordBacked(activeTab) &&
    computeIsRemoteDeleted({
      ...args.deletion,
      leafArtifact: activeTab,
      liveArtifact,
      projectionHostId: activeHostId,
      isCloudKnown:
        identity.scoped.managed ||
        identity.addressOpen.isCloudKnown ||
        identity.isCloudKnown,
      cloudListAuthorizesChatAbsence: cloudChatListAuthorizesRecordSweep(
        identity.cloudChats,
        identity.cloudChatsCloudAuthorized,
      ),
      cloudListAnswered: identity.cloudChats.isSuccess,
    });
  const admission = poolCopyAdmission({
    isChat,
    isRemoteDeleted,
    retractedAsRevoked: args.retractedAsRevoked,
    addressEntry: identity.addressEntry,
    instanceConfirmed: identity.instanceConfirmed,
    fatalClose: identity.fatalClose,
    qualifiedOwner: identity.scoped.ownerUserId,
  });
  const poolCopy = usePoolCopyFallback({
    activeTab,
    epicId,
    scoped: identity.scoped,
    copyOwnerUserId,
    admission,
  });
  const servingHostId = useServingPeerHostId();
  const viewer = useAuthStore((state) => state.profile?.userId ?? null);
  const { handshake } = useReadyPoolChatHandshake(
    isChat && identity.hostUnreachable,
    viewer,
  );
  const decision = decidePublishedFallback({
    isChat,
    isSameHost,
    holdingForLiveMove,
    liveTileKeepsScreen,
    suppressNotVisibleForMove,
    servingHostId,
    handshake,
    copyOwnerUserId,
    activeTab,
    identity,
    poolCopy,
  });
  const fallbackRef = usePublishedFallbackTileRef({
    decision,
    activeTab,
    activeHostId,
    servingHostId,
    hostUnreachable: identity.hostUnreachable,
    epicId,
    addressEntry: identity.addressEntry,
    instanceConfirmed: identity.instanceConfirmed,
    copyChecksOpen: admission !== "open" && poolCopy.episode !== null,
    expectedOwner: identity.expectedOwner,
  });
  return assemblePublishedFallbackResult({
    isChat,
    fallbackRef,
    decision,
    ownerHostLabel,
    isRemoteDeleted,
    tabServing,
    identity,
    poolCopy,
  });
}

function decidePublishedFallback(input: {
  readonly isChat: boolean;
  readonly isSameHost: boolean;
  readonly holdingForLiveMove: boolean;
  readonly liveTileKeepsScreen: boolean;
  readonly suppressNotVisibleForMove: boolean;
  readonly servingHostId: string | null;
  readonly handshake: PoolChatStreamHandshake | null;
  readonly copyOwnerUserId: string | null;
  readonly activeTab: EpicCanvasTileRef;
  readonly identity: FallbackIdentityResult;
  readonly poolCopy: PoolCopyResult;
}): ChatFallbackDecision {
  const { identity, poolCopy } = input;
  const allowFallback = !input.holdingForLiveMove;
  return resolveChatFallbackDecision({
    isChat: input.isChat,
    isSameHost: input.isSameHost,
    hostUnreachable:
      allowFallback && identity.hostUnreachable && !input.liveTileKeepsScreen,
    poolReady: input.servingHostId === POOL_HOST_ID || input.handshake !== null,
    confirmedAbsent:
      identity.confirmedAbsent &&
      allowFallback &&
      !input.suppressNotVisibleForMove,
    poolCopy: allowFallback && poolCopy.episode !== null,
    poolCopyOwnerUserId: input.copyOwnerUserId,
    cloudChatOwnerUserId:
      identity.cloudChatRecord?.identity.ownerUserId ??
      identity.addressOpen.ownerUserId,
    liveArtifactOwnerUserId: identity.liveArtifactOwnerUserId,
    openedOwnerUserId:
      identity.addressEntry === null
        ? identity.scoped.ownerUserId
        : openedChatOwnerUserId(input.activeTab),
    ownerRefusesStore: identity.scoped.ownerRefusesStore,
    holdingPoolRead: poolCopy.holdingPoolRead,
  });
}

function assemblePublishedFallbackResult(input: {
  readonly isChat: boolean;
  readonly fallbackRef: PublishedChatTileRef | null;
  readonly decision: ChatFallbackDecision;
  readonly ownerHostLabel: string | null;
  readonly isRemoteDeleted: boolean;
  readonly tabServing: { readonly catchingUp: ChatCatchingUpReason | null };
  readonly identity: FallbackIdentityResult;
  readonly poolCopy: PoolCopyResult;
}) {
  const { isChat, fallbackRef, decision, identity, poolCopy } = input;
  const poolCopySurface = poolCopySurfaceProps(
    poolCopy,
    identity.scoped.ownerUserId,
  );
  return {
    fallbackRef: poolCopy.identityMismatch ? null : fallbackRef,
    sourceListing: publishedBannerSourceListing({
      ref: fallbackRef,
      reason: decision.bannerReason,
      cloudAuthorized: identity.cloudChatsCloudAuthorized,
      data: identity.cloudChats.data,
    }),
    qualifiedCopy: identity.scoped.ownerUserId !== null,
    ownerHostLabel: input.ownerHostLabel,
    bannerReason: decision.bannerReason,
    isRemoteDeleted: input.isRemoteDeleted,
    catchingUp: input.tabServing.catchingUp,
    ...poolCopySurface,
    ownerRead: identity.ownerRead,
    retryUpgradedOwner: identity.scoped.retryUpgradedOwner,
    ...(poolCopy.identityMismatch
      ? { poolProbeHandshake: null, probePoolCopyOwner: false }
      : {}),
    fatalClose: isChat ? identity.fatalClose : null,
    poolIdentityMismatch: isChat && identity.poolIdentityMismatch,
    addressOpen: identity.addressOpen.entry,
  };
}

interface PoolCopyResult extends PoolCopyPresentation {
  readonly identityMismatch: boolean;
  readonly holdingPoolRead: boolean;
}

interface FallbackIdentityResult {
  readonly addressEntry: ChatOpenExpectationEntry | null;
  readonly instanceConfirmed: boolean;
  readonly expectedOwner: string | null;
  readonly fatalClose: FatalErrorDetails | null;
  readonly poolIdentityMismatch: boolean;
  readonly ownerRead: CopyOwnerRead;
  readonly confirmedAbsent: boolean;
  readonly cloudChatRecord: CloudChatSummary | null;
  readonly cloudChats: {
    readonly data: { readonly chats: readonly CloudChatSummary[] } | undefined;
    readonly isEnabled: boolean;
    readonly isFetching: boolean;
    readonly status: "pending" | "error" | "success";
    readonly error: { readonly code: string } | null;
    readonly refetch?: (options: {
      readonly cancelRefetch: boolean;
    }) => Promise<unknown>;
  };
  readonly cloudChatsCloudAuthorized: boolean;
  readonly isCloudKnown: boolean;
  readonly liveArtifactOwnerUserId: string | null;
  readonly scoped: ScopedPoolChatFallback & {
    readonly retryUpgradedOwner: (() => void) | null;
  };
  readonly hostUnreachable: boolean;
  readonly addressOpen: {
    readonly entry: ChatOpenExpectationEntry | null;
    readonly ownerUserId: string | null;
    readonly isCloudKnown: boolean;
  };
}

function useFallbackIdentity(
  args: PublishedChatFallbackOptions,
  tabHostUnreachable: boolean,
) {
  const { activeTab, epicId, liveArtifact, activeHostId } = args;
  const isChat = activeTab.type === "chat";
  const isSameHost = activeHostId === activeTab.hostId;
  const addressEntry = useTabAddressOpen(activeTab, epicId);
  const address = { epicId, chatId: activeTab.id, hostId: activeTab.hostId };
  const instanceId = isChat ? activeTab.instanceId : undefined;
  const admitted = useAdmittedChatOpenMember(address, instanceId);
  const confirmed = useConfirmedChatOpenMember(address, instanceId);
  const recordedOwnerUserId = usePublishedChatOwner(epicId, {
    chatId: activeTab.id,
    hostId: activeTab.hostId,
    userId:
      isChat && addressEntry === null
        ? liveOwnerForTab(liveArtifact, activeTab, null)
        : null,
  });
  // An admitted instance reads qualified by its drawn owner from placement
  // on; only its own confirmation opens its copy arms.
  const ownerScope = useScopedPoolChatFallback(activeTab, epicId, {
    admitted,
    confirmed,
    recordedOwnerUserId,
  });
  const expectedOwner =
    addressEntry?.expected.ownerUserId ?? ownerScope.ownerUserId;
  const { fatalClose, poolIdentityMismatch, ownerRead } = useTabSessionClosure(
    epicId,
    activeTab,
    addressEntry,
    ownerScope.ownerUserId,
  );
  const fatalCode = fatalClose?.code ?? null;
  const confirmedAbsent = fatalCode === CHAT_SESSION_NOT_VISIBLE_CODE;
  const {
    sessionHostClient,
    cloudChatRecord,
    cloudChats,
    cloudChatsCloudAuthorized,
    isCloudKnown,
  } = useFallbackCloudChat({
    activeTab,
    epicId,
    wantsCloudChatFallback: isChat && isSameHost && liveArtifact === null,
    wantsMovedOwnerCheck: isChat && confirmedAbsent,
    expectedOwner,
  });
  const liveArtifactOwnerUserId = liveOwnerForTab(
    liveArtifact,
    activeTab,
    expectedOwner,
  );
  const refusal = useOwnerStoreRefusal({
    activeTab,
    epicId,
    ownerState: ownerScope.ownerState,
    fatalCode,
    expectation: addressEntry,
    expectedOwner,
  });
  const scoped = { ...ownerScope, ...refusal };
  // With a pool the tile itself reads the chat's copy, and a chat with none
  // stays on its host. A copy already drawn for a chat its host does not have
  // still has to leave a host that goes away.
  const hostUnreachable =
    tabHostUnreachable &&
    !ownerScope.managed &&
    (confirmedAbsent || readProcessHostRpcTierPlan().pool === null);
  const addressOpen = useAddressOpenEvidence({
    activeTab,
    epicId,
    entry: addressEntry,
    client: sessionHostClient,
    hostId: activeHostId,
    hostUnreachable,
    confirmedAbsent,
    liveOwnerKnown: liveArtifactOwnerUserId !== null,
    cloudRowKnown: cloudChatRecord !== null,
  });
  return {
    addressEntry,
    instanceConfirmed: confirmed !== null,
    expectedOwner,
    fatalClose,
    poolIdentityMismatch,
    ownerRead,
    confirmedAbsent,
    cloudChatRecord,
    cloudChats,
    cloudChatsCloudAuthorized,
    isCloudKnown,
    liveArtifactOwnerUserId,
    scoped,
    hostUnreachable,
    addressOpen,
  };
}

/**
 * The chat session's fatal close for a chat tab, on the tab's OWN bound host
 * (`activeTab.hostId`), which is exactly the host `chat-tile.tsx` opened the
 * session under: peeking any other host's session for this chat id would read
 * a different machine's terminate. A tab with no open by address reads the
 * chat's shared session. Under an open by address it reads the session the
 * tile's binding selected, and nothing before the binding selects one, so a
 * new, restored or duplicated tile never takes another session's close.
 */
function useTabSessionClosure(
  epicId: string,
  activeTab: EpicCanvasTileRef,
  addressEntry: ChatOpenExpectationEntry | null,
  qualifiedOwner: string | null,
): ChatSessionClosure {
  const selected = useTileSessionAddress(activeTab.instanceId);
  const address =
    addressEntry === null && qualifiedOwner === null ? activeTab.id : selected;
  return useExistingChatSessionClosure(
    epicId,
    address ?? activeTab.id,
    address === null ? null : activeTab.hostId,
    qualifiedOwner === null
      ? { expectation: addressEntry }
      : {
          expectation: addressEntry,
          qualification: {
            ownerUserId: qualifiedOwner,
            instanceId: activeTab.instanceId,
          },
        },
  );
}

/** What a chat tab's open by address expects, while it is held. */
function useTabAddressOpen(
  activeTab: EpicCanvasTileRef,
  epicId: string,
): ChatOpenExpectationEntry | null {
  const expectation = useChatOpenExpectation({
    epicId,
    chatId: activeTab.id,
    hostId: activeTab.hostId,
  });
  return activeTab.type === "chat" ? expectation : null;
}

/**
 * The owner the task's live projection gives this tab's published copy. For an
 * open by address, only a projection chat at the address's owner and host
 * stands for it: a row for another owner under the same chat id, arriving
 * while the tab is open, names a different chat, and the owner then comes
 * from reconfirmation.
 */
function liveOwnerForTab(
  liveArtifact: EpicArtifactProjection | EpicChatProjection | null,
  activeTab: EpicCanvasTileRef,
  expectedOwner: string | null,
): string | null {
  if (liveArtifact === null || !("userId" in liveArtifact)) return null;
  if (expectedOwner === null) return liveArtifact.userId;
  return liveArtifact.userId === expectedOwner &&
    liveArtifact.hostId === activeTab.hostId
    ? liveArtifact.userId
    : null;
}

/**
 * Whether a cloud list row is this chat tab's published copy. The OWNER is half
 * the identity, not a refinement of the id: `chatId` is host-minted and the
 * list deliberately carries every task-visible row including collaborators'.
 * An ordinary open targets a same-host local chat ref, which is the viewer's
 * own by construction, so an id-only match could pick a collaborator's row on
 * list order alone and open their transcript as this tab's fallback. An open
 * by address names its owner and host, and only that row stands for it;
 * without it the owner comes from reconfirmation.
 */
function cloudRowStandsForTab(
  chat: CloudChatSummary,
  activeTab: EpicCanvasTileRef,
  expectedOwner: string | null,
): boolean {
  if (chat.identity.chatId !== activeTab.id) return false;
  if (expectedOwner === null) return cloudRowIsViewersOwn(chat);
  return (
    chat.identity.ownerUserId === expectedOwner &&
    chat.ownerHostId === activeTab.hostId
  );
}

/**
 * A chat tab opened by address (memory only): its expectation, whether the
 * tab counts as cloud-known, and the owner its published copy may be read by.
 *
 * - While held, the expectation is existence evidence, as in `chat-tile.tsx`'s
 *   gate: the chat need not be the viewer's own, so the viewer's cloud rows
 *   may not hold it.
 * - Such a chat may have no record and no cloud row at its owner and host to
 *   give the copy its owner, so the expectation's owner stands in, once the
 *   method, asked again, still names this agent at this address. Asked only
 *   when the copy is wanted and no other source has an owner.
 */
function useAddressOpenEvidence(args: {
  readonly activeTab: EpicCanvasTileRef;
  readonly epicId: string;
  /** What this chat tab's open by address expects, while it is held. */
  readonly entry: ChatOpenExpectationEntry | null;
  readonly client: HostClient<HostRpcRegistry> | null;
  /** The host `client` speaks to. */
  readonly hostId: string | null;
  readonly hostUnreachable: boolean;
  readonly confirmedAbsent: boolean;
  readonly liveOwnerKnown: boolean;
  readonly cloudRowKnown: boolean;
}): {
  readonly entry: ChatOpenExpectationEntry | null;
  readonly ownerUserId: string | null;
  readonly isCloudKnown: boolean;
} {
  const { activeTab, epicId, entry } = args;
  const ownerUserId = useReconfirmedAddressOwner({
    client: args.client,
    hostId: args.hostId,
    entry,
    address: { epicId, chatId: activeTab.id, hostId: activeTab.hostId },
    enabled:
      (args.hostUnreachable || args.confirmedAbsent) &&
      !args.liveOwnerKnown &&
      !args.cloudRowKnown,
  });
  return {
    entry,
    ownerUserId,
    isCloudKnown: args.cloudRowKnown || entry !== null,
  };
}

/**
 * The owner whose published copy a chat tab may show, from whichever
 * substitution arm decided it, or null for none. Under an open by address a
 * copy is shown only once the open is confirmed, or for the pool copy an
 * index close admitted (`poolCopyAdmission`), whose qualified read checks it.
 * It is only of the expected owner, and never on a tile tagged with another
 * owner: an arm that names anyone else, or no one yet, shows none, and the
 * tile keeps its ordinary surface.
 */
function substitutionOwner(
  decided: string | null,
  activeTab: EpicCanvasTileRef,
  addressEntry: ChatOpenExpectationEntry | null,
  confirmation: {
    readonly expectedOwner: string | null;
    readonly instanceConfirmed: boolean;
    /** An unconfirmed open's pool copy, read qualified at its expectation. */
    readonly copyChecksOpen: boolean;
  },
): string | null {
  const { expectedOwner, instanceConfirmed, copyChecksOpen } = confirmation;
  if (addressEntry === null) {
    return expectedOwner === null || decided === expectedOwner ? decided : null;
  }
  if (!instanceConfirmed && !copyChecksOpen) return null;
  const verified = addressEntry.expected.ownerUserId;
  const tag = openedChatOwnerUserId(activeTab);
  if (tag !== null && tag !== verified) return null;
  return decided === verified ? verified : null;
}

function usePublishedFallbackTileRef(args: {
  readonly decision: ChatFallbackDecision;
  readonly activeTab: EpicCanvasTileRef;
  readonly activeHostId: string | null;
  readonly servingHostId: string | null;
  readonly hostUnreachable: boolean;
  readonly epicId: string;
  readonly addressEntry: ChatOpenExpectationEntry | null;
  readonly instanceConfirmed: boolean;
  readonly copyChecksOpen: boolean;
  readonly expectedOwner: string | null;
}): PublishedChatTileRef | null {
  const { decision, activeTab, activeHostId, epicId, addressEntry } = args;
  const { substitute, readsFromPool } = decision;
  const ownerUserId = substitutionOwner(
    decision.ownerUserId,
    activeTab,
    addressEntry,
    {
      expectedOwner: args.expectedOwner,
      instanceConfirmed: args.instanceConfirmed,
      copyChecksOpen: args.copyChecksOpen,
    },
  );
  // The SERVING host is chosen once, when this fallback first opens, and then
  // held. `activeHostId` has to stay reactive for the decision above it (the
  // record gate and `isSameHost` are questions about the projection this render
  // is reading), but it must not reach the REF: the ref's `hostId` is what
  // `renderTile` binds its `TabHostProvider` to, so following the app-wide host
  // would move an already-open copy's reads onto a different client mid-session -
  // a readable tab turning loading, failed or unsupported with nothing about the
  // tab or the chat having changed. Same rule the sidebar row follows by
  // capturing its reading host at click time, and the one the published tile's
  // own doc comment states.
  //
  // Captured once, when this tab body mounts - the same `useState` snapshot
  // `chat-tile.tsx` takes for its own cross-host decision, and for the same
  // reason: an app-wide host swap must not reach a tab that is already open. A
  // swap does not remount this body, so the snapshot holds for the tab's life;
  // activating the tab again is what re-takes it.
  //
  // A null snapshot (the binding was still resolving) yields no fallback for
  // that mount, and the tab keeps the dead-tile banner and its clone CTA. That is
  // the same "null is ignorance, not evidence" tradeoff `isCrossHostOpen`
  // documents, and reopening the tab recovers it - where a latch that filled
  // itself later would need either a render-time ref write or a
  // set-state-in-effect, both unsafe under concurrent rendering and both refused
  // by `react-hooks/*` here.
  const [mountReadingHostId] = useState<string | null>(() => activeHostId);
  let readingHostId = mountReadingHostId;
  if (readsFromPool) {
    readingHostId = POOL_HOST_ID;
  } else if (
    args.hostUnreachable &&
    args.servingHostId !== null &&
    args.servingHostId !== activeTab.hostId
  ) {
    readingHostId = args.servingHostId;
  }
  return useMemo(
    () =>
      substitute && ownerUserId !== null && readingHostId !== null
        ? makeBoundChatTileRef({
            type: "published-chat",
            taskId: epicId,
            chatId: activeTab.id,
            publicId:
              activeTab.type === "chat" ? activeTab.publicId : undefined,
            ownerUserId,
            ownerHostId: activeTab.hostId,
            name: activeTab.name,
            hostId: readingHostId,
          })
        : null,
    [substitute, activeTab, ownerUserId, readingHostId, epicId],
  );
}

function poolCopySurfaceProps(
  poolCopy: PoolCopyPresentation,
  ownerUserId: string | null,
) {
  return {
    probePoolCopyOwner: poolCopy.probeOwner,
    poolProbeHandshake: poolCopy.handoff ?? poolCopy.attempt,
    poolRecoveryOwner: ownerUserId ?? undefined,
    poolCopyEpisodeId: poolCopy.episode?.id ?? null,
    poolHandingOff: poolCopy.handoff !== null,
    onPoolAdopted: poolCopy.onPoolAdopted,
  };
}

/**
 * WHY this tab's chat record left, when the push stream said so.
 *
 * The record table alone reports only that a row is GONE, and the two
 * departures need opposite surfaces: a DELETED chat is a node that no longer
 * exists (the deleted-node body, with its Close), a REVOKED one still exists
 * and is simply not this viewer's to read any more.
 *
 * Other tabs answer `null` without the store ever being asked about them.
 * Extracted from `ActiveTabBody` rather than inlined for the same reason
 * `resolveChatFallbackDecision` is - that function mixes hook calls with
 * branching and sits one conditional under this repo's lint ceiling.
 */
function useTabRetraction(
  activeTab: EpicCanvasTileRef,
  epicId: string,
): ChatRecordRemovalReason | null {
  const isChat = activeTab.type === "chat";
  const addressEntry = useTabAddressOpen(activeTab, epicId);
  const admitted = useAdmittedChatOpenMember(
    { epicId, chatId: activeTab.id, hostId: activeTab.hostId },
    isChat ? activeTab.instanceId : undefined,
  );
  const knownOwner =
    openedChatOwnerUserId(activeTab) ??
    addressEntry?.expected.ownerUserId ??
    admitted?.expected.ownerUserId ??
    null;
  return useEpicChatRetraction(
    isChat ? activeTab.id : null,
    activeTab.hostId,
    knownOwner,
  );
}

function PublishedFallbackBody(props: {
  readonly activeTab: EpicCanvasTileRef;
  readonly publishedFallbackRef: PublishedChatTileRef;
  readonly epicId: string;
  readonly tabId: string;
  readonly groupId: string;
  readonly isActive: boolean;
  readonly poolCopyEpisodeId: number | null;
  readonly substitutionBanner: ChatDeadTileBannerReason | null;
  readonly ownerHostLabel: string | null;
  readonly sourceListing: CloudChatSummary | null;
  readonly catchingUp: ChatCatchingUpReason | null;
  readonly qualifiedCopy: boolean;
  readonly ownerRead: CopyOwnerRead;
  readonly probePoolCopyOwner: boolean;
  readonly retryUpgradedOwner: (() => void) | null;
}): ReactNode {
  const {
    activeTab,
    publishedFallbackRef,
    epicId,
    tabId,
    groupId,
    isActive,
    poolCopyEpisodeId,
    substitutionBanner,
    ownerHostLabel,
    sourceListing,
    catchingUp,
    qualifiedCopy,
    probePoolCopyOwner,
    ownerRead,
    retryUpgradedOwner,
  } = props;
  const recovery = (inBanner: boolean) => (
    <CopyOwnerRecovery
      node={publishedFallbackRef}
      occurrenceId={activeTab.instanceId}
      probe={probePoolCopyOwner}
      retry={retryUpgradedOwner}
      inBanner={inBanner}
    />
  );
  return (
    <div className="flex h-full min-h-0 flex-1 flex-col">
      <SubstitutedPublishedChatBanner
        key={JSON.stringify([
          activeTab.instanceId,
          publishedFallbackRef.id,
          publishedFallbackRef.ownerHostId,
          publishedFallbackRef.hostId,
          poolCopyEpisodeId,
        ])}
        banner={
          substitutionBanner === null
            ? null
            : {
                epicId,
                tabId,
                chatId: activeTab.id,
                sourceHostId: activeTab.hostId,
                hostLabel: ownerHostLabel,
                reason: substitutionBanner,
                showsPublishedCopy: true,
                testId: `chat-dead-tile-${activeTab.id}`,
                sourceOwnerUserId: publishedFallbackRef.ownerUserId,
                publishedSourceListing: sourceListing,
              }
        }
        renderExtraActions={substitutionBanner !== null ? recovery : undefined}
      >
        {catchingUp !== null ? (
          <SubstitutedCatchingUpBanner
            epicId={epicId}
            chatId={activeTab.id}
            ownerHostId={publishedFallbackRef.ownerHostId}
            reason={catchingUp}
            testId={`chat-catching-up-${activeTab.id}`}
          />
        ) : null}
        <QualifiedPublishedCopyContext value={qualifiedCopy}>
          <SubstitutedChatOccurrenceContext
            value={{
              instanceId: activeTab.instanceId,
              ownerRead,
            }}
          >
            <EpicNodeTile
              key={poolCopyEpisodeId}
              node={publishedFallbackRef}
              viewTabId={tabId}
              tileId={groupId}
              epicId={epicId}
              isActive={isActive}
            />
          </SubstitutedChatOccurrenceContext>
        </QualifiedPublishedCopyContext>
      </SubstitutedPublishedChatBanner>
      {substitutionBanner === null ? recovery(false) : null}
    </div>
  );
}

function SubstitutedPublishedChatBanner(props: {
  readonly banner: ComponentProps<typeof ChatDeadTileBannerContainer> | null;
  readonly renderExtraActions?: (inBanner: boolean) => ReactNode;
  readonly children: ReactNode;
}) {
  const [publishedHead, setPublishedHead] = useState<CloudChatSummary | null>(
    null,
  );
  return (
    <>
      {props.banner !== null ? (
        <ChatDeadTileBannerContainer
          {...props.banner}
          renderExtraActions={props.renderExtraActions}
          publishedSourceListing={
            publishedHead ?? props.banner.publishedSourceListing
          }
        />
      ) : null}
      <PublishedCloneListingContext
        value={props.banner === null ? null : setPublishedHead}
      >
        {props.children}
      </PublishedCloneListingContext>
    </>
  );
}

function PendingArtifactTabBody(props: { readonly hostId: string | null }) {
  const signIn = useHostNeedsSignIn(props.hostId);
  const presentation = use(EpicSessionPresentationContext);
  const failed = presentation?.kind === "failed";
  if (!failed && signIn)
    return (
      <>
        <MobileDrawerVisibleTilePaintReporter ready />
        <DocumentSignInRequired />
      </>
    );
  return (
    <>
      <MobileDrawerVisibleTilePaintReporter ready={failed} />
      <div role="status" className="p-4 text-muted-foreground">
        {failed ? "Artifact unavailable." : "Loading…"}
      </div>
    </>
  );
}

/**
 * Renders one tile body with the desktop remote-deleted guard and `isActive`
 * computation. Exported so the mobile single-tile view
 * (`epic-canvas/mobile/mobile-epic-tile-view.tsx`) renders the selected tile
 * through the identical logic instead of duplicating the deleted-guard and the
 * `role && selected && globallyActive` derivation.
 */
export function ActiveTabBody(props: ActiveTabBodyProps) {
  const { activeTab, epicId, groupId, tabId } = props;
  const navigateNested = useEpicNestedFocusNavigation();
  const prepareCloseCanvasTabFocusTarget = useEpicCanvasStore(
    (s) => s.prepareCloseCanvasTabFocusTarget,
  );
  const role = useEpicPermissionRole();
  const snapshotLoaded = useEpicSnapshotLoaded();
  const chatGone = useChatGoneFact(activeTab.id);
  const liveArtifact = useEpicArtifact(activeTab.id);
  // Where the task is read through the index lane, the projection holds no
  // artifact rows, so a body hold is looked up whatever it says.
  const pinsDecide = useArtifactIndexDisplaySession() !== null;
  const heldRecordIds = useHeldArtifactRecordIds(
    isMarkdownArtifactKind(activeTab.type) &&
      (pinsDecide || liveArtifact === null),
  );
  // The projection feeding `liveArtifact` is served by the EPIC SESSION's
  // host - NOT the app-wide active one, which is what this comment used to
  // say and what the read below used to be. `EpicSessionProvider` keeps the
  // previous handle registered and rendered while a re-point establishes and
  // after one fails, so during an A→B re-point the records are still A's
  // while the app-wide pointer already says B. Judging refs against B then
  // inverted the record gate: A-bound tabs read as cross-host (exempt) and
  // B-bound tabs were policed against a projection that could not contain
  // them - reported remote-deleted. Cross-host CHAT refs stay exempt (see
  // `computeIsRemoteDeleted`); "same host" means the SESSION's. This is canvas
  // machinery at epic-view altitude, not a chat tab - hence the canvas host,
  // not `useTabHostId()`.
  const activeHostIdForRecordGate = useCanvasHostId();
  const tabRetraction = useTabRetraction(activeTab, epicId);
  const isRetractedAsRevoked = tabRetraction === "revoked";
  const revokedChatKind = useChatTitleKind(
    isRetractedAsRevoked ? activeTab.id : null,
  );
  // Per-tab membership selectors: each tab only re-renders when its own
  // entry flips, not when any other tab is marked/unmarked.
  const isSelfDeleted = useEpicCanvasStore(
    (s) =>
      activeTab.type === "chat" && s.selfDeletedArtifactIds.has(activeTab.id),
  );
  const hideOwnDeletionCard = useEpicCanvasStore((s) =>
    s.ownArtifactDeletionTabs.has(activeTab.instanceId),
  );
  const isPendingCreate = useEpicCanvasStore((s) =>
    activeTab.type === "terminal"
      ? hasTerminalPendingCreate(
          s.pendingCreateTerminalIdentities,
          activeTab.hostId,
          activeTab.id,
        )
      : s.pendingCreateArtifactIds.has(activeTab.id),
  );
  // Terminals, browser surfaces, diff/PR tiles, workspace files, output
  // windows, the comm graph, and blank tabs are renderer-only, so a cloud
  // artifact lookup miss is not deletion. A blank id is throwaway, the comm
  // graph id is epic-derived, and an output id belongs to a managed command;
  // each surface owns its own lifecycle instead.
  const {
    fallbackRef: copyRef,
    sourceListing,
    qualifiedCopy,
    ownerHostLabel,
    bannerReason: substitutionBanner,
    isRemoteDeleted: projectedRemoteDeleted,
    catchingUp,
    probePoolCopyOwner,
    ownerRead,
    retryUpgradedOwner,
    poolProbeHandshake,
    poolRecoveryOwner,
    poolCopyEpisodeId,
    poolHandingOff,
    onPoolAdopted,
    fatalClose,
    poolIdentityMismatch,
    addressOpen,
  } = usePublishedChatFallbackRef({
    activeTab,
    epicId,
    liveArtifact,
    activeHostId: activeHostIdForRecordGate,
    retractedAsRevoked: isRetractedAsRevoked,
    deletion: {
      snapshotLoaded,
      isSelfDeleted,
      isPendingCreate,
      recordHeld: heldRecordIds.has(activeTab.id),
      chatGone,
      retractedAsDeleted: tabRetraction === "deleted",
    },
  });
  // Where the task is read through the index lane, an artifact tab's own pin
  // decides whether its artifact is gone; the projection decides for a chat.
  const artifactTabAnswer = useArtifactTabAnswer(activeTab, {
    isPendingCreate,
    bodyHeld: heldRecordIds.has(activeTab.id),
    projectedArtifact: liveArtifact,
  });
  const removal = tabRemoval(artifactTabAnswer, projectedRemoteDeleted);
  const isRemoteDeleted = removal === "deleted";
  // The swap to the copy removes the live tile's message box, and a word
  // still being composed in it with it: the live tile stays until it is in.
  const liveTileComposing = useChatTileComposing(activeTab.instanceId);
  const publishedFallbackRef = liveTileComposing ? null : copyRef;
  const retireRefusedAddressOpen = useCallback(
    (members: ReadonlySet<string>) => {
      navigateNested(
        epicId,
        tabId,
        () =>
          useEpicCanvasStore
            .getState()
            .retireRefusedChatTiles(epicId, members, tabId),
        "automatic",
      );
    },
    [navigateNested, epicId, tabId],
  );
  useCloseRefusedAddressOpen({
    address: { epicId, chatId: activeTab.id, hostId: activeTab.hostId },
    instanceId: activeTab.instanceId,
    expectation: addressOpen,
    fatalClose,
    retire: retireRefusedAddressOpen,
    poolIdentityMismatch,
    tagged: activeTab.type === "chat" && activeTab.ownerUserId !== undefined,
  });
  // An opening chat's box needs no role: what is typed in it is this window's.
  const isActive =
    (role !== null || activeTab.type === "chat-opening") &&
    props.selected &&
    props.globallyActive;

  // Reports the SAME isRemoteDeleted value this render already uses for the
  // inline DeletedArtifactBody branch below, into the outside-React registry
  // `tile-surface-membership.ts`'s eligibility check reads - see
  // `remote-deleted-chat-registry.ts`. Chat-only: membership only ever tracks
  // chat instanceIds. Unregisters (reports false) on unmount so a closed
  // tab's entry never lingers.
  //
  // A LAYOUT effect, not a passive one (F2 residual):
  // this render already commits to the inline `DeletedArtifactBody` branch
  // below for a remote-deleted chat, but that alone doesn't remove the
  // hosted owner - `tile-surface-membership.ts`, `tile-surface-environment-
  // registry.ts`, and `StableTileSurfaceHost`'s record all only react to
  // THIS report. Every link in that reaction chain is synchronous
  // (`remote-deleted-chat-registry.ts`'s listener notification and
  // `tile-surface-membership.ts`'s `recomputeMembership` both call their
  // listeners in the same synchronous call stack this layout effect runs
  // in; the `useSyncExternalStore` reads in `StableTileSurfaceHost`/
  // `TileSurfaceRecord` force a synchronous re-render on notification by
  // React's own tearing-avoidance contract). That forced re-render is its
  // own, LATER React commit - not interleaved into this commit's own layout-
  // effect list - but it is still fully synchronous and still resolves
  // strictly before the browser paints, so reporting from a layout effect
  // still closes the gap: the hosted record is gone and membership has
  // dropped the instance before anything is painted, never visible
  // alongside the inline deleted body (verified with a raw non-`act()`
  // macrotask probe - a same-commit sibling layout-effect probe cannot
  // observe this because it necessarily samples before that later commit).
  useLayoutEffect(() => {
    if (activeTab.type !== "chat") return undefined;
    // The published-copy fallback is folded in because the registry's real
    // contract is "ActiveTabBody has taken this chat inline - drop the hosted
    // surface", and the fallback branch below is a second inline takeover.
    // Without it, membership keeps the instance, the environment registry
    // ("removal only by membership") retains a stale visible/anchored
    // snapshot from the unmounted slot, and the hosted live body paints over
    // the copy - the exact two-owners drift this report
    // exists to prevent. Reported through the deletion registry rather than a
    // parallel one so membership has ONE inline-takeover input.
    reportChatRemoteDeletionState(
      activeTab.instanceId,
      isRemoteDeleted || publishedFallbackRef !== null || isRetractedAsRevoked,
    );
    return () => {
      reportChatRemoteDeletionState(activeTab.instanceId, false);
    };
  }, [
    activeTab.type,
    activeTab.instanceId,
    isRemoteDeleted,
    isRetractedAsRevoked,
    publishedFallbackRef,
  ]);
  // The copy branch below renders `publishedFallbackRef` only when the tab is
  // neither deleted nor revoked; that is the copy this tile is showing.
  useChatTileCopySurface({
    epicId,
    chatId: activeTab.id,
    hostId: activeTab.hostId,
    instanceId: activeTab.instanceId,
    ownerTag: openedChatOwnerUserId(activeTab) ?? undefined,
    enabled: activeTab.type === "chat",
    hidden: isRemoteDeleted || isRetractedAsRevoked,
    ref: publishedFallbackRef,
  });

  const hosted =
    surfaceOwnerFor({ node: activeTab, isRemoteDeleted }) === "hosted";
  useInlineChatAnswer(props, [
    removal !== null,
    isRetractedAsRevoked,
    publishedFallbackRef !== null,
    !hosted,
  ]);
  if (artifactTabAnswer === "pending")
    return <PendingArtifactTabBody hostId={activeHostIdForRecordGate} />;
  const removalCard = visibleArtifactRemoval(removal, hideOwnDeletionCard);
  if (removalCard !== null) {
    return (
      <>
        <MobileDrawerVisibleTilePaintReporter ready />
        <DeletedArtifactBody
          removal={removalCard}
          onClose={() => {
            if (!mayCloseTiles(tabId, [activeTab.instanceId])) return;
            navigateNested(
              epicId,
              tabId,
              () =>
                prepareCloseCanvasTabFocusTarget(
                  tabId,
                  groupId,
                  activeTab.instanceId,
                ),
              "user",
            );
          }}
        />
      </>
    );
  }

  // Ahead of the published-copy substitution on purpose: that branch's whole
  // premise is that there is a readable copy to show under the banner, and a
  // revocation is precisely the loss of permission to read one. Rendering the
  // banner ALONE is the honest end state - no transcript, and (per
  // `offersAction`) no clone offer that would fail on the first read.
  if (isRetractedAsRevoked) {
    return (
      <div className="flex h-full min-h-0 flex-1 flex-col">
        <MobileDrawerVisibleTilePaintReporter ready />
        <ChatDeadTileBanner
          hostLabel={ownerHostLabel}
          reason="chat-no-longer-shared"
          // All moot for this reason: the revoked copy never varies by owner
          // and declares `offersAction: false`, so no owner flag can render
          // anything. Passed as the do-nothing values, like `noopBannerAction`.
          ownedByViewer
          ownerName={null}
          cloneTargetLabel={null}
          environmentOwned={false}
          showsPublishedCopy={false}
          chatKind={revokedChatKind}
          onAction={noopBannerAction}
          actionPending={false}
          className={undefined}
          testId={`chat-dead-tile-${activeTab.id}`}
        />
      </div>
    );
  }

  // Keep the recovery lease in the same position when the body changes.
  // A scoped stream is disposed on its last release, which would otherwise
  // close the proven stream before the hosted live tile could acquire it.
  const poolStreamProbe = poolCopyStreamProbe({
    liveTab: activeTab,
    epicId,
    handshake: poolProbeHandshake,
    ownerUserId: poolRecoveryOwner,
    handingOff: poolHandingOff,
    onAdopted: onPoolAdopted,
  });

  if (publishedFallbackRef !== null) {
    return (
      <>
        {poolStreamProbe}
        <PublishedFallbackBody
          activeTab={activeTab}
          publishedFallbackRef={publishedFallbackRef}
          epicId={epicId}
          tabId={tabId}
          groupId={groupId}
          isActive={isActive}
          poolCopyEpisodeId={poolCopyEpisodeId}
          substitutionBanner={substitutionBanner}
          ownerHostLabel={ownerHostLabel}
          sourceListing={sourceListing}
          catchingUp={catchingUp}
          qualifiedCopy={qualifiedCopy}
          ownerRead={ownerRead}
          probePoolCopyOwner={probePoolCopyOwner}
          retryUpgradedOwner={retryUpgradedOwner}
        />
      </>
    );
  }

  if (hosted) {
    return (
      <>
        {poolStreamProbe}
        <TileSurfaceSlot
          node={activeTab}
          epicId={epicId}
          paneId={groupId}
          viewTabId={tabId}
          tabSelected={props.selected}
          canvasPaneActive={props.globallyActive}
        />
      </>
    );
  }

  return (
    <>
      {poolStreamProbe}
      <div className="flex h-full min-h-0 flex-1 flex-col">
        <EpicNodeTile
          node={activeTab}
          viewTabId={tabId}
          tileId={groupId}
          epicId={epicId}
          isActive={isActive}
        />
      </div>
    </>
  );
}

function useInlineChatAnswer(
  props: ActiveTabBodyProps,
  conditions: readonly boolean[],
): void {
  useInlineAnswer(
    props.activeTab.type === "chat" &&
      props.selected &&
      conditions.some(Boolean)
      ? props.activeTab.instanceId
      : null,
  );
}

interface DeletedArtifactBodyProps {
  /**
   * `deleted`: the node was deleted. `missing`: the serving computer, holding
   * the task's whole index, knows no such artifact.
   */
  readonly removal: "deleted" | "missing";
  readonly onClose: () => void;
}

function visibleArtifactRemoval(
  removal: DeletedArtifactBodyProps["removal"] | null,
  hideOwnDeletionCard: boolean,
): DeletedArtifactBodyProps["removal"] | null {
  return removal === "deleted" && hideOwnDeletionCard ? null : removal;
}

function DeletedArtifactBody(props: DeletedArtifactBodyProps): ReactNode {
  const signIn = useThisComputerNeedsSignIn();
  // An artifact made here since the sign-in was lost is unknown to every
  // other computer and to the cloud.
  if (props.removal === "missing" && signIn) return <DocumentSignInRequired />;
  return (
    <div
      data-testid={
        props.removal === "deleted" ? "deleted-node-body" : "missing-node-body"
      }
      className="flex h-full min-h-0 w-full items-center justify-center"
    >
      <div className="flex flex-col items-center gap-3 text-center">
        <p className="text-ui-sm text-muted-foreground">
          {props.removal === "deleted"
            ? "This node was deleted."
            : "This artifact no longer exists."}
        </p>
        <Button
          type="button"
          variant="outline"
          size="sm"
          onClick={props.onClose}
          data-testid="deleted-node-close"
        >
          Close
        </Button>
      </div>
    </div>
  );
}

interface ComputeIsRemoteDeletedArgs {
  readonly snapshotLoaded: boolean;
  readonly leafArtifact: EpicNodeRef | null;
  readonly liveArtifact: EpicArtifactProjection | EpicChatProjection | null;
  readonly isSelfDeleted: boolean;
  /**
   * Symmetric counterpart to `isSelfDeleted`: the local user just initiated
   * creation. The projection miss is "creation in flight", not deletion.
   */
  readonly isPendingCreate: boolean;
  readonly recordHeld: boolean;
  /** The host whose projection `liveArtifact` was resolved from. */
  readonly projectionHostId: string | null;
  /**
   * Same-host counterpart of the cross-host exemption below:
   * true when this SAME-host chat has no local record but is
   * still known to `epic.listCloudChats` (whose host-side filter already
   * excludes anything this host's own registry has tombstoned - see
   * `usePublishedChatFallbackRef`, which computes this alongside the
   * substitution ref so the two never disagree).
   */
  readonly isCloudKnown: boolean;
  /** Whether cloud-list absence is an answered fact, not pending/error. */
  readonly cloudListAuthorizesChatAbsence: boolean;
  /** Whether the cloud list has answered this session, not merely cannot. */
  readonly cloudListAnswered: boolean;
  /** What says the chat is gone from this epic session, `null` for nothing. */
  readonly chatGone: ChatGoneFact | null;
  /**
   * The record plane said this chat was DELETED (a `remove`
   * delta whose reason is `deleted`), as opposed to merely absent from a
   * projection.
   */
  readonly retractedAsDeleted: boolean;
}

function chatAbsenceIsAuthoritative(args: ComputeIsRemoteDeletedArgs): boolean {
  return (
    args.projectionHostId !== null &&
    args.cloudListAuthorizesChatAbsence &&
    chatFactClosesTab(args.chatGone, args.cloudListAnswered)
  );
}

function recordListsAnsweredFor(
  ref: EpicCanvasTileRef,
  args: ComputeIsRemoteDeletedArgs,
): boolean {
  if (ref.type === "chat") return chatAbsenceIsAuthoritative(args);
  return true;
}

function computeIsRemoteDeleted(args: ComputeIsRemoteDeletedArgs): boolean {
  const {
    snapshotLoaded,
    leafArtifact,
    liveArtifact,
    isSelfDeleted,
    isPendingCreate,
    projectionHostId,
    isCloudKnown,
    retractedAsDeleted,
  } = args;
  if (!snapshotLoaded) return false;
  if (leafArtifact === null) return false;
  // The chat record plane's deletion delta is positive evidence, including
  // when the bound chat is cross-host or its published copy still exists.
  if (retractedAsDeleted) return true;
  // Until the app-wide host binding and both record lists answer, absence
  // cannot be classified. A disabled or failed query is not evidence that the
  // bound chat disappeared.
  if (!recordListsAnsweredFor(leafArtifact, args)) return false;
  // A ref bound to another host is invisible to this device's projection by
  // construction - its record is HOST-AUTHORITATIVE, living in the OWNER
  // host's registry - so a cross-host live tab (a reachable owner's row
  // opened from the unified sidebar) must not read as "remotely deleted".
  //
  // This device may hold a REPLICA of an agent bound to another of the user's
  // machines, and a replica arrives on the record feed's schedule, so any
  // window before the inbox has caught up would otherwise close a tile whose
  // agent is alive on its own host. Artifacts stay doc-shared and stay out.
  //
  // The `projectionHostId === null` half is folded in here rather than left
  // to `chatAbsenceIsAuthoritative` above, which answers for chats only: with
  // no projection host there is nothing to compare a ref's binding against,
  // so absence cannot be classified for either kind.
  //
  // Mirrors `isTileRefRecordLive`'s exemption and shares its predicate - the
  // two record-liveness gates must agree, or a click opens a tile the surface
  // then refuses to mount.
  if (
    isHostAuthoritativeRef(leafArtifact) &&
    (projectionHostId === null || leafArtifact.hostId !== projectionHostId)
  ) {
    return false;
  }
  if (liveArtifact !== null || args.recordHeld) return false;
  if (isSelfDeleted) return false;
  if (isPendingCreate) return false;
  if (leafArtifact.type === "chat" && isCloudKnown) return false;
  return true;
}
