import type { HostScopeOption } from "@/components/settings/host-scope/host-scope-model";
import type { SelectionAuthorityStoreState } from "@/stores/host/selection-authority-store";

/**
 * Whether the app may move itself to this computer. It never does to a
 * sandbox, nor to a team's computer other than this one, so a connection held
 * to either is no computer coming back.
 */
export function connectsOnItsOwn(
  host: Pick<HostScopeOption, "kind" | "isLocalMachine" | "item" | "entry">,
): boolean {
  return (
    host.kind !== "sandbox" &&
    (host.isLocalMachine ||
      (host.item?.owner?.kind ?? host.entry?.owner?.kind) !== "team")
  );
}

/** Whether the authority holds this account's complete list of computers. */
export function accountComputersKnown(
  state: Pick<SelectionAuthorityStoreState, "attached" | "fleetMembership">,
  accountId: string | null,
): boolean {
  return (
    state.attached &&
    accountId !== null &&
    state.fleetMembership?.complete === true &&
    state.fleetMembership.accountId === accountId
  );
}

/**
 * Whether it is certain that no computer the app may move itself to is ready.
 * `false` while this account's list of computers is not complete, or while a
 * ready computer is not in `hosts` yet.
 */
export function noOwnComputerReady(
  state: Pick<
    SelectionAuthorityStoreState,
    "attached" | "fleetMembership" | "leases"
  >,
  accountId: string | null,
  hosts: readonly HostScopeOption[],
): boolean {
  return (
    accountComputersKnown(state, accountId) &&
    !state.leases.some(
      (lease) =>
        lease.status === "ready" &&
        !hosts.some(
          (host) => host.hostId === lease.hostId && !connectsOnItsOwn(host),
        ),
    )
  );
}
