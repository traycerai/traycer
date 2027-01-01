/**
 * How long a renderer↔host link may stay down before a surface escalates its
 * copy - the Epic pill's "Reconnecting…" -> "Still reconnecting…", and the
 * phone's stream-syncing strip's "Syncing…" -> "Still syncing…".
 *
 * Unclassified stream failures can retry indefinitely, even for an offline
 * host or deleted workspace. Share a one-minute threshold so both surfaces
 * allow for ordinary restarts and describe longer outages consistently.
 * Change wording only. Retries continue without requiring user action.
 */
export const LINK_DOWN_ESCALATION_MS = 60_000;
