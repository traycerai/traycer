/**
 * Check all three methods as a unit. Records need control for permission,
 * dirtiness and deletion. Control needs rows to describe, and bodies need
 * the artifact row and authority epoch to attach.
 */
export const EPIC_LANE_METHODS = [
  "epic.state.subscribe",
  "epic.status.subscribe",
  "artifact.subscribe",
] as const;

/**
 * Optional methods negotiate separately, so partial support is possible.
 * This check requires known support for all three. A remote mux may
 * report unknown indefinitely. A live subscription probe can then
 * surface an incompatible method as a fatal error.
 */
export function hostServesEpicLanes(
  support: (method: string) => "unknown" | "supported" | "unsupported",
): boolean {
  return EPIC_LANE_METHODS.every((method) => support(method) === "supported");
}
