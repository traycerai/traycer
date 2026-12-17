import { useEffect } from "react";
import type { EnvironmentStatusResponseV11 } from "@traycer/protocol/host/environment-schemas";
import {
  isStaleLocalPick,
  movedLocalPickHostId,
  type EnvironmentPickerModel,
} from "@/components/settings/environment/environment-picker-model";
import { useEnvironmentStatusModel } from "@/components/settings/environment/use-environment-status-model";
import type { HostScope } from "@/components/settings/host-scope/use-host-scope";
import { useSettingsDefaultHostId } from "@/components/settings/settings-default-host";
import {
  environmentPickValue,
  PERSONAL_PICK,
  type EnvironmentPick,
} from "@/lib/settings-environment-pages";
import { useSettingsEnvironmentPickStore } from "@/stores/settings/settings-environment-pick-store";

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
  const pageHostId = useSettingsDefaultHostId(scope.activeHostId);
  // The default belongs to the host it was written for: this page's.
  const shownDefault = useSettingsEnvironmentPickStore((state) =>
    state.pick === null && state.defaultHostId === pageHostId
      ? state.defaultPick
      : null,
  );
  const setPickUnprompted = useSettingsEnvironmentPickStore(
    (state) => state.setPickUnprompted,
  );
  const setDefaultPick = useSettingsEnvironmentPickStore(
    (state) => state.setDefaultPick,
  );
  const statuses = model.statuses;
  const shown = pick ?? shownDefault;
  const moved =
    shown?.kind === "local" &&
    movedLocalPickHostId(shown, model.picker, statuses) !== null
      ? shown
      : null;
  const staleHostId =
    pick?.kind === "local" &&
    moved === null &&
    isStaleLocalPick(pick, model.picker, statuses)
      ? pick.hostId
      : null;
  const { defaultPick } = model.picker;
  const defaultMoved = pick === null && moved !== null;
  // Syncs host-reported state into the window's pick: the store is read by
  // pages that do not mount this hook.
  useEffect(() => {
    if (defaultMoved) return;
    const current = useSettingsEnvironmentPickStore.getState();
    if (
      current.defaultHostId === pageHostId &&
      sameEnvironmentPick(current.defaultPick, defaultPick)
    ) {
      return;
    }
    setDefaultPick(defaultPick, pageHostId);
  }, [defaultMoved, defaultPick, setDefaultPick, pageHostId]);
  // Only the pick this render found stale: a newer pick is left alone.
  useEffect(() => {
    if (staleHostId === null) return;
    const current = useSettingsEnvironmentPickStore.getState().pick;
    if (current?.kind === "local" && current.hostId === staleHostId) {
      setPickUnprompted(PERSONAL_PICK);
    }
  }, [staleHostId, setPickUnprompted]);
  return { ...model, moved };
}
