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

import { useEpicTileNavigation } from "@/hooks/epic/use-epic-tile-navigation";
import { tileIntent } from "@/lib/canvas/tile-open/intent";
import { makeDashboardTileRef } from "@/stores/epics/canvas/tile-schema/dashboard-tile";
import { useTabHostClient } from "@/hooks/host/use-tab-host-client";
import { useTabHostId } from "@/components/epic-canvas/hooks/use-tab-host-id";
import { useTileBodyVisible } from "@/components/epic-canvas/hooks/use-tile-body-visible";
import { Button } from "@/components/ui/button";
import { TooltipWrapper } from "@/components/ui/tooltip-wrapper";
import { PanelsTopLeft } from "lucide-react";
import { DashboardRequestContext } from "./dashboard-request-context";
import { DashboardRequest } from "./dashboard-request";

interface DashboardProps {
  readonly epicId: string;
  readonly viewTabId: string;
  readonly hostId: string;
  readonly client: HostClient<HostRpcRegistry> | null;
  readonly open: boolean;
}
export function TaskDashboardTile({
  epicId,
  viewTabId,
}: Pick<DashboardProps, "epicId" | "viewTabId">): ReactNode {
  const client = useTabHostClient();
  const hostId = useTabHostId();
  const visible = useTileBodyVisible();
  const supported = useHostSupportsMethod(hostId, "host.factory.metrics");
  if (!supported)
    return (
      <p className="p-4 text-ui-sm text-muted-foreground">
        Dashboard is unavailable on this computer.
      </p>
    );
  return (
    <DashboardSurface
      hostId={hostId}
      key={hostId}
      epicId={epicId}
      viewTabId={viewTabId}
      client={client}
      open={visible}
      onOpenChange={null}
    />
  );
}

export function TaskDashboardDialog(
  props: DashboardProps & { readonly onOpenChange: (open: boolean) => void },
): ReactNode {
  return <DashboardSurface {...props} />;
}

function DashboardSurface({
  epicId,
  viewTabId,
  client,
  hostId,
  open,
  onOpenChange,
}: DashboardProps & {
  readonly onOpenChange: ((open: boolean) => void) | null;
}): ReactNode {
  const navigation = useEpicTileNavigation();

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

  const target = useMemo(
    () => ({
      epicId,
      viewTabId,
      windowDays,
      onLeave: onOpenChange === null ? null : () => onOpenChange(false),
    }),
    [epicId, viewTabId, windowDays, onOpenChange],
  );
  const controls = (
    <div className="flex max-w-full flex-wrap items-center gap-1">
      <UsageWindowPicker
        windowDays={windowDays}
        onChange={(days) => {
          if (!showHostUpdateNeededForGesture(hostId)) setWindowDays(days);
        }}
        triggerClassName="pointer-coarse:before:absolute pointer-coarse:before:inset-x-0 pointer-coarse:before:-inset-y-2.5"
      />

      <DashboardRequest widget={null} />
      {onOpenChange !== null ? (
        <TooltipWrapper
          label="Open as tile"
          side="bottom"
          align={undefined}
          sideOffset={undefined}
        >
          <Button
            aria-label="Open as tile"
            size="icon-sm"
            type="button"
            variant="ghost"
            onClick={() => {
              navigation.openTile(
                tileIntent(
                  makeDashboardTileRef(epicId, hostId),
                  { tabId: viewTabId },
                  "explicit",
                  "direct_ui",
                ),
                "user",
              );
              onOpenChange(false);
            }}
          >
            <PanelsTopLeft />
          </Button>
        </TooltipWrapper>
      ) : null}
    </div>
  );
  const content = (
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
  );
  return (
    <DashboardRequestContext value={target}>
      {onOpenChange === null ? (
        <div
          className="@container h-full min-w-0 overflow-auto p-4"
          data-testid="task-dashboard-tile"
        >
          <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
            <h2 className="font-medium">Dashboard</h2>
            {controls}
          </div>
          {content}
        </div>
      ) : (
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
              description={
                <span className="sr-only">
                  Ask a bot to add charts, change filters or rearrange this
                  dashboard.
                </span>
              }
              footer={null}
              headerControls={controls}
            >
              {content}
            </UsageDialogFrame>
          </DialogContent>
        </Dialog>
      )}
    </DashboardRequestContext>
  );
}
