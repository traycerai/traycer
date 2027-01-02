import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import { NO_HOST_OPTION_REFUSALS } from "@/components/settings/host-scope/host-option-model";
import type { HostScopeOption } from "@/components/settings/host-scope/host-scope-model";
import type { HostRpcRegistry } from "@/lib/host";

/**
 * Which host the workspace controls resolve against, and what a click on a
 * host row MEANS.
 *
 * - `active`: follow this window's composer pin or the serving computer.
 *   A pick changes that pin only.
 * - `fixed`: pinned to one host, rows inert. The pinned new-conversation modal,
 *   which cannot move.
 * - `selected`: the caller owns placement. The fork dialog uses this
 *   to keep the fork target separate from the source tab.
 */
export type HostWorkspaceControlsHostScope =
  | {
      readonly kind: "active";
      /** A draft with a chosen destination can only use computers bound there. */
      readonly onlyHostIds?: ReadonlySet<string> | null;
    }
  | {
      readonly kind: "fixed";
      readonly hostId: string;
      readonly hostClient: HostClient<HostRpcRegistry> | null;
    }
  | {
      readonly kind: "selected";
      readonly hostId: string | null;
      readonly hostClient: HostClient<HostRpcRegistry> | null;
      /**
       * Records the pick in the CALLER's state. It must never reach the host
       * directory: a dialog-local target is not an app-wide binding.
       */
      readonly onSelect: (hostId: string) => void;
      readonly canPickAtDispatch?: (hostId: string) => boolean;
      /**
       * Per-host reasons this surface cannot use a host (`hostId` -> the one
       * word the row shows). `NO_HOST_OPTION_REFUSALS` when it has none.
       */
      readonly refusalByHostId: ReadonlyMap<string, string>;
      /**
       * Marks every row EXCEPT this one unselectable, with no word on any of
       * them — for a blocker that belongs to the surface rather than to any
       * host, and that the surface explains once in its own copy.
       *
       * Distinct from `refusalByHostId` on purpose. That map answers "what is
       * wrong with THIS host"; this answers "the thing you are trying to do
       * cannot go anywhere but here", which is not a property of the rows and
       * must not be written onto them — a per-row word would invite the user to
       * try a different machine when no machine can help. `null` imposes
       * nothing.
       */
      readonly unselectableExceptHostId: string | null;
      /**
       * The only hosts the picker lists, or `null` for every host: "Continue on
       * a <team> host" shows that team's hosts and no other. The selected host
       * is listed whatever this says, so the picker never hides its own value.
       */
      readonly onlyHostIds: ReadonlySet<string> | null;
    };

export const ACTIVE_HOST_WORKSPACE_CONTROLS_SCOPE: HostWorkspaceControlsHostScope =
  {
    kind: "active",
  };

export function buildFixedHostWorkspaceControlsScope(input: {
  readonly hostId: string | null;
  readonly hostClient: HostClient<HostRpcRegistry> | null;
}): HostWorkspaceControlsHostScope {
  if (input.hostId === null) return ACTIVE_HOST_WORKSPACE_CONTROLS_SCOPE;
  return {
    kind: "fixed",
    hostId: input.hostId,
    hostClient: input.hostClient,
  };
}

/**
 * A named scope supplies its host ID. The `active` scope delegates placement
 * to the composer.
 */
export function hostWorkspaceControlsScopeHostId(
  scope: HostWorkspaceControlsHostScope,
): string | null {
  return scope.kind === "active" ? null : scope.hostId;
}

/**
 * The refusals a scope carries. Only `selected` can hold any — `active` and
 * `fixed` have no per-row question of their own to ask.
 */
export function hostWorkspaceControlsScopeRefusals(
  scope: HostWorkspaceControlsHostScope,
): ReadonlyMap<string, string> {
  if (scope.kind !== "selected") return NO_HOST_OPTION_REFUSALS;
  if (
    scope.hostId !== null &&
    scope.onlyHostIds !== null &&
    !scope.onlyHostIds.has(scope.hostId) &&
    !scope.refusalByHostId.has(scope.hostId)
  ) {
    return new Map(scope.refusalByHostId).set(
      scope.hostId,
      "Current host only",
    );
  }
  return scope.refusalByHostId;
}

/**
 * The host rows a scope lists. `fixed` lists its one host; otherwise every
 * listed host, with the selected one first when the lists do not carry it,
 * narrowed to the scope's `onlyHostIds`. Only a dialog-local selection can
 * keep showing a computer outside that list.
 */
export function hostPickerOptionsForScope(
  scope: HostWorkspaceControlsHostScope,
  selectedHostOption: HostScopeOption | null,
  listedHostOption: HostScopeOption | null,
  hosts: readonly HostScopeOption[],
): readonly HostScopeOption[] {
  if (scope.kind === "fixed") {
    if (selectedHostOption === null) return [];
    return [selectedHostOption];
  }
  const listed =
    selectedHostOption !== null && listedHostOption === null
      ? [selectedHostOption, ...hosts]
      : hosts;
  const { onlyHostIds } = scope;
  if (!onlyHostIds) return listed;
  return listed.filter(
    (host) =>
      onlyHostIds.has(host.hostId) ||
      (scope.kind === "selected" && host.hostId === selectedHostOption?.hostId),
  );
}
