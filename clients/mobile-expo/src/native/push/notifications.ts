/** The phone's notifications, in the shape today's phone shell drives them. */
import * as Notifications from "expo-notifications";
import type {
  CapacitorPushPermissionState,
  PushNotificationAction,
  PushNotificationsPluginSlice,
  PushRegistrationError,
  PushRegistrationToken,
} from "../../../../mobile/src/push-registration";
import type {
  DeliveredNotificationList,
  DeliveredNotificationsPluginSlice,
} from "../../../../mobile/src/delivered-notifications";
import type { AppBadgePluginSlice } from "../../../../mobile/src/app-badge";

type Subscribe =
  | readonly ["registration", (token: PushRegistrationToken) => void]
  | readonly ["registrationError", (error: PushRegistrationError) => void]
  | readonly [
      "pushNotificationActionPerformed",
      (action: PushNotificationAction) => void,
    ];

interface ListenerHandle {
  remove(): Promise<void>;
}

function permissionOf({
  ios,
  granted,
  status,
}: Notifications.NotificationPermissionsStatus): CapacitorPushPermissionState {
  // `granted` counts a provisional or App Clip permission as undecided.
  if (
    granted ||
    ios?.status === Notifications.IosAuthorizationStatus.PROVISIONAL ||
    ios?.status === Notifications.IosAuthorizationStatus.EPHEMERAL
  )
    return "granted";
  return status === "denied" ? "denied" : "prompt";
}

/**
 * What the server put in a push. `content.data` holds only the `body` key that
 * Expo's own push service sends, so Traycer's fields come from the trigger.
 */
function dataOf({ request }: Notifications.Notification): unknown {
  const { trigger, content } = request;
  return trigger !== null && "payload" in trigger
    ? trigger.payload
    : content.data;
}

function listenForTaps(
  listener: (action: PushNotificationAction) => void,
): ListenerHandle {
  let last: string | null = null;
  const deliver = ({
    actionIdentifier,
    notification,
  }: Notifications.NotificationResponse): void => {
    // The tap that opened the app is both an event and the last response.
    if (notification.request.identifier === last) return;
    last = notification.request.identifier;
    Notifications.clearLastNotificationResponse();
    listener({
      actionId: actionIdentifier,
      notification: { data: dataOf(notification) },
    });
  };
  const events = Notifications.addNotificationResponseReceivedListener(deliver);
  const opened = Notifications.getLastNotificationResponse();
  if (opened !== null) deliver(opened);
  return { remove: async () => events.remove() };
}

class PhoneNotifications
  implements PushNotificationsPluginSlice, DeliveredNotificationsPluginSlice
{
  async checkPermissions() {
    return { receive: permissionOf(await Notifications.getPermissionsAsync()) };
  }

  async requestPermissions() {
    return {
      receive: permissionOf(
        await Notifications.requestPermissionsAsync({
          ios: { allowAlert: true, allowBadge: true, allowSound: true },
        }),
      ),
    };
  }

  /** Rejects when Apple refuses, as it does without the push entitlement. */
  async register(): Promise<void> {
    await Notifications.getDevicePushTokenAsync();
  }

  addListener(
    eventName: "registration",
    listener: (token: PushRegistrationToken) => void,
  ): Promise<ListenerHandle>;
  addListener(
    eventName: "registrationError",
    listener: (error: PushRegistrationError) => void,
  ): Promise<ListenerHandle>;
  addListener(
    eventName: "pushNotificationActionPerformed",
    listener: (action: PushNotificationAction) => void,
  ): Promise<ListenerHandle>;
  async addListener(
    ...[eventName, listener]: Subscribe
  ): Promise<ListenerHandle> {
    switch (eventName) {
      case "registration": {
        const tokens = Notifications.addPushTokenListener(({ data }) => {
          if (typeof data === "string") listener({ value: data });
        });
        return { remove: async () => tokens.remove() };
      }
      // `register` itself rejects, so there is no separate event to forward.
      case "registrationError":
        return { remove: async () => undefined };
      case "pushNotificationActionPerformed":
        return listenForTaps(listener);
    }
  }

  async getDeliveredNotifications(): Promise<DeliveredNotificationList> {
    const shown = await Notifications.getPresentedNotificationsAsync();
    return {
      notifications: shown.map((notification) => ({
        id: notification.request.identifier,
        data: dataOf(notification),
      })),
    };
  }

  async removeDeliveredNotifications({
    notifications,
  }: DeliveredNotificationList): Promise<void> {
    await Promise.all(
      notifications.map((notification) =>
        "id" in notification && typeof notification.id === "string"
          ? Notifications.dismissNotificationAsync(notification.id)
          : undefined,
      ),
    );
  }
}

export const phoneNotifications = new PhoneNotifications();

export const appBadge: AppBadgePluginSlice = {
  // Resolves false while badges are turned off for the app; nothing to retry.
  async setCount({ count }) {
    await Notifications.setBadgeCountAsync(count);
  },
};
