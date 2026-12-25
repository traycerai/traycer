// Authn secrets broker routes on the signed-in cloud session (list, values, access, capabilities).
import { z } from "zod";
import { lazySchema } from "@traycer/protocol/framework/lazy-schema";
import {
  sandboxSecretAccessConflictSchema,
  sandboxSecretAccessPutRequestSchema,
  sandboxSecretAccessPutResponseSchema,
  sandboxSecretComputersSchema,
  sandboxSecretNameTakenConflictSchema,
  sandboxSecretValueCreateRequestSchema,
  sandboxSecretValueCreateResponseSchema,
  sandboxSecretsCapabilitiesResponseSchema,
  sandboxSecretsAccessListSchema,
  type SandboxSecretAccessConflict,
  type SandboxSecretAccessPutRequest,
  type SandboxSecretAccessPutResponse,
  type SandboxSecretNameTakenConflict,
  type SandboxSecretValueCreateRequest,
  type SandboxSecretValueCreateResponse,
  type SandboxSecretsAccessList,
} from "@traycer/protocol/host/sandbox-secrets-human-routes";
import {
  CLOUD_UNAVAILABLE_MESSAGE,
  EnvironmentCloudError,
  SIGN_IN_AGAIN_MESSAGE,
  NEEDS_PERMISSION_MESSAGE,
  environmentPath,
  isCloudFailure,
  isSuccess,
  sendEnvironmentRequestWithBearer,
  type EnvironmentAnswer,
  type EnvironmentCloud,
  type EnvironmentHttpMethod,
} from "./environment-cloud";
import {
  refusalMessageWithout,
  secretRemovedRefusal,
  type SecretRemovedRefusal,
} from "./configuration-secrets";

export type SecretValueCreateResult =
  | { outcome: "created"; body: SandboxSecretValueCreateResponse }
  | { outcome: "name_taken"; body: SandboxSecretNameTakenConflict };

export type SecretAccessPutResult =
  | { outcome: "saved"; body: SandboxSecretAccessPutResponse }
  | { outcome: "stale"; body: SandboxSecretAccessConflict }
  | SecretRemovedRefusal;

/** `bulkRemove` is there only where the server removes several secrets at once. */
const secretsCapabilitiesSchema = lazySchema(() =>
  sandboxSecretsCapabilitiesResponseSchema.extend({
    bulkRemove: z.object({ max: z.number().int().positive() }).optional(),
  }),
);
export type SecretsCapabilitiesAnswer = z.infer<
  typeof secretsCapabilitiesSchema
>;

/** A secret to remove, with the version that must still be its current one. */
export interface SecretRemoveTarget {
  readonly secretId: string;
  readonly versionId: string;
}

/**
 * What became of one secret. `stale`: its current value is another version,
 * and nothing was removed. `revoked` also answers one already removed.
 */
const secretRemoveResultSchema = lazySchema(() =>
  z.discriminatedUnion("outcome", [
    z.object({
      secretId: z.string().min(1),
      outcome: z.enum(["revoked", "stale", "not_found"]),
    }),
    z.object({
      secretId: z.string().min(1),
      outcome: z.literal("refused"),
      code: z.string().min(1).max(64),
    }),
  ]),
);
export type SecretRemoveResult = z.infer<typeof secretRemoveResultSchema>;

const secretsRemoveAnswerSchema = lazySchema(() =>
  z.object({ results: z.array(secretRemoveResultSchema) }),
);

interface SecretsAnswer extends EnvironmentAnswer {
  /** The bearer and any value sent: never shown in a refusal. */
  readonly withheld: readonly string[];
}

async function send(
  cloud: EnvironmentCloud,
  environmentId: string,
  method: EnvironmentHttpMethod,
  suffix: string,
  body: unknown,
  withheld: readonly string[],
): Promise<SecretsAnswer> {
  const sent = await sendEnvironmentRequestWithBearer(
    cloud,
    "secrets",
    method,
    `${environmentPath(environmentId)}/secrets${suffix}`,
    body,
    null,
  );
  return { ...sent.answer, withheld: [sent.bearer, ...withheld] };
}

function get(
  cloud: EnvironmentCloud,
  environmentId: string,
  suffix: string,
): Promise<SecretsAnswer> {
  return send(cloud, environmentId, "GET", suffix, null, []);
}

/** A `2xx` body as `schema`; any other answer is thrown as its refusal. */
function accept<T>(answer: SecretsAnswer, schema: z.ZodType<T>): T {
  if (answer.status === 401) {
    throw new EnvironmentCloudError(
      "unauthorized",
      SIGN_IN_AGAIN_MESSAGE.secrets,
    );
  }
  if (answer.status === 403) {
    throw new EnvironmentCloudError("forbidden", NEEDS_PERMISSION_MESSAGE);
  }
  if (isCloudFailure(answer)) {
    throw new EnvironmentCloudError("unavailable", CLOUD_UNAVAILABLE_MESSAGE);
  }
  if (!isSuccess(answer)) {
    throw new EnvironmentCloudError(
      "invalid",
      refusalMessageWithout(answer.body, answer.withheld),
    );
  }
  const parsed = schema.safeParse(answer.body);
  if (!parsed.success) {
    throw new EnvironmentCloudError("unavailable", CLOUD_UNAVAILABLE_MESSAGE);
  }
  return parsed.data;
}

/**
 * A typed `409` body, or null for any other answer. Its message is withheld
 * like any other refusal's.
 */
function conflictAs<T extends { message: string }>(
  answer: SecretsAnswer,
  schema: z.ZodType<T>,
): T | null {
  if (answer.status !== 409) return null;
  const parsed = schema.safeParse(answer.body);
  if (!parsed.success) return null;
  return {
    ...parsed.data,
    message: refusalMessageWithout(answer.body, answer.withheld),
  };
}

function checked<T>(schema: z.ZodType<T>, request: T): T {
  const parsed = schema.safeParse(request);
  if (!parsed.success) {
    throw new EnvironmentCloudError(
      "invalid",
      "Your environment did not accept this change.",
    );
  }
  return parsed.data;
}

/**
 * `null` on `404` / `501`: this server takes no environment keys. Asks for
 * `environmentSecretsEnabled`, `bulkRemove` and
 * `environmentSecretsReachComputers`, which an older server leaves out.
 */
export async function readSecretsCapabilities(
  cloud: EnvironmentCloud,
  environmentId: string,
): Promise<SecretsCapabilitiesAnswer | null> {
  const answer = await get(
    cloud,
    environmentId,
    "/capabilities?include=enabled,bulk_remove,computers",
  );
  if (answer.status === 404 || answer.status === 501) return null;
  return accept(answer, secretsCapabilitiesSchema);
}

/** Every live secret's `accessMode`, `destinationPatterns` and `accessRevision`. */
export async function listSecrets(
  cloud: EnvironmentCloud,
  environmentId: string,
): Promise<SandboxSecretsAccessList> {
  const answer = await get(
    cloud,
    environmentId,
    "?include=access&omit=holders,removed",
  );
  return accept(answer, sandboxSecretsAccessListSchema);
}

/**
 * One live secret as a request for a name reads it: the variables it gives
 * programs, the sandboxes that hold it, the sites it may go to and whether
 * computers get it. An older server leaves the variables or the access fields
 * out, and one that gives computers no secrets leaves `computerRelease` out.
 */
const secretHoldingSchema = lazySchema(() =>
  z.object({
    id: z.string().min(1),
    name: z.string().min(1),
    kind: z.string().min(1),
    protocol: z.string().min(1),
    hosts: z.array(z.string()),
    variables: z.array(z.object({ name: z.string().min(1) })).default([]),
    currentVersionId: z.string().min(1),
    heldBy: z.array(z.object({ hostId: z.string().min(1) })),
    accessMode: z.string().optional(),
    destinationPatterns: z.array(z.string()).optional(),
    computerRelease: sandboxSecretComputersSchema.shape.computerRelease,
  }),
);
export type SecretHolding = z.infer<typeof secretHoldingSchema>;

const secretHoldingsSchema = lazySchema(() =>
  z.object({ secrets: z.array(secretHoldingSchema) }),
);

/** Every live secret with who holds it, where it may go and whether computers get it. */
export async function listSecretHoldings(
  cloud: EnvironmentCloud,
  environmentId: string,
): Promise<readonly SecretHolding[]> {
  const answer = await get(
    cloud,
    environmentId,
    "?include=access,computers&omit=removed",
  );
  return accept(answer, secretHoldingsSchema).secrets;
}

export async function createSecretValue(
  cloud: EnvironmentCloud,
  environmentId: string,
  request: SandboxSecretValueCreateRequest,
): Promise<SecretValueCreateResult> {
  const sent = checked(sandboxSecretValueCreateRequestSchema, request);
  const answer = await send(cloud, environmentId, "POST", "/values", sent, [
    sent.value,
  ]);
  const taken = conflictAs(answer, sandboxSecretNameTakenConflictSchema);
  if (taken !== null) return { outcome: "name_taken", body: taken };
  return {
    outcome: "created",
    body: accept(answer, sandboxSecretValueCreateResponseSchema),
  };
}

export async function putSecretAccess(
  cloud: EnvironmentCloud,
  environmentId: string,
  secretId: string,
  request: SandboxSecretAccessPutRequest,
): Promise<SecretAccessPutResult> {
  const path = `/${encodeURIComponent(secretId)}/access`;
  const body = checked(sandboxSecretAccessPutRequestSchema, request);
  const answer = await send(cloud, environmentId, "PUT", path, body, []);
  const stale = conflictAs(answer, sandboxSecretAccessConflictSchema);
  if (stale !== null) return { outcome: "stale", body: stale };
  const removed = secretRemovedRefusal(answer);
  if (removed !== null) return removed;
  return {
    outcome: "saved",
    body: accept(answer, sandboxSecretAccessPutResponseSchema),
  };
}

/**
 * Removes each secret whose current version is still the one named, and
 * answers each on its own. One request takes at most `bulkRemove.max`.
 */
export async function removeSecrets(
  cloud: EnvironmentCloud,
  environmentId: string,
  secrets: readonly SecretRemoveTarget[],
): Promise<readonly SecretRemoveResult[]> {
  const body = {
    secrets: secrets.map(({ secretId, versionId }) => ({
      secretId,
      versionId,
    })),
  };
  const answer = await send(cloud, environmentId, "POST", "/remove", body, []);
  return accept(answer, secretsRemoveAnswerSchema).results;
}
