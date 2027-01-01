import { useMaybeEpicStore } from "@/hooks/use-epic-store";
import { useMaybeOpenEpicHandle } from "@/providers/use-open-epic-handle";
import { taskMoveFor } from "@/stores/epics/open-epic/task-move";
import {
  useLayoutEffect,
  use,
  useSyncExternalStore,
  useCallback,
  createContext,
} from "react";
import { EpicSessionPresentationContext } from "@/lib/registries/epic-session-registry";
import type { ChatSessionStoreHandle } from "@/stores/chats/chat-session-store";

import { useReturningMove } from "@/stores/settings/move-activity";
import { useEpicSessionHostId } from "./use-epic-session-host-id";

const empty = () => null;
const idle = () => () => undefined;

export function useTaskOutcome() {
  const handle = useMaybeOpenEpicHandle();
  const task = handle && taskMoveFor(handle);
  return useSyncExternalStore(task?.subscribe ?? idle, task?.read ?? empty);
}

/** A failed handoff can lose the target while the task still shows its source. */
export function useTaskMoveStatus() {
  const presentation = use(EpicSessionPresentationContext);
  const home = useEpicSessionHostId();
  const original =
    presentation?.kind === "ready" ? null : presentation?.originalHostId;
  // A restored tab can fail before it has a session. Keep the failure's
  // identity so only a new failure ends the wait for that computer.
  const beforeSession = presentation?.kind === "failed" ? presentation : null;
  const observation = useTaskOutcome();
  const opened = useMaybeEpicStore(
    (state) =>
      state.hasCurrentStatusSnapshot &&
      state.hostTransportStatus === "open" &&
      state.snapshotLoaded &&
      !state.accessLost,
    false,
  );
  let answer: "open" | object | null = opened ? "open" : beforeSession;
  if (observation)
    answer = observation.answer === "waiting" ? null : observation;
  const source = useReturningMove(original ?? null, answer);
  const current = useReturningMove(
    home ?? presentation?.targetHostId ?? null,
    answer,
  );
  if (observation?.answer === "refused") return null;
  return current ?? source;
}

export function useTaskComputerMove() {
  const move = useTaskMoveStatus();
  return move?.silent ? null : move;
}

export const TaskCanvasBlocked = createContext(false);
export const ChatComputerMoving = createContext(false);

export function useChatComputerMove(
  hostId: string | null,
  handle: ChatSessionStoreHandle | null,
) {
  const task = useMaybeOpenEpicHandle();
  const shared = useTaskMoveStatus();
  const outcome = useTaskOutcome();
  useLayoutEffect(() => {
    if (
      !task ||
      !handle ||
      task.hostId !== hostId ||
      handle.servingHostId !== hostId
    )
      return;
    return taskMoveFor(task).watchChat(handle);
  }, [task, hostId, handle]);
  const answer = useChatAnswer(handle);
  // On return the pane can mount before its still-refused handle. Let the
  // task cover that gap and start the chat wait with the handle itself.
  const sameHost = task?.hostId === hostId;
  const own = useReturningMove(sameHost && !handle ? null : hostId, answer);
  if (
    answer &&
    answer !== "open" &&
    (!own || answer.moveAttemptId === own.attemptId)
  )
    return null;
  if (!sameHost || !outcome) return own;
  return outcome.answer === "refused" ? null : (shared ?? own);
}

function useChatAnswer(handle: ChatSessionStoreHandle | null) {
  return useSyncExternalStore(
    useCallback(
      (notify: () => void) =>
        handle?.store.subscribe(notify) ?? (() => undefined),
      [handle],
    ),
    () => {
      const state = handle?.store.getState();
      if (!state) return null;
      if (state.fatalClose) return state.fatalClose;
      return state.connectionStatus === "open" &&
        state.snapshotLoaded &&
        state.transcriptBaselineEpoch === state.connectionEpoch
        ? ("open" as const)
        : null;
    },
  );
}
