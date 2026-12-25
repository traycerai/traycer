import { useEffect } from "react";
import { useCloseTabFlow } from "@/components/layout/dialogs/use-close-tab-flow";
import { readAssistantTaskId } from "@/hooks/epic/use-is-assistant-task";
import { useSettingsStore } from "@/stores/settings/settings-store";
import { getHeaderTabs } from "@/stores/tabs/use-header-tabs";

/**
 * Closes this window's Tracy tab when Tracy is turned off, in this window or
 * another. A Tracy tab opened while she is off stays: it closes only on the
 * change.
 */
export function TracyTabCloser(): null {
  const { requestCloseTab } = useCloseTabFlow();
  useEffect(
    () =>
      useSettingsStore.subscribe((state, previous) => {
        if (state.tracyEnabled || !previous.tracyEnabled) return;
        const assistantTaskId = readAssistantTaskId();
        for (const tab of getHeaderTabs()) {
          if (tab.kind === "epic" && tab.epicId === assistantTaskId)
            requestCloseTab(tab);
        }
      }),
    [requestCloseTab],
  );
  return null;
}
