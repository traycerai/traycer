import { useLayoutEffect } from "react";
import { tabRefKey } from "@/stores/tabs/layout";

const holders = new Map<string, number>();

/** Whether a top-level tab stays mounted past the cap on hidden ones. */
export function isTopLevelSurfaceHeld(refKey: string): boolean {
  return holders.has(refKey);
}

function holdTopLevelSurface(refKey: string): () => void {
  holders.set(refKey, (holders.get(refKey) ?? 0) + 1);
  return () => {
    const left = (holders.get(refKey) ?? 1) - 1;
    if (left === 0) holders.delete(refKey);
    else holders.set(refKey, left);
  };
}

/**
 * Keeps a task's tab mounted however many others are opened meanwhile, for what
 * a person typed there and can't see now. The cap applies again when the tabs
 * next change after the hold has ended.
 */
export function useHeldEpicSurface(tabId: string): void {
  useLayoutEffect(
    () => holdTopLevelSurface(tabRefKey({ kind: "epic", id: tabId })),
    [tabId],
  );
}
