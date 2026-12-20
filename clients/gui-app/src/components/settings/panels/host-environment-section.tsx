import { useHostCredentialStatus } from "@/hooks/host/use-host-credential-status";
import { useHostOwnership } from "@/hooks/auth/use-host-ownership";
/** Docs: see ../SETTINGS.md (Host Overview's settings source). */
import { useState, type ReactNode } from "react";
import {
  HostOverviewSettingsCardSlot,
  type OwnershipReceipt,
} from "@/components/settings/panels/host-overview-settings-card";
import { isHostScopeUsable } from "@/components/settings/host-scope/host-scope-status";
import type { HostScope } from "@/components/settings/host-scope/use-host-scope";
import { useAuthStore } from "@/stores/auth/auth-store";
import type { HostOwnerPrincipal } from "@traycer/protocol/host/host-status";

/**
 * One Environment row, read through the host named by the page.
 *
 * A failed read shows nothing. The row does not guess Personal or a team
 * from sandbox ownership: that binding is not this read.
 */
export function HostEnvironmentSection(props: {
  readonly scope: HostScope;
  readonly hostName: string;
  readonly shownFromRow: boolean;
}): ReactNode {
  const { scope } = props;
  const credentialStatus = useHostCredentialStatus(scope.hostId);
  const local = scope.host?.isLocalMachine ?? false;
  // A computer shown from its account row starts no read the wait did not.
  const { readOwner, receipt } = useOwnershipReceipt(
    scope.hostId,
    local && !props.shownFromRow,
  );
  const owner = local ? readOwner : (scope.host?.item?.owner ?? null);
  return (
    <>
      {credentialStatus === "team-unavailable" && owner?.kind !== "user" ? (
        <p role="status" className="text-ui-sm text-muted-foreground">
          This computer can't work for the team right now.
        </p>
      ) : null}
      <HostOverviewSettingsCardSlot
        client={scope.client}
        hostId={scope.hostId}
        hostName={props.hostName}
        owner={owner}
        isLocalMachine={scope.host?.isLocalMachine ?? false}
        usable={isHostScopeUsable(scope.status) && scope.client !== null}
        receipt={receipt}
        shownFromRow={props.shownFromRow}
      />
    </>
  );
}

/**
 * The claim receipt, held here because this section stays mounted while the
 * owner change restarts the computer and the card is away.
 */
function useOwnershipReceipt(
  hostId: string | null,
  readsOwner: boolean,
): {
  /** This section's own owner read; null while unread or not read. */
  readonly readOwner: HostOwnerPrincipal | null;
  readonly receipt: OwnershipReceipt;
} {
  const userId = useAuthStore((state) => state.contextMetadata?.userId ?? null);
  // The card's own key: a receipt belongs to one computer and one sign-in.
  const holder = JSON.stringify([hostId, userId]);
  const [shown, setShown] = useState<{
    readonly holder: string;
    readonly line: string;
  } | null>(null);
  const ownership = useHostOwnership(hostId, readsOwner);
  return {
    readOwner: ownership.data?.owner ?? null,
    receipt: {
      line: shown?.holder === holder ? shown.line : null,
      show: (line) => {
        setShown({ holder, line });
      },
    },
  };
}
