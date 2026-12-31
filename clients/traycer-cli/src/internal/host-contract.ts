/**
 * Defer loading the registry until needed. The `host start` supervisor retains
 * loaded code for its lifetime. `scripts/cli-sea-parts.cjs` rejects registry
 * imports reachable statically at startup.
 */
export function loadHostContract() {
  return import("@traycer/protocol/host/registry");
}
