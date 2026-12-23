import { useSyncExternalStore, type ReactNode } from "react";
import {
  __getOpenEpicRegistryForTests,
  EpicSessionContext,
} from "@/lib/registries/epic-session-registry";

/**
 * The provider's job in a test: whichever session the registry has mounted for
 * the task is the one its children read, and a swap re-renders them.
 */
export function FollowMountedEpicSession(props: {
  readonly epicId: string;
  readonly children: ReactNode;
}): ReactNode {
  const registry = __getOpenEpicRegistryForTests();
  const mounted = useSyncExternalStore(
    (listener) => registry.subscribe(listener),
    () => registry.peek(props.epicId),
  );
  return (
    <EpicSessionContext.Provider value={mounted}>
      {props.children}
    </EpicSessionContext.Provider>
  );
}
