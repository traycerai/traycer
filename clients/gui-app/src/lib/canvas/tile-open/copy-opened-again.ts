import { useEffect, useState } from "react";

const listeners = new Map<string, () => void>();

/**
 * Says that an ordinary open landed on the tab of the published copy
 * `instanceId`, which may be the one in front already. Nobody hears it for a
 * copy that is not mounted: the open mounts it.
 */
export function noteCopyOpenedAgain(instanceId: string): void {
  listeners.get(instanceId)?.();
}

/** How often this mounted copy's tab was opened again. */
export function useCopyOpenedAgain(instanceId: string): number {
  const [times, setTimes] = useState(0);
  useEffect(() => {
    const listener = (): void => setTimes((before) => before + 1);
    listeners.set(instanceId, listener);
    return () => {
      if (listeners.get(instanceId) === listener) listeners.delete(instanceId);
    };
  }, [instanceId]);
  return times;
}
