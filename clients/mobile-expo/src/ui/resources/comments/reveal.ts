import { useEffect, useEffectEvent } from "react";

const listeners = new Map<string, Set<(threadId: string) => void>>();

/** Shows a comment's place in the open artifact. `false` when none is open. */
export function revealThread(artifactId: string, threadId: string): boolean {
  const open = listeners.get(artifactId);
  if (open === undefined) return false;
  for (const show of open) show(threadId);
  return true;
}

export function useReveal(
  artifactId: string,
  show: (threadId: string) => void,
): void {
  const run = useEffectEvent(show);
  useEffect(() => {
    const own = (threadId: string): void => run(threadId);
    const open = listeners.get(artifactId) ?? new Set();
    listeners.set(artifactId, open.add(own));
    return () => {
      open.delete(own);
      if (open.size === 0) listeners.delete(artifactId);
    };
  }, [artifactId]);
}
