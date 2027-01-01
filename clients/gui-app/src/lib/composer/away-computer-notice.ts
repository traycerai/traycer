import type { HostLeaseSnapshot } from "@traycer-clients/shared/host-selection/selection-authority-contract";
import {
  MINIMUM_HOST_VERSION,
  hostDirectoryEntryNeedsUpdate,
} from "@traycer-clients/shared/host-client/minimum-host-version";
import {
  isConfirmedTransportRefusal,
  isRemoteHostDirectoryEntry,
} from "@traycer-clients/shared/host-client/remote-fetcher";
import type { ComposerHostNoticeState } from "@/components/home/composer/composer-host-notice";
import type { HostScopeOption } from "@/components/settings/host-scope/host-scope-model";
import { computerNameFromLabel } from "@/lib/host/host-name";
import {
  accountComputersKnown,
  connectsOnItsOwn,
  noOwnComputerReady,
} from "@/lib/host/own-computer";
import { findLease, isServingLease } from "@/lib/host/window-narration";
import type { SelectionAuthorityStoreState } from "@/stores/host/selection-authority-store";

const MAX_NAMED_COMPUTERS = 3;

const computerNames = new Intl.ListFormat("en", { type: "conjunction" });

export interface AwayComputerNoticeInput {
  readonly authority: Pick<
    SelectionAuthorityStoreState,
    | "attached"
    | "fleetMembership"
    | "leases"
    | "noPeerPresentation"
    | "returnWatchHostIds"
  >;
  readonly accountId: string | null;
  readonly hosts: readonly HostScopeOption[];
  readonly olderHostIds: ReadonlySet<string>;
  /** The person picked where this message goes, or the draft names it. */
  readonly isPinned: boolean;
  /** The picked computer the message box is on; `null` when it is on none. */
  readonly pickedHostId: string | null;
  /** `null` for a draft that names one computer, whose picker is fixed. */
  readonly letGoOfPick: (() => void) | null;
  readonly connectComputer: () => void;
}

/**
 * Why the person's computer is not the one the start page's message box is
 * on, or `null` when that is not certain.
 */
export function awayComputerNotice(
  input: AwayComputerNoticeInput,
): ComposerHostNoticeState | null {
  const { authority, accountId, hosts, olderHostIds } = input;
  if (!accountComputersKnown(authority, accountId)) return null;
  const leases = new Map(
    authority.leases.map((lease) => [lease.hostId, lease] as const),
  );
  const isOffline = (host: HostScopeOption): boolean =>
    computerIsOffline(host, leases.get(host.hostId));

  if (input.isPinned) {
    const picked = hosts.find((host) => host.hostId === input.pickedHostId);
    if (picked === undefined || picked.kind === "sandbox") return null;
    if (connectsOnItsOwn(picked) && olderHostIds.has(picked.hostId))
      return updateNotice(picked);
    if (!isOffline(picked)) return null;
    return offlineNotice(
      [picked],
      authority.returnWatchHostIds,
      input.letGoOfPick === null
        ? null
        : { label: "Use another computer", onAction: input.letGoOfPick },
    );
  }

  // A computer below the floor cannot serve, even while its lease still
  // reports the previous connection or waits for a dial that never starts.
  const usable = {
    ...authority,
    leases: authority.leases.filter((lease) => !olderHostIds.has(lease.hostId)),
  };
  if (!noOwnComputerReady(usable, accountId, hosts)) return null;
  const own = hosts.filter(connectsOnItsOwn);
  const current = own.filter((host) => !olderHostIds.has(host.hostId));
  // One that may still answer keeps the line away, so a page load never
  // flashes it. A dead one has already failed to.
  const mayAnswer = current.some(
    (host) => !isOffline(host) && leases.get(host.hostId)?.status !== "dead",
  );
  if (mayAnswer) return null;
  const offline = current.filter(isOffline);
  if (offline.length === 0) {
    const older = own.filter((host) => olderHostIds.has(host.hostId));
    const latest = older.sort((a, b) => lastSeen(b) - lastSeen(a)).at(0);
    return latest === undefined ? null : updateNotice(latest);
  }
  return offlineNotice(offline, authority.returnWatchHostIds, {
    label: "Connect a computer",
    onAction: input.connectComputer,
  });
}

/**
 * What the start page says while no computer answers and it is not certain why:
 * nothing for a pick that a Send can run on, a sandbox it wakes or a computer
 * that serves. With no computer of their own the person waits for Traycer
 * cloud, and `noPeerPresentation` says that it did not answer.
 */
export function noComputerAnswersNotice(
  input: Pick<
    AwayComputerNoticeInput,
    "authority" | "hosts" | "isPinned" | "pickedHostId" | "connectComputer"
  >,
): ComposerHostNoticeState | null {
  const { authority, hosts, isPinned, pickedHostId } = input;
  const onSandbox = hosts.some(
    (host) =>
      isPinned && host.hostId === pickedHostId && host.kind === "sandbox",
  );
  if (onSandbox || isServingLease(findLease(authority.leases, pickedHostId)))
    return null;
  if (!hosts.some(connectsOnItsOwn)) {
    return authority.noPeerPresentation === "offline"
      ? {
          kind: "mirror",
          message:
            "Traycer can't connect right now. It tries again on its own.",
          action: {
            label: "Connect a computer",
            onAction: input.connectComputer,
          },
        }
      : null;
  }
  return {
    kind: "mirror",
    message:
      "Traycer can't reach your computers right now. It connects again on its own when one comes back.",
    action: null,
  };
}

function lastSeen({ item, entry }: HostScopeOption): number {
  const seen =
    item?.status.lastSeenAt ??
    (entry !== null && isRemoteHostDirectoryEntry(entry)
      ? entry.remoteStatus.lastSeenAt
      : null);
  return seen === null ? 0 : Date.parse(seen) || 0;
}

function updateNotice(host: HostScopeOption): ComposerHostNoticeState {
  return {
    kind: "mirror",
    message: `${computerNameFromLabel(host.name, host.hostId)} needs an update before you can use it here.`,
    updateHostId: host.hostId,
    action: null,
  };
}

/**
 * A lease dies on this browser's own dials, so a blocked connection here can
 * kill it too: a computer on the list is called offline only when the list
 * says `offline`, never on `unknown`. One listed offline for so long that the
 * app does not dial it keeps a `connecting` lease, and is offline all the same.
 */
function computerIsOffline(
  { entry }: HostScopeOption,
  lease: HostLeaseSnapshot | undefined,
): boolean {
  if (entry === null) return false;
  if (lease?.status === "connecting")
    return isConfirmedTransportRefusal(entry, false);
  return (
    lease?.dead?.reason === "offline" &&
    (!isRemoteHostDirectoryEntry(entry) ||
      entry.remoteStatus.connectivity === "offline")
  );
}

function offlineNotice(
  computers: readonly HostScopeOption[],
  returnWatchHostIds: readonly string[],
  action: ComposerHostNoticeState["action"],
): ComposerHostNoticeState {
  const goesBack = computers.every(
    ({ hostId, entry }) =>
      returnWatchHostIds.includes(hostId) &&
      entry !== null &&
      !hostDirectoryEntryNeedsUpdate(entry, MINIMUM_HOST_VERSION),
  );
  const back =
    computers.length === 1
      ? " Traycer goes back to it when it returns."
      : " Traycer goes back to one when it returns.";
  return {
    kind: "mirror",
    message: `${offlineSentence(computers)}${goesBack ? back : ""}`,
    action,
  };
}

function offlineSentence(computers: readonly HostScopeOption[]): string {
  if (computers.length > MAX_NAMED_COMPUTERS)
    return "None of your computers is online.";
  const names = computerNames.format(
    computers.map((host) => computerNameFromLabel(host.name, host.hostId)),
  );
  return `${names} ${computers.length === 1 ? "is" : "are"} offline.`;
}
