import { useEffect, useSyncExternalStore } from "react";
import type { ComputerClient } from "../../client";
import { useBell, type Bell } from "../inbox/useBell";
import { IconButton } from "./controls";
import { useNavigator } from "./navigator";

const SILENT: Bell = { count: 0, quiet: false, label: "Notifications" };
let bell = SILENT;
const listeners = new Set<() => void>();
function set(next: Bell) {
  bell = next;
  for (const listener of listeners) listener();
}
function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** Reads the bell once for the whole app, and draws nothing itself. */
export function BellWatch({ computer }: { computer: ComputerClient }) {
  const { count, quiet, label } = useBell(computer);
  useEffect(() => set({ count, quiet, label }), [count, quiet, label]);
  useEffect(() => () => set(SILENT), []);
  return null;
}

/** Whether something waits on the person. */
export function useAttention() {
  return useSyncExternalStore(subscribe, () => bell.count > 0);
}

export function BellButton() {
  const { count, quiet, label } = useSyncExternalStore(subscribe, () => bell);
  const go = useNavigator();
  return (
    <IconButton
      symbol="bell"
      label="Notifications"
      spoken={label}
      badge={count || (quiet && "quiet")}
      onPress={() => go.openNotifications()}
    />
  );
}
