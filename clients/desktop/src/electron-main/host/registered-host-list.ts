import { CLIENT_CAPABILITY_HOST_RECOVERY } from "@traycer/protocol/framework/host-registration";
import { stillApproved } from "@traycer-clients/shared/host-client/host-registration";
import {
  applyHostKeyPinsGuarded,
  isHostKeyRowAdmitted,
} from "@traycer-clients/shared/host-client/host-key-pin";
import type { VerifiedDesktopAuthSessionSnapshot } from "../auth/desktop-auth-session";
import type { RegisteredHostList } from "@traycer-clients/shared/host-client/remote-fetcher";
import type { HostListItem } from "@traycer/protocol/host/host-status";
import { config } from "../../config";

// Only admitted rows can reach routing. Settings also needs a description of
// refusals, whether the listing joined sign-in discovery or fetched directly.
export function registeredHostList({
  hosts,
  offered,
  changedStaticKeys,
  userId,
}: {
  hosts: HostListItem[];
  offered: readonly HostListItem[];
  changedStaticKeys: ReadonlySet<string> | undefined;
  userId: string | undefined;
}): RegisteredHostList {
  const allowed = new Set(hosts.map((host) => host.hostId));
  const blockedHosts = offered
    .filter((host) => !allowed.has(host.hostId))
    .map((host) => ({
      hostId: host.hostId,
      displayName: host.displayName,
      staging: config.environment === "staging",
      canVerify:
        changedStaticKeys?.has(host.hostId) === true &&
        host.owner?.kind === "user" &&
        host.owner.id === userId,
    }));
  return { hosts, ...(blockedHosts.length === 0 ? {} : { blockedHosts }) };
}

// A verified snapshot is shared by main's window, browser and fleet readers.
// A new login (even to the same account) cannot inherit a previous answer.
interface DirectoryState {
  issued: number;
  observed: number;
  result: RegisteredHostList | null;
}

const directories = new WeakMap<
  VerifiedDesktopAuthSessionSnapshot,
  DirectoryState
>();

export function beginDirectoryRead(
  session: VerifiedDesktopAuthSessionSnapshot,
) {
  const state = directories.get(session) ?? {
    issued: 0,
    observed: 0,
    result: null,
  };
  directories.set(session, state);
  const order = ++state.issued;
  return {
    current: () => order >= state.observed,
    canJoin: (response: RegisteredHostList) =>
      state.observed === 0 || state.result === response,
    observe() {
      if (order < state.observed) return false;
      state.observed = order;
      state.result = null;
      return true;
    },
    publish(result: RegisteredHostList) {
      if (order === state.observed) state.result = result;
    },
    winner() {
      const result = state.result;
      return result !== null && result.hosts.every(stillAdmitted)
        ? result
        : null;
    },
  };
}

/** Only an ordered decision already made in this process may bypass
 * legacy TOFU. A cloned DTO or a hint cannot mint this approval. */
export async function checkDirectoryPins(
  rows: readonly HostListItem[],
  current: () => boolean,
) {
  const checked = await applyHostKeyPinsGuarded(rows, current);
  if (!rows.some((row) => row.registrationRevision !== undefined))
    return checked;
  const byId = new Map(checked.hosts.map((row) => [row.hostId, row]));
  return {
    ...checked,
    hosts: rows.flatMap((row) => {
      if (row.registrationRevision !== undefined)
        return stillApproved(row) ? [row] : [];
      return byId.get(row.hostId) ?? [];
    }),
  };
}

export function stillAdmitted(row: HostListItem): boolean {
  if (row.registrationRevision !== undefined) return stillApproved(row);
  return isHostKeyRowAdmitted(
    row.hostId,
    row.publicKey,
    row.pqPublicKey ?? null,
  );
}

/** Validate the complete answer before any split by owner, including duplicates
 * spanning a personal and a team row. Retain the raw ids for lease filtering. */
export function eligibleDirectoryRows(
  rows: readonly HostListItem[],
  userId: string | undefined,
): HostListItem[] {
  const groups = Map.groupBy(rows, (row) => row.hostId);
  return rows.filter((row) => {
    const owner = row.owner;
    return (
      row.hostId.length > 0 &&
      groups.get(row.hostId)?.length === 1 &&
      userId !== undefined &&
      owner != null &&
      owner.id.length > 0 &&
      (owner.kind === "team" || (owner.kind === "user" && owner.id === userId))
    );
  });
}

export function projectHostList(
  list: RegisteredHostList,
  capability: unknown,
): RegisteredHostList {
  if (
    capability === CLIENT_CAPABILITY_HOST_RECOVERY ||
    !list.hosts.some((row) => "registrationRevision" in row)
  )
    return list;
  return {
    ...list,
    hosts: list.hosts.map(({ registrationRevision: _revision, ...row }) => row),
  };
}
