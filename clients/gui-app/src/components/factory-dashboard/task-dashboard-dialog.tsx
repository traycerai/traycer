import { useEffect, useRef, useState, type ReactNode } from "react";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import { DashboardFrame } from "@/components/factory-dashboard/dashboard-frame";
import { useDashboardSelection } from "@/components/factory-dashboard/dashboard-selection";
import { useTabHostId } from "@/components/epic-canvas/hooks/use-tab-host-id";
import { useTileBodyVisible } from "@/components/epic-canvas/hooks/use-tile-body-visible";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from "@/components/ui/dialog";
import { USAGE_DIALOG_SHEET_CLASSES } from "@/components/usage-analytics/usage-dialog-frame";
import { useEpicTileNavigation } from "@/hooks/epic/use-epic-tile-navigation";
import { useTabListsSandboxes } from "@/hooks/factory-dashboard/use-tab-lists-sandboxes";
import { useHostSupportsMethod } from "@/hooks/host/use-host-supports-method";
import { useTabHostClient } from "@/hooks/host/use-tab-host-client";
import { useTaskUsageNavigation } from "@/hooks/usage-analytics/use-task-usage-navigation";
import { tileIntent } from "@/lib/canvas/tile-open/intent";
import { useRegisteredEpicTitle } from "@/lib/epic-selectors";
import type { HostRpcRegistry } from "@/lib/host";
import { cn } from "@/lib/utils";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import {
  dashboardTileId,
  makeDashboardTileRef,
} from "@/stores/epics/canvas/tile-schema/dashboard-tile";
import type { DashboardTileRef } from "@/stores/epics/canvas/types";

/** The dashboard as a tile, on the tab its reference carries. */
export function TaskDashboardTile(props: {
  readonly node: DashboardTileRef;
  readonly epicId: string;
  readonly viewTabId: string;
}): ReactNode {
  const { epicId, node, viewTabId } = props;
  const client = useTabHostClient();
  const hostId = useTabHostId();
  const visible = useTileBodyVisible();
  const supported = useHostSupportsMethod(hostId, "host.factory.metrics");
  const selection = useDashboardSelection({ open: true });
  const { cancel, field, selecting } = selection;
  const showTab = useEpicCanvasStore(
    (state) => state.showDashboardTileTabInTab,
  );
  const listsSandboxes = useTabListsSandboxes({
    client,
    hostId,
    epicId,
    tabId: node.dashboardTabId,
    enabled: visible && supported,
  });
  const { selectedSandboxId, clearOwnRequest } = useTaskUsageNavigation(
    epicId,
    visible && supported && (node.dashboardTabId === "usage" || listsSandboxes),
  );
  const surface = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const tile = surface.current;
    if (!selecting || tile === null) return;
    // Keep Escape local to this tile. Portalled popovers and adjacent chats
    // handle their own dismissal.
    const escape = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented) return;
      if (field.current === null) return;
      if (closesItself(event.target, field.current)) return;
      event.preventDefault();
      event.stopPropagation();
      cancel();
    };
    tile.addEventListener("keydown", escape);
    return () => tile.removeEventListener("keydown", escape);
  }, [cancel, field, selecting]);
  if (!supported)
    return (
      <p className="p-4 text-ui-sm text-muted-foreground">
        Dashboard is unavailable on this computer.
      </p>
    );
  return (
    <div
      ref={surface}
      className="flex h-full min-w-0 flex-col px-4 pt-2 [--dashboard-surface:var(--canvas)] [--rc-surface:var(--canvas)]"
      data-testid="task-dashboard-tile"
      role="region"
      aria-label="Dashboard"
      tabIndex={-1}
    >
      <DashboardFrame
        key={hostId}
        epicId={epicId}
        viewTabId={viewTabId}
        hostId={hostId}
        client={client}
        open={visible}
        tabId={node.dashboardTabId}
        onTabChange={(tabId) => showTab(viewTabId, node.id, tabId)}
        sandboxId={selectedSandboxId}
        onSandboxBack={clearOwnRequest}
        selection={selection}
        onOpenAsTile={null}
        onLeave={null}
      />
    </div>
  );
}

/**
 * A field open in the dashboard, such as a tab's name or a label, closes
 * itself on Escape, and nothing else closes with it. The form that asks for a
 * change is closed for its own field.
 */
function closesItself(
  target: EventTarget | null,
  formField: HTMLTextAreaElement | null,
): boolean {
  if (target instanceof HTMLInputElement) return true;
  const form = target instanceof Element ? target.closest("form") : null;
  return form !== null && form !== formField?.form;
}

interface TaskDashboardDialogProps {
  readonly epicId: string;
  readonly viewTabId: string;
  readonly hostId: string;
  readonly client: HostClient<HostRpcRegistry> | null;
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  /** The tab it opens on; `null` is the first. */
  readonly initialTabId: string | null;
  /** A sandbox whose charge it shows in place of the open tab. */
  readonly sandboxId: string | null;
  readonly onSandboxBack: () => void;
}

/**
 * The dashboard over the task. Its callers keep it mounted while closed, and
 * each opening starts afresh, on the tab asked for.
 */
export function TaskDashboardDialog(
  props: TaskDashboardDialogProps,
): ReactNode {
  const { open } = props;
  const [visit, setVisit] = useState({ open, id: 0 });
  if (visit.open !== open)
    setVisit({ open, id: open ? visit.id + 1 : visit.id });
  return <DashboardVisit key={visit.id} {...props} />;
}

function DashboardVisit(props: TaskDashboardDialogProps): ReactNode {
  const { epicId, hostId, onOpenChange, viewTabId } = props;
  const navigation = useEpicTileNavigation();
  const showTileTab = useEpicCanvasStore(
    (state) => state.showDashboardTileTabInTab,
  );
  const title = useRegisteredEpicTitle(epicId);
  const [tabId, setTabId] = useState(props.initialTabId);
  const selection = useDashboardSelection({ open: props.open });
  const ended = useRef(false);
  useEffect(() => {
    ended.current = false;
    return () => {
      ended.current = true;
    };
  }, []);
  // What this visit still waits for, such as an artifact, closes no later one.
  const leave = (): void => {
    if (!ended.current) onOpenChange(false);
  };
  return (
    <Dialog open={props.open} onOpenChange={onOpenChange}>
      <DialogContent
        className={cn(
          "flex h-[min(88dvh,46rem)] w-[min(92vw,48rem)] min-w-0 flex-col overflow-hidden sm:max-w-3xl",
          "[--dashboard-surface:var(--popover)] [--rc-surface:var(--popover)]",
          USAGE_DIALOG_SHEET_CLASSES,
          "max-[28rem]:h-[94dvh]",
        )}
        data-phone-sheet=""
        data-mobile-shell-touch-scope=""
        data-testid="task-dashboard-dialog"
        onEscapeKeyDown={(event) => {
          const { current: field } = selection.field;
          if (closesItself(event.target, field)) {
            event.preventDefault();
            return;
          }
          if (field === null) return;
          event.preventDefault();
          selection.cancel();
        }}
      >
        <div className="-mb-2 min-w-0 pr-8">
          <DialogTitle className="truncate">{title ?? "Dashboard"}</DialogTitle>
        </div>
        <DialogDescription className="sr-only">
          What this task has delivered and used.
        </DialogDescription>
        <DashboardFrame
          epicId={epicId}
          viewTabId={viewTabId}
          hostId={hostId}
          client={props.client}
          open={props.open}
          tabId={tabId}
          onTabChange={setTabId}
          sandboxId={props.sandboxId}
          onSandboxBack={props.onSandboxBack}
          selection={selection}
          onOpenAsTile={(dashboardTabId) => {
            navigation.openTile(
              tileIntent(
                makeDashboardTileRef({ epicId, hostId, dashboardTabId }),
                { tabId: viewTabId },
                "explicit",
                "direct_ui",
              ),
              "user",
            );
            // The task's tile may be open already, on another tab.
            showTileTab(viewTabId, dashboardTileId(epicId), dashboardTabId);
            leave();
          }}
          onLeave={leave}
        />
      </DialogContent>
    </Dialog>
  );
}
