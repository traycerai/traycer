/**
 * How long an owed artifact image's Prepare waits for its response frame.
 *
 * Prepare carries the image itself: up to 30 MB, about 40 MB once base64 has
 * inflated it, in ONE request, and the transport's response clock starts as
 * the request is dispatched. The default 30 s unary budget is sized for KB of
 * JSON, so a large image over a slow uplink timed out mid-upload on every
 * try. Four minutes is the chat file read's rate (22 MB in two minutes)
 * applied to the larger body.
 *
 * Must equal the `joinResponseTimeoutMs` declared for
 * `epic.prepareArtifactImage` in `host-method-policy-table.ts`; the host
 * client refuses any other value. A leaf module so the table and the caller
 * share one literal without a cycle.
 */
export const ARTIFACT_IMAGE_PREPARE_RESPONSE_TIMEOUT_MS = 240_000;
