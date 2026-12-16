import {
  hostChoice,
  type HostChoice,
} from "@/components/settings/host-scope/host-choice-model";
import { hostChoiceConsequence } from "@/components/settings/host-scope/host-choice-consequence";
import { useHostChoiceRecents } from "@/components/settings/host-scope/host-choice-recents";
import { useSurfaceHostSelectionStore } from "@/stores/host/surface-host-selection-store";
import {
  AVAILABLE_HOST_ROW_SURFACE_STATE,
  hostOptionPickerGroup,
  isHostOptionSelectable,
  isSleepingSandboxPick,
  pickableHostOptions,
} from "@/components/settings/host-scope/host-option-model";
import type { HostScopeOption } from "@/components/settings/host-scope/host-scope-model";
import type { HostOptions } from "@/components/settings/host-scope/use-host-options";
import type { SurfaceHostPin } from "@/hooks/host/use-surface-host-pin";
import { wakeSandboxOnPick } from "@/lib/sandboxes/sandbox-wake";

function linkHostChoice(host: HostScopeOption, inTask: boolean): HostChoice {
  const selectedOnly = hostOptionPickerGroup(host, false, null) === "hidden";
  const disabled =
    host.health.state === "removed" ||
    selectedOnly ||
    !isHostOptionSelectable(host, "pin", AVAILABLE_HOST_ROW_SURFACE_STATE);
  const choice = hostChoice(host, {
    inTask,
    disabled,
    immediate: !disabled && isSleepingSandboxPick(host),
    consequence: disabled ? null : hostChoiceConsequence(host, "wake"),
  });
  if (selectedOnly)
    return {
      ...choice,
      detail: [choice.detail, "Unavailable for browser links"]
        .filter(Boolean)
        .join(" · "),
    };
  if (
    disabled &&
    !host.connectable &&
    !host.sandbox?.frozen &&
    (host.health.state === "online" ||
      host.health.state === "reported-reachable" ||
      host.health.state === "unknown" ||
      host.health.state === "viewer-offline")
  ) {
    return {
      ...choice,
      detail: [choice.detail, "Can't connect to this host"]
        .filter(Boolean)
        .join(" · "),
    };
  }
  return choice;
}

/** The sidebar and palette set the same link destination, under the terms shown on the row. */
export function useBrowserLinkHostChoices(
  options: HostOptions,
  pin: SurfaceHostPin,
  taskHostIds: ReadonlySet<string>,
  surface: { readonly surfaceKey: string; readonly epicId: string | null },
) {
  const { surfaceKey, epicId } = surface;
  const choices = pickableHostOptions(options.hosts, pin.selection)
    .filter(
      (host) =>
        host.entry?.kind !== "pool" &&
        host.sandbox?.summary?.kind !== "automation",
    )
    .map((host) => linkHostChoice(host, taskHostIds.has(host.hostId)));
  const { recentIds, recordAccepted } = useHostChoiceRecents(
    JSON.stringify([surfaceKey, epicId]),
    choices,
  );

  function readOfferedHost(offered: HostChoice): HostScopeOption | null {
    if (offered.disabled) return null;
    const host = options
      .readHosts()
      .find((row) => row.hostId === offered.hostId);
    if (host === undefined) return null;
    const live = linkHostChoice(host, offered.inTask);
    if (
      live.disabled ||
      live.ownerKey !== offered.ownerKey ||
      live.immediate !== offered.immediate ||
      live.wakeTermsKey !== offered.wakeTermsKey ||
      live.consequence !== offered.consequence
    )
      return null;
    return host;
  }

  return {
    choices,
    recentIds,
    readDisabled: (offered: HostChoice) => readOfferedHost(offered) === null,
    choose: (offered: HostChoice): boolean => {
      const host = readOfferedHost(offered);
      if (host === null) return false;
      if (offered.immediate) wakeSandboxOnPick(host, null);
      pin.setSelection(host.hostId);
      if (
        useSurfaceHostSelectionStore.getState().selections[surfaceKey] ===
        host.hostId
      ) {
        recordAccepted(host.hostId);
      }
      return true;
    },
  };
}
