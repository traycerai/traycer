import { useTaskUsageNavigation } from "@/hooks/usage-analytics/use-task-usage-navigation";
import { TaskDashboardDialog } from "@/components/factory-dashboard/task-dashboard-dialog";
import { useHasDashboardTab } from "@/hooks/factory-dashboard/use-task-dashboard";
import { useHostSupportsMethod } from "@/hooks/host/use-host-supports-method";
import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { LayoutDashboard, LineChart } from "lucide-react";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import type { HostRpcRegistry } from "@/lib/host";
import { Button } from "@/components/ui/button";
import { DropdownMenuItem } from "@/components/ui/dropdown-menu";
import { useEpicSessionHostId } from "@/hooks/epic/use-epic-session-host-id";
import { useHostClientForHostId } from "@/hooks/host/use-host-client-for-host-id";
import { useUsageSummarySupported } from "@/hooks/usage-analytics/use-usage-summary-support";
import {
  TaskActionControl,
  type TaskActionSurface,
} from "@/components/epic-canvas/panels/task-action-control";
import { StatusRowChromeBoundary } from "@/components/epic-canvas/panels/status-row-chrome-boundary";
import { EpicUsageDialog } from "@/components/epic-canvas/panels/epic-usage-dialog";
import { useAuthStore } from "@/stores/auth/auth-store";
import {
  clearSandboxUsage,
  useSandboxUsageNavigation,
} from "@/stores/sandboxes/sandbox-usage-navigation";

/**
 * The task's usage for a sandbox's request (`openSandboxUsageFromCard`,
 * `openSandboxUsage`), on that sandbox, with its way back to the Usage tab, or
 * to the overview of a computer without a dashboard. Mounted once per open
 * task; the task's own Usage opens from its menu ({@link EpicUsageMenuItem}).
 *
 * Read usage from the task's session host. During failover the retained
 * session may still belong to another computer. Until the session has a
 * host, keep the dialog's client null to avoid showing unrelated figures.
 */
export function EpicUsageRequestDialog(props: {
  readonly epicId: string;
  readonly viewTabId: string;
}): ReactNode {
  return (
    <StatusRowChromeBoundary label="usage request dialog">
      <EpicUsageRequestDialogBody {...props} />
    </StatusRowChromeBoundary>
  );
}

function EpicUsageRequestDialogBody(props: {
  readonly epicId: string;
  readonly viewTabId: string;
}): ReactNode {
  const sessionHostId = useEpicSessionHostId();
  const sessionClient = useHostClientForHostId(sessionHostId);
  // The overview a person goes back to from a sandbox's usage.
  const [overview, setOverview] = useState(false);
  const hasOpenMenuDialog = useSandboxUsageNavigation(
    (state) => (state.openMenuDialogCounts[props.epicId] ?? 0) > 0,
  );
  const request = useSandboxUsageNavigation((state) => state.request);
  const viewerId = useAuthStore((state) =>
    state.status === "signed-in"
      ? (state.contextMetadata?.userId ?? null)
      : null,
  );
  const matchingRequest = request?.epicId === props.epicId ? request : null;
  const requestRef = useRef(hasOpenMenuDialog ? null : matchingRequest);
  useLayoutEffect(() => {
    requestRef.current = hasOpenMenuDialog ? null : matchingRequest;
  }, [hasOpenMenuDialog, matchingRequest]);
  useEffect(() => {
    if (
      !hasOpenMenuDialog &&
      matchingRequest !== null &&
      (viewerId === null || matchingRequest.viewerId !== viewerId)
    ) {
      if (useSandboxUsageNavigation.getState().request === matchingRequest)
        clearSandboxUsage();
    }
  }, [hasOpenMenuDialog, matchingRequest, viewerId]);
  useEffect(
    () => () => {
      const current = requestRef.current;
      if (
        current !== null &&
        useSandboxUsageNavigation.getState().request === current
      )
        clearSandboxUsage();
    },
    [],
  );
  const selectedSandboxId =
    viewerId !== null && matchingRequest?.viewerId === viewerId
      ? matchingRequest.sandboxId
      : null;

  if (hasOpenMenuDialog || (!overview && selectedSandboxId === null))
    return null;

  return (
    <UsageReport
      epicId={props.epicId}
      viewTabId={props.viewTabId}
      hostId={sessionHostId}
      client={sessionHostId === null ? null : sessionClient}
      open={overview || selectedSandboxId !== null}
      onOpenChange={(next) => {
        setOverview(next);
        if (
          !next &&
          useSandboxUsageNavigation.getState().request?.epicId === props.epicId
        )
          clearSandboxUsage();
      }}
      sandboxId={selectedSandboxId}
      onSandboxBack={() => {
        setOverview(true);
        if (
          useSandboxUsageNavigation.getState().request?.epicId === props.epicId
        )
          clearSandboxUsage();
      }}
    />
  );
}

/**
 * The task's usage: its dashboard on the Usage tab, or the report of a
 * computer that has usage and no dashboard.
 */
function UsageReport(props: {
  readonly epicId: string;
  readonly viewTabId: string;
  readonly hostId: string | null;
  readonly client: HostClient<HostRpcRegistry> | null;
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly sandboxId: string | null;
  readonly onSandboxBack: () => void;
}): ReactNode {
  const { hostId } = props;
  const dashboard = useHostSupportsMethod(hostId, "host.factory.metrics");
  if (hostId !== null && dashboard)
    return (
      <TaskDashboardDialog
        key={hostId}
        {...props}
        hostId={hostId}
        initialTabId="usage"
      />
    );
  return (
    <EpicUsageDialog
      epicId={props.epicId}
      client={props.client}
      open={props.open}
      onOpenChange={props.onOpenChange}
      chatTitles={null}
      selectedSandboxId={props.sandboxId}
      onSandboxOverview={props.onSandboxBack}
    />
  );
}

/**
 * The task's Usage, as a row of its menu, shown while the task offers Usage.
 * The dialog it opens is {@link EpicUsageMenuDialog}, mounted
 * outside the menu so it outlives the menu closing.
 */
export function EpicUsageMenuItem(props: {
  readonly epicId: string;
  readonly onSelect: () => void;
}): ReactNode {
  return (
    <StatusRowChromeBoundary label="usage menu item">
      <EpicUsageMenuItemBody {...props} />
    </StatusRowChromeBoundary>
  );
}

function EpicUsageMenuItemBody(props: {
  readonly epicId: string;
  readonly onSelect: () => void;
}): ReactNode {
  if (!useOffersEpicUsage(props.epicId)) return null;
  return (
    <DropdownMenuItem
      data-testid="epic-usage-menu-item"
      onSelect={props.onSelect}
    >
      <LineChart />
      Usage
    </DropdownMenuItem>
  );
}

/** The dialog {@link EpicUsageMenuItem} opens. */
export function EpicUsageMenuDialog(props: {
  readonly epicId: string;
  readonly viewTabId: string;
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
}): ReactNode {
  return (
    <StatusRowChromeBoundary label="usage dialog">
      <EpicUsageMenuDialogBody {...props} />
    </StatusRowChromeBoundary>
  );
}

function EpicUsageMenuDialogBody(props: {
  readonly epicId: string;
  readonly viewTabId: string;
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
}): ReactNode {
  const hostId = useEpicSessionHostId();
  const client = useHostClientForHostId(hostId);
  const supported = useUsageSummarySupported(hostId);
  const { selectedSandboxId, clearOwnRequest } = useTaskUsageNavigation(
    props.epicId,
    props.open && supported,
  );
  if (hostId === null || !supported) return null;
  return (
    <UsageReport
      {...props}
      hostId={hostId}
      client={client}
      onOpenChange={(next) => {
        if (!next) clearOwnRequest();
        props.onOpenChange(next);
      }}
      sandboxId={selectedSandboxId}
      onSandboxBack={clearOwnRequest}
    />
  );
}

/**
 * The task's Usage as a labelled button, offered on the same terms as
 * {@link EpicUsageMenuItem}. It opens {@link EpicUsageMenuDialog}, which its caller mounts where it
 * outlives the surface the button is on.
 */
export function EpicUsageLabelledButton(props: {
  readonly epicId: string;
  readonly onSelect: () => void;
}): ReactNode {
  return (
    <StatusRowChromeBoundary label="usage button">
      <EpicUsageLabelledButtonBody {...props} />
    </StatusRowChromeBoundary>
  );
}

function EpicUsageLabelledButtonBody(props: {
  readonly epicId: string;
  readonly onSelect: () => void;
}): ReactNode {
  if (!useOffersEpicUsage(props.epicId)) return null;
  return (
    <Button
      type="button"
      variant="muted"
      size="xs"
      aria-haspopup="dialog"
      data-testid="epic-usage-labelled-button"
      onClick={props.onSelect}
    >
      <LineChart data-icon="inline-start" />
      Usage
    </Button>
  );
}

/**
 * The session host answers usage, and a task with a dashboard still has its
 * Usage tab.
 */
function useOffersEpicUsage(epicId: string): boolean {
  const hostId = useEpicSessionHostId();
  const client = useHostClientForHostId(hostId);
  const supported = useUsageSummarySupported(hostId);
  const hasTab = useHasDashboardTab({
    client,
    hostId,
    epicId,
    tabId: "usage",
  });
  return hostId !== null && supported && hasTab;
}

export function TaskDashboardAction(props: {
  readonly surface: TaskActionSurface | "card";
  readonly onSelect: () => void;
}): ReactNode {
  const hostId = useEpicSessionHostId();
  const supported = useHostSupportsMethod(hostId, "host.factory.metrics");
  if (hostId === null || !supported) return null;
  if (props.surface !== "card")
    return (
      <TaskActionControl
        id="dashboard"
        surface={props.surface}
        menuTestId="task-dashboard-menu-item"
        disabled={false}
        count={0}
        onSelect={props.onSelect}
      />
    );
  return (
    <Button
      type="button"
      variant="muted"
      size="xs"
      aria-haspopup="dialog"
      data-testid="task-dashboard-labelled-button"
      onClick={props.onSelect}
    >
      <LayoutDashboard data-icon="inline-start" />
      Dashboard
    </Button>
  );
}

export function TaskDashboardMenuDialog(props: {
  readonly viewTabId: string;
  readonly epicId: string;
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
}): ReactNode {
  const hostId = useEpicSessionHostId();
  const client = useHostClientForHostId(hostId);
  const supported = useHostSupportsMethod(hostId, "host.factory.metrics");
  const { selectedSandboxId, clearOwnRequest } = useTaskUsageNavigation(
    props.epicId,
    props.open && supported,
  );
  if (hostId === null || !supported) return null;
  return (
    <StatusRowChromeBoundary label="task dashboard">
      <TaskDashboardDialog
        {...props}
        key={hostId}
        hostId={hostId}
        client={client}
        onOpenChange={(next) => {
          if (!next) clearOwnRequest();
          props.onOpenChange(next);
        }}
        initialTabId={null}
        sandboxId={selectedSandboxId}
        onSandboxBack={clearOwnRequest}
      />
    </StatusRowChromeBoundary>
  );
}
