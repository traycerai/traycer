import { useQueryClient } from "@tanstack/react-query";
import {
  useCallback,
  useEffect,
  useEffectEvent,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { toast } from "sonner";
import { v4 as uuidv4 } from "uuid";
import type { TaskMove } from "@traycer/protocol/host/epic/task-move-cloud";
import { readHostDirectoryEntry } from "@traycer-clients/shared/host-client/host-connection-registry";
import { isTeamComputer } from "@traycer-clients/shared/host-client/host-rpc-routing";
import { useCloudChatViewerId } from "@/hooks/chats/use-cloud-chat-queries";
import { useTaskMoveQuery } from "@/hooks/task-move/use-task-move-calls";
import { usePeekedEpicState } from "@/hooks/task-move/use-task-move-progress";
import { viewerCanOpenTask } from "@/lib/epics/viewer-can-open-task";
import { getEpicSessionController } from "@/lib/registries/epic-session-controller";
import {
  placeAfterMove,
  teamComputerServesPlace,
} from "@/lib/task-move/task-move-place";
import type { OpenEpicState } from "@/stores/epics/open-epic/store";
import {
  useTaskMoveDialogStore,
  taskMoveInstanceKey,
} from "@/stores/task-move/task-move-dialog-store";
import { tellMoveOnce } from "@/stores/task-move/task-move-told-store";

/** A shorter break is an ordinary reconnect, and asks nothing. */
const ASK_AFTER_MS = 5_000;

/**
 * Whether the task's server serves it. The role is proved anew by every
 * connection, so a server that takes the connection and refuses the task does
 * not count.
 */
function selectServed(state: OpenEpicState): boolean {
  return (
    state.accessLost ||
    state.epicDeleted !== null ||
    (state.hostTransportStatus === "open" && state.permissionRole !== null)
  );
}

/** The team computer that has not served the task for a while, or `null`. */
function useUnservingTeamComputer(epicId: string): string | null {
  const controller = getEpicSessionController();
  const served = usePeekedEpicState(epicId, true, selectServed, true);
  const subscribe = useCallback(
    (listener: () => void) => controller.subscribe(listener),
    [controller],
  );
  const readHostId = useCallback(
    () => controller.readEpicHostId(epicId),
    [controller, epicId],
  );
  const hostId = useSyncExternalStore(subscribe, readHostId);
  const [overdue, setOverdue] = useState<string | null>(null);
  useEffect(() => {
    if (served || hostId === null) return;
    const timer = window.setTimeout(() => setOverdue(hostId), ASK_AFTER_MS);
    return () => {
      window.clearTimeout(timer);
      setOverdue(null);
    };
  }, [served, hostId]);
  if (overdue === null || overdue !== hostId || served) return null;
  const entry = readHostDirectoryEntry(overdue);
  return entry !== null && isTeamComputer(entry) ? overdue : null;
}

/**
 * Follows a task that moved away from the team computer this window shows it
 * through: that computer refuses it now, so the window goes on through Traycer
 * cloud, with its unsent words, until the task is back.
 */
export function useFollowMovedTask(epicId: string, toName: string): void {
  const controller = getEpicSessionController();
  const queryClient = useQueryClient();
  const viewerId = useCloudChatViewerId();
  const unserving = useUnservingTeamComputer(epicId);
  const subscribe = useCallback(
    (listener: () => void) => controller.subscribe(listener),
    [controller],
  );
  const readMovedAwayFrom = useCallback(
    () => controller.readMovedAwayFrom(epicId),
    [controller, epicId],
  );
  const movedAwayFrom = useSyncExternalStore(subscribe, readMovedAwayFrom);
  const computer = movedAwayFrom ?? unserving;
  const asking = computer !== null;
  const setTaskAsked = useTaskMoveDialogStore((state) => state.setTaskAsked);
  useEffect(() => {
    if (!asking) return;
    setTaskAsked(epicId, true);
    return () => setTaskAsked(epicId, false);
  }, [asking, epicId, setTaskAsked]);
  const { data, dataUpdatedAt } = useTaskMoveQuery(
    asking ? epicId : null,
    "each-minute",
  );
  const move = data?.kind === "move" ? data.move : null;
  // A switch that failed is tried again with the next answer, not at once.
  const triedAnswer = useRef(0);

  const tell = useEffectEvent((done: TaskMove): void => {
    if (done.state !== "done") return;
    // Following the task can finish after this window closed the result.
    if (
      useTaskMoveDialogStore
        .getState()
        .moveEnds.get(taskMoveInstanceKey(epicId, done.moveId)) === "presented"
    )
      return;
    tellMoveOnce(viewerId, epicId, done.moveId, () => {
      toast(`Moved to ${toName}`);
    });
  });
  useEffect(() => {
    if (computer === null || move === null) return;
    const place = placeAfterMove(move);
    if (place === null || triedAnswer.current === dataUpdatedAt) return;
    // A move that was only asked for, or cancelled, moved nothing: a person's
    // own task is still served where it was, so a break there is only a break.
    if (
      movedAwayFrom === null &&
      place.kind === "personal" &&
      move.state !== "done"
    )
      return;
    let dropped = false;
    const isDropped = (): boolean => dropped;
    const settle = async (): Promise<void> => {
      const servesPlace = await teamComputerServesPlace(
        queryClient,
        viewerId,
        computer,
        place,
      );
      if (isDropped() || servesPlace === null) return;
      if (movedAwayFrom !== null) {
        triedAnswer.current = dataUpdatedAt;
        if (servesPlace) controller.movedTaskIsBack(epicId);
        tell(move);
        return;
      }
      if (servesPlace) return;
      const canOpen = await viewerCanOpenTask(queryClient, epicId, uuidv4());
      if (isDropped()) return;
      triedAnswer.current = dataUpdatedAt;
      if (canOpen && controller.followMovedTask(epicId, computer)) tell(move);
    };
    void settle();
    return () => {
      dropped = true;
    };
  }, [
    computer,
    controller,
    dataUpdatedAt,
    epicId,
    move,
    movedAwayFrom,
    queryClient,
    viewerId,
  ]);
}
