import { useEffect, useState } from "react";

const listeners = new Map<string, (deliberate: boolean) => void>();

interface CopyOpenCount {
  readonly opened: number;
  readonly deliberate: number;
}

/**
 * Says that an ordinary open landed on the tab of the published copy
 * `instanceId`, which may be the one in front already. Nobody hears it for a
 * copy that is not mounted: the open mounts it.
 */
export function noteCopyOpenedAgain(
  instanceId: string,
  deliberate: boolean,
): void {
  listeners.get(instanceId)?.(deliberate);
}

/** How often this mounted copy's tab was opened again. */
export function useCopyOpenedAgain(instanceId: string): CopyOpenCount {
  const [times, setTimes] = useState<CopyOpenCount>({
    opened: 0,
    deliberate: 0,
  });
  useEffect(() => {
    const listener = (deliberate: boolean): void =>
      setTimes((before) => ({
        opened: before.opened + 1,
        deliberate: before.deliberate + Number(deliberate),
      }));
    listeners.set(instanceId, listener);
    return () => {
      if (listeners.get(instanceId) === listener) listeners.delete(instanceId);
    };
  }, [instanceId]);
  return times;
}
