import { taskPanelChatList } from "@/components/task-bots/chat-rows";
import { useMaybeEpicStore } from "@/hooks/use-epic-store";
import { usePanelVisibilityOverrides } from "@/lib/layout/rail-view";
import { epicTerminalUiIdentityKey } from "@/lib/terminals/pending-create-identity";
import type {
  LeftPanelId,
  PanelVisibilityOverrideById,
} from "@/lib/left-panel-ids";
import { prDetailTileId } from "@/lib/pr/pr-detail-tile";
import { isTileRefRecordBacked } from "@/stores/epics/canvas/tile-schema";
import { browserSessionTileId } from "@/stores/epics/canvas/tile-schema/browser-tile";
import {
  TILE_KIND_BROWSER_SESSION,
  TILE_KIND_GIT_DIFF,
  TILE_KIND_PR_DETAIL,
  TILE_KIND_PR_DIFF,
  TILE_KIND_PUBLISHED_CHAT,
  TILE_KIND_SIMULATOR,
  TILE_KIND_SNAPSHOT_DIFF,
} from "@/stores/epics/canvas/tile-kinds";
import {
  isWorkspaceFileRef,
  WORKSPACE_FILE_TAB_KIND,
  type EpicCanvasTileRef,
} from "@/stores/epics/canvas/types";
import {
  currentPanelVisibilityOverrides,
  useLeftPanelStore,
} from "@/stores/epics/left-panel-store";
import type {
  OpenEpicState,
  OpenEpicStoreHandle,
} from "@/stores/epics/open-epic/store";
import { requestSidebarNodeReveal } from "@/stores/epics/sidebar-node-reveal-store";
import { requestFileTreeReveal } from "@/stores/file-tree/file-tree-reveal-store";
import {
  isThreadFollowed,
  useThreadReadStore,
} from "@/stores/task-bots/thread-read-store";
import { isTaskSkill } from "./task-artifacts-model";

/** The open task's records a reveal reads to find a tile's row. */
type SidebarRevealState = Pick<
  OpenEpicState,
  "chats" | "tuiAgents" | "artifacts" | "deletedArtifacts"
>;

/** The panel a tile's reveal shows, and the row it asks that panel to reveal. */
interface SidebarRevealTarget {
  readonly panelId: LeftPanelId;
  readonly nodeId: string | null;
}

/** The chat a tile shows, whose row a reveal lands on; null for any other tile. */
function revealedChatIdOf(tab: EpicCanvasTileRef): string | null {
  switch (tab.type) {
    case "chat":
      return tab.id;
    case TILE_KIND_PUBLISHED_CHAT:
      return tab.chatId;
    case TILE_KIND_SNAPSHOT_DIFF:
      return tab.diff.chatId;
    default:
      return null;
  }
}

function panelIdForTabType(tabType: EpicCanvasTileRef["type"]): LeftPanelId {
  // A terminal agent's row is listed above the task's terminals.
  if (tabType === "terminal" || tabType === "terminal-agent") {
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
 * Where a tile's Reveal in Sidebar lands, among the panels the person has not
 * switched off: a bot in Bots, a thread in Threads, a terminal agent above
 * Terminals, a skill in Skills or else in Artifacts, and every other tile in
 * the panel of its kind. Null where no such panel has a row for it, and then
 * the reveal is neither offered nor run. `state` is null before the task's
 * session is open, when only the panel of a tile's kind is known.
 */
function sidebarRevealTarget(
  state: SidebarRevealState | null,
  tab: EpicCanvasTileRef,
  visibility: PanelVisibilityOverrideById,
): SidebarRevealTarget | null {
  const shown = (panelId: LeftPanelId): boolean =>
    visibility[panelId] !== false;
  const rowTarget = rowTileTarget(state, tab);
  if (rowTarget !== undefined) {
    return rowTarget !== null && shown(rowTarget.panelId) ? rowTarget : null;
  }
  const nodeId = sidebarRevealNodeIdForTab(tab);
  if (
    nodeId !== null &&
    state !== null &&
    shown("skills") &&
    isTaskSkill(state.artifacts, nodeId)
  ) {
    return { panelId: "skills", nodeId };
  }
  const panelId = panelIdForTabType(tab.type);
  return shown(panelId) ? { panelId, nodeId } : null;
}

/**
 * The row a chat or terminal-agent tile's reveal lands on whatever is shown,
 * null where the sidebar lists no row for it, and undefined for any other
 * tile.
 */
function rowTileTarget(
  state: SidebarRevealState | null,
  tab: EpicCanvasTileRef,
): SidebarRevealTarget | null | undefined {
  const chatId = revealedChatIdOf(tab);
  if (chatId !== null) {
    const list = state === null ? null : taskPanelChatList(state, chatId);
    if (list === null) return null;
    return { panelId: list === "bots" ? "chats" : "threads", nodeId: chatId };
  }
  if (tab.type !== "terminal-agent") return undefined;
  const agents = state?.tuiAgents.byId;
  const listed =
    agents !== undefined &&
    Object.hasOwn(agents, tab.id) &&
    agents[tab.id].archivedAt === null;
  return listed ? { panelId: "terminals", nodeId: tab.id } : null;
}

/** Whether a tile's Reveal in Sidebar has a shown panel to land on. */
export function useSidebarRevealOffered(tab: EpicCanvasTileRef): boolean {
  const visibility = usePanelVisibilityOverrides();
  return useMaybeEpicStore(
    (state) => sidebarRevealTarget(state, tab, visibility) !== null,
    sidebarRevealTarget(null, tab, visibility) !== null,
  );
}

/**
 * Runs a tile's Reveal in Sidebar ({@link sidebarRevealTarget}): asks the
 * panel to reveal the row, then shows it. Threads lists every thread first
 * when the person does not follow the one revealed. Nothing changes where the
 * reveal has no shown panel.
 */
export function revealTileInSidebar(
  handle: OpenEpicStoreHandle | null,
  tabId: string,
  tab: EpicCanvasTileRef,
): void {
  const state = handle === null ? null : handle.store.getState();
  const target = sidebarRevealTarget(
    state,
    tab,
    currentPanelVisibilityOverrides(),
  );
  if (target === null) return;
  const chatId = revealedChatIdOf(tab);
  if (target.panelId === "threads" && state !== null && chatId !== null) {
    const chat = state.chats.byId[chatId];
    if (
      !isThreadFollowed(useThreadReadStore.getState(), chat, chat.ownedByViewer)
    ) {
      useLeftPanelStore.getState().setThreadFilter("all");
    }
  }
  // The workspace file tree cannot find a lazily listed file on its own, so
  // it is told which one, before the switch so a panel that mounts on it
  // reads the request on its first render.
  if (isWorkspaceFileRef(tab)) {
    requestFileTreeReveal(tabId, {
      hostId: tab.hostId,
      workspacePath: tab.workspacePath,
      filePath: tab.filePath,
    });
  }
  if (target.nodeId !== null) requestSidebarNodeReveal(tabId, target.nodeId);
  useLeftPanelStore.getState().setActivePanelIdAndExpand(tabId, target.panelId);
}
