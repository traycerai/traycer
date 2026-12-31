/**
 * Load the large registry only on the first host call. The long-lived
 * `traycer host start` supervisor would retain its code for the host’s
 * lifetime. `scripts/cli-sea-parts.cjs` rejects static value imports of the
 * registry in modules the supervisor loads.
 */
export function loadHostContract() {
  return import("@traycer/protocol/host/registry");
}
