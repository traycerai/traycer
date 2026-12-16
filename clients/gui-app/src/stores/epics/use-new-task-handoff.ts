import { useEpicSessionHostId } from "@/hooks/epic/use-epic-session-host-id";
import { useUnlistedTaskBot } from "@/lib/bots-in-tasks/new-task-bot";
import { useMaybeOpenEpicHandle } from "@/providers/use-open-epic-handle";
import { useState } from "react";
import { useAuthStore } from "@/stores/auth/auth-store";
import {
  selectNewTaskPresentation,
  useInitialChatHandoffStore,
} from "./initial-chat-handoff-store";

/** This window's task preview, including the gap between chat delivery and the task snapshot. */
export function useNewTaskHandoff(epicId: string | null) {
  const userId = useAuthStore((state) => state.profile?.userId ?? null);
  return useInitialChatHandoffStore((state) =>
    selectNewTaskPresentation(state, epicId, userId),
  );
}

/** A panel follows the first agent's host while its record is in flight.
 * An explicit panel pin and the normal host availability rules still win. */
export function useOpeningTaskHostId(epicId: string): string | null {
  const opening = useNewTaskHandoff(epicId);
  const sessionHost = useEpicSessionHostId();
  const unlisted = useUnlistedTaskBot(sessionHost, epicId);
  return opening?.hostId ?? (unlisted === null ? null : sessionHost);
}

/** The reserved task has its real controls before there is a session to act on. */
export function useTaskAwaitingFirstSession(epicId: string): boolean {
  const handle = useMaybeOpenEpicHandle();
  const opening = useNewTaskHandoff(epicId);
  return handle === null && opening !== null;
}

/** The task snapshot and a panel's first inventory can arrive in either order. */
export function useTaskInventoryLoading(
  epicId: string,
  opening: boolean,
  pending: boolean,
): boolean {
  const [emptyEpicId, setEmptyEpicId] = useState<string | null>(null);
  const showEmpty = opening || (emptyEpicId === epicId && pending);
  const next = showEmpty ? epicId : null;
  if (next !== emptyEpicId) setEmptyEpicId(next);
  return pending && !showEmpty;
}
