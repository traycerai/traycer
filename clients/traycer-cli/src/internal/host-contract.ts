/**
 * The full host contract, read when a command first calls a host.
 *
 * It is the largest single part of the CLI's program text, and `traycer host
 * start` keeps its text for as long as the host runs, yet calls the host only
 * to stop it, to check an interrupted update, or to sign it in. So no module
 * the supervisor loads may import the registry's values: the build refuses it
 * (`scripts/cli-sea-parts.cjs`).
 */
export function loadHostContract() {
  return import("@traycer/protocol/host/registry");
}
