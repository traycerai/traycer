import {
  defineRpcContract,
  defineUpgradePath,
} from "@traycer/protocol/framework/index";
import {
  claimShutdownRequestSchema,
  claimShutdownRequestSchemaV11,
  claimShutdownRequestSchemaV12,
  claimShutdownRequestSchemaV14,
  claimShutdownResponseSchema,
  claimShutdownResponseSchemaV13,
  commitShutdownRequestSchema,
  commitShutdownResponseSchema,
  releaseShutdownRequestSchema,
  releaseShutdownResponseSchema,
} from "./schemas";

/**
 * Host lifecycle claim. The granted token is intentionally opaque and only a
 * live claim may be committed; expired claims automatically reopen admission.
 */
export const lifecycleClaimShutdownV10 = defineRpcContract({
  method: "lifecycle.claimShutdown",
  schemaVersion: { major: 1, minor: 0 } as const,
  requestSchema: claimShutdownRequestSchema,
  responseSchema: claimShutdownResponseSchema,
});

/**
 * @1.1 declares whether the coordinator will bring the host back up. A host
 * that knows a restart follows publishes its restart tombstone to every
 * attached client on a best-effort basis after commit. A `"shutdown"` claim
 * skips publication.
 */
export const lifecycleClaimShutdownV11 = defineRpcContract({
  method: "lifecycle.claimShutdown",
  schemaVersion: { major: 1, minor: 1 } as const,
  requestSchema: claimShutdownRequestSchemaV11,
  responseSchema: claimShutdownResponseSchema,
});

/**
 * A @1.0 caller said nothing about what happens after the stop, so it is read
 * as `"shutdown"`. That is the conservative direction AND the honest one: it
 * reproduces today's behaviour byte for byte (no tombstone published, the
 * client bounces), where fabricating `"restart"` would put a promise in an old
 * CLI's mouth and hold every attached window in `restarting-expected` for a
 * host that is never coming back.
 */
export const lifecycleClaimShutdownUpgradeV10ToV11 = defineUpgradePath<
  typeof lifecycleClaimShutdownV10,
  typeof lifecycleClaimShutdownV11
>({
  from: lifecycleClaimShutdownV10.schemaVersion,
  to: lifecycleClaimShutdownV11.schemaVersion,
  upgradeRequest: (request) => ({ ...request, intent: "shutdown" as const }),
  upgradeResponse: (response) => response,
});

export const lifecycleClaimShutdownV12 = defineRpcContract({
  method: "lifecycle.claimShutdown",
  schemaVersion: { major: 1, minor: 2 } as const,
  requestSchema: claimShutdownRequestSchemaV12,
  responseSchema: claimShutdownResponseSchema,
});

export const lifecycleClaimShutdownUpgradeV11ToV12 = defineUpgradePath<
  typeof lifecycleClaimShutdownV11,
  typeof lifecycleClaimShutdownV12
>({
  from: lifecycleClaimShutdownV11.schemaVersion,
  to: lifecycleClaimShutdownV12.schemaVersion,
  upgradeRequest: (request) => request,
  upgradeResponse: (response) => response,
});

/**
 * @1.3 lets the host refuse the update's claim as `update-unverified` or
 * `update-unchecked`. The request is @1.2's.
 */
export const lifecycleClaimShutdownV13 = defineRpcContract({
  method: "lifecycle.claimShutdown",
  schemaVersion: { major: 1, minor: 3 } as const,
  requestSchema: claimShutdownRequestSchemaV12,
  responseSchema: claimShutdownResponseSchemaV13,
});

/** A @1.2 host answers neither refusal, so both legs are the identity. */
export const lifecycleClaimShutdownUpgradeV12ToV13 = defineUpgradePath<
  typeof lifecycleClaimShutdownV12,
  typeof lifecycleClaimShutdownV13
>({
  from: lifecycleClaimShutdownV12.schemaVersion,
  to: lifecycleClaimShutdownV13.schemaVersion,
  upgradeRequest: (request) => request,
  upgradeResponse: (response) => response,
});

export const lifecycleClaimShutdownV14 = defineRpcContract({
  method: "lifecycle.claimShutdown",
  schemaVersion: { major: 1, minor: 4 } as const,
  requestSchema: claimShutdownRequestSchemaV14,
  responseSchema: claimShutdownResponseSchemaV13,
});

export const lifecycleClaimShutdownUpgradeV13ToV14 = defineUpgradePath<
  typeof lifecycleClaimShutdownV13,
  typeof lifecycleClaimShutdownV14
>({
  from: lifecycleClaimShutdownV13.schemaVersion,
  to: lifecycleClaimShutdownV14.schemaVersion,
  upgradeRequest: (request) => request,
  upgradeResponse: (response) => response,
});

/** Converts a live claim into permanent admission closure and self-exit. */
export const lifecycleCommitShutdownV10 = defineRpcContract({
  method: "lifecycle.commitShutdown",
  schemaVersion: { major: 1, minor: 0 } as const,
  requestSchema: commitShutdownRequestSchema,
  responseSchema: commitShutdownResponseSchema,
});

/** Aborts a live shutdown claim and immediately reopens work admission. */
export const lifecycleReleaseShutdownV10 = defineRpcContract({
  method: "lifecycle.releaseShutdown",
  schemaVersion: { major: 1, minor: 0 } as const,
  requestSchema: releaseShutdownRequestSchema,
  responseSchema: releaseShutdownResponseSchema,
});
