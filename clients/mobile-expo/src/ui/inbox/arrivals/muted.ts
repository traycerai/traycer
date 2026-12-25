import type { IPushPermissionHost } from "@traycer-clients/shared/platform/runner-host";
import type { NotificationChimeEventType } from "@/lib/notifications/notification-chime";
import { usePushCountedSeveritiesStore } from "@/stores/notifications/counted-notification-severities-store";

const forget = () =>
  usePushCountedSeveritiesStore.setState({ delivers: null, userId: null });

/**
 * Keeps the kinds this phone has muted read, for the counts and for what may
 * interrupt. Every kind counts until they are known.
 */
export function watchMuted(
  host: IPushPermissionHost,
  userId: string,
): () => void {
  let ended = false;
  let latest = 0;
  const read = () => {
    const mine = ++latest;
    host.getMutedSeverities(userId).then(
      (muted) => {
        if (ended || mine !== latest) return;
        usePushCountedSeveritiesStore.setState({
          userId,
          delivers: {
            needs_action: !muted.includes("needs_action"),
            failure: !muted.includes("failure"),
            done: !muted.includes("done"),
            info: !muted.includes("info"),
          },
        });
      },
      // What was read last still stands.
      () => undefined,
    );
  };
  read();
  const changes = host.onChange(read);
  return () => {
    ended = true;
    changes.dispose();
    forget();
  };
}

/**
 * Whether Settings › Alerts lets this kind interrupt. The switches cannot be
 * moved while push is off, so they hold nothing back then.
 */
export async function interrupting(
  host: IPushPermissionHost | null,
  userId: string,
): Promise<(kind: NotificationChimeEventType) => boolean> {
  const everything = () => true;
  if (host === null || host.getRegistrationState() !== "registered")
    return everything;
  const permission = await host.get().catch(() => null);
  const { delivers, userId: readFor } =
    usePushCountedSeveritiesStore.getState();
  return permission === "granted" && delivers !== null && readFor === userId
    ? (kind) => delivers[kind]
    : everything;
}
