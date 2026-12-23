/**
 * How long the GUI waits for a `drafts.putBlob` response frame before
 * abandoning the upload.
 *
 * A 64 MiB file expands to about 85 MiB of base64 in a single request.
 * Sending the body takes about two minutes on a 6 Mbps uplink. The budget
 * includes time for relay pacing and host storage.
 *
 * MUST equal the `joinResponseTimeoutMs` declared for `drafts.putBlob` in
 * `host-method-policy-table.ts`: `HostClient.requestForWithOptions` validates
 * the caller's budget against the table and REJECTS any other value, so a
 * drift between the two is not a slow upload - it is every upload failing
 * before it is sent. A standalone leaf module (no imports of its own) is what
 * lets the policy table and the transport share one literal without a cycle
 * between them, the same shape `rate-limit-timing.ts` uses for
 * `host.getRateLimitUsage`.
 */
export const DRAFT_BLOB_PUT_RESPONSE_TIMEOUT_MS = 240_000;
