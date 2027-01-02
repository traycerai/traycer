import { use, useEffect, useMemo } from "react";
import { QueryClientContext } from "@tanstack/react-query";
import { v4 as uuidv4 } from "uuid";
import {
  PENDING_MOBILE_TASK_LINK,
  type ChatLink,
  type TaskLink,
} from "@traycer-clients/shared/platform/chat-link";
import { useEffectiveHostId } from "@/hooks/host/use-effective-host-id";
import type { NotificationActivationController } from "@/hooks/notifications/use-notification-activation";
import { cloudChatViewerIdSnapshot } from "@/lib/chats/cloud-chat-list-cache";
import { useHostBinding } from "@/lib/host";
import { resolveAppWideHostClient } from "@/lib/host/binding-host-client";
import { isChatGone } from "@/lib/notifications/is-chat-gone";
import { useAppLinkReady } from "@/hooks/notifications/use-app-link-ready";
import { markChatLinkRequest } from "@/lib/chat-link-requests";
import { isMobileApp } from "@/lib/mobile-app";
import { readTaskLinkAccess } from "@/lib/notifications/is-task-link-refused";
import { chatLinkRefusedToast } from "@/lib/toast/channels";
import {
  showDeniedTaskLink,
  useDeniedTaskLink,
} from "@/stores/notifications/denied-task-link";
import { currentViewerGeneration } from "@/stores/auth/viewer-generation";
import {
  useNotificationEventsStore,
  type NotificationClickEvent,
} from "@/stores/notifications/notification-events-store";
import { useNotificationOpeningStore } from "@/stores/notifications/notification-opening-store";

/** A link can start the app, whose first cloud read also has to connect. */
const APP_LINK_WAIT_MS = 5_000;

/**
 * Opens the task or chat of the "Open in Traycer" link that `event` delivered, `null`
 * for any other press, as a pressed notification does. The link waits for the
 * sign-in, whoever's it is, for the first-run tour and for the window's tabs.
 * Traycer cloud checks the task, or both the bot and the chat for a chat link.
 *
 * It opens nothing if a notification or another link was opened meanwhile, or
 * another account signed in.
 */
export function useChatLinkOpening(
  event: NotificationClickEvent | null,
  link: TaskLink | ChatLink | null,
  activate: NotificationActivationController["activate"],
): boolean {
  const binding = useHostBinding();
  const queryClient = use(QueryClientContext);
  const effectiveHostId = useEffectiveHostId();
  const client = useMemo(
    () => resolveAppWideHostClient(binding, effectiveHostId),
    [binding, effectiveHostId],
  );
  const showable = useAppLinkReady();

  const ready = showable && client !== null && queryClient !== undefined;
  useEffect(() => {
    if (event === null) return;
    const store = useNotificationEventsStore.getState();
    if (store.notificationEvent !== event) return;
    clearPreviousInvitation(ready, link);
    if (link === null || !ready) return;
    store.consume(event);
    const { epicId } = link;
    const opening = `${link.kind}:${uuidv4()}`;
    const viewerUserId = cloudChatViewerIdSnapshot();
    const viewer = currentViewerGeneration();
    useDeniedTaskLink.setState({ link: null });
    if (
      (isMobileApp() || link.kind === "taskLink") &&
      event.userId !== null &&
      event.userId !== viewerUserId
    )
      return;
    // Phone activations check the live grant for every route, including a
    // direct task link. Do not issue the same lookup twice on that path.
    if (isMobileApp() && link.kind === "taskLink") {
      activate({
        payload: { kind: "epic", epicId },
        receivedAt: event.receivedAt,
        feedId: null,
        originHostId: null,
        onResult: null,
      });
      return;
    }
    useNotificationOpeningStore.setState({ feedId: opening });
    const refusals =
      link.kind === "taskLink"
        ? [
            readTaskLinkAccess(
              queryClient,
              client,
              epicId,
              APP_LINK_WAIT_MS,
            ).then((answer) => answer === "denied"),
          ]
        : Array.from(new Set([link.botChatId, link.chatId]), (id) =>
            isChatGone({
              queryClient,
              client,
              epicId,
              chatId: id,
              waitMs: APP_LINK_WAIT_MS,
            }),
          );
    void Promise.all(refusals).then((refused) => {
      if (useNotificationOpeningStore.getState().feedId !== opening) return;
      useNotificationOpeningStore.setState({ feedId: null });
      if (
        currentViewerGeneration() !== viewer ||
        cloudChatViewerIdSnapshot() !== viewerUserId
      )
        return;
      if (useNotificationEventsStore.getState().notificationEvent !== null)
        return;
      if (refused.includes(true)) {
        if (link.kind === "taskLink") {
          showDeniedTaskLink(epicId);
        } else {
          chatLinkRefusedToast.info(
            "This chat was deleted, or you don't have access to it.",
          );
        }
        return;
      }
      if (link.kind === "chatLink") {
        markChatLinkRequest({
          epicId,
          chatId: link.chatId,
          focusedAt: event.receivedAt,
        });
      }
      activate({
        payload:
          link.kind === "taskLink"
            ? { kind: "epic", epicId }
            : { kind: "chat", epicId, chatId: link.chatId },
        receivedAt: event.receivedAt,
        feedId: null,
        originHostId: null,
        onResult: null,
      });
    });
  }, [activate, client, event, link, queryClient, ready]);
  return ready;
}

function clearPreviousInvitation(
  ready: boolean,
  link: TaskLink | ChatLink | null,
): void {
  // A new press replaces any invitation still waiting through sign-in.
  if (isMobileApp() && (ready || link?.kind !== "taskLink")) {
    try {
      window.localStorage.removeItem(PENDING_MOBILE_TASK_LINK);
    } catch {
      // Storage can be unavailable while the current view is live.
    }
  }
}
