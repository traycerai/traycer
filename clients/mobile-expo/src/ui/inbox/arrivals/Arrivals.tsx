import { NotificationDeliveryReceipts } from "@traycer-clients/shared/notifications/feed-delivery";
import { useCallback, useEffect, useState } from "react";
import { notificationChimeEventTypeForSeverities } from "@/lib/notifications/notification-chime";
import { useSettingsStore } from "@/stores/settings/settings-store";
import type { ComputerClient } from "../../../client";
import { readFocusedHostNotificationPresence } from "../../../live/directory/notifications/presence";
import { appPresence } from "../../../live/presence";
import { runnerHost } from "../../auth/session";
import { playChime } from "../../settings/app/chime";
import { useNavigator } from "../../shell/navigator";
import { feedOf } from "../feed";
import { useOpenNotice } from "../useOpenNotice";
import { announced } from "./announce";
import { Banner, type Arrived } from "./Banner";
import { interrupting, watchMuted } from "./muted";
import { onNoticeArrivals } from "../../../live/directory/notifications/session";

// They outlive a reconnect, which can bring the same notice again.
const receipts = new NotificationDeliveryReceipts(1_000);
let nextId = 0;

/** Shows and sounds a notice that arrives while the app is open. */
export function Arrivals({
  computer,
  userId,
}: {
  computer: ComputerClient;
  userId: string;
}) {
  const go = useNavigator();
  const openNotice = useOpenNotice();
  const [arrived, setArrived] = useState<Arrived | null>(null);

  useEffect(() => {
    const { pushPermission } = runnerHost;
    return pushPermission ? watchMuted(pushPermission, userId) : undefined;
  }, [userId]);

  useEffect(() => {
    let ended = false;
    const stop = onNoticeArrivals((arrivals) => {
      const looking = readFocusedHostNotificationPresence();
      const present = appPresence.get();
      void interrupting(runnerHost.pushPermission, userId).then(
        (interrupts) => {
          if (ended) return;
          const rows = announced(arrivals, receipts, {
            userId,
            present,
            looking,
            interrupts,
          });
          if (rows.length === 0) return;
          setArrived({ id: ++nextId, rows });
          const kind = notificationChimeEventTypeForSeverities(
            rows.map((row) => row.severity),
          );
          if (kind)
            void playChime(
              useSettingsStore.getState().notificationChimeSounds[kind],
            );
        },
      );
    });
    return () => {
      ended = true;
      stop();
    };
  }, [userId]);

  const gone = useCallback(
    (id: number) => setArrived((shown) => (shown?.id === id ? null : shown)),
    [],
  );
  if (!arrived) return null;
  const open = () => {
    const [row] = arrived.rows;
    if (arrived.rows.length > 1 || !row.payload) {
      go.openNotifications();
      return;
    }
    void openNotice(row.payload, row.originHostId).then((opened) => {
      if (!opened) go.openNotifications();
      else
        void feedOf(computer)
          .markRead(row)
          .catch(() => undefined);
    });
  };
  return (
    <Banner key={arrived.id} arrived={arrived} onOpen={open} onGone={gone} />
  );
}
