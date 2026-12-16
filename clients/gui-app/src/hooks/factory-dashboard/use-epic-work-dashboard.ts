import { useMemo, useState } from "react";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import type {
  FactoryDashboardConfig,
  FactoryWidget,
} from "@traycer/protocol/host/factory-dashboard";
import type { HostRpcRegistry } from "@/lib/host";
import { useFactoryDashboardQuery } from "@/hooks/factory-dashboard/use-factory-dashboard-query";
import { useHostSupportsMethod } from "@/hooks/host/use-host-supports-method";
import {
  primaryUsageWidget,
  visibleFactoryWidgets,
} from "@/lib/factory-dashboard/factory-dashboard-layout";
import type { FactoryUsageWidget } from "@/lib/factory-dashboard/factory-dashboard-model";

/**
 * The task's work dashboard around its usage panel. `config` is `null` until
 * the task's configuration is read, or where the host cannot read it;
 * `widgets` are then the defaults every task inherits.
 */
export interface EpicWorkDashboard {
  readonly config: FactoryDashboardConfig | null;
  readonly widgets: readonly FactoryWidget[];
  /** The usage widget the task's usage panel stands for. */
  readonly usageWidget: FactoryUsageWidget | null;
  readonly resetSupported: boolean;
  readonly itemsSupported: boolean;
  readonly attentionSupported: boolean;
  readonly readSupported: boolean;
  readonly customSupported: boolean;
  /** The usage panel opened below a usage widget drawn as a figure. */
  readonly usageBreakdownsOpen: boolean;
  readonly onUsageBreakdownsOpenChange: (open: boolean) => void;
}

/**
 * The work dashboard a task's usage dialog offers, or `null` where its host
 * serves no work metrics: such a host keeps the plain usage dialog. Each
 * method is checked on its own, so a host with metrics but no saved layouts
 * draws the defaults, and one without the work list says so in that widget.
 *
 * Called by the dialog rather than its body, which Radix unmounts while
 * closed, so the breakdowns stay as the person left them across reopening.
 */
export function useEpicWorkDashboard(input: {
  readonly client: HostClient<HostRpcRegistry> | null;
  readonly hostId: string | null;
  readonly epicId: string;
  readonly open: boolean;
}): EpicWorkDashboard | null {
  const { hostId } = input;
  const workSupported = useHostSupportsMethod(hostId, "host.factory.metrics");
  const configSupported = useHostSupportsMethod(
    hostId,
    "host.factory.dashboard.get",
  );
  const resetSupported = useHostSupportsMethod(
    hostId,
    "host.factory.dashboard.reset",
  );
  const itemsSupported = useHostSupportsMethod(hostId, "host.work.items.list");
  const attentionSupported = useHostSupportsMethod(
    hostId,
    "host.work.items.attention",
  );
  const readSupported = useHostSupportsMethod(hostId, "host.work.items.read");
  const customSupported = useHostSupportsMethod(
    hostId,
    "host.factory.metrics.custom",
  );
  const [usageBreakdownsOpen, setUsageBreakdownsOpen] = useState(false);
  const dashboardQuery = useFactoryDashboardQuery({
    client: input.client,
    epicId: input.epicId,
    enabled: input.open && workSupported && configSupported,
  });
  const config = configSupported ? (dashboardQuery.data ?? null) : null;
  const widgets = useMemo(() => visibleFactoryWidgets(config), [config]);
  if (!workSupported) return null;
  return {
    config,
    widgets,
    usageWidget: primaryUsageWidget(widgets),
    resetSupported,
    itemsSupported,
    attentionSupported,
    readSupported,
    customSupported,
    usageBreakdownsOpen,
    onUsageBreakdownsOpenChange: setUsageBreakdownsOpen,
  };
}
