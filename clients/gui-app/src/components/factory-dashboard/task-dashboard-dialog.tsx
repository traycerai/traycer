import {
  useEffect,
  useMemo,
  useState,
  useRef,
  useCallback,
  type ReactNode,
} from "react";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import { useSandboxUsageNavigation } from "@/stores/sandboxes/sandbox-usage-navigation";
import { TaskUsageTab } from "@/components/epic-canvas/panels/epic-usage-dialog";
import { useUsageSummarySupported } from "@/hooks/usage-analytics/use-usage-summary-support";
import { Tabs, TabsList, TabsTrigger, TabsContent } from "@/components/ui/tabs";
import {
  Dialog,
  DialogContent,
  DialogTitle,
  DialogDescription,
} from "@/components/ui/dialog";
import { FactoryDashboard } from "@/components/factory-dashboard/factory-dashboard";
import { USAGE_DIALOG_SHEET_CLASSES } from "@/components/usage-analytics/usage-dialog-frame";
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
import { MessageSquarePlus, PanelsTopLeft } from "lucide-react";
import { DashboardRequestContext } from "./dashboard-request-context";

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

function useReportTabs(epicId: string, open: boolean, usageSupported: boolean) {
  const [showUsage, setShowUsage] = useState(false);
  const usage = usageSupported && showUsage;
  const sandboxRequest = useSandboxUsageNavigation((state) =>
    state.request?.epicId === epicId ? state.request : null,
  );
  // Retain only the drill-in we left. A new sandbox link while Dashboard
  // is visible must still open its own dialog.
  const [pausedRequest, setPausedRequest] =
    useState<typeof sandboxRequest>(null);
  const keepSandbox =
    open && sandboxRequest !== null && sandboxRequest === pausedRequest;
  function selectReport(value: string) {
    setPausedRequest(value === "dashboard" ? sandboxRequest : null);
    setShowUsage(value === "usage");
  }
  return { usage, keepSandbox, selectReport };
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
  const usageSupported = useUsageSummarySupported(hostId);
  const { usage, keepSandbox, selectReport } = useReportTabs(
    epicId,
    open,
    usageSupported,
  );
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
    enabled: open && !usage && configSupported,
  });
  const config = configSupported ? (query.data ?? null) : null;
  const widgets = useMemo(() => visibleFactoryWidgets(config), [config]);

  const [selecting, setSelecting] = useState(false);
  const tool = useRef<HTMLButtonElement>(null);
  const cancelSelection = useCallback(() => {
    setSelecting(false);
    tool.current?.focus();
  }, []);
  const tile = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const surface = tile.current;
    if (!selecting || surface === null) return;
    // Keep Escape local to this tile. Portalled popovers and adjacent chats
    // handle their own dismissal.
    const escape = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented) return;
      event.preventDefault();
      event.stopPropagation();
      cancelSelection();
    };
    surface.addEventListener("keydown", escape);
    return () => surface.removeEventListener("keydown", escape);
  }, [selecting, cancelSelection]);
  const target = useMemo(
    () => ({
      epicId,
      viewTabId,
      windowDays,
      selecting,
      tool,
      cancelSelection,
      onLeave: onOpenChange === null ? null : () => onOpenChange(false),
    }),
    [epicId, viewTabId, windowDays, onOpenChange, selecting, cancelSelection],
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

      {usage ? null : (
        <TooltipWrapper
          label="Comment on the dashboard or a widget"
          side="bottom"
          align={undefined}
          sideOffset={undefined}
        >
          <Button
            ref={tool}
            type="button"
            size="icon-sm"
            variant="ghost"
            aria-label="Comment on the dashboard or a widget"
            aria-pressed={selecting}
            onClick={() => setSelecting((value) => !value)}
          >
            <MessageSquarePlus />
          </Button>
        </TooltipWrapper>
      )}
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
              setSelecting(false);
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
      open={open ? !usage : false}
      windowDays={windowDays}
      config={config}
      widgets={widgets}
      itemsSupported={itemsSupported}
      readSupported={readSupported}
      customSupported={customSupported}
    />
  );
  const reports = usageSupported ? (
    <Tabs
      value={usage ? "usage" : "dashboard"}
      className="min-h-0 flex-1"
      onValueChange={(value) => {
        setSelecting(false);
        selectReport(value);
      }}
    >
      <div
        className={cn(
          "flex flex-wrap items-center justify-between gap-2",
          onOpenChange !== null && "pr-8",
        )}
      >
        <TabsList aria-label="Task reports">
          <TabsTrigger value="dashboard">Dashboard</TabsTrigger>
          <TabsTrigger value="usage">Usage</TabsTrigger>
        </TabsList>

        {controls}
      </div>
      <TabsContent
        value="dashboard"
        forceMount
        hidden={usage}
        className="@container min-h-0 overflow-y-auto"
      >
        <div className="max-[28rem]:pb-safe-bottom">{content}</div>
      </TabsContent>
      <TabsContent
        value="usage"
        forceMount
        hidden={!usage}
        className="@container min-h-0 overflow-y-auto"
      >
        <div className="max-[28rem]:pb-safe-bottom">
          <TaskUsageTab
            epicId={epicId}
            client={client}
            open={open ? usage : false}
            keepSandbox={keepSandbox}
            onOpenChange={onOpenChange}
            windowDays={windowDays}
            setWindowDays={setWindowDays}
          />
        </div>
      </TabsContent>
    </Tabs>
  ) : (
    <>
      <div
        className={cn(
          "flex flex-wrap items-center justify-between gap-2",
          onOpenChange !== null && "pr-8",
        )}
      >
        <span className="font-medium">Dashboard</span>
        {controls}
      </div>
      <div className="@container min-h-0 overflow-y-auto pb-safe-bottom">
        {content}
      </div>
    </>
  );
  return (
    <DashboardRequestContext value={target}>
      {onOpenChange === null ? (
        <div
          className="@container flex h-full min-w-0 flex-col overflow-auto p-4"
          data-testid="task-dashboard-tile"
          role="region"
          aria-label="Dashboard"
          tabIndex={-1}
          ref={tile}
        >
          {reports}
        </div>
      ) : (
        <Dialog
          open={open}
          onOpenChange={(next) => {
            if (!next) setSelecting(false);
            onOpenChange(next);
          }}
        >
          <DialogContent
            className={cn(
              "flex h-[min(88dvh,46rem)] w-[min(92vw,48rem)] min-w-0 flex-col overflow-hidden sm:max-w-3xl",
              USAGE_DIALOG_SHEET_CLASSES,
              "max-[28rem]:h-[94dvh]",
            )}
            data-phone-sheet=""
            data-mobile-shell-touch-scope=""
            data-testid="task-dashboard-dialog"
            onEscapeKeyDown={(event) => {
              if (selecting) {
                event.preventDefault();
                cancelSelection();
              }
            }}
          >
            <DialogTitle className="sr-only">Dashboard</DialogTitle>
            <DialogDescription className="sr-only">
              Ask a bot to add charts, change filters or rearrange this
              dashboard.
            </DialogDescription>
            {reports}
          </DialogContent>
        </Dialog>
      )}
    </DashboardRequestContext>
  );
}
