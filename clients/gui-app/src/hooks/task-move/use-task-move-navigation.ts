import { useNavigate, useRouter } from "@tanstack/react-router";
import { showTaskPanel } from "@/components/task-bots/task-panel/task-panel-open";
import { openTaskChatInPane } from "@/lib/bots-in-tasks/open-task-pane";
import { getOpenEpicRegistry } from "@/lib/registries/epic-session-registry";
import { subscribeToRegisteredEpics } from "@/lib/registries/subscribe-to-registered-epics";
import {
  readActiveEpicIdFromPath,
  readActiveEpicTabIdFromPath,
} from "@/lib/routes";
import { closeSystemOverlay } from "@/lib/settings-navigation";
import { activateTabIntent } from "@/lib/tab-navigation";
import { openEpicFromListIntent } from "@/lib/tab-navigation/intents";
import type { MoveRemedy } from "@/lib/task-move/task-move-reason";
import { TRANSCRIPT_JUMP_TTL_MS } from "@/stores/chats/chat-transcript-jump-store";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { requestPanelChatReveal } from "@/stores/epics/sidebar-node-reveal-store";
import { useTaskPanelStore } from "@/stores/task-bots/task-panel-store";

type ChatRemedy = Extract<MoveRemedy, { readonly chat: unknown }>;

// Closing the dialog unmounts it before History has opened the task. Only
// the latest press in this window can still be waiting for its destination.
let cancelPending: (() => void) | null = null;

export function useTaskMoveNavigation(
  taskId: string,
  title: string | null,
): (action: ChatRemedy) => void {
  const router = useRouter();
  const navigate = useNavigate();
  return ({ label, chat }) => {
    cancelPending?.();
    closeSystemOverlay();
    const destination = (pathname: string) =>
      readActiveEpicIdFromPath(pathname) === taskId
        ? readActiveEpicTabIdFromPath(pathname)
        : null;
    let tabId = destination(router.state.location.pathname);
    const registry = getOpenEpicRegistry();
    let stopWaiting: (() => void) | undefined;
    const cancel = () => {
      if (cancelPending !== cancel) return;
      cancelPending = null;
      window.clearTimeout(timer);
      stopNavigation();
      stopWaiting?.();
    };
    cancelPending = cancel;
    const timer = window.setTimeout(cancel, TRANSCRIPT_JUMP_TTL_MS);
    const stopNavigation = router.subscribe(
      "onBeforeNavigate",
      ({ toLocation }) => {
        const next = destination(toLocation.pathname);
        if (next === null || tabId !== null) cancel();
        else tabId = next;
      },
    );

    const arrive = () => {
      if (cancelPending !== cancel) return;
      const active = destination(router.state.location.pathname);
      if (active === null || (tabId !== null && tabId !== active)) {
        cancel();
        return;
      }
      tabId = active;
      stopWaiting?.();
      const open = () => {
        if (cancelPending !== cancel) return;
        if (
          destination(router.state.location.pathname) !== active ||
          useEpicCanvasStore.getState().activeTabId !== active
        ) {
          cancel();
          return;
        }
        const handle = registry.peek(taskId);
        if (!handle?.store.getState().snapshotLoaded) return;
        cancel();
        if (label === "See chats") {
          showTaskPanel(taskId, "bots", "all");
          const panel = useTaskPanelStore.getState();
          panel.setShowWorkers(active, true);
          panel.clearSearch(active);
          const { byId } = handle.store.getState().chats;
          if (!Object.hasOwn(byId, chat.chatId)) return;
          const row = byId[chat.chatId];
          if (
            row.id === chat.chatId &&
            row.userId === chat.ownerUserId &&
            (row.hostId ?? handle.hostId) === chat.hostId
          )
            requestPanelChatReveal(active, chat.chatId);
          return;
        }
        openTaskChatInPane(
          {
            taskId,
            chatId: chat.chatId,
            name: chat.title,
            ownerHostId: chat.hostId,
            ownerUserId: chat.ownerUserId,
            sessionHostId: handle.hostId,
          },
          null,
          label === "Open chat" ? "threads" : "bots",
        );
      };
      stopWaiting = subscribeToRegisteredEpics(registry, [taskId], open);
      open();
    };
    if (tabId !== null) {
      arrive();
      return;
    }
    stopWaiting = router.subscribe("onResolved", arrive);
    if (
      !activateTabIntent(
        navigate,
        openEpicFromListIntent({
          epicId: taskId,
          focus: undefined,
          name: title ?? undefined,
          replaceEmptyDraftId: null,
        }),
        { onRejected: cancel },
      )
    )
      cancel();
  };
}
