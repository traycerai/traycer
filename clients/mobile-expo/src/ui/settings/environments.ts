import { useCallback, useMemo, useState } from "react";
import {
  localPickerRow,
  type LocalPickerRow,
} from "@/components/settings/environment/environment-picker-model";
import {
  PERSONAL_PICK,
  UNRESOLVED_PICK,
  type EnvironmentPick,
} from "@/lib/settings-environment-pages";
import type { ComputerClient } from "../../client";
import { useCell, useHeld, usePeek } from "./machine/cell";
import { fleetOf } from "./machine/fleet";

export interface Environment {
  /** The environment's id, or a Local computer's host id. */
  readonly id: string;
  readonly label: string;
  readonly kind: "team" | "personal" | "local";
  /** What this person may do there; null where the answer carries no role. */
  readonly role: "owner" | "admin" | "editor" | "viewer" | null;
  /** The computer a Local environment is; null for one in the cloud. */
  readonly hostId: string | null;
}

export interface Environments {
  readonly state: "loading" | "failed" | "ready";
  readonly list: readonly Environment[];
  /** The environment the pages show. */
  readonly selected: Environment | null;
  /** `selected`, in the reference's own shape for its shared helpers. */
  readonly pick: EnvironmentPick;
  /** The environment the connected computer runs. */
  readonly bound: Environment | null;
  readonly select: (id: string) => void;
  readonly retry: () => void;
}

export function pickOf(environment: Environment | null): EnvironmentPick {
  if (environment === null) return UNRESOLVED_PICK;
  if (environment.kind === "team")
    return { kind: "team", environmentId: environment.id };
  if (environment.kind === "local")
    return {
      kind: "local",
      hostId: environment.id,
      hostName: environment.label,
    };
  return PERSONAL_PICK;
}

export function localEnvironment(row: LocalPickerRow): Environment {
  return {
    id: row.hostId,
    label: row.name,
    kind: "local",
    role: "owner",
    hostId: row.hostId,
  };
}

/** The first of the answers that say the same, so a poll redraws nothing. */
function useSame<T>(next: T): T {
  const [held, setHeld] = useState(next);
  if (held === next || JSON.stringify(held) === JSON.stringify(next))
    return held;
  setHeld(next);
  return next;
}

/**
 * The environments this person can open in Settings and the one the pages
 * show. With nothing picked that is the connected computer's own settings
 * while they are still on it, and Personal otherwise, as the reference opens.
 */
export function useEnvironments(
  computer: ComputerClient,
  hostName: string,
): Environments {
  const fleet = fleetOf(computer);
  const listed = useCell(fleet.environments);
  const own = useCell(fleet.own);
  const placements = usePeek(fleet.placements);
  const registered = usePeek(fleet.hosts);
  const picked = useHeld(fleet.picked);
  const hostId = computer.remote?.hostId ?? null;
  const version = computer.remote?.unaryVersion("environment.status") ?? null;

  const ownRow = useMemo(
    () =>
      own.data === null || hostId === null
        ? null
        : localPickerRow({ hostId, name: hostName }, own.data.status, version),
    [own.data, hostId, hostName, version],
  );
  const current = useMemo(() => {
    const cloud = (listed.data ?? []).map((row): Environment => ({
      id: row.environmentId,
      label: row.kind === "personal" ? "Personal" : row.label,
      kind: row.kind,
      role: row.effectiveRole,
      hostId: null,
    }));
    const others = [...(placements ?? [])].flatMap(([id, placement]) => {
      if (id === hostId) return [];
      const name = registered?.find((row) => row.hostId === id)?.displayName;
      const row = localPickerRow(
        { hostId: id, name: name ?? "Computer" },
        placement.status,
        null,
      );
      return row === null || row.needsUpdate ? [] : [localEnvironment(row)];
    });
    return [
      ...cloud,
      ...(ownRow === null ? [] : [localEnvironment(ownRow)]),
      ...others,
    ];
  }, [listed.data, placements, registered, ownRow, hostId]);
  const list = useSame(current);

  const select = fleet.picked.set;
  const refreshList = listed.refresh;
  const refreshOwn = own.refresh;
  const retry = useCallback(() => {
    void refreshList();
    void refreshOwn();
  }, [refreshList, refreshOwn]);
  const boundId = own.data?.environmentId ?? null;
  const ready = listed.data !== null && own.data !== null;
  const failed = listed.failed || own.failed;

  return useMemo(() => {
    const local = ownRow && list.find((row) => row.id === ownRow.hostId);
    const bound = local ?? list.find((row) => row.id === boundId) ?? null;
    const opensLocal =
      ownRow !== null && !ownRow.needsUpdate && ownRow.defaultsToLocal;
    const selected = ready
      ? (list.find((row) => row.id === picked) ??
        (opensLocal ? local : null) ??
        list.find((row) => row.kind === "personal") ??
        list[0] ??
        null)
      : null;
    return {
      state: ready ? "ready" : failed ? "failed" : "loading",
      list,
      selected,
      pick: pickOf(selected),
      bound,
      select,
      retry,
    };
  }, [list, ownRow, boundId, ready, failed, picked, select, retry]);
}
