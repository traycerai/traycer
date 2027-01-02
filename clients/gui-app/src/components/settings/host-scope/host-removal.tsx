/**
 * Docs: see ../SETTINGS.md (Hosts ▸ Removing a computer).
 * Update that file whenever this settings surface changes.
 */
import type { ReactNode } from "react";
import type { UseMutationResult } from "@tanstack/react-query";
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
import { ConfirmFacts } from "@/components/settings/confirm-facts";
import { HOST_OVERVIEW } from "@/components/settings/panels/host-overview.definitions";
import { SettingsGroup } from "@/components/settings/settings-group";
import { ConfirmDestructiveDialog } from "@/components/ui/confirm-destructive-dialog";
import { DropdownMenuItem } from "@/components/ui/dropdown-menu";
import {
  useDeregisterHostFromAccount,
  useRemoveHostForGood,
} from "@/hooks/auth/use-deregister-host-mutation";
import { HOST_FOREGROUND_REMOVE_TRAYCER_REASON } from "@/lib/host/host-lifecycle-copy";

const MENU_TEST_IDS: Readonly<Record<HostRemovalKind, string>> = {
  uninstall: "settings-remove-traycer",
  remove: "settings-remove-host-from-account",
  "remove-for-good": "settings-remove-host-for-good",
};

function menuLabel(kind: HostRemovalKind, hostName: string): string {
  switch (kind) {
    case "uninstall":
      return `Remove Traycer from ${hostName}…`;
    case "remove":
      return "Remove from account…";
    case "remove-for-good":
      return "Remove for good…";
  }
}

/**
 * One of the header menu's last items. NEVER the word "deregister" for the account's:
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
      data-testid={MENU_TEST_IDS[props.kind]}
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
        {menuLabel(props.kind, props.hostName)}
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
  switch (kind) {
    case "uninstall":
      return <TraycerRemovalNotice key={rest.host.hostId} {...rest} />;
    case "remove":
      return <RemoveFromAccount key={rest.host.hostId} {...rest} />;
    case "remove-for-good":
      return <RemoveForGood key={rest.host.hostId} {...rest} />;
  }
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

const WORK_STOPS =
  "Work running on it stops, and the profiles and keys an environment put there are removed.";

/**
 * The computer's id stays valid, so its next sign-in brings it back as it was.
 * Its host learns of the removal only while its last access token is good, so
 * one that was offline for longer stops nothing and takes nothing back.
 */
function RemoveFromAccount(props: HostRemovalProps): ReactNode {
  const { host, hostName } = props;
  return (
    <AccountRemovalDialog
      {...props}
      removal={useDeregisterHostFromAccount(host.hostId)}
      title={`Remove ${hostName} from this account?`}
      facts={[
        WORK_STOPS,
        "If it's offline now, that may not happen.",
        "If you sign in on it again, it comes back with the same name and settings.",
      ]}
      actionLabel="Remove from account"
      removedMessage={`Removed ${hostName} from this account`}
    />
  );
}

/**
 * Ends the computer's id as well, so its next sign-in makes a new one. Its
 * host learns of this whenever it is next online.
 */
function RemoveForGood(props: HostRemovalProps): ReactNode {
  const { host, hostName } = props;
  return (
    <AccountRemovalDialog
      {...props}
      removal={useRemoveHostForGood(host.hostId)}
      title={`Remove ${hostName} for good?`}
      facts={[
        "It signs out.",
        WORK_STOPS,
        "If it's offline, all this happens once it's online again.",
        "A Traycer app on it stays signed in. Sign that out in Sessions.",
        "You can't undo this. If you sign in on it again, it comes back as a new computer.",
      ]}
      actionLabel="Remove for good"
      removedMessage={`Removed ${hostName} for good`}
    />
  );
}

/** On success, hands the page back so Settings never stays on a removed host. */
function AccountRemovalDialog(
  props: HostRemovalProps & {
    readonly removal: Pick<
      UseMutationResult<void, Error, void>,
      "isPending" | "mutate"
    >;
    readonly title: string;
    readonly facts: readonly string[];
    readonly actionLabel: string;
    readonly removedMessage: string;
  },
): ReactNode {
  const { removal, canEdit, onOpenChange } = props;
  const canEditNow = useLiveFlag(canEdit);
  const open = useRemovalConfirmOpen(
    props.open,
    canEdit || removal.isPending,
    onOpenChange,
  );
  return (
    <ConfirmDestructiveDialog
      blockedReason={null}
      open={open}
      onOpenChange={onOpenChange}
      title={props.title}
      description={null}
      asksInLists
      cascadeSummary={null}
      actionLabel={props.actionLabel}
      isPending={removal.isPending}
      onConfirm={() => {
        if (!canEditNow()) return;
        removal.mutate(undefined, {
          onSuccess: () => {
            onOpenChange(false);
            toast.success(props.removedMessage);
            // Last: it moves the scope, which remounts this page.
            props.onRemoved();
          },
        });
      }}
    >
      <ConfirmFacts facts={props.facts} />
    </ConfirmDestructiveDialog>
  );
}
