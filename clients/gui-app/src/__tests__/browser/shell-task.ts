import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import type { EpicNodeRef } from "@/stores/epics/canvas/types";
import { useTabsStore } from "@/stores/tabs/store";

export interface ShellTask {
  readonly epicId: string;
  readonly tabId: string;
  readonly paneId: string;
  readonly node: EpicNodeRef;
}

/** Puts the task in the app's stores as one open tab with one chat in it. */
export function placeTask({ epicId, tabId, paneId, node }: ShellTask): void {
  useEpicCanvasStore.setState({
    tabsById: { [tabId]: { tabId, epicId, name: "Task" } },
    openTabOrder: [tabId],
    activeTabId: tabId,
    canvasByTabId: {
      [tabId]: {
        root: {
          kind: "pane",
          id: paneId,
          activationHistory: [node.instanceId],
          previewTabId: null,
          tabInstanceIds: [node.instanceId],
          activeTabId: node.instanceId,
        },
        activePaneId: paneId,
        tilesByInstanceId: { [node.instanceId]: node },
        sizesByGroupId: {},
      },
    },
  });
  const tab = { kind: "epic" as const, id: tabId };
  useTabsStore.getState().ensurePresent(tab);
  useTabsStore.getState().focusRef(tab);
}
