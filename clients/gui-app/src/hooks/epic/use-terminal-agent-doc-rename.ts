import { useCallback, useSyncExternalStore } from "react";
import { useMaybeOpenEpicHandle } from "@/providers/use-open-epic-handle";
import type { OpenEpicState } from "@/stores/epics/open-epic/store";
import { ownValue } from "@/lib/own-value";
import { isProvisionalRecordRow } from "@/stores/epics/open-epic/record-stand-ins";

export function terminalAgentUsesDocRename(
  state: OpenEpicState,
  id: string,
  hostId: string | null,
): boolean {
  const agent = ownValue(state.tuiAgents.byId, id);
  if (agent === undefined) return true;
  // A provisional row's residency is the replaced session's, not this one's.
  if (isProvisionalRecordRow(state, id)) return false;
  return agent.docResident && agent.hostId === hostId;
}

export function useTerminalAgentDocRename(
  id: string | null,
  hostId: string | null,
): boolean {
  const handle = useMaybeOpenEpicHandle();
  const store = id === null || handle === null ? null : handle.store;
  const subscribe = useCallback(
    (onChange: () => void) => store?.subscribe(onChange) ?? (() => undefined),
    [store],
  );
  const getSnapshot = useCallback(
    () =>
      id !== null &&
      store !== null &&
      terminalAgentUsesDocRename(store.getState(), id, hostId),
    [hostId, id, store],
  );
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}
