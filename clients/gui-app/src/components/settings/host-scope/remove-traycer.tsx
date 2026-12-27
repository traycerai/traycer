import type { ReactNode } from "react";
import type { TraycerRemoved } from "@traycer-clients/shared/platform/runner-host";
import {
  useRemovalConfirmOpen,
  type TraycerRemoval,
} from "@/components/settings/host-scope/use-traycer-removal";
import { HOST_OVERVIEW } from "@/components/settings/panels/host-overview.definitions";
import { SettingsRow } from "@/components/settings/settings-row";
import { AgentSpinningDots } from "@/components/ui/agent-spinning-dots";
import { Button } from "@/components/ui/button";
import { ConfirmDestructiveDialog } from "@/components/ui/confirm-destructive-dialog";
import { requestAppQuit } from "@/lib/desktop-app-lifecycle";

export function RemoveTraycerDialog(props: {
  readonly removal: TraycerRemoval;
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
}): ReactNode {
  const { uninstall, blockedReason, canEdit, canEditNow } = props.removal;
  const open = useRemovalConfirmOpen(
    props.open,
    canEdit || uninstall.isPending,
    props.onOpenChange,
  );
  return (
    <ConfirmDestructiveDialog
      blockedReason={blockedReason}
      open={open}
      onOpenChange={props.onOpenChange}
      title="Remove Traycer from this computer?"
      description="This stops and removes Traycer's background host and services and won't reinstall them automatically. Your agents, history and credentials stay on this computer - you can reinstall anytime from Settings."
      cascadeSummary={null}
      actionLabel="Remove Traycer"
      isPending={uninstall.isPending}
      onConfirm={() => {
        if (!canEditNow()) return;
        uninstall.mutate(undefined, {
          onSuccess: () => props.onOpenChange(false),
        });
      }}
    />
  );
}

/** What a removal left, and the one thing to do about it. */
export function RemovedTraycerStatus(props: {
  readonly removal: TraycerRemoval;
  readonly removed: TraycerRemoved;
}): ReactNode {
  const { removed } = props;
  const { uninstall, blockedReason, reasonId, canEdit, canEditNow } =
    props.removal;
  // The host's Scheduled Task is not this account's (another Windows user's,
  // or one whose owner could not be confirmed - main's copy says which): the
  // removal left it alone on purpose and removed everything of this
  // account's, so there is nothing to try again. Say so on the finished row.
  if (removed.serviceWarning !== null) {
    return (
      <SettingsRow
        row={HOST_OVERVIEW.definitions.removed}
        hint={
          <span data-testid="settings-remove-traycer-service-warning">
            {removed.serviceWarning}
          </span>
        }
        control={<QuitAfterRemovalButton />}
      />
    );
  }
  if (removed.serviceRegistrationRetained === true) {
    return (
      <SettingsRow
        row={HOST_OVERVIEW.definitions.removalIncomplete}
        hint={
          blockedReason === null ? undefined : (
            <span id={reasonId}>{blockedReason}</span>
          )
        }
        control={
          <Button
            type="button"
            variant="destructive"
            size="sm"
            disabled={!canEdit || uninstall.isPending || blockedReason !== null}
            aria-describedby={blockedReason === null ? undefined : reasonId}
            data-testid="settings-retry-uninstall"
            onClick={() => {
              if (canEditNow()) uninstall.mutate();
            }}
          >
            {uninstall.isPending ? (
              <AgentSpinningDots
                className={undefined}
                testId="settings-retry-uninstall-spinner"
                variant={undefined}
              />
            ) : null}
            Try again
          </Button>
        }
      />
    );
  }
  if (removed.serviceRegistrationRetained === null) {
    return (
      <SettingsRow
        row={HOST_OVERVIEW.definitions.removalUnverified}
        control={
          <span className="text-muted-foreground text-xs">Check terminal</span>
        }
      />
    );
  }
  return (
    <SettingsRow
      row={HOST_OVERVIEW.definitions.removed}
      control={<QuitAfterRemovalButton />}
    />
  );
}

function QuitAfterRemovalButton(): ReactNode {
  return (
    <Button
      type="button"
      variant="destructive"
      size="sm"
      data-testid="settings-quit-after-uninstall"
      onClick={() => requestAppQuit()}
    >
      Quit Traycer
    </Button>
  );
}
