import { useMemo } from "react";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import type {
  FactoryDashboardPersonEdit,
  FactoryDashboardTab,
  FactoryDashboardV2,
} from "@traycer/protocol/host/factory-dashboard";
import {
  useFactoryDashboardEditMutation,
  useFactoryDashboardResetMutation,
} from "@/hooks/factory-dashboard/use-factory-dashboard-write-mutations";
import { withDashboardEdits } from "@/lib/factory-dashboard/dashboard-tabs";
import type { HostRpcRegistry } from "@/lib/host";

/** What a person can do to the tab row from the row and its menu. */
export interface DashboardEdits {
  /** The dashboard as it will be once the edit on its way is saved. */
  readonly shown: FactoryDashboardV2 | null;
  readonly pending: boolean;
  /** `false` while another tab has this name; nothing is sent. */
  readonly rename: (tab: FactoryDashboardTab, title: string) => boolean;
  readonly move: (tab: FactoryDashboardTab, index: number) => void;
  readonly remove: (tab: FactoryDashboardTab) => void;
  readonly resetTab: (tab: FactoryDashboardTab) => void;
  /** `onReset` runs once the reset is saved, and not when it was not. */
  readonly resetAll: (onReset: () => void) => void;
}

const NO_EDITS: readonly FactoryDashboardPersonEdit[] = [];

export function useDashboardEdits(input: {
  readonly client: HostClient<HostRpcRegistry> | null;
  readonly dashboard: FactoryDashboardV2 | null;
}): DashboardEdits {
  const { dashboard } = input;
  const edit = useFactoryDashboardEditMutation(input.client);
  const reset = useFactoryDashboardResetMutation(input.client);
  const onItsWay = edit.isPending ? edit.variables.edits : NO_EDITS;
  const shown = useMemo(
    () => (dashboard === null ? null : withDashboardEdits(dashboard, onItsWay)),
    [dashboard, onItsWay],
  );
  const send = (
    tab: FactoryDashboardTab,
    change: FactoryDashboardPersonEdit,
  ): void => {
    if (dashboard === null) return;
    edit.mutate({
      epicId: dashboard.epicId,
      operationId: crypto.randomUUID(),
      versions: {
        layout: dashboard.layoutVersion,
        tabs: { [tab.tabId]: tab.version },
      },
      edits: [change],
    });
  };
  return {
    shown,
    pending: edit.isPending || reset.isPending,
    rename: (tab, title) => {
      const name = title.toLowerCase();
      const taken = dashboard?.tabs.some(
        (other) =>
          other.tabId !== tab.tabId && other.title.toLowerCase() === name,
      );
      if (taken === true) return false;
      send(tab, { op: "renameTab", tabId: tab.tabId, title });
      return true;
    },
    move: (tab, index) => send(tab, { op: "moveTab", tabId: tab.tabId, index }),
    remove: (tab) => send(tab, { op: "removeTab", tabId: tab.tabId }),
    resetTab: (tab) => {
      if (dashboard === null) return;
      reset.mutate({
        epicId: dashboard.epicId,
        operationId: crypto.randomUUID(),
        versions: { layout: null, tabs: { [tab.tabId]: tab.version } },
        tabId: tab.tabId,
        widgetIds: null,
      });
    },
    resetAll: (onReset) => {
      if (dashboard === null) return;
      reset.mutate(
        {
          epicId: dashboard.epicId,
          operationId: crypto.randomUUID(),
          versions: {
            layout: dashboard.layoutVersion,
            tabs: Object.fromEntries(
              dashboard.tabs.map((tab) => [tab.tabId, tab.version]),
            ),
          },
          tabId: null,
          widgetIds: null,
        },
        {
          onSuccess: ({ outcome }) => {
            if (outcome === "applied" || outcome === "replayed") onReset();
          },
        },
      );
    },
  };
}
