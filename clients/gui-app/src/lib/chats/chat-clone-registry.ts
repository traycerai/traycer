/** The mounted tile that can clone its own history and carry its composer draft. */
import { useSyncExternalStore } from "react";

const openersByInstance = new Map<string, () => void>();
const listeners = new Set<() => void>();

function notify(): void {
  for (const listener of listeners) listener();
}

export function registerChatCloneOpener(
  instanceId: string,
  open: () => void,
): () => void {
  openersByInstance.set(instanceId, open);
  notify();
  return () => {
    if (openersByInstance.get(instanceId) !== open) return;
    openersByInstance.delete(instanceId);
    notify();
  };
}

/** Opens the given tile's clone flow while its chat surface is mounted. */
export function openChatClone(instanceId: string): boolean {
  const open = openersByInstance.get(instanceId);
  if (open === undefined) return false;
  open();
  return true;
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** Whether this tile can offer its clone flow. */
export function useChatCloneAvailable(instanceId: string | null): boolean {
  const read = (): boolean =>
    instanceId !== null && openersByInstance.has(instanceId);
  return useSyncExternalStore(subscribe, read, read);
}
