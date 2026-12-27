import { useNavigate } from "@tanstack/react-router";
import type { NamedHostSession } from "@/lib/host/named-host-sessions";
import {
  routeNotificationForHost,
  type NotificationPayload,
} from "@/lib/notifications";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { collectPanes } from "@/stores/epics/canvas/tile-tree";

/**
 * Opens a session and says whether it did, or `null` for one with no link.
 */
export function useOpenHostSession(
  session: NamedHostSession,
  hostId: string,
): (() => boolean) | null {
  const navigate = useNavigate();
  const target = useSessionTarget(session, hostId);
  if (target === null) return null;
  return () =>
    routeNotificationForHost(navigate, target, Date.now(), {
      originHostId: hostId,
      effectiveHostId: hostId,
    });
}

/**
 * Where a session's link goes, or `null` for one with no link. A terminal's is
 * the exact tile open on it, routed to like a chat: the list also stands on
 * pages outside the task, where focusing the tile alone would show nothing.
 */
function useSessionTarget(
  session: NamedHostSession,
  hostId: string,
): NotificationPayload | null {
  const canvases = useEpicCanvasStore((state) => state.canvasByTabId);
  const tabsById = useEpicCanvasStore((state) => state.tabsById);
  const { taskId, sessionId } = session;
  if (taskId === null || session.kind === "terminal-agent") return null;
  if (session.kind === "chat")
    return { kind: "chat", epicId: taskId, chatId: sessionId };
  for (const [tabId, canvas] of Object.entries(canvases)) {
    if (canvas === undefined || tabsById[tabId]?.epicId !== taskId) continue;
    for (const pane of collectPanes(canvas.root)) {
      const tileInstanceId = pane.tabInstanceIds.find((instanceId) => {
        const tile = canvas.tilesByInstanceId[instanceId];
        return (
          tile?.type === "terminal" &&
          tile.id === sessionId &&
          tile.hostId === hostId
        );
      });
      if (tileInstanceId !== undefined)
        return {
          kind: "terminal",
          epicId: taskId,
          terminalId: sessionId,
          tabId,
          paneId: pane.id,
          tileInstanceId,
        };
    }
  }
  return null;
}
