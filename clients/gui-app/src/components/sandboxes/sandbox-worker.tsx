import { useMemo, type ReactNode } from "react";
import { useEpicAgentOpenRef } from "@/hooks/epic/use-epic-agent-open-ref";
import { useEpicTileNavigation } from "@/hooks/epic/use-epic-tile-navigation";
import { useMaybeEpicStore } from "@/hooks/use-epic-store";
import { chatTileIntent } from "@/lib/canvas/tile-open/intent";
import { displayTitle } from "@/lib/display-title";
import {
  useEpicNodeOwnerUserId,
  useMaybeEpicTreeNodeTitle,
} from "@/lib/epic-selectors";
import { useMaybeOpenEpicHandle } from "@/providers/use-open-epic-handle";
import { useEpicAgentActivity } from "@/stores/agent-activity-store";

/**
 * The task's chats that run on a host, the one to name first: those still
 * listed before archived ones, then the newest. An archived chat counts,
 * because a worker is archived once its work is read and the sandbox was no
 * less its own.
 */
function useWorkerIdsOnHost(hostId: string): ReadonlyArray<string> {
  const chats = useMaybeEpicStore((state) => state.chats, null);
  return useMemo(
    () =>
      chats === null
        ? []
        : chats.allIds
            .map((id) => chats.byId[id])
            .filter((chat) => chat.hostId === hostId)
            .sort(
              (left, right) =>
                Number(left.archivedAt !== null) -
                  Number(right.archivedAt !== null) ||
                right.createdAt - left.createdAt,
            )
            .map((chat) => chat.id),
    [chats, hostId],
  );
}

/**
 * The worker on a sandbox, as a link to its chat: the one working now where
 * there are several, with how many more there are. Nothing for a sandbox no
 * chat of the task runs on: its creator can use it through remote commands and
 * never put a worker there.
 */
export function SandboxWorker(props: { readonly hostId: string }): ReactNode {
  const epicId = useMaybeOpenEpicHandle()?.epicId ?? null;
  const workerIds = useWorkerIdsOnHost(props.hostId);
  const activity = useEpicAgentActivity(epicId);
  const workerId =
    workerIds.find((id) => activity.turn.has(id)) ??
    workerIds.find((id) => activity.working.has(id)) ??
    workerIds.at(0);
  if (epicId === null || workerId === undefined) return null;
  return (
    <>
      <SandboxWorkerLink epicId={epicId} workerId={workerId} />
      {workerIds.length === 1 ? null : (
        <span className="shrink-0 pl-1.5 text-ui-xs text-muted-foreground tabular-nums">
          {`+${String(workerIds.length - 1)}`}
        </span>
      )}
    </>
  );
}

function SandboxWorkerLink(props: {
  readonly epicId: string;
  readonly workerId: string;
}): ReactNode {
  const { epicId, workerId } = props;
  const name = displayTitle(useMaybeEpicTreeNodeTitle(workerId) ?? "", "chat");
  const openRef = useEpicAgentOpenRef({ epicId, nodeId: workerId, name });
  const chatOwnerUserId = useEpicNodeOwnerUserId(workerId);
  const { openTile } = useEpicTileNavigation();
  return (
    <button
      type="button"
      aria-label={`Open ${name}`}
      className="relative z-20 min-w-0 truncate rounded-sm text-left text-foreground/85 underline-offset-2 hover:text-foreground hover:underline focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
      onClick={() =>
        openTile(
          chatTileIntent(
            { node: openRef(), chatOwnerUserId },
            { epicId },
            "explicit",
            "direct_ui",
          ),
          "user",
        )
      }
    >
      {name}
    </button>
  );
}
