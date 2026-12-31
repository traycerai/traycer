import { getLatestContract } from "@traycer/protocol/framework/versioned-rpc";
import {
  hostRpcRegistry,
  type HostRpcRegistry,
} from "@traycer/protocol/host/registry";
import type { ZodType } from "zod";
import { config } from "../config";
import { createCliLogger } from "../logger";
import type { ResponseOfMethod } from "../../../shared/host-transport/host-messenger";
import { invalidHostResponseError } from "./host-rpc";

/**
 * Validate a host RESPONSE against its protocol schema. A failure here means
 * the host replied with a shape this CLI can't read - almost always a
 * host/CLI version skew - so it surfaces as a clean `E_HOST_INCOMPATIBLE`
 * with `details: null` instead of letting the raw `ZodError` (with its stack)
 * leak into the NDJSON envelope as the runner's blanket `E_UNEXPECTED`. Mirrors
 * `parseUserInput` on the request side.
 */
function parseHostResponse<T>(schema: ZodType<T>, value: unknown): T {
  const parsed = schema.safeParse(value);
  if (parsed.success) return parsed.data;
  createCliLogger(config.environment).warn(
    "Host RPC response validation failed",
    {
      environment: config.environment,
      issueCount: parsed.error.issues.length,
    },
  );
  throw invalidHostResponseError();
}

/**
 * Validate against the latest installed schema for the method. The transport
 * returns that version directly (unvalidated) or upgrades an older reply.
 * Parsing with an older schema would silently strip new fields because Zod
 * drops unknown keys. Typing the schema by method catches missing required
 * fields even though the input to this validation boundary is unknown.
 */
export function parseCanonicalHostResponse<
  Method extends keyof HostRpcRegistry & string,
>(
  method: Method,
  schema: ZodType<ResponseOfMethod<HostRpcRegistry, Method>>,
  value: unknown,
): ResponseOfMethod<HostRpcRegistry, Method> {
  assertCanonicalResponseSchema(method, schema);
  return parseHostResponse(schema, value);
}

/**
 * The canonical (latest installed) response schema the registry declares for
 * `method` - the contract the transport negotiates and therefore the only one a
 * plain response parse may use. Exported so a test can assert the pairing for
 * every method without re-deriving the traversal.
 */
export function canonicalResponseSchemaFor(
  method: keyof HostRpcRegistry & string,
): ZodType<unknown> {
  return getLatestContract(hostRpcRegistry[method], undefined).responseSchema;
}

/**
 * Optional fields can differ without a type error, and an alias can stop
 * tracking the latest schema. Check identity against the registry too.
 * A mismatch means the CLI was built with the wrong pairing, so throw an
 * internal Error rather than blaming the user or host with a CliError.
 */
function assertCanonicalResponseSchema(
  method: keyof HostRpcRegistry & string,
  schema: ZodType<unknown>,
): void {
  if (canonicalResponseSchemaFor(method) === schema) return;
  throw new Error(
    `traycer: internal error - '${method}' is parsed with a non-canonical response schema. Parse the latest contract in the versioned-RPC registry; an older '...SchemaVNN' silently strips every field added since.`,
  );
}
