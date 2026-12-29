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

/** A version-8 UUID: reserved for a person's assistant task and no other task. */
const ASSISTANT_TASK_ID_SHAPE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-8[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

/**
 * Whether `epicId` has the reserved version-8 UUID shape of a person's
 * assistant task (either the signed-in person's or someone else's).
 */
export function isAnyAssistantTaskId(epicId: string): boolean {
  return ASSISTANT_TASK_ID_SHAPE.test(epicId);
}

/**
 * Whether `epicId` is the signed-in person's assistant task (`"own"`), another
 * person's assistant task or viewed signed out (`"other"`), or not an
 * assistant task (`"none"`). Non-assistant ids do not subscribe to auth state.
 */
export function useAssistantTaskOwnership(
  epicId: string | null,
): "none" | "own" | "other" {
  const isAssistantShape = epicId !== null && isAnyAssistantTaskId(epicId);
  const userId = useStoreWhen(
    isAssistantShape,
    {
      subscribe: useAuthStore.subscribe,
      getState: useAuthStore.getState,
      getInitialState: useAuthStore.getInitialState,
    },
    (state) => state.contextMetadata?.userId ?? null,
  );
  return useMemo(() => {
    if (!isAssistantShape) return "none";
    return userId !== null && isAssistantTaskId(epicId, userId)
      ? "own"
      : "other";
  }, [epicId, isAssistantShape, userId]);
}

/** Whether `epicId` is the signed-in person's assistant task. */
export function useIsAssistantTask(epicId: string | null): boolean {
  return useAssistantTaskOwnership(epicId) === "own";
}
