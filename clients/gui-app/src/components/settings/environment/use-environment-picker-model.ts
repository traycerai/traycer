import { useOnePlanMoveStore } from "@/stores/settings/one-plan-move-store";
import { useMovingHost } from "@/stores/settings/move-activity";
import { useEffect, useSyncExternalStore } from "react";
import { useQueryClient } from "@tanstack/react-query";
import type {
  EnvironmentStatusResponseV11,
  EnvironmentStatusResponseV14,
} from "@traycer/protocol/host/environment-schemas";
import type { HostRpcRegistry } from "@/lib/host";
import { queryKeys } from "@/lib/query-keys";
import { useQueryEntrySubscribe } from "@/lib/query/use-query-entry-subscribe";
import { useMoveProgressDialogStore } from "@/stores/settings/move-progress-dialog-store";
import {
  isStaleLocalPick,
  movedLocalPickHostId,
  type EnvironmentPickerModel,
} from "@/components/settings/environment/environment-picker-model";
import { useEnvironmentStatusModel } from "@/components/settings/environment/use-environment-status-model";
import type { HostScope } from "@/components/settings/host-scope/use-host-scope";
import { useSettingsEnvironmentDefaultHost } from "@/components/settings/settings-default-host";
import {
  environmentPickValue,
  PERSONAL_PICK,
  type EnvironmentPick,
} from "@/lib/settings-environment-pages";
import {
  currentConfirmedMove,
  reconcileHostPlacement,
  useSettingsEnvironmentPickStore,
} from "@/stores/settings/settings-environment-pick-store";

function sameEnvironmentPick(
  left: EnvironmentPick,
  right: EnvironmentPick,
): boolean {
  if (environmentPickValue(left) !== environmentPickValue(right)) return false;
  if (left.kind === "local" && right.kind === "local") {
    return left.hostName === right.hostName;
  }
  return true;
}

export type LocalEnvironmentPick = Extract<
  EnvironmentPick,
  { readonly kind: "local" }
>;

export interface EnvironmentPickerStatusModel {
  readonly picker: EnvironmentPickerModel;
  readonly statuses: ReadonlyMap<string, EnvironmentStatusResponseV11 | null>;
  readonly moved: LocalEnvironmentPick | null;
}

/**
 * A move to Local invalidates the old placement before Settings follows the
 * computer. That cached answer cannot turn its new Local pick into Personal.
 * Watch just this entry: even an identical answer can clear invalidation,
 * and the picker may still be rendering the previous answer when it does.
 */
function useHoldLocalPick(
  pick: EnvironmentPick | null,
  statuses: ReadonlyMap<string, EnvironmentStatusResponseV11 | null>,
): boolean {
  const hostId = pick?.kind === "local" ? pick.hostId : null;
  const confirmed = useSettingsEnvironmentPickStore(currentConfirmedMove);
  const pending = useMoveProgressDialogStore(
    ({ target }) =>
      target?.hostId === hostId && target.destinationKind === "local",
  );
  const client = useQueryClient();
  const key =
    hostId === null
      ? null
      : queryKeys.hostMethod<HostRpcRegistry, "environment.status">(
          hostId,
          "environment.status",
          {},
        );
  const subscribe = useQueryEntrySubscribe(key);
  const status = useSyncExternalStore(subscribe, () => {
    if (key === null || hostId === null) return undefined;
    const state = client.getQueryState<EnvironmentStatusResponseV14>(key);
    if (state === undefined) return undefined;
    if (
      state.isInvalidated ||
      state.status !== "success" ||
      state.data !== statuses.get(hostId)
    )
      return null;
    return state.data;
  });
  // Overview may be closed when another window moves this computer again.
  useEffect(() => {
    if (confirmed?.hostId === hostId && pick?.kind === "local" && status)
      reconcileHostPlacement(confirmed, pick, status, undefined);
  }, [confirmed, hostId, pick, status]);
  const covered = useOnePlanMoveStore(
    (state) => state.coveredBy?.hostId === hostId,
  );
  const moving = useMovingHost(hostId);
  return (
    covered ||
    moving !== null ||
    confirmed?.hostId === hostId ||
    pending ||
    status === null ||
    status?.moveDestination?.kind === "local"
  );
}

/**
 * The environment status model from each computer's `environment.status`
 * (`isEnvironmentComputer`). Keeps the window's default pick current and turns
 * a Local pick whose computer has answered with no Local row into Personal: the
 * store is what every Environment page reads (`useEnvironmentPick`), and this
 * is the one place that knows each computer's state. Personal, not the window's
 * default, because the default can be another computer's Local row: a pick
 * never changes to a different computer by itself.
 *
 * The Local pick on screen (the person's, or the window's default when they
 * have none) whose computer moved to Personal (`movedLocalPickHostId`) is
 * returned as `moved` and left for `MovedPickCarry`, which turns it into
 * Personal with that computer still shown.
 */
export function useEnvironmentPickerModel(
  scope: HostScope,
): EnvironmentPickerStatusModel {
  const model = useEnvironmentStatusModel(scope);
  const pick = useSettingsEnvironmentPickStore((state) => state.pick);
  const { hostId: pageHostId, isOwnComputer } =
    useSettingsEnvironmentDefaultHost(scope, scope.activeHostId);
  // The default belongs to the host it was written for: this page's.
  const shownDefault = useSettingsEnvironmentPickStore((state) =>
    state.pick === null && state.defaultHostId === pageHostId
      ? state.defaultPick
      : null,
  );
  const setPickUnprompted = useSettingsEnvironmentPickStore(
    (state) => state.setPickUnprompted,
  );
  const setWindowDefaultPick = useSettingsEnvironmentPickStore(
    (state) => state.setWindowDefaultPick,
  );
  const statuses = model.statuses;
  const shown = pick ?? shownDefault;
  const holdLocal = useHoldLocalPick(shown, statuses);
  const moved =
    !holdLocal &&
    shown?.kind === "local" &&
    movedLocalPickHostId(shown, model.picker, statuses) !== null
      ? shown
      : null;
  const staleHostId =
    !holdLocal &&
    pick?.kind === "local" &&
    moved === null &&
    isStaleLocalPick(pick, model.picker, statuses)
      ? pick.hostId
      : null;
  // Page and sidebar read this default directly, before the store sync runs.
  const picker =
    holdLocal && shownDefault?.kind === "local"
      ? { ...model.picker, defaultPick: shownDefault }
      : model.picker;
  const { defaultPick } = picker;
  const defaultMoved = pick === null && moved !== null;
  // Syncs host-reported state into the window's pick: the store is read by
  // pages that do not mount this hook.
  useEffect(() => {
    if (defaultMoved) return;
    const current = useSettingsEnvironmentPickStore.getState();
    if (
      current.defaultHostId === pageHostId &&
      current.defaultHostIsOwn === isOwnComputer &&
      sameEnvironmentPick(current.defaultPick, defaultPick)
    ) {
      return;
    }
    setWindowDefaultPick(defaultPick, pageHostId, isOwnComputer);
  }, [
    defaultMoved,
    defaultPick,
    isOwnComputer,
    setWindowDefaultPick,
    pageHostId,
  ]);
  // Only the pick this render found stale: a newer pick is left alone.
  useEffect(() => {
    if (staleHostId === null) return;
    const current = useSettingsEnvironmentPickStore.getState().pick;
    if (current?.kind === "local" && current.hostId === staleHostId) {
      setPickUnprompted(PERSONAL_PICK);
    }
  }, [staleHostId, setPickUnprompted]);
  return { picker, statuses, moved };
}
