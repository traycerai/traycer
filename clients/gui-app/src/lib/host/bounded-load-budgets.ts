/**
 * Every host-dependent wait needs a deadline and a terminal presentation. Keep
 * the budgets together at 15 seconds until measurements justify different
 * waits.
 *
 * After a slow start, show the unreachable state with actions like Clone.
 * Preserve HostReachability.basis so the timeout cannot trigger a permanent
 * terminal closure notification.
 *
 * The selection authority shares this budget when neither a computer nor the
 * pool can serve the window.
 */
export { HOST_STARTING_BUDGET_MS } from "@traycer-clients/shared/host-selection/selection-authority-engine";

/**
 * Show the same timeout for a disabled host query, silent stream or unresolved
 * chat handle. The user sees the same wait.
 */
export const TILE_CONTENT_BUDGET_MS = 15_000;

/**
 * Show the gap if authority attachment or the session snapshot times out. Arm
 * the detached deadline in a separate effect so reattachment stays out of the
 * acquisition dependencies.
 */
export const ESTABLISHING_DEADLINE_MS = 15_000;
