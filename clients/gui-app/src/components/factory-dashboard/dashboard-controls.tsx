import { useRef, useState, type ReactNode, type RefObject } from "react";
import { PanelsTopLeft } from "lucide-react";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import type { FactoryDashboardTab } from "@traycer/protocol/host/factory-dashboard";
import { DashboardCopyDialog } from "@/components/factory-dashboard/dashboard-copy-dialog";
import { DashboardMenu } from "@/components/factory-dashboard/dashboard-menu";
import { DashboardPeriodMenu } from "@/components/factory-dashboard/dashboard-period-menu";
import { DashboardResetDialog } from "@/components/factory-dashboard/dashboard-reset-dialog";
import { OPEN_TAB_SELECTOR } from "@/components/factory-dashboard/use-keep-focus";
import { Button } from "@/components/ui/button";
import { TooltipWrapper } from "@/components/ui/tooltip-wrapper";
import type { DashboardEdits } from "@/hooks/factory-dashboard/use-dashboard-edits";
import { useHostSupportsMethod } from "@/hooks/host/use-host-supports-method";
import { useCoarsePointer } from "@/hooks/ui/use-coarse-pointer";
import {
  useUsageImageExport,
  type UseUsageImageExportResult,
} from "@/hooks/usage-analytics/use-usage-image-export";
import { useRegisteredEpicTitle } from "@/lib/epic-selectors";
import type {
  DashboardPeriod,
  DashboardPeriodRange,
} from "@/lib/factory-dashboard/dashboard-period";
import { dashboardTabTakesLabels } from "@/lib/factory-dashboard/dashboard-tabs";
import type { HostRpcRegistry } from "@/lib/host";
import { formatDateRangeLabel } from "@/lib/usage-analytics/format-metric-value";
import { USAGE_EXPORT_REGION_SELECTOR } from "@/lib/usage-analytics/usage-export-image";
import { useSystemTabModalActions } from "@/stores/tabs/use-system-tab-modal";

interface DashboardControlsProps {
  readonly epicId: string;
  readonly hostId: string;
  readonly client: HostClient<HostRpcRegistry> | null;
  readonly dashboard: { readonly tabs: readonly FactoryDashboardTab[] };
  readonly tab: FactoryDashboardTab;
  readonly edits: DashboardEdits | null;
  readonly sandboxId: string | null;
  readonly selecting: boolean;
  readonly onCancelSelecting: () => void;
  /** The control that begins picking a chart, which gets the focus back. */
  readonly tool: RefObject<HTMLButtonElement | null>;
  /** The dashboard, which holds the picture and the fields a choice opens. */
  readonly root: RefObject<HTMLDivElement | null>;
  readonly compact: boolean;
  readonly range: DashboardPeriodRange;
  readonly onPeriodChange: (period: DashboardPeriod) => void;
  /** `null` for a viewer, who asks no agent. */
  readonly onChange: (() => void) | null;
  readonly onNewTab: (() => void) | null;
  readonly onRename: () => void;
  readonly onReset: (() => void) | null;
  readonly onFilter: () => void;
  readonly onOpenAsTile: ((tabId: string) => void) | null;
  readonly onLeave: (() => void) | null;
}

/** The end of the tab row, which keeps its place while the tabs give way. */
export function DashboardControls(props: DashboardControlsProps): ReactNode {
  const { compact, edits, onChange, onOpenAsTile, root, selecting, tab, tool } =
    props;
  const { tabs } = props.dashboard;
  const { openSettings } = useSystemTabModalActions();
  const wideTrigger = useRef<HTMLButtonElement>(null);
  // Where the row has no "Change dashboard", the menu began the selection.
  const trigger = compact ? tool : wideTrigger;
  const [dialogFrom, setDialogFrom] = useState<HTMLElement | null>(null);
  const [resetting, setResetting] = useState(false);
  const [copying, setCopying] = useState(false);
  const canCopy = useHostSupportsMethod(
    props.hostId,
    "host.factory.dashboard.copyLayout",
  );
  const image = useDashboardImage(props);
  const at = tabs.findIndex((entry) => entry.tabId === tab.tabId);
  const openAsTile =
    onOpenAsTile === null ? null : () => onOpenAsTile(tab.tabId);
  const [openFromRow, openFromMenu] = compact
    ? [null, openAsTile]
    : [openAsTile, null];
  return (
    <div className="flex shrink-0 items-center gap-1">
      <DashboardPeriodMenu
        period={props.range.period}
        compact={compact}
        comparable={tabs.some((entry) => entry.tabId === "overview")}
        onChange={props.onPeriodChange}
      />
      {compact || onChange === null ? null : (
        <Button
          ref={tool}
          type="button"
          size="sm"
          variant="outline"
          aria-pressed={selecting}
          data-testid="factory-dashboard-ask-bot"
          onClick={selecting ? props.onCancelSelecting : onChange}
        >
          Change dashboard
        </Button>
      )}
      <OpenInPanelButton onClick={openFromRow} />
      <DashboardMenu
        trigger={trigger}
        onChange={compact ? onChange : null}
        onNewTab={compact ? props.onNewTab : null}
        onFilter={dashboardTabTakesLabels(tab) ? props.onFilter : null}
        onReset={props.onReset}
        tab={
          edits === null
            ? null
            : {
                tabId: tab.tabId,
                onRename: props.onRename,
                onMoveLeft: at === 0 ? null : () => edits.move(tab, at - 1),
                onMoveRight:
                  at === tabs.length - 1 ? null : () => edits.move(tab, at + 1),
                onRemove: tabs.length === 1 ? null : () => edits.remove(tab),
                onResetAll: () => {
                  setDialogFrom(trigger.current);
                  setResetting(true);
                },
              }
        }
        onCopyLayout={
          canCopy
            ? () => {
                setDialogFrom(trigger.current);
                setCopying(true);
              }
            : null
        }
        onCopyImage={image.copyImage}
        onShareImage={image.shareImage}
        onDownloadImage={image.downloadImage}
        onOpenAsTile={openFromMenu}
        onAccountUsage={() => {
          props.onLeave?.();
          openSettings({
            section: "usage",
            resetToGeneral: false,
            tab: null,
            draft: null,
            hostId: null,
          });
        }}
        fieldFor={() =>
          root.current?.querySelector<HTMLElement>(
            "[data-dashboard-menu-focus]",
          ) ??
          root.current?.querySelector<HTMLElement>(OPEN_TAB_SELECTOR) ??
          null
        }
      />
      {edits === null ? null : (
        <DashboardResetDialog
          open={resetting}
          tabs={tabs}
          pending={edits.pending}
          returnFocusTo={dialogFrom}
          onOpenChange={setResetting}
          onConfirm={() => edits.resetAll(() => setResetting(false))}
        />
      )}
      <DashboardCopyDialog
        epicId={props.epicId}
        client={props.client}
        tabs={tabs}
        open={copying}
        returnFocusTo={dialogFrom}
        onOpenChange={setCopying}
      />
    </div>
  );
}

/**
 * Looks and reads as an artifact card's own button for this in a chat, which
 * can be dragged to a pane too. The dialog covers the panes, so this cannot.
 */
function OpenInPanelButton(props: {
  readonly onClick: (() => void) | null;
}): ReactNode {
  const coarsePointer = useCoarsePointer();
  if (props.onClick === null) return null;
  return (
    <TooltipWrapper
      label="Open in panel"
      side="top"
      sideOffset={undefined}
      align={undefined}
    >
      <Button
        type="button"
        variant="ghost"
        size={coarsePointer ? "icon-touch" : "icon-sm"}
        aria-label="Open in panel"
        onClick={props.onClick}
      >
        <PanelsTopLeft className="size-4" />
      </Button>
    </TooltipWrapper>
  );
}

const NO_IMAGE = { copyImage: null, shareImage: null, downloadImage: null };

/** The open tab as a picture; none while a sandbox's charge covers it. */
function useDashboardImage(
  props: Pick<
    DashboardControlsProps,
    "epicId" | "range" | "root" | "sandboxId" | "tab"
  >,
): Pick<
  UseUsageImageExportResult,
  "copyImage" | "shareImage" | "downloadImage"
> {
  const { range, root, tab } = props;
  const taskTitle = useRegisteredEpicTitle(props.epicId);
  const image = useUsageImageExport({
    getExportNode: () =>
      root.current?.querySelector<HTMLElement>(USAGE_EXPORT_REGION_SELECTOR) ??
      null,
    fileName: `traycer-dashboard-${tab.tabId}.png`,
    subject: "dashboard",
    heading: taskTitle ?? "Dashboard",
    subheading: `${tab.title}, ${formatDateRangeLabel([range.fromDay, range.toDay])}`,
    errorSource: "Task dashboard",
    analyticsSource: "task_dashboard",
  });
  return props.sandboxId === null ? image : NO_IMAGE;
}
