import { useState, type ReactNode } from "react";
import {
  RemovedTraycerStatus,
  RemoveTraycerDialog,
} from "@/components/settings/host-scope/remove-traycer";
import { useTraycerRemoval } from "@/components/settings/host-scope/use-traycer-removal";
import { HOST_OVERVIEW } from "@/components/settings/panels/host-overview.definitions";
import { SettingsGroup } from "@/components/settings/settings-group";
import { SettingsRow } from "@/components/settings/settings-row";
import { Button } from "@/components/ui/button";
import { AgentSpinningDots } from "@/components/ui/agent-spinning-dots";
import { useRunnerHost } from "@/providers/use-runner-host";

/**
 * Installation can outlive failed sign-in without creating a host row.
 * This page is the only uninstall surface for an empty account.
 * The caller checks installation. Offer local removal via the CLI bridge
 * without requiring enrollment, and hide the group if no bridge exists.
 */
export function LocalRecoveryDangerZone(): ReactNode {
  const { hostManagement } = useRunnerHost();
  if (hostManagement === null) return null;
  return (
    <SettingsGroup
      group={HOST_OVERVIEW.definitions.dangerZone}
      showTitle
      tone="danger"
      dataTestId="host-danger-zone"
      fill={false}
    >
      <RemoveTraycerRow canEdit />
    </SettingsGroup>
  );
}

/** The recovery variant's row; a computer's page has the header's menu instead. */
function RemoveTraycerRow(props: { readonly canEdit: boolean }): ReactNode {
  const [confirmOpen, setConfirmOpen] = useState(false);
  const removal = useTraycerRemoval(props.canEdit);
  const { uninstall, blockedReason, reasonId } = removal;
  if (removal.removed !== null) {
    return <RemovedTraycerStatus removal={removal} removed={removal.removed} />;
  }
  return (
    <>
      <SettingsRow
        row={HOST_OVERVIEW.definitions.removeTraycer}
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
            disabled={
              !props.canEdit || uninstall.isPending || blockedReason !== null
            }
            aria-describedby={blockedReason === null ? undefined : reasonId}
            data-testid="settings-remove-traycer"
            onClick={() => setConfirmOpen(true)}
          >
            {uninstall.isPending ? (
              <AgentSpinningDots
                className={undefined}
                testId="settings-remove-traycer-spinner"
                variant={undefined}
              />
            ) : null}
            Remove Traycer
          </Button>
        }
      />
      <RemoveTraycerDialog
        removal={removal}
        open={confirmOpen}
        onOpenChange={setConfirmOpen}
      />
    </>
  );
}
