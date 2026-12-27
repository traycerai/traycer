import { useStoreWhen } from "@/hooks/use-store-when";
import { useMemo } from "react";
import {
  assistantTaskIdFor,
  isAssistantTaskId,
} from "@traycer/protocol/host/epic/assistant-task";
import { useAuthStore } from "@/stores/auth/auth-store";

/** The signed-in person's assistant task, or `null` while nobody is signed in. */
export function useAssistantTaskId(): string | null {
  const userId = useAuthStore((state) => state.contextMetadata?.userId ?? null);
  return useMemo(
    () => (userId === null ? null : assistantTaskIdFor(userId)),
    [userId],
  );
}

/** {@link useAssistantTaskId} for a reader outside React. */
export function readAssistantTaskId(): string | null {
  const userId = useAuthStore.getState().contextMetadata?.userId ?? null;
  return userId === null ? null : assistantTaskIdFor(userId);
}

/** Whether `epicId` is the signed-in person's assistant task. */
export function useIsAssistantTask(epicId: string | null): boolean {
  const userId = useStoreWhen(
    epicId !== null,
    {
      subscribe: useAuthStore.subscribe,
      getState: useAuthStore.getState,
      getInitialState: useAuthStore.getInitialState,
    },
    (state) => state.contextMetadata?.userId ?? null,
  );
  return useMemo(
    () =>
      epicId !== null && userId !== null && isAssistantTaskId(epicId, userId),
    [epicId, userId],
  );
}
