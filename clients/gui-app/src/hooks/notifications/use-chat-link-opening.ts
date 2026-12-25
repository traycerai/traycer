import { use, useEffect, useMemo } from "react";
import { QueryClientContext } from "@tanstack/react-query";
import { v4 as uuidv4 } from "uuid";
import type { ChatLink } from "@traycer-clients/shared/platform/chat-link";
import { useShellLocalPlaneAdmission } from "@/hooks/auth/use-shell-local-plane-admission";
import { useEffectiveHostId } from "@/hooks/host/use-effective-host-id";
import type { NotificationActivationController } from "@/hooks/notifications/use-notification-activation";
import { cloudChatViewerIdSnapshot } from "@/lib/chats/cloud-chat-list-cache";
import { useHostBinding } from "@/lib/host";
import { resolveAppWideHostClient } from "@/lib/host/binding-host-client";
import { isChatGone } from "@/lib/notifications/is-chat-gone";
import { markChatLinkRequest } from "@/lib/chat-link-requests";
import { chatLinkRefusedToast } from "@/lib/toast/channels";
import { useWindowsBridgeHydrated } from "@/providers/windows-bridge-context";
import { useAuthStore } from "@/stores/auth/auth-store";
import {
  useNotificationEventsStore,
  type NotificationClickEvent,
} from "@/stores/notifications/notification-events-store";
import { useNotificationOpeningStore } from "@/stores/notifications/notification-opening-store";
import { useOnboardingStore } from "@/stores/onboarding/onboarding-store";

/** A link can start the app, whose first cloud read also has to connect. */
const CHAT_LINK_WAIT_MS = 5_000;

/**
 * Opens the chat of the "Open in Traycer" link that `event` delivered, `null`
 * for any other press, as a pressed notification does. The link waits for the
 * sign-in, whoever's it is, for the first-run tour and for the window's tabs.
 * Traycer cloud is then asked for its bot and the chat, and a refusal of
 * either is told instead.
 *
 * It opens nothing if a notification or another link was opened meanwhile, or
 * another account signed in.
 */
export function useChatLinkOpening(
  event: NotificationClickEvent | null,
  link: ChatLink | null,
  activate: NotificationActivationController["activate"],
): void {
  const binding = useHostBinding();
  const queryClient = use(QueryClientContext);
  const effectiveHostId = useEffectiveHostId();
  const client = useMemo(
    () => resolveAppWideHostClient(binding, effectiveHostId),
    [binding, effectiveHostId],
  );
  const { admitted } = useShellLocalPlaneAdmission();
  const signedIn = useAuthStore((state) => state.status === "signed-in");
  const tourDone = useOnboardingStore((state) => state.completedAt !== null);
  const tabsReady = useWindowsBridgeHydrated();

  const showable = admitted && (tourDone || !signedIn) && tabsReady;

  useEffect(() => {
    if (event === null || link === null || !showable) return;
    if (client === null || queryClient === undefined) return;
    useNotificationEventsStore.getState().consume(event);
    const { epicId, botChatId, chatId } = link;
    const opening = `chat-link:${uuidv4()}`;
    const viewerUserId = cloudChatViewerIdSnapshot();
    useNotificationOpeningStore.setState({ feedId: opening });
    const refusals = Array.from(new Set([botChatId, chatId]), (id) =>
      isChatGone({
        queryClient,
        client,
        epicId,
        chatId: id,
        waitMs: CHAT_LINK_WAIT_MS,
      }),
    );
    void Promise.all(refusals).then((refused) => {
      if (useNotificationOpeningStore.getState().feedId !== opening) return;
      useNotificationOpeningStore.setState({ feedId: null });
      if (cloudChatViewerIdSnapshot() !== viewerUserId) return;
      if (refused.includes(true)) {
        chatLinkRefusedToast.info(
          "This chat was deleted, or you don't have access to it.",
        );
        return;
      }
      markChatLinkRequest({ epicId, chatId, focusedAt: event.receivedAt });
      activate({
        payload: { kind: "chat", epicId, chatId },
        receivedAt: event.receivedAt,
        feedId: null,
        originHostId: null,
        onResult: null,
      });
    });
  }, [activate, client, event, link, queryClient, showable]);
}
