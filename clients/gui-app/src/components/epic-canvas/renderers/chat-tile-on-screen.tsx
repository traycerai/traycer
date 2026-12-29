import { use, useEffect } from "react";
import {
  FirstChatInstance,
  isFirstChatHidden,
  useFirstChatHidden,
} from "../first-chat-pending";
import type { GuiHarnessId } from "@traycer/protocol/host/index";
import type { ChatSurfaceAttentionStore } from "@/components/chat/chat-surface-attention-context";
import { useTabBodySelected } from "@/components/epic-canvas/canvas/tab-body-selected-context";
import {
  usePaneFocused,
  usePaneVisible,
} from "@/components/epic-tabs/pane-visibility-context";
import {
  useBackgroundTranscriptLoad,
  type BackgroundTranscriptWork,
} from "@/hooks/chats/use-background-transcript";
import {
  useAgentSkillsQuery,
  type AgentSkillsScope,
} from "@/hooks/harnesses/use-agent-skills-query";
import { useGuiHarnessCommandsQuery } from "@/hooks/harnesses/use-gui-harness-catalog";
import { useHostQuery } from "@/hooks/host/use-host-query";
import { useTabHostClient } from "@/hooks/host/use-tab-host-client";
import { useProvidersListForClient } from "@/hooks/providers/use-providers-list-query";
import { useWorkerSkillChanges } from "@/hooks/skill-store/use-worker-skill-changes";
import {
  useMeasureElement,
  type MeasuredElement,
} from "@/hooks/ui/use-measured-element-height";
import {
  isDocumentVisible,
  subscribeDocumentVisibility,
} from "@/lib/dom/document-visibility";
import type {
  ChatSessionState,
  ChatSessionStoreHandle,
} from "@/stores/chats/chat-session-store";
import { chatTileActivationQueryPolicy } from "./chat-tile-activation-query-policy";
import { chatTileCatalogActivity } from "./chat-tile-surface-activity";
import {
  useAgentInstallMoved,
  type DrawnAgentInstall,
} from "./use-chat-agent-install";

/** The installs that the tile's own sends wait for. */
export interface ChatTileInstalls {
  readonly nextStep: DrawnAgentInstall;
  readonly sendNow: DrawnAgentInstall;
  readonly onMoved: () => void;
}

interface ChatTileOnScreenProps {
  readonly handle: Pick<
    ChatSessionStoreHandle,
    "setSurfaceVisibility" | "clearSurfaceVisibility" | "setSurfaceAttending"
  >;
  readonly epicId: string;
  readonly chatId: string;
  readonly viewTabId: string;
  readonly isActive: boolean;
  readonly isCopy: boolean;
  readonly readOnlyNotice: string | null;
  /** The chat's host still asks whether the reader may open it. */
  readonly asksAccess: boolean;
  readonly worktreeBinding: ChatSessionState["worktreeBinding"];
  /** Where the folders found missing go. */
  readonly refreshMissingWorktreePaths: ChatSessionState["refreshMissingWorktreePaths"];
  readonly courierChat: boolean;
  readonly surfaceAttention: ChatSurfaceAttentionStore;
  /** The dock over the transcript, measured here for its owner. */
  readonly dock: MeasuredElement;
  /** Whose commands the tile's own sends name. */
  readonly commands: {
    readonly harnessId: GuiHarnessId;
    readonly profileId: string | null;
    readonly workingDirectories: ReadonlyArray<string>;
    readonly agentSkills: AgentSkillsScope;
  };
  readonly installs: ChatTileInstalls;
  /** The view of the chat that is not drawn, loaded while this one is seen. */
  readonly otherView: BackgroundTranscriptWork;
}

/**
 * What a chat's tile does only while it is on screen, or in focus there: it
 * tells the session it is seen and attended, holds the dock's height while it
 * is hidden, asks for the lists and folders the tile draws from, and loads the
 * chat's other view. The tile
 * follows what this asks for and never reads whether it is on screen, so it
 * is not drawn when its task leaves or returns.
 *
 * It draws nothing, and stands last in the tile: the dock's hold begins after
 * the transcript's own layout effects.
 */
export function ChatTileOnScreen(props: ChatTileOnScreenProps): null {
  const { handle, epicId, chatId, viewTabId, surfaceAttention, dock } = props;
  const tabSelected = useTabBodySelected();
  // On screen = the pane is shown AND this tab is the pane's front tab. Pane
  // focus is deliberately excluded - an unfocused split pane is still visible.
  const visible = usePaneVisible() && tabSelected;
  const focused = chatTileCatalogActivity(
    usePaneFocused(),
    tabSelected,
    props.isActive,
  );
  useMeasureElement(dock.element, !visible, dock.setHeight, "before-paint");
  // Surface visibility for the stream-flush coordinator's tiered flush rate.
  // The same chat rendered by several surfaces rolls up to visible-if-any
  // inside the handle.
  useEffect(() => {
    handle.setSurfaceVisibility(viewTabId, visible);
    return () => {
      handle.clearSurfaceVisibility(viewTabId);
    };
  }, [handle, visible, viewTabId]);
  const instance = use(FirstChatInstance) ?? "";
  const covered = useFirstChatHidden(instance);
  // Attention for requests an agent raised: this surface shows the chat, it
  // is the focused one, and the window is visible and has focus. The agent
  // waits briefly for a live answer only while some surface attends.
  useEffect(() => {
    // The pane can register its cover in layout after this render.
    if (!visible || !focused || covered || isFirstChatHidden(instance)) return;
    const report = (): void => {
      const now = isDocumentVisible() && document.hasFocus();
      surfaceAttention.setAttending(now);
      handle.setSurfaceAttending(viewTabId, now);
    };
    report();
    const unsubscribe = subscribeDocumentVisibility(report);
    window.addEventListener("focus", report);
    window.addEventListener("blur", report);
    return () => {
      unsubscribe();
      window.removeEventListener("focus", report);
      window.removeEventListener("blur", report);
      surfaceAttention.setAttending(false);
      handle.setSurfaceAttending(viewTabId, false);
    };
  }, [
    covered,
    focused,
    handle,
    instance,
    surfaceAttention,
    viewTabId,
    visible,
  ]);
  const asks = chatTileActivationQueryPolicy({
    isCopy: props.isCopy,
    readOnlyNotice: props.readOnlyNotice,
    surfaceVisible: visible,
    surfaceFocused: focused,
    hasWorktreeBinding:
      props.worktreeBinding !== null &&
      props.worktreeBinding.entries.length > 0,
    asksAccess: props.asksAccess,
  });
  // Pair the missing-folder send-disable with an on-focus / pane-activation
  // re-check so restoring a deleted folder clears the disable without a send or
  // reload. A copy's workspace belongs to its owner, so its serving host never
  // enables this activation query.
  useChatMissingWorktreeFocusRefresh({
    refreshMissingWorktreePaths: props.refreshMissingWorktreePaths,
    epicId,
    chatId,
    enabled: asks.refreshMissingWorktreePaths,
  });
  const client = useTabHostClient();
  useProvidersListForClient(client, { enabled: visible, subscribed: visible });
  // The tile's own send paths - next steps, inline edit - never touch the
  // composer, so they cannot read the catalog off its picker store. Asked for
  // under the predicate of the composer's own read: when both are on, TanStack
  // Query dedupes the subscribers into one fetch.
  const { harnessId, profileId, workingDirectories, agentSkills } =
    props.commands;
  const discovers = {
    enabled: asks.discoverActionSlashCommands,
    subscribed: asks.discoverActionSlashCommands,
  };
  useGuiHarnessCommandsQuery(client, harnessId, workingDirectories, {
    profileId,
    ...discovers,
  });
  useAgentSkillsQuery(client, harnessId, agentSkills, discovers);
  const { nextStep, sendNow, onMoved } = props.installs;
  useAgentInstallMoved(client, nextStep, visible, onMoved);
  useAgentInstallMoved(client, sendNow, visible, onMoved);
  useWorkerSkillChanges({
    taskId: epicId,
    chatId,
    reading: props.courierChat && visible,
  });
  useBackgroundTranscriptLoad(props.otherView, visible);
  return null;
}

/**
 * Re-checks the chat's bound folders for on-disk existence whenever this pane is
 * visible and the window regains focus, and syncs the fresh missing set into the
 * chat store. This is what makes the composer's missing-folder send-disable
 * recoverable: `worktree.getBinding` recomputes `missingWorktreePaths`
 * server-side, so restoring a deleted folder and returning to the window lifts
 * the disable without a send or reload (the on-send re-stat is otherwise the
 * only recompute trigger, which a disabled composer can never reach).
 *
 * Scoped to the visible SURFACE (pane visible AND this tab selected) via the
 * `enabled` gate so backgrounded keep-alive chats - including a non-front tab
 * stacked in the same visible pane - don't all re-stat on every window focus;
 * selecting the tab re-enables the query (with `staleTime: 0`) and refetches,
 * which doubles as the surface-activation re-check. Copies stay disabled because
 * their workspace belongs to the owner, not the host serving the copy.
 */
function useChatMissingWorktreeFocusRefresh(args: {
  readonly refreshMissingWorktreePaths: ChatSessionState["refreshMissingWorktreePaths"];
  readonly epicId: string;
  readonly chatId: string;
  readonly enabled: boolean;
}): void {
  const client = useTabHostClient();
  const bindingQuery = useHostQuery({
    cacheKeyIdentity: undefined,
    client,
    method: "worktree.getBinding",
    params: { epicId: args.epicId, ownerId: args.chatId, ownerKind: "chat" },
    options: {
      enabled: args.enabled,
      poll: false,
      staleTime: 0,
      refetchOnWindowFocus: true,
    },
  });
  const refreshedMissing = bindingQuery.data?.missingWorktreePaths ?? null;
  const { refreshMissingWorktreePaths } = args;
  useEffect(() => {
    if (refreshedMissing === null) return;
    refreshMissingWorktreePaths(refreshedMissing);
  }, [refreshedMissing, refreshMissingWorktreePaths]);
}
