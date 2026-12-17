import { useMemo, useState, type ReactNode } from "react";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import { Dialog, DialogContent } from "@/components/ui/dialog";
import { FactoryDashboard } from "@/components/factory-dashboard/factory-dashboard";
import {
  UsageDialogFrame,
  USAGE_DIALOG_SHEET_CLASSES,
} from "@/components/usage-analytics/usage-dialog-frame";
import { UsageWindowPicker } from "@/components/usage-analytics/usage-window-picker";
import { useFactoryDashboardQuery } from "@/hooks/factory-dashboard/use-factory-dashboard-query";
import { useHostSupportsMethod } from "@/hooks/host/use-host-supports-method";
import type { UsageSummaryWindowDays } from "@/hooks/usage-analytics/use-usage-summary-query";
import { visibleFactoryWidgets } from "@/lib/factory-dashboard/factory-dashboard-layout";
import type { HostRpcRegistry } from "@/lib/host";
import { showHostUpdateNeededForGesture } from "@/lib/host-error-toast";
import { cn } from "@/lib/utils";

export function TaskDashboardDialog(props: {
  readonly epicId: string;
  readonly client: HostClient<HostRpcRegistry> | null;
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
}): ReactNode {
  const { client, epicId, open, onOpenChange } = props;
  const hostId = client?.getActiveHostId() ?? null;
  const [windowDays, setWindowDays] = useState<UsageSummaryWindowDays>(7);
  const configSupported = useHostSupportsMethod(
    hostId,
    "host.factory.dashboard.get",
  );
  const itemsSupported = useHostSupportsMethod(hostId, "host.work.items.list");
  const readSupported = useHostSupportsMethod(hostId, "host.work.items.read");
  const customSupported = useHostSupportsMethod(
    hostId,
    "host.factory.metrics.custom",
  );
  const query = useFactoryDashboardQuery({
    client,
    epicId,
    enabled: open && configSupported,
  });
  const config = configSupported ? (query.data ?? null) : null;
  const widgets = useMemo(() => visibleFactoryWidgets(config), [config]);
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        className={cn(
          "flex h-[min(88dvh,46rem)] w-[min(92vw,48rem)] min-w-0 flex-col overflow-hidden sm:max-w-3xl",
          USAGE_DIALOG_SHEET_CLASSES,
          "max-[28rem]:h-[94dvh]",
        )}
        data-phone-sheet=""
        data-mobile-shell-touch-scope=""
        data-testid="task-dashboard-dialog"
      >
        <UsageDialogFrame
          title="Dashboard"
          description="Track inputs, deliveries and custom metrics for this task."
          footer={null}
          headerControls={
            <UsageWindowPicker
              windowDays={windowDays}
              onChange={(days) => {
                if (!showHostUpdateNeededForGesture(hostId))
                  setWindowDays(days);
              }}
              triggerClassName="pointer-coarse:before:absolute pointer-coarse:before:inset-x-0 pointer-coarse:before:-inset-y-2.5"
            />
          }
        >
          <FactoryDashboard
            client={client}
            hostId={hostId}
            epicId={epicId}
            open={open}
            windowDays={windowDays}
            config={config}
            widgets={widgets}
            itemsSupported={itemsSupported}
            readSupported={readSupported}
            customSupported={customSupported}
          />
        </UsageDialogFrame>
      </DialogContent>
    </Dialog>
  );
}
