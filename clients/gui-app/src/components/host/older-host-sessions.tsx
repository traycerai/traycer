import type { OlderHostActivity } from "@traycer-clients/shared/platform/runner-host";
import { useReactiveLocalHostId } from "@/hooks/host/use-reactive-local-host-id";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { signedInUserId, useAuthStore } from "@/stores/auth/auth-store";
import type { EpicCanvasTileRef } from "@/stores/epics/canvas/types";

function localChatTitle(
  tile: EpicCanvasTileRef | undefined,
  epicId: string,
  hostId: string,
  userId: string,
) {
  if (!tile?.name.trim()) return null;
  if (tile.type === "chat" && tile.hostId === hostId) {
    return {
      key: JSON.stringify([epicId, tile.id]),
      name: tile.name,
      live: true,
    };
  }
  // A published copy can be read on a different computer from its owner.
  if (
    tile.type === "published-chat" &&
    tile.ownerUserId === userId &&
    tile.ownerHostId === hostId &&
    tile.taskId === epicId
  ) {
    return {
      key: JSON.stringify([epicId, tile.chatId]),
      name: tile.name,
      live: false,
    };
  }
  return null;
}

/** Only /activity says who is working. An open tab can supply a name
 * for an exact match, never evidence of another running session. */
function useLocalChatTitles() {
  const hostId = useReactiveLocalHostId();
  const userId = useAuthStore(signedInUserId);
  const canvases = useEpicCanvasStore((state) => state.canvasByTabId);
  const tabs = useEpicCanvasStore((state) => state.tabsById);
  const titles = new Map<string, string>();
  if (userId === null || hostId === null) return titles;
  for (const [tabId, canvas] of Object.entries(canvases)) {
    const epicId = tabs[tabId]?.epicId;
    if (!canvas || !epicId) continue;
    for (const tile of Object.values(canvas.tilesByInstanceId)) {
      const title = localChatTitle(tile, epicId, hostId, userId);
      if (title && (title.live || !titles.has(title.key))) {
        titles.set(title.key, title.name);
      }
    }
  }
  return titles;
}

export function OlderHostSessions({
  activity,
}: {
  readonly activity: OlderHostActivity;
}) {
  const titles = useLocalChatTitles();
  const named = activity.workingAgents.flatMap(({ epicId, agentId }) => {
    const key = JSON.stringify([epicId, agentId]);
    const name = titles.get(key);
    return name ? [{ key, name }] : [];
  });
  const unnamed =
    activity.workingAgents.length -
    named.length +
    activity.activeTerminalAgents;
  const terminals = activity.busyTerminals;
  if (!named.length && !unnamed && !terminals) return null;
  return (
    <section
      aria-label="Running sessions"
      className="min-w-0 border-t border-border/60 px-5 py-3"
    >
      <p className="text-ui-sm font-medium">Running sessions</p>
      <ul className="mt-1 max-h-[30vh] list-none space-y-1 overflow-y-auto p-0 text-ui-sm wrap-anywhere">
        {named.map(({ key, name }) => (
          <li key={key}>Agent · {name}</li>
        ))}
        {unnamed > 0 ? (
          <li>{unnamed === 1 ? "1 agent" : `${unnamed} agents`}</li>
        ) : null}
        {terminals > 0 ? (
          <li>
            {terminals === 1
              ? "1 terminal running a command"
              : `${terminals} terminals running commands`}
          </li>
        ) : null}
      </ul>
    </section>
  );
}
