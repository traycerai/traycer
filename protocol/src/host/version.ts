/**
 * Accepted host version string format: one to three dot-separated numeric
 * segments (e.g. `"1"`, `"1.2"`, `"1.2.3"`). Shared between the CS host-update
 * route (`desiredVersion` validation) and the client's version input so the two
 * validators cannot drift apart.
 */
export const HOST_VERSION_PATTERN = /^\d+(\.\d+){0,2}$/;

/**
 * The `desiredVersion` that asks a host for the newest version on its own
 * release line, which the host resolves itself. It has no digit and no dot: a
 * host that predates it compares every non-numeric segment as 0, so it reads
 * this as older than whatever it runs and does nothing.
 */
export const HOST_DESIRED_VERSION_LATEST = "latest";
