import { useCallback, useEffect, useRef } from "react";
import type { NotificationPayload } from "@/lib/notifications/payload";
import { useFrame } from "../shell/frame-context";
import { useNavigator } from "../shell/navigator";
import { openNotice, presentPayload } from "./open";

/**
 * Goes where a notice leads, or to what it names instead once its chat is
 * gone. Resolves false when that is nothing this app can show.
 */
export function useOpenNotice(): (
  payload: NotificationPayload,
  originHostId: string | null,
) => Promise<boolean> {
  const { computer, frame } = useFrame();
  const go = useNavigator();
  const latest = useRef({ computer, tabs: frame.tabs });
  useEffect(() => {
    latest.current = { computer, tabs: frame.tabs };
  });
  return useCallback(
    async (payload, originHostId) => {
      const from = latest.current.computer;
      const place = from ? await presentPayload(from, payload) : payload;
      const { computer: now, tabs } = latest.current;
      return openNotice(go, place, {
        computer: now,
        originHostId,
        taskOf: (id) =>
          tabs.find((tab) => tab.task.id === id)?.task ?? { id, title: "Task" },
      });
    },
    [go],
  );
}
