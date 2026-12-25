import { useEffect, useSyncExternalStore } from "react";
import type { SettingsEnvironment } from "@traycer-clients/shared/environment/environment-list";
import type { HostListItem } from "@traycer/protocol/host/host-status";
import { type Cell, useCell } from "../../../settings/machine/cell";
import { fleetOf, type OwnPlacement } from "../../../settings/machine/fleet";
import { useScreenActive } from "../../../shell/stack";
import { useTranscript } from "../context";

/** Where the chat's computer takes its settings from. */
export interface Placement {
  /** This computer can say which environment it is in. */
  readonly asked: boolean;
  readonly own: OwnPlacement | null;
  /** The newest read of it failed. */
  readonly failed: boolean;
  readonly retry: () => void;
}

/** That environment itself, and what the account's lists say of the computer. */
export interface ComputerPlace extends Placement {
  readonly environments: readonly SettingsEnvironment[] | null;
  readonly hosts: readonly HostListItem[] | null;
  readonly environment: SettingsEnvironment | null;
  readonly host: HostListItem | null;
}

/**
 * How a card reads the account's lists: `live` while the person may still act
 * on it, `once` for one that only words what happened.
 */
type Need = "live" | "once" | null;

const idle = () => () => undefined;
const nothing = () => null;

function useList<T>(cell: Cell<T> | null, need: Need) {
  const live = useScreenActive() && need === "live";
  const state = useSyncExternalStore(
    (live ? cell?.subscribe : cell?.peek) ?? idle,
    cell?.getSnapshot ?? nothing,
  );
  useEffect(() => {
    if (need === "once" && cell?.getSnapshot().at === null) void cell.refresh();
  }, [cell, need]);
  return { data: state?.data ?? null, failed: state?.failed ?? false };
}

function useFleet(enabled: boolean) {
  const { computer } = useTranscript();
  const { remote } = computer;
  return enabled &&
    remote !== null &&
    remote.unaryVersion("environment.status") !== null
    ? fleetOf(computer)
    : null;
}

export function usePlacement(enabled: boolean): Placement {
  const fleet = useFleet(enabled);
  const own = useCell(fleet?.own ?? null);
  return {
    asked: fleet !== null,
    own: own.data,
    failed: own.failed,
    retry: () => void own.refresh(),
  };
}

export function useComputerPlace(need: Need): ComputerPlace {
  const hostId = useTranscript().computer.remote?.hostId;
  const fleet = useFleet(need !== null);
  const placement = usePlacement(need !== null);
  const environments = useList(fleet?.environments ?? null, need);
  const hosts = useList(fleet?.hosts ?? null, need);
  const environmentId = placement.own?.environmentId ?? null;
  return {
    ...placement,
    environments: environments.data,
    hosts: hosts.data,
    environment:
      environments.data?.find((row) => row.environmentId === environmentId) ??
      null,
    host: hosts.data?.find((row) => row.hostId === hostId) ?? null,
    failed: placement.failed || environments.failed || hosts.failed,
    retry: () => {
      placement.retry();
      void fleet?.environments.refresh();
      void fleet?.hosts.refresh();
    },
  };
}

/** Whether this person may change what `environment` holds. */
export function mayConfigure(environment: SettingsEnvironment): boolean {
  return (
    environment.kind === "personal" ||
    environment.effectiveRole === "admin" ||
    environment.effectiveRole === "editor"
  );
}
