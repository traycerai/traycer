import { act } from "@testing-library/react";
import { handleHostIds } from "@/lib/registries/epic-session-registry";
import {
  createOpenEpicStore,
  type EpicRuntimeBinding,
  type OpenEpicStoreHandle,
} from "@/stores/epics/open-epic/store";
import { createRecordingAccountingPort } from "@/stores/epics/open-epic/test-support/accounting-port-fixture";

const INERT_RUNTIME: EpicRuntimeBinding = {
  port: {
    call: () => {
      throw new Error("Unexpected runtime call");
    },
  },
  command: () => {},
  awarenessOut: () => {},
  currentUser: () => {},
  detach: () => {},
  dispose: () => {},
};

/** The open task as the host `listHostId` lists it. */
export function openListedEpic(
  epicId: string,
  listHostId: string,
): OpenEpicStoreHandle {
  const epic = createOpenEpicStore({
    epicId,
    hostId: listHostId,
    userId: null,
    onWakeTransport: () => {},
    runtime: INERT_RUNTIME,
    accounting: createRecordingAccountingPort().port,
  });
  handleHostIds.set(epic, listHostId);
  return epic;
}

/** The task's list says that its host dropped `chatId`. */
export function evictFromList(epic: OpenEpicStoreHandle, chatId: string): void {
  act(() => {
    epic.store.getState().applyChatRecordEvictions([{ chatId, evicted: true }]);
  });
}
