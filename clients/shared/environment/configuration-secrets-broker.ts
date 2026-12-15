// Authn secrets broker routes on the signed-in cloud session (values, access, capabilities).
import { z } from "zod";
import {
  sandboxSecretAccessConflictSchema,
  sandboxSecretAccessPutRequestSchema,
  sandboxSecretAccessPutResponseSchema,
  sandboxSecretAccessResponseSchema,
  sandboxSecretNameTakenConflictSchema,
  sandboxSecretValueCreateRequestSchema,
  sandboxSecretValueCreateResponseSchema,
  sandboxSecretsCapabilitiesResponseSchema,
  sandboxSecretsScopedListResponseSchema,
  SANDBOX_SECRETS_CAPABILITIES_VERSION,
  type SandboxSecretAccessPutEnvironmentRequest,
  type SandboxSecretAccessPutRequest,
  type SandboxSecretAccessPutResponse,
  type SandboxSecretAccessResponse,
  type SandboxSecretValueCreateEnvironmentRequest,
  type SandboxSecretValueCreateRequest,
  type SandboxSecretValueCreateResponse,
  type SandboxSecretsCapabilitiesResponse,
  type SandboxSecretsCapabilitiesResponseV2,
  type SandboxSecretsScopedListResponse,
} from "@traycer/protocol/host/sandbox-secrets-human-routes";
import {
  CLOUD_UNAVAILABLE_MESSAGE,
  EnvironmentCloudError,
  SIGN_IN_AGAIN_MESSAGE,
  NEEDS_PERMISSION_MESSAGE,
  environmentPath,
  errorBodyCode,
  isCloudFailure,
  isSuccess,
  sendEnvironmentRequestWithBearer,
  type EnvironmentCloud,
} from "./environment-cloud";
import { refusalMessageWithout } from "./configuration-secrets";

export type {
  SandboxSecretAccessPutEnvironmentRequest,
  SandboxSecretValueCreateEnvironmentRequest,
  SandboxSecretsCapabilitiesResponseV2,
};

export { SANDBOX_SECRETS_CAPABILITIES_VERSION };

export function isSandboxSecretsCapabilitiesV2(
  caps: SandboxSecretsCapabilitiesResponse,
): caps is SandboxSecretsCapabilitiesResponseV2 {
  return caps.version === SANDBOX_SECRETS_CAPABILITIES_VERSION;
}

export function environmentSecretsWriteEnabled(
  caps: SandboxSecretsCapabilitiesResponse,
): boolean {
  return isSandboxSecretsCapabilitiesV2(caps) && caps.environmentSecrets;
}

export type SecretValueCreateResult =
  | {
      readonly outcome: "created";
      readonly body: SandboxSecretValueCreateResponse;
    }
  | {
      readonly outcome: "replayed";
      readonly body: SandboxSecretValueCreateResponse;
    }
  | {
      readonly outcome: "name_taken";
      readonly body: z.infer<typeof sandboxSecretNameTakenConflictSchema>;
    };

export type SecretAccessPutResult =
  | { readonly outcome: "saved"; readonly body: SandboxSecretAccessPutResponse }
  | {
      readonly outcome: "replayed";
      readonly body: SandboxSecretAccessPutResponse;
    }
  | {
      readonly outcome: "stale";
      readonly body: z.infer<typeof sandboxSecretAccessConflictSchema>;
    };

const REFUSED = "Your environment did not accept this change.";

async function secretsGet(
  cloud: EnvironmentCloud,
  environmentId: string,
  suffix: string,
): Promise<{ status: number; body: unknown; bearer: string }> {
  const sent = await sendEnvironmentRequestWithBearer(
    cloud,
    "secrets",
    "GET",
    `${environmentPath(environmentId)}/secrets${suffix}`,
    null,
  );
  return {
    status: sent.answer.status,
    body: sent.answer.body,
    bearer: sent.bearer,
  };
}

async function secretsWrite(
  cloud: EnvironmentCloud,
  environmentId: string,
  method: "POST" | "PUT",
  suffix: string,
  body: unknown,
): Promise<{ status: number; body: unknown; bearer: string }> {
  const sent = await sendEnvironmentRequestWithBearer(
    cloud,
    "secrets",
    method,
    `${environmentPath(environmentId)}/secrets${suffix}`,
    body,
  );
  return {
    status: sent.answer.status,
    body: sent.answer.body,
    bearer: sent.bearer,
  };
}

function refuse(
  status: number,
  body: unknown,
  withheld: readonly string[],
): never {
  if (status === 401) {
    throw new EnvironmentCloudError(
      "unauthorized",
      SIGN_IN_AGAIN_MESSAGE.secrets,
    );
  }
  if (status === 403) {
    throw new EnvironmentCloudError("forbidden", NEEDS_PERMISSION_MESSAGE);
  }
  if (isCloudFailure({ status, body })) {
    throw new EnvironmentCloudError("unavailable", CLOUD_UNAVAILABLE_MESSAGE);
  }
  throw new EnvironmentCloudError(
    "invalid",
    refusalMessageWithout(body, withheld),
  );
}

/** `404` / `501` mean the route or capability read is not on this server. */
/**
 * Negotiated capability read: authn defaults bare `GET .../capabilities` to strict v1;
 * `?version=2` is required for `environmentSecrets` and `networkPolicy`. Older servers
 * may still answer v1 on the versioned GET; the union schema accepts either shape.
 */
export async function readSecretsCapabilitiesIfPresent(
  cloud: EnvironmentCloud,
  environmentId: string,
): Promise<SandboxSecretsCapabilitiesResponse | null> {
  const { status, body, bearer } = await secretsGet(
    cloud,
    environmentId,
    `/capabilities?version=${SANDBOX_SECRETS_CAPABILITIES_VERSION}`,
  );
  if (status === 404 || status === 501) {
    return null;
  }
  if (!isSuccess({ status, body })) {
    refuse(status, body, [bearer]);
  }
  const parsed = sandboxSecretsCapabilitiesResponseSchema.safeParse(body);
  if (!parsed.success) {
    throw new EnvironmentCloudError("unavailable", CLOUD_UNAVAILABLE_MESSAGE);
  }
  return parsed.data;
}

export async function readSecretsCapabilities(
  cloud: EnvironmentCloud,
  environmentId: string,
): Promise<SandboxSecretsCapabilitiesResponse> {
  const caps = await readSecretsCapabilitiesIfPresent(cloud, environmentId);
  if (caps === null) {
    throw new EnvironmentCloudError("unavailable", CLOUD_UNAVAILABLE_MESSAGE);
  }
  return caps;
}

/** `400` / `422` when `scoped_metadata` is not on this server yet. */
export async function listSecretsWithScopedMetadataIfPresent(
  cloud: EnvironmentCloud,
  environmentId: string,
): Promise<SandboxSecretsScopedListResponse | null> {
  const { status, body, bearer } = await secretsGet(
    cloud,
    environmentId,
    "?include=scoped_metadata",
  );
  if (status === 400 || status === 422) {
    return null;
  }
  if (!isSuccess({ status, body })) {
    refuse(status, body, [bearer]);
  }
  const parsed = sandboxSecretsScopedListResponseSchema.safeParse(body);
  if (!parsed.success) {
    throw new EnvironmentCloudError("unavailable", CLOUD_UNAVAILABLE_MESSAGE);
  }
  return parsed.data;
}

export async function listSecretsWithScopedMetadata(
  cloud: EnvironmentCloud,
  environmentId: string,
): Promise<SandboxSecretsScopedListResponse> {
  const list = await listSecretsWithScopedMetadataIfPresent(
    cloud,
    environmentId,
  );
  if (list === null) {
    throw new EnvironmentCloudError("unavailable", CLOUD_UNAVAILABLE_MESSAGE);
  }
  return list;
}

export async function createSecretValue(
  cloud: EnvironmentCloud,
  environmentId: string,
  request: SandboxSecretValueCreateRequest,
): Promise<SecretValueCreateResult> {
  const parsedReq = sandboxSecretValueCreateRequestSchema.safeParse(request);
  if (!parsedReq.success) {
    throw new EnvironmentCloudError("invalid", REFUSED);
  }
  const { status, body, bearer } = await secretsWrite(
    cloud,
    environmentId,
    "POST",
    "/values",
    parsedReq.data,
  );
  if (status === 409 && errorBodyCode(body) === "secret_name_taken") {
    const conflict = sandboxSecretNameTakenConflictSchema.safeParse(body);
    if (conflict.success) {
      return { outcome: "name_taken", body: conflict.data };
    }
  }
  if (status !== 200 && status !== 201) {
    refuse(status, body, [bearer, parsedReq.data.value]);
  }
  const parsed = sandboxSecretValueCreateResponseSchema.safeParse(body);
  if (!parsed.success) {
    throw new EnvironmentCloudError("unavailable", CLOUD_UNAVAILABLE_MESSAGE);
  }
  return {
    outcome: parsed.data.replayed ? "replayed" : "created",
    body: parsed.data,
  };
}

export async function readSecretAccess(
  cloud: EnvironmentCloud,
  environmentId: string,
  secretId: string,
): Promise<SandboxSecretAccessResponse> {
  const { status, body, bearer } = await secretsGet(
    cloud,
    environmentId,
    `/${encodeURIComponent(secretId)}/access`,
  );
  if (!isSuccess({ status, body })) {
    refuse(status, body, [bearer]);
  }
  const parsed = sandboxSecretAccessResponseSchema.safeParse(body);
  if (!parsed.success) {
    throw new EnvironmentCloudError("unavailable", CLOUD_UNAVAILABLE_MESSAGE);
  }
  return parsed.data;
}

export async function putSecretAccess(
  cloud: EnvironmentCloud,
  environmentId: string,
  secretId: string,
  request: SandboxSecretAccessPutRequest,
): Promise<SecretAccessPutResult> {
  const parsedReq = sandboxSecretAccessPutRequestSchema.safeParse(request);
  if (!parsedReq.success) {
    throw new EnvironmentCloudError("invalid", REFUSED);
  }
  const { status, body, bearer } = await secretsWrite(
    cloud,
    environmentId,
    "PUT",
    `/${encodeURIComponent(secretId)}/access`,
    parsedReq.data,
  );
  if (status === 409) {
    const stale = sandboxSecretAccessConflictSchema.safeParse(body);
    if (stale.success) {
      return { outcome: "stale", body: stale.data };
    }
  }
  if (!isSuccess({ status, body })) {
    refuse(status, body, [bearer]);
  }
  const parsed = sandboxSecretAccessPutResponseSchema.safeParse(body);
  if (!parsed.success) {
    throw new EnvironmentCloudError("unavailable", CLOUD_UNAVAILABLE_MESSAGE);
  }
  return {
    outcome: parsed.data.replayed ? "replayed" : "saved",
    body: parsed.data,
  };
}
