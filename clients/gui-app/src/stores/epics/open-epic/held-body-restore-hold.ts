/** Bound for restoring a held body and waiting for its acknowledged words. */
export const HELD_BODY_RESTORE_HOLD_MS = 5_000;

/**
 * How long putting such edits in may keep a body closed to typing once the
 * server's answer about them came late.
 */
export const HELD_BODY_LATE_PLACING_MS = 1_000;

/**
 * With less than this left, a body is not closed for the server's answer: the
 * question would hardly be sent before the time is up.
 */
export const HELD_BODY_LEAST_WAIT_MS = 250;
