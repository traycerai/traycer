/**
 * For unresolved bindings and legacy rows. Reachability treats the placeholder
 * as reachable so those rows can use the current host. Gate actions requiring
 * a real binding with {@link isUnknownHost} to show no host selected.
 */
export const UNKNOWN_HOST_PLACEHOLDER = "__no-host__";

export function isUnknownHost(id: string): boolean {
  return id === UNKNOWN_HOST_PLACEHOLDER;
}
