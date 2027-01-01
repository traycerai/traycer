/**
 * Public sub-schemas, types and helpers of the `chat-head` / `chat-shard`
 * publication contract.
 *
 * The public modules export schemas directly. For registered contracts, use
 * `getRecordSchema(persistenceRecordRegistry, name, "latest")` with
 * `chat-head` or `chat-shard`. Registration uses
 * `persistence/_internal/chat-sync-schemas.ts`.
 *
 * See `persistence/COMPATIBILITY.md` ("Chat-sync contract") for the evolution
 * rules: passthrough vocabulary, the core / host-private partition, the
 * graduation rule, and the coupled bump ritual.
 */

export * from "./json";
export * from "./version";
export * from "./residual";
export * from "./passthrough";
export * from "./open-harness";
export * from "./entries";
export * from "./core";
export * from "./host-private";
export * from "./shard";
export * from "./head";
export * from "./assembly";
export * from "./presentation";
export * from "./captured-levels";
