import { useEffect } from "react";
import type { ConnectorLink } from "@traycer-clients/shared/platform/connector-link";
import { useAppLinkReady } from "@/hooks/notifications/use-app-link-ready";
import type { NotificationActivationController } from "@/hooks/notifications/use-notification-activation";
import {
  useNotificationEventsStore,
  type NotificationClickEvent,
} from "@/stores/notifications/notification-events-store";

/**
 * Opens the connector of the dashboard's "Add to a bot" link that `event`
 * delivered, `null` for any other press, with the choice of a bot open.
 */
export function useConnectorLinkOpening(
  event: NotificationClickEvent | null,
  link: ConnectorLink | null,
  activate: NotificationActivationController["activate"],
): void {
  const ready = useAppLinkReady();

  useEffect(() => {
    if (event === null || link === null || !ready) return;
    useNotificationEventsStore.getState().consume(event);
    activate({
      payload: {
        kind: "connectors",
        environmentId: link.environmentId,
        catalogueId: link.catalogueId,
        addToBot: true,
      },
      receivedAt: event.receivedAt,
      feedId: null,
      originHostId: null,
      onResult: null,
    });
  }, [activate, event, link, ready]);
}
