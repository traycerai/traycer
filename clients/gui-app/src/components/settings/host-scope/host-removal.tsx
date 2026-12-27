/**
 * Docs: see ../SETTINGS.md (Hosts ▸ Removing a computer).
 * Update that file whenever this settings surface changes.
 */
import type { ReactNode } from "react";
import { Trash2 } from "lucide-react";
import { toast } from "sonner";
import { useLiveFlag } from "@/components/settings/environment/configuration-source";
import type { HostScopeOption } from "@/components/settings/host-scope/host-scope-model";
import {
  RemovedTraycerStatus,
  RemoveTraycerDialog,
} from "@/components/settings/host-scope/remove-traycer";
import type { HostRemovalKind } from "@/components/settings/host-scope/host-removal-kind";
import {
  useRemovalConfirmOpen,
  useTraycerRemoval,
} from "@/components/settings/host-scope/use-traycer-removal";
import { HOST_OVERVIEW } from "@/components/settings/panels/host-overview.definitions";
import { SettingsGroup } from "@/components/settings/settings-group";
import { ConfirmDestructiveDialog } from "@/components/ui/confirm-destructive-dialog";
import { DropdownMenuItem } from "@/components/ui/dropdown-menu";
import { useDeregisterHostFromAccount } from "@/hooks/auth/use-deregister-host-mutation";
import { HOST_FOREGROUND_REMOVE_TRAYCER_REASON } from "@/lib/host/host-lifecycle-copy";

/**
 * The header menu's last item. NEVER the word "deregister" for the account's:
 * this page says it for the background service, a machine-local repair with
 * nothing in common with this.
 */
export function HostRemovalMenuItem(props: {
  readonly kind: HostRemovalKind;
  readonly hostName: string;
  readonly canEdit: boolean;
  /**
   * Whether this machine's host runs in a terminal. The page's own answer: a
   * read of its own here would ask the desktop again on every menu open.
   */
  readonly foregroundRun: boolean;
  readonly onSelect: () => void;
}): ReactNode {
  const blocked = props.kind === "uninstall" && props.foregroundRun;
  return (
    <DropdownMenuItem
      variant="destructive"
      disabled={!props.canEdit}
      // Not `disabled`, which would take the reason out of the keyboard's reach.
      aria-disabled={blocked ? true : undefined}
      data-testid={
        props.kind === "uninstall"
          ? "settings-remove-traycer"
          : "settings-remove-host-from-account"
      }
      className="flex-col items-start gap-0.5"
      onSelect={(event) => {
        if (blocked) {
          event.preventDefault();
          return;
        }
        props.onSelect();
      }}
    >
      <span className="flex items-center gap-1.5 wrap-anywhere">
        <Trash2 className="size-3.5" aria-hidden />
        {props.kind === "uninstall"
          ? `Remove Traycer from ${props.hostName}…`
          : "Remove from account…"}
      </span>
      {blocked ? (
        <span className="max-w-[36ch] pl-5 text-ui-xs text-muted-foreground">
          {HOST_FOREGROUND_REMOVE_TRAYCER_REASON}
        </span>
      ) : null}
    </DropdownMenuItem>
  );
}

interface HostRemovalProps {
  readonly host: HostScopeOption;
  readonly hostName: string;
  readonly canEdit: boolean;
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  /** Hands the page back to the active host after an account removal. */
  readonly onRemoved: () => void;
}

/**
 * The removal the header's menu asks for: its confirm, and what it left. Drawn
 * under the header on every tab, and mounted whether or not the menu is: a
 * removal takes the host down, and its header's menu with it.
 *
 * Keyed by host id at both ends, so a scope change REMOUNTS it: an open
 * confirmation, and the mutation's own `isPending`, must never point at
 * whichever host the page moved to.
 */
export function HostRemoval(
  props: HostRemovalProps & { readonly kind: HostRemovalKind },
): ReactNode {
  const { kind, ...rest } = props;
  return kind === "uninstall" ? (
    <TraycerRemovalNotice key={rest.host.hostId} {...rest} />
  ) : (
    <AccountRemovalDialog key={rest.host.hostId} {...rest} />
  );
}

function TraycerRemovalNotice(props: HostRemovalProps): ReactNode {
  const removal = useTraycerRemoval(props.canEdit);
  return (
    <>
      <RemoveTraycerDialog
        removal={removal}
        open={props.open}
        onOpenChange={props.onOpenChange}
      />
      {removal.removed === null ? null : (
        <div className="shrink-0 px-5 pb-3">
          <SettingsGroup
            group={HOST_OVERVIEW.definitions.dangerZone}
            showTitle={false}
            tone="danger"
            dataTestId="host-removal-outcome"
            fill={false}
          >
            <RemovedTraycerStatus removal={removal} removed={removal.removed} />
          </SettingsGroup>
        </div>
      )}
    </>
  );
}

/**
 * The copy is written against what `POST /api/v3/hosts/:hostId/deregister`
 * actually does. It stamps `deregisteredAt` and clears the presence lease; it
 * does not revoke, does not touch the machine, and keeps the `hostId`.
 *
 * Afterwards the computer stays out of the account, even while it runs and
 * holds its sign-in, until someone signs in on that computer after the
 * removal; that sign-in brings back the same id with its name and settings.
 * The sign-in service decides this when the host enrols, not the client.
 *
 * A successful removal hands the page back to the active host (`onRemoved`).
 * Otherwise Settings stays pinned to the id just removed, and the next list
 * refresh resolves that pin to the `vanished` notice - "<uuid> is no longer
 * registered" - for a removal the user confirmed seconds ago. That notice is
 * for a host that disappears out from under the page; here the user asked for
 * the removal and the toast names it, so following the active host again is
 * not the silent retarget `resolveScopedHost` refuses.
 */
function AccountRemovalDialog(props: HostRemovalProps): ReactNode {
  const { host, hostName, canEdit, onOpenChange } = props;
  const canEditNow = useLiveFlag(canEdit);
  const removeFromAccount = useDeregisterHostFromAccount(host.hostId);
  const open = useRemovalConfirmOpen(
    props.open,
    canEdit || removeFromAccount.isPending,
    onOpenChange,
  );
  return (
    <ConfirmDestructiveDialog
      blockedReason={null}
      open={open}
      onOpenChange={onOpenChange}
      title={`Remove ${hostName} from this account?`}
      description={`${hostName} stops appearing in your host list and stops reporting presence. Nothing on that computer changes - Traycer stays installed and no agents, history or credentials are deleted. It won't rejoin on its own. Signing in again on that computer adds it back, with the same name and settings.`}
      cascadeSummary={null}
      actionLabel="Remove from account"
      isPending={removeFromAccount.isPending}
      onConfirm={() => {
        if (!canEditNow()) return;
        removeFromAccount.mutate(undefined, {
          onSuccess: () => {
            onOpenChange(false);
            toast.success(`Removed ${hostName} from this account`);
            // Last: it moves the scope, which remounts this page.
            props.onRemoved();
          },
        });
      }}
    />
  );
}
