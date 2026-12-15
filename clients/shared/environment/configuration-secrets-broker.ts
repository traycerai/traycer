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
  sandboxSecretsListResponseSchema,
  type SandboxSecretAccessConflict,
  type SandboxSecretAccessPutRequest,
  type SandboxSecretAccessPutResponse,
  type SandboxSecretNameTakenConflict,
  type SandboxSecretValueCreateRequest,
  type SandboxSecretValueCreateResponse,
  type SandboxSecretsCapabilitiesResponse,
  type SandboxSecretsListResponse,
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
import { refusalMessageWithout } from "./configuration-secrets";

export type SecretValueCreateResult =
  | { outcome: "created"; body: SandboxSecretValueCreateResponse }
  | { outcome: "name_taken"; body: SandboxSecretNameTakenConflict };

export type SecretAccessPutResult =
  | { outcome: "saved"; body: SandboxSecretAccessPutResponse }
  | { outcome: "stale"; body: SandboxSecretAccessConflict };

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

/** `null` on `404` / `501`: this server takes no environment keys. */
export async function readSecretsCapabilities(
  cloud: EnvironmentCloud,
  environmentId: string,
): Promise<SandboxSecretsCapabilitiesResponse | null> {
  const answer = await get(cloud, environmentId, "/capabilities");
  if (answer.status === 404 || answer.status === 501) return null;
  return accept(answer, sandboxSecretsCapabilitiesResponseSchema);
}

/** Every secret with its `accessMode`, `destinationPatterns` and `accessRevision`. */
export async function listSecrets(
  cloud: EnvironmentCloud,
  environmentId: string,
): Promise<SandboxSecretsListResponse> {
  const answer = await get(cloud, environmentId, "?include=access");
  return accept(answer, sandboxSecretsListResponseSchema);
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
  if (answer.status === 409) {
    const taken = sandboxSecretNameTakenConflictSchema.safeParse(answer.body);
    if (taken.success) return { outcome: "name_taken", body: taken.data };
  }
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
  if (answer.status === 409) {
    const stale = sandboxSecretAccessConflictSchema.safeParse(answer.body);
    if (stale.success) return { outcome: "stale", body: stale.data };
  }
  return {
    outcome: "saved",
    body: accept(answer, sandboxSecretAccessPutResponseSchema),
  };
}
