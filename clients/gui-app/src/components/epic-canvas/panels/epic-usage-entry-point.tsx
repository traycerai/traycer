import { TaskDashboardDialog } from "@/components/factory-dashboard/task-dashboard-dialog";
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
import { StatusRowChromeBoundary } from "@/components/epic-canvas/panels/status-row-chrome-boundary";
import { EpicUsageDialog } from "@/components/epic-canvas/panels/epic-usage-dialog";
import { useAuthStore } from "@/stores/auth/auth-store";
import {
  clearSandboxUsage,
  registerSandboxUsageRequestDialog,
  useSandboxUsageNavigation,
} from "@/stores/sandboxes/sandbox-usage-navigation";

/**
 * The task's Usage dialog for a sandbox's request (`openSandboxUsageFromCard`,
 * `openSandboxUsage`), on that sandbox, with its way back to the task's
 * overview. Mounted once per open task; the task's own Usage opens from its
 * menu ({@link EpicUsageMenuItem}).
 *
 * Read usage from the task's session host. During failover the retained
 * session may still belong to another computer. Until the session has a
 * host, keep the dialog's client null to avoid showing unrelated figures.
 */
export function EpicUsageRequestDialog(props: {
  readonly epicId: string;
}): ReactNode {
  return (
    <StatusRowChromeBoundary label="usage request dialog">
      <EpicUsageRequestDialogBody epicId={props.epicId} />
    </StatusRowChromeBoundary>
  );
}

function EpicUsageRequestDialogBody(props: {
  readonly epicId: string;
}): ReactNode {
  const sessionHostId = useEpicSessionHostId();
  const sessionClient = useHostClientForHostId(sessionHostId);
  // The overview a person goes back to from a sandbox's usage.
  const [overview, setOverview] = useState(false);
  useEffect(
    () => registerSandboxUsageRequestDialog(props.epicId),
    [props.epicId],
  );
  const request = useSandboxUsageNavigation((state) => state.request);
  const viewerId = useAuthStore((state) =>
    state.status === "signed-in"
      ? (state.contextMetadata?.userId ?? null)
      : null,
  );
  const matchingRequest = request?.epicId === props.epicId ? request : null;
  const requestRef = useRef(matchingRequest);
  useLayoutEffect(() => {
    requestRef.current = matchingRequest;
  }, [matchingRequest]);
  useEffect(() => {
    if (
      matchingRequest !== null &&
      (viewerId === null || matchingRequest.viewerId !== viewerId)
    ) {
      if (useSandboxUsageNavigation.getState().request === matchingRequest)
        clearSandboxUsage();
    }
  }, [matchingRequest, viewerId]);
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

  if (!overview && selectedSandboxId === null) return null;

  return (
    <EpicUsageDialog
      epicId={props.epicId}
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
      chatTitles={null}
      selectedSandboxId={selectedSandboxId}
      onSandboxOverview={() => {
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
 * The task's Usage, as a row of its menu, shown while the task offers Usage.
 * The dialog it opens is {@link EpicUsageMenuDialog}, mounted
 * outside the menu so it outlives the menu closing.
 */
export function EpicUsageMenuItem(props: {
  readonly onSelect: () => void;
}): ReactNode {
  return (
    <StatusRowChromeBoundary label="usage menu item">
      <EpicUsageMenuItemBody onSelect={props.onSelect} />
    </StatusRowChromeBoundary>
  );
}

function EpicUsageMenuItemBody(props: {
  readonly onSelect: () => void;
}): ReactNode {
  if (useEpicUsageTarget() === null) return null;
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
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
}): ReactNode {
  return (
    <StatusRowChromeBoundary label="usage dialog">
      <EpicUsageMenuDialogBody
        epicId={props.epicId}
        open={props.open}
        onOpenChange={props.onOpenChange}
      />
    </StatusRowChromeBoundary>
  );
}

function EpicUsageMenuDialogBody(props: {
  readonly epicId: string;
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
}): ReactNode {
  const target = useEpicUsageTarget();
  const hasRequestDialog = useSandboxUsageNavigation(
    (state) => (state.requestDialogCounts[props.epicId] ?? 0) > 0,
  );
  const request = useSandboxUsageNavigation((state) => state.request);
  const viewerId = useAuthStore((state) =>
    state.status === "signed-in"
      ? (state.contextMetadata?.userId ?? null)
      : null,
  );
  const matchingRequest = request?.epicId === props.epicId ? request : null;
  const selectedSandboxId =
    viewerId !== null && matchingRequest?.viewerId === viewerId
      ? matchingRequest.sandboxId
      : null;
  const { open, onOpenChange } = props;
  // A sandbox picked in this dialog is a request the active task's one
  // request dialog (`EpicUsageRequestDialog`) opens on, with its way back to
  // the overview: while that dialog is mounted, this one closes rather than
  // stay under it. When no request dialog is mounted (for example an inactive
  // task's hover card), this dialog shows the picked sandbox itself.
  useEffect(() => {
    if (open && hasRequestDialog && selectedSandboxId !== null)
      onOpenChange(false);
  }, [hasRequestDialog, onOpenChange, open, selectedSandboxId]);
  useEffect(() => {
    if (
      open &&
      !hasRequestDialog &&
      matchingRequest !== null &&
      (viewerId === null || matchingRequest.viewerId !== viewerId)
    ) {
      if (useSandboxUsageNavigation.getState().request === matchingRequest)
        clearSandboxUsage();
    }
  }, [hasRequestDialog, matchingRequest, open, viewerId]);
  const ownedRequestRef = useRef(matchingRequest);
  const hasRequestDialogRef = useRef(hasRequestDialog);
  useLayoutEffect(() => {
    ownedRequestRef.current = open ? matchingRequest : null;
    hasRequestDialogRef.current = hasRequestDialog;
  }, [hasRequestDialog, matchingRequest, open]);
  useEffect(
    () => () => {
      const current = ownedRequestRef.current;
      if (
        !hasRequestDialogRef.current &&
        current !== null &&
        useSandboxUsageNavigation.getState().request === current
      )
        clearSandboxUsage();
    },
    [],
  );
  if (target === null) return null;
  const clearOwnRequest = (): void => {
    if (useSandboxUsageNavigation.getState().request?.epicId === props.epicId)
      clearSandboxUsage();
  };
  return (
    <EpicUsageDialog
      epicId={props.epicId}
      client={target.client}
      open={open}
      onOpenChange={(next) => {
        if (!next && !hasRequestDialog) clearOwnRequest();
        onOpenChange(next);
      }}
      chatTitles={null}
      selectedSandboxId={hasRequestDialog ? null : selectedSandboxId}
      onSandboxOverview={hasRequestDialog ? () => undefined : clearOwnRequest}
    />
  );
}

/**
 * The task's Usage as a labelled button, offered on the same terms as
 * {@link EpicUsageMenuItem}. It opens {@link EpicUsageMenuDialog}, which its caller mounts where it
 * outlives the surface the button is on.
 */
export function EpicUsageLabelledButton(props: {
  readonly onSelect: () => void;
}): ReactNode {
  return (
    <StatusRowChromeBoundary label="usage button">
      <EpicUsageLabelledButtonBody onSelect={props.onSelect} />
    </StatusRowChromeBoundary>
  );
}

function EpicUsageLabelledButtonBody(props: {
  readonly onSelect: () => void;
}): ReactNode {
  if (useEpicUsageTarget() === null) return null;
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

/** The session host Usage asks, while it can answer. */
interface EpicUsageTarget {
  readonly client: HostClient<HostRpcRegistry> | null;
}

/**
 * The session host's client, or null where Usage is not offered: no session
 * host yet, or one that has not negotiated the method.
 */
function useEpicUsageTarget(): EpicUsageTarget | null {
  const hostId = useEpicSessionHostId();
  const client = useHostClientForHostId(hostId);
  const supported = useUsageSummarySupported(hostId);
  return hostId === null || !supported ? null : { client };
}

export function TaskDashboardAction(props: {
  readonly surface: "menu" | "card";
  readonly onSelect: () => void;
}): ReactNode {
  const hostId = useEpicSessionHostId();
  const supported = useHostSupportsMethod(hostId, "host.factory.metrics");
  if (hostId === null || !supported) return null;
  if (props.surface === "menu")
    return (
      <DropdownMenuItem
        data-testid="task-dashboard-menu-item"
        onSelect={props.onSelect}
      >
        <LayoutDashboard />
        Dashboard
      </DropdownMenuItem>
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
  readonly epicId: string;
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
}): ReactNode {
  const hostId = useEpicSessionHostId();
  const client = useHostClientForHostId(hostId);
  const supported = useHostSupportsMethod(hostId, "host.factory.metrics");
  if (hostId === null || !supported) return null;
  return (
    <StatusRowChromeBoundary label="task dashboard">
      <TaskDashboardDialog key={hostId} client={client} {...props} />
    </StatusRowChromeBoundary>
  );
}
