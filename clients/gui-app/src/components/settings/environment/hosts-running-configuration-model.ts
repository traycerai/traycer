import type { EnvironmentHostSummary } from "@traycer-clients/shared/environment/configuration-hosts";
import {
  hostNameFromLabel,
  UNNAMED_HOST_LABEL,
} from "@/hooks/agent/use-host-reachability";

/**
 * One host running a configuration. Membership is the configuration's own
 * host list (the cloud's binding records), never presence.
 */
export interface RunningHost {
  readonly hostId: string;
  /** The host's own name, as it reported it. */
  readonly hostName: string;
  /**
   * The name to print: `hostName`, with ` (this computer)` on the window's
   * own computer while another host shares its name.
   */
  readonly name: string;
  readonly kind: "personal" | "sandbox";
  /** The computer this app runs on. */
  readonly isThisComputer: boolean;
}

export interface HostsRunningConfiguration {
  readonly hosts: readonly RunningHost[];
  /**
   * `loading` before the list has ever answered; `failed` when it could not
   * be read and nothing earlier is known; `ready` once it answered, kept on
   * its last answer while a later read fails.
   */
  readonly state: "loading" | "ready" | "failed";
  /**
   * The list's newest read failed and no read is under way, also while
   * `state` stays `ready` on an earlier answer.
   */
  readonly readFailed: boolean;
  /**
   * This window's own computer has an unresolved status (not yet in `hosts`
   * either way), independent of `state`: the cloud's host list can answer
   * (`state` goes `ready`) while this computer's own `environment.status`
   * read is still in flight, so `hosts` can already hold other hosts without
   * yet knowing whether this computer also runs the configuration. A reader
   * that presents an exact count must hold it back while this is true, or it
   * can understate the real total.
   */
  readonly thisComputerUnread: boolean;
  readonly retry: () => void;
}

/** A host this window can see firsthand: the account's or the directory's row. */
export interface FirsthandHost {
  readonly hostId: string;
  readonly name: string;
  readonly isLocalMachine: boolean;
  readonly sandbox: boolean;
}

const THIS_COMPUTER_SUFFIX = " (this computer)";

/**
 * The hosts running a configuration:
 *
 * - every row of the configuration's host list, except, for Personal
 *   (`personal`), one with a Local row: its own settings are not in Personal
 *   yet, so it does not run Personal. That is known from the computer's own
 *   status (`localHostIds`), or from the list (`hasLocalRow`). True keeps
 *   the Local row and false does not. Only null falls back to a Personal
 *   computer that has never reported: a computer reports only once its
 *   settings have moved, and an older list does not say. A Team's computer
 *   that has not reported yet is still applying it;
 * - plus every computer this window reads that runs Personal by its own
 *   status (`runningByStatus`) and the list does not name, which is what
 *   an older host's list leaves out, and a computer that moved moments ago;
 * - never a computer in `unreadHostIds` (this computer before its own status
 *   has answered): nothing is claimed about it until then.
 *
 * Names come from the list, else from the window's own row. A name two
 * hosts share marks this computer's copy ` (this computer)`.
 */
export function hostsRunningConfiguration(input: {
  readonly rows: readonly EnvironmentHostSummary[];
  /** The configuration is Personal. */
  readonly personal: boolean;
  readonly localHostIds: ReadonlySet<string>;
  readonly unreadHostIds: ReadonlySet<string>;
  readonly runningByStatus: readonly FirsthandHost[];
  readonly firsthand: readonly FirsthandHost[];
}): {
  readonly hosts: readonly RunningHost[];
} {
  const firsthandById = new Map(
    input.firsthand.map((host) => [host.hostId, host]),
  );
  const unclaimed = (hostId: string): boolean =>
    input.localHostIds.has(hostId) || input.unreadHostIds.has(hostId);
  const runs = (row: EnvironmentHostSummary): boolean =>
    !unclaimed(row.hostId) && !(input.personal && keepsPersonalLocalRow(row));
  const listed: Omit<RunningHost, "name">[] = input.rows
    .filter(runs)
    .map((row) => {
      const seen = firsthandById.get(row.hostId) ?? null;
      const reported = hostNameFromLabel(row.hostLabel, row.hostId);
      return {
        hostId: row.hostId,
        hostName:
          reported === UNNAMED_HOST_LABEL
            ? hostNameFromLabel(seen?.name ?? null, row.hostId)
            : reported,
        kind: row.kind,
        isThisComputer: seen?.isLocalMachine === true,
      };
    });
  const listedIds = new Set(listed.map((host) => host.hostId));
  const unlisted: Omit<RunningHost, "name">[] = input.runningByStatus
    .filter((host) => !listedIds.has(host.hostId) && !unclaimed(host.hostId))
    .map((host) => ({
      hostId: host.hostId,
      hostName: host.name,
      kind: host.sandbox ? "sandbox" : "personal",
      isThisComputer: host.isLocalMachine,
    }));
  const all = [...listed, ...unlisted];
  const colliding = collidingHostNames(all);
  return {
    hosts: all.map((host) => ({
      ...host,
      name:
        host.isThisComputer && colliding.has(host.hostName)
          ? `${host.hostName}${THIS_COMPUTER_SUFFIX}`
          : host.hostName,
    })),
  };
}

export function keepsPersonalLocalRow(row: EnvironmentHostSummary): boolean {
  // An explicit answer wins. Null is a list that does not say, and only
  // then is a Personal computer that never reported still on its Local row.
  if (row.hasLocalRow !== null) return row.hasLocalRow;
  return row.kind === "personal" && row.lastReportedAt === null;
}

function collidingHostNames(
  hosts: readonly Pick<RunningHost, "hostName">[],
): ReadonlySet<string> {
  const seen = new Set<string>();
  const colliding = new Set<string>();
  for (const host of hosts) {
    if (seen.has(host.hostName)) colliding.add(host.hostName);
    else seen.add(host.hostName);
  }
  return colliding;
}
