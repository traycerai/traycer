import { useState } from "react";
import { useAuthStore } from "@/stores/auth/auth-store";
import {
  selectNewTaskHandoff,
  useInitialChatHandoffStore,
} from "./initial-chat-handoff-store";

/** The signed-in person's first message for a newly opened task. */
export function useNewTaskHandoff(epicId: string | null) {
  const userId = useAuthStore((state) => state.profile?.userId ?? null);
  return useInitialChatHandoffStore((state) =>
    selectNewTaskHandoff(state, epicId, userId),
  );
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
