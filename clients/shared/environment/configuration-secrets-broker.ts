// Authn secrets broker routes on the signed-in cloud session (list, values, access, capabilities).
import type { z } from "zod";
import {
  sandboxSecretAccessConflictSchema,
  sandboxSecretAccessPutRequestSchema,
  sandboxSecretAccessPutResponseSchema,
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
  type SandboxSecretsCapabilitiesResponse,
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
 * `environmentSecretsEnabled`, which an older server leaves out.
 */
export async function readSecretsCapabilities(
  cloud: EnvironmentCloud,
  environmentId: string,
): Promise<SandboxSecretsCapabilitiesResponse | null> {
  const answer = await get(
    cloud,
    environmentId,
    "/capabilities?include=enabled",
  );
  if (answer.status === 404 || answer.status === 501) return null;
  return accept(answer, sandboxSecretsCapabilitiesResponseSchema);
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
