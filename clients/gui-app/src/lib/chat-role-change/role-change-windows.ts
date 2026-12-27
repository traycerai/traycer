import { create } from "zustand";

/** By task, how many open windows say themselves how its changes went. */
const useRoleChangeWindows = create<{
  readonly open: ReadonlyMap<string, number>;
}>(() => ({ open: new Map() }));

function count(epicId: string, by: 1 | -1): void {
  useRoleChangeWindows.setState(({ open }) => ({
    open: new Map(open).set(epicId, (open.get(epicId) ?? 0) + by),
  }));
}

/**
 * Keeps the app from saying how the changes of the task went, and from asking
 * for them, until the result is called: a window does both itself.
 */
export function holdRoleChangeWindow(epicId: string): () => void {
  count(epicId, 1);
  return () => {
    count(epicId, -1);
  };
}

export function isRoleChangeWindowOpen(epicId: string): boolean {
  return (useRoleChangeWindows.getState().open.get(epicId) ?? 0) > 0;
}

export function useIsRoleChangeWindowOpen(epicId: string): boolean {
  return useRoleChangeWindows(({ open }) => (open.get(epicId) ?? 0) > 0);
}
