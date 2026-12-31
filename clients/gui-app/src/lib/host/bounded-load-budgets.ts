/**
 * Host-dependent loading states need deadlines and terminal presentations.
 * Share these 15-second budgets so each surface need not choose its own.
 *
 * After a slow start, offer actions like Clone. Set the unreachable
 * verdict's basis to starting-deadline so a timeout cannot trigger a
 * permanent terminal closure notification.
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
 * Bound the wait for authority attachment and a session snapshot.
 * The controller tracks a selection gap separately so it can time
 * out even before it has a peer to acquire.
 */
export const ESTABLISHING_DEADLINE_MS = 15_000;
