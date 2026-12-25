import { createContext, useContext } from "react";

/** The sandbox a message box stands over, while it answers nothing. */
export interface AsleepSandbox {
  readonly hostId: string;
  readonly name: string;
  /** Whether the box's own lists come from it, not from a computer that is on. */
  readonly listsFromIt: boolean;
  /** Whether the next message starts it. If not, it is already on its way. */
  readonly nextMessageWakes: boolean;
}

/**
 * Below it no read goes to this sandbox: a host seen a moment ago is still
 * dialled, asleep or not. What was read before stays.
 */
export const AsleepSandboxContext = createContext<AsleepSandbox | null>(null);

/** Whether `hostId` is the sandbox that is asked nothing here. */
export function useHostAsleep(hostId: string | null): boolean {
  const asleep = useContext(AsleepSandboxContext);
  return asleep !== null && asleep.hostId === hostId;
}

/** `wanted`, and `false` while `hostId` is asked nothing here. */
export function useUnlessAsleep(
  hostId: string | null,
  wanted: boolean,
): boolean {
  const asleep = useHostAsleep(hostId);
  return wanted && !asleep;
}
