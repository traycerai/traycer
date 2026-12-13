import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { LineChart } from "lucide-react";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import type { HostRpcRegistry } from "@/lib/host";
import { Button } from "@/components/ui/button";
import { DropdownMenuItem } from "@/components/ui/dropdown-menu";
import { TooltipWrapper } from "@/components/ui/tooltip-wrapper";
import { useEpicSessionHostId } from "@/hooks/epic/use-epic-session-host-id";
import { useHostClientForHostId } from "@/hooks/host/use-host-client-for-host-id";
import { useUsageSummarySupported } from "@/hooks/usage-analytics/use-usage-summary-support";
import { StatusRowChromeBoundary } from "@/components/epic-canvas/panels/status-row-chrome-boundary";
import { EpicUsageDialog } from "@/components/epic-canvas/panels/epic-usage-dialog";
import { cn } from "@/lib/utils";
import { useAuthStore } from "@/stores/auth/auth-store";
import {
  clearSandboxUsage,
  useSandboxUsageNavigation,
} from "@/stores/sandboxes/sandbox-usage-navigation";

/**
 * Replaces the ambient epic cost badge.
 * User ruling - "too in the face", and the one surface showing a dollar
 * figure without its qualifier visible - so this renders NO number at all,
 * just a numberless entry point that opens the scoped epic panel
 * (`EpicUsageDialog`) on click. Cost is on-demand by construction now: there
 * is no ambient query here to silently revert, which is what the old
 * badge's plumbing had to work around.
 *
 * The PLUMBING itself stays - `useUsageSummaryForClient`'s
 * `enabled`/`poll` params, `StatusRowChromeBoundary` - just with no ambient
 * consumer of `poll: true` left in this file; the dialog opens the query
 * on-demand with `poll: false`, matching every other actively-viewed usage
 * surface.
 *
 * Resolves against the EPIC SESSION's host, not `useTabHostId` and not the
 * app-wide effective host. The status row sits above the per-tile
 * `TabHostProvider` scope, so a tab binding is genuinely unavailable here -
 * but "outside a tab" does not make the app-wide host the right answer, and
 * reading it was a defect with a visible failure: activation or failover moves
 * the effective host from A to B while `EpicSessionProvider` is still
 * rendering its retained A session (the whole of a re-point that is
 * establishing, and after one that failed), during which only the CANVAS is
 * made inert - this row stays interactive. The dialog then asked B for A's
 * `epicId` and showed another machine's usage, or an error.
 *
 * The Epic is the scope of the question this button answers, so the session's
 * host is the one that can answer it - the same rule the terminals sidebar
 * follows for `terminal.list` and for the same reason.
 *
 * A selected sandbox may still open when the session host is unavailable.
 * Its dialog receives a null client in that case: passing the hook's
 * effective-host fallback would ask another host for this task's usage.
 */
export function EpicUsageEntryPoint(props: {
  readonly epicId: string;
}): ReactNode {
  return (
    <StatusRowChromeBoundary label="usage entry point">
      <EpicUsageEntryPointBody epicId={props.epicId} button />
    </StatusRowChromeBoundary>
  );
}

/**
 * {@link EpicUsageEntryPoint} without its button: the Usage dialog a sandbox's
 * request opens (`openSandboxUsageFromCard`, `openSandboxUsage`), on that
 * sandbox, with the same request handling. Mounted once per open task, where
 * a layout shows Usage elsewhere than in a status row.
 */
export function EpicUsageRequestDialog(props: {
  readonly epicId: string;
}): ReactNode {
  return (
    <StatusRowChromeBoundary label="usage request dialog">
      <EpicUsageEntryPointBody epicId={props.epicId} button={false} />
    </StatusRowChromeBoundary>
  );
}

function EpicUsageEntryPointBody(props: {
  readonly epicId: string;
  /** Whether it draws the Usage button, which opens the task's overview. */
  readonly button: boolean;
}): ReactNode {
  const offered = useEpicUsageTarget();
  const target = props.button ? offered : null;
  // A selected sandbox's usage opens even where Usage is not offered: its
  // dialog asks the session host while there is one, never the effective
  // host the client hook falls back to.
  const sessionHostId = useEpicSessionHostId();
  const sessionClient = useHostClientForHostId(sessionHostId);
  const [open, setOpen] = useState(false);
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

  if (target === null && !open && selectedSandboxId === null) return null;

  return (
    <>
      {target !== null ? (
        <TooltipWrapper
          label="Usage"
          side="bottom"
          sideOffset={undefined}
          align="end"
        >
          <Button
            type="button"
            variant="muted"
            size="icon-xs"
            aria-label="Usage"
            aria-haspopup="dialog"
            data-testid="epic-usage-entry-point"
            className={cn("")}
            onClick={() => {
              if (
                useSandboxUsageNavigation.getState().request?.epicId ===
                props.epicId
              )
                clearSandboxUsage();
              setOpen(true);
            }}
          >
            <LineChart className="size-3.5" />
          </Button>
        </TooltipWrapper>
      ) : null}
      <EpicUsageDialog
        epicId={props.epicId}
        client={sessionHostId === null ? null : sessionClient}
        open={open || selectedSandboxId !== null}
        onOpenChange={(next) => {
          setOpen(next);
          if (
            !next &&
            useSandboxUsageNavigation.getState().request?.epicId ===
              props.epicId
          )
            clearSandboxUsage();
        }}
        chatTitles={null}
        selectedSandboxId={selectedSandboxId}
        onSandboxOverview={() => {
          setOpen(true);
          if (
            useSandboxUsageNavigation.getState().request?.epicId ===
            props.epicId
          )
            clearSandboxUsage();
        }}
      />
    </>
  );
}

/**
 * {@link EpicUsageEntryPoint} as a row of a menu, shown where the button
 * would be. The dialog it opens is {@link EpicUsageMenuDialog}, mounted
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
  // A sandbox picked in this dialog is a request the task's one request
  // dialog (`EpicUsageRequestDialog`) opens on, with its way back to the
  // overview: this one closes rather than stay under it.
  const requested = useSandboxUsageNavigation(
    (state) => state.request?.epicId === props.epicId,
  );
  const { open, onOpenChange } = props;
  useEffect(() => {
    if (open && requested) onOpenChange(false);
  }, [onOpenChange, open, requested]);
  if (target === null) return null;
  return (
    <EpicUsageDialog
      epicId={props.epicId}
      client={target.client}
      open={props.open}
      onOpenChange={props.onOpenChange}
      chatTitles={null}
    />
  );
}

/**
 * {@link EpicUsageEntryPoint} as a labelled button, offered on the same terms.
 * It opens {@link EpicUsageMenuDialog}, which its caller mounts where it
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
