import {
  sandboxAccessRevokeBodySchema,
  sandboxGrantsSummarySchema,
  sandboxSecretsRefusalBodySchema,
  secretRequestDecideBodySchema,
  snowflakeSessionAuthorizeBodySchema,
  snowflakeSessionEndBodySchema,
  snowflakeSessionRedeemBodySchema,
  type SandboxAccessDecision,
  type SandboxGrantsSummary,
  type SecretRequestDecision,
  type SnowflakeSessionAuthorization,
  type SnowflakeSessionOpened,
} from "@traycer/protocol/host/sandbox-secrets";
import { z } from "zod";
import { composeRequestAbort, untilAborted } from "../auth/request-abort";
import { PATH_ID_PATTERN } from "./path-id";
import {
  expectedHostHeaders,
  isHostNotBound,
} from "../environment/expected-host";

/**
 * The calls a client makes to the secrets broker (authn) with the user's
 * bearer: the grants summary a sandbox's card shows, the decision on an
 * agent's grant request, the approval and withdrawal of access for one
 * sandbox that needs no stored secret, and a separate Snowflake session.
 * Everything else about a secret is the Secrets page's.
 *
 * All go to authn directly, never through the sandbox host: a sandbox holds
 * no user bearer, and its own credential is refused by these routes. Both are
 * rooted at the environment the sandbox or request belongs to; a caller that
 * does not know it (a server or host that predates environments) passes
 * `null`, which resolves the person's Personal environment first.
 */

/** Bounds each call; each is a single read or write of one row. */
export const SANDBOX_SECRETS_FETCH_TIMEOUT_MS = 15_000;

/**
 * A non-`ok` answer:
 *  - `unauthorized`  - the bearer was rejected (401/403).
 *  - `not-found`     - no such host or request for this user (404). The
 *                      broker answers a foreign id the same way.
 *  - `network-error` - transport or timeout, a status with no meaning here, a
 *                      body this build cannot parse, or an id that is not one
 *                      path segment (refused before any request). `detail` is
 *                      a stable classification, never a raw server body.
 */
export type SandboxSecretsFailure =
  | { readonly kind: "unauthorized"; readonly status?: 401 | 403 }
  | { readonly kind: "not-found" }
  | { readonly kind: "network-error"; readonly detail: string };

export type SandboxGrantsFetchResult =
  | { readonly kind: "ok"; readonly summary: SandboxGrantsSummary }
  | SandboxSecretsFailure;

/**
 * `ok` is the `200`: the request now stands at `status` (repeating a decision
 * answers the same). `conflict` is the `409`: it stands at `status` and this
 * decision did not change it - decided otherwise, expired, or `code` names
 * what is missing (`secret_required`).
 */
export type SecretRequestDecideFetchResult =
  | {
      readonly kind: "ok";
      readonly status: string;
      readonly decidedBy: string | null;
    }
  | {
      readonly kind: "conflict";
      readonly status: string;
      readonly code: string | null;
      /** Who settled it, when another answer got there first. */
      readonly decidedBy: string | null;
    }
  | SandboxSecretsFailure;

/**
 * A team's environment: `ok` with its id, or `not-a-member` for the route's
 * `404 team_not_found`, which it answers the same for a team the caller is not
 * an accepted member of and one that does not exist.
 */
export type TeamEnvironmentFetchResult =
  | { readonly kind: "ok"; readonly environmentId: string }
  | { readonly kind: "not-a-member" }
  | SandboxSecretsFailure;

/**
 * How many providers an environment has: its API keys (`provider` secrets) and
 * its linked plans (`connected` harness connections). Counts only: no secret's
 * name or value is kept.
 */
export interface EnvironmentProviderCounts {
  readonly providerSecretCount: number;
  readonly connectedPlanCount: number;
}

export type EnvironmentProvidersFetchResult =
  | { readonly kind: "ok"; readonly counts: EnvironmentProviderCounts }
  | SandboxSecretsFailure;

const INVALID_ID: SandboxSecretsFailure = {
  kind: "network-error",
  detail: "the id is not one path segment",
};

function environmentsUrl(authnBaseUrl: string, path: string): string {
  const base = authnBaseUrl.endsWith("/") ? authnBaseUrl : `${authnBaseUrl}/`;
  return new URL(`api/v3/environments/${path}`, base).toString();
}

function secretsUrl(
  authnBaseUrl: string,
  environmentId: string,
  path: string,
): string {
  return environmentsUrl(authnBaseUrl, `${environmentId}/secrets/${path}`);
}

const environmentMeSchema = z.object({ environmentId: z.string().min(1) });

/** Tolerant: only each secret's `kind` is read, so its name never is. */
const secretKindsSchema = z.object({
  secrets: z.array(z.object({ kind: z.string() })),
});

/** Tolerant: only each connection's `status` is read. */
const connectionStatusesSchema = z.object({
  connections: z.array(z.object({ status: z.string() })),
});

/** The `secret` kind a provider's API key is stored as. */
const PROVIDER_SECRET_KIND = "provider";
/** A harness connection that is linked and usable. */
const CONNECTED_STATUS = "connected";

type RawCall =
  | {
      readonly kind: "response";
      readonly status: number;
      readonly body: unknown;
    }
  | { readonly kind: "network-error"; readonly detail: string };

function call(
  url: string,
  method: "GET" | "POST",
  body: string | null,
  bearerToken: string,
): Promise<RawCall> {
  return callWithHeaders(url, method, body, bearerToken, {});
}

async function callWithHeaders(
  url: string,
  method: "GET" | "POST",
  body: string | null,
  bearerToken: string,
  extraHeaders: Readonly<Record<string, string>>,
): Promise<RawCall> {
  // Not `AbortSignal.timeout`, which the iOS WebView floor does not have; see
  // `request-abort.ts`. Cleared once the body is read, which the timeout also
  // bounds.
  const abort = composeRequestAbort(null, SANDBOX_SECRETS_FETCH_TIMEOUT_MS);
  try {
    const response = await untilAborted(
      fetch(url, {
        method,
        headers:
          body === null
            ? {
                Authorization: `Bearer ${bearerToken}`,
                Accept: "application/json",
              }
            : {
                Authorization: `Bearer ${bearerToken}`,
                Accept: "application/json",
                "Content-Type": "application/json",
                ...extraHeaders,
              },
        body,
        signal: abort.signal,
        // The bearer rides in a header: never follow a redirect.
        redirect: "manual",
      }),
      abort.signal,
    );
    // An empty or non-JSON body (a proxy's HTML page) reads as `null` rather
    // than throwing before the status is classified.
    const text = await untilAborted(response.text(), abort.signal);
    return {
      kind: "response",
      status: response.status,
      body: parseJsonOrNull(text),
    };
  } catch (error: unknown) {
    return {
      kind: "network-error",
      detail:
        error instanceof Error
          ? `the request never completed (${error.name})`
          : "the request never completed",
    };
  } finally {
    abort.clear();
  }
}

function parseJsonOrNull(text: string): unknown {
  if (text.length === 0) return null;
  try {
    const parsed: unknown = JSON.parse(text);
    return parsed;
  } catch {
    return null;
  }
}

/** The outcomes every status shares, or `null` for one the caller reads. */
function sharedFailureOf(status: number): SandboxSecretsFailure | null {
  if (status === 401 || status === 403) return { kind: "unauthorized" };
  if (status === 404) return { kind: "not-found" };
  return null;
}

/**
 * The environment a call is rooted at: the one given, or, for `null`, the
 * person's Personal environment from `GET /api/v3/environments/me`.
 */
async function environmentOf(
  authnBaseUrl: string,
  bearerToken: string,
  environmentId: string | null,
): Promise<
  | { readonly kind: "ok"; readonly environmentId: string }
  | SandboxSecretsFailure
> {
  if (environmentId !== null) {
    return PATH_ID_PATTERN.test(environmentId)
      ? { kind: "ok", environmentId }
      : INVALID_ID;
  }
  const raw = await call(
    environmentsUrl(authnBaseUrl, "me"),
    "GET",
    null,
    bearerToken,
  );
  if (raw.kind === "network-error") return raw;
  const failure = sharedFailureOf(raw.status);
  if (failure !== null) return failure;
  const parsed = environmentMeSchema.safeParse(raw.body);
  if (raw.status !== 200 || !parsed.success) {
    return {
      kind: "network-error",
      detail: "the environment answer did not match the contract",
    };
  }
  return PATH_ID_PATTERN.test(parsed.data.environmentId)
    ? { kind: "ok", environmentId: parsed.data.environmentId }
    : INVALID_ID;
}

/**
 * `GET /api/v3/environments/:environmentId/secrets/hosts/:hostId/grants`: the
 * secrets one sandbox host may use, with each brokered destination's route
 * id.
 */
export async function fetchSandboxGrantsViaHttp(
  authnBaseUrl: string,
  bearerToken: string,
  environmentId: string | null,
  hostId: string,
): Promise<SandboxGrantsFetchResult> {
  if (!PATH_ID_PATTERN.test(hostId)) return INVALID_ID;
  const environment = await environmentOf(
    authnBaseUrl,
    bearerToken,
    environmentId,
  );
  if (environment.kind !== "ok") return environment;
  const raw = await call(
    secretsUrl(
      authnBaseUrl,
      environment.environmentId,
      `hosts/${hostId}/grants`,
    ),
    "GET",
    null,
    bearerToken,
  );
  if (raw.kind === "network-error") return raw;
  const failure = sharedFailureOf(raw.status);
  if (failure !== null) return failure;
  if (raw.status !== 200) {
    return {
      kind: "network-error",
      detail: `the broker answered HTTP ${raw.status}`,
    };
  }
  const parsed = sandboxGrantsSummarySchema.safeParse(raw.body);
  if (!parsed.success) {
    return {
      kind: "network-error",
      detail: "the grants summary did not match the contract",
    };
  }
  return { kind: "ok", summary: parsed.data };
}

/**
 * `POST /api/v3/environments/:environmentId/secrets/requests/:id/decide`: the
 * user's answer to an agent's grant request.
 */
export async function decideSecretRequestViaHttp(
  authnBaseUrl: string,
  bearerToken: string,
  environmentId: string | null,
  requestId: string,
  decision: SecretRequestDecision,
): Promise<SecretRequestDecideFetchResult> {
  if (!PATH_ID_PATTERN.test(requestId)) return INVALID_ID;
  const environment = await environmentOf(
    authnBaseUrl,
    bearerToken,
    environmentId,
  );
  if (environment.kind !== "ok") return environment;
  const raw = await call(
    secretsUrl(
      authnBaseUrl,
      environment.environmentId,
      `requests/${requestId}/decide`,
    ),
    "POST",
    JSON.stringify({ decision }),
    bearerToken,
  );
  if (raw.kind === "network-error") return raw;
  const failure = sharedFailureOf(raw.status);
  if (failure !== null) return failure;
  if (raw.status !== 200 && raw.status !== 409) {
    return {
      kind: "network-error",
      detail: `the broker answered HTTP ${raw.status}`,
    };
  }
  const parsed = secretRequestDecideBodySchema.safeParse(raw.body);
  if (!parsed.success) {
    return {
      kind: "network-error",
      detail: "the decision's answer did not match the contract",
    };
  }
  return raw.status === 200
    ? {
        kind: "ok",
        status: parsed.data.status,
        decidedBy: parsed.data.decidedBy,
      }
    : {
        kind: "conflict",
        status: parsed.data.status,
        code: parsed.data.code,
        decidedBy: parsed.data.decidedBy,
      };
}

/**
 * `POST /api/v3/environments/:environmentId/sandbox-access/requests/:id/decide`:
 * the person's answer to a request for access that needs no stored secret.
 * The same `200`/`409` bodies as a grant request's decision.
 */
export async function decideSandboxAccessRequestViaHttp(
  authnBaseUrl: string,
  bearerToken: string,
  environmentId: string | null,
  requestId: string,
  decision: SandboxAccessDecision,
): Promise<SecretRequestDecideFetchResult> {
  if (!PATH_ID_PATTERN.test(requestId)) return INVALID_ID;
  const environment = await environmentOf(
    authnBaseUrl,
    bearerToken,
    environmentId,
  );
  if (environment.kind !== "ok") return environment;
  const raw = await call(
    environmentsUrl(
      authnBaseUrl,
      `${environment.environmentId}/sandbox-access/requests/${requestId}/decide`,
    ),
    "POST",
    JSON.stringify({ decision }),
    bearerToken,
  );
  if (raw.kind === "network-error") return raw;
  const failure = sharedFailureOf(raw.status);
  if (failure !== null) return failure;
  if (raw.status !== 200 && raw.status !== 409) {
    return {
      kind: "network-error",
      detail: `the broker answered HTTP ${raw.status}`,
    };
  }
  const parsed = secretRequestDecideBodySchema.safeParse(raw.body);
  if (!parsed.success) {
    return {
      kind: "network-error",
      detail: "the decision's answer did not match the contract",
    };
  }
  return raw.status === 200
    ? {
        kind: "ok",
        status: parsed.data.status,
        decidedBy: parsed.data.decidedBy,
      }
    : {
        kind: "conflict",
        status: parsed.data.status,
        code: parsed.data.code,
        decidedBy: parsed.data.decidedBy,
      };
}

export type SandboxAccessRevokeFetchResult =
  | { readonly kind: "ok"; readonly status: string }
  | SandboxSecretsFailure;

/**
 * `POST /api/v3/environments/:environmentId/sandbox-access/:accessId/revoke`:
 * withdraw access approved for one sandbox. A repeat answers the same `200`.
 */
export async function revokeSandboxAccessViaHttp(
  authnBaseUrl: string,
  bearerToken: string,
  environmentId: string | null,
  accessId: string,
): Promise<SandboxAccessRevokeFetchResult> {
  if (!PATH_ID_PATTERN.test(accessId)) return INVALID_ID;
  const environment = await environmentOf(
    authnBaseUrl,
    bearerToken,
    environmentId,
  );
  if (environment.kind !== "ok") return environment;
  const raw = await call(
    environmentsUrl(
      authnBaseUrl,
      `${environment.environmentId}/sandbox-access/${accessId}/revoke`,
    ),
    "POST",
    JSON.stringify({}),
    bearerToken,
  );
  if (raw.kind === "network-error") return raw;
  const failure = sharedFailureOf(raw.status);
  if (failure !== null) return failure;
  const parsed = sandboxAccessRevokeBodySchema.safeParse(raw.body);
  if (raw.status !== 200 || !parsed.success) {
    return {
      kind: "network-error",
      detail: "the withdrawal's answer did not match the contract",
    };
  }
  return { kind: "ok", status: parsed.data.status };
}

/** The refusal code a plain `403` reads as: the person cannot change the sandbox. */
export const SNOWFLAKE_SESSION_FORBIDDEN = "forbidden";

/**
 * A Snowflake session call's answer beyond the shared failures: `refused` is a
 * status the broker explains with a `code` (`snowflake_route_not_found`,
 * `snowflake_route_unsupported`, `snowflake_authorization_invalid`,
 * `snowflake_authorization_expired`, `snowflake_authorization_used`,
 * `snowflake_sign_in_refused`, `broker_unavailable`, ...). A refusal without a
 * code is read as the shared failure for its status, so an older broker's
 * plain `404` reads as `not-found`.
 */
export type SnowflakeSessionRefusal = {
  readonly kind: "refused";
  readonly status: number;
  readonly code: string;
};

export type SnowflakeSessionAuthorizeFetchResult =
  | {
      readonly kind: "ok";
      readonly authorization: SnowflakeSessionAuthorization;
    }
  | SnowflakeSessionRefusal
  | SandboxSecretsFailure;

export type SnowflakeSessionRedeemFetchResult =
  | { readonly kind: "ok"; readonly session: SnowflakeSessionOpened }
  | SnowflakeSessionRefusal
  | SandboxSecretsFailure;

export type SnowflakeSessionEndFetchResult =
  | { readonly kind: "ok"; readonly ended: boolean }
  | SnowflakeSessionRefusal
  | SandboxSecretsFailure;

/** What the PKCE exchange hands the broker, from desktop memory only. */
export interface SnowflakeSessionRedeemInput {
  readonly authorizationId: string;
  readonly code: string;
  readonly codeVerifier: string;
  readonly redirectUri: string;
}

type SnowflakeSessionCall =
  | { readonly kind: "ok"; readonly body: unknown }
  | SnowflakeSessionRefusal
  | SandboxSecretsFailure;

async function snowflakeSessionCall(
  authnBaseUrl: string,
  bearerToken: string,
  environmentId: string | null,
  hostId: string,
  verb: "authorize" | "redeem" | "end",
  body: string,
): Promise<SnowflakeSessionCall> {
  if (!PATH_ID_PATTERN.test(hostId)) return INVALID_ID;
  const environment = await environmentOf(
    authnBaseUrl,
    bearerToken,
    environmentId,
  );
  if (environment.kind !== "ok") return environment;
  const raw = await call(
    secretsUrl(
      authnBaseUrl,
      environment.environmentId,
      `hosts/${hostId}/snowflake-sessions/${verb}`,
    ),
    "POST",
    body,
    bearerToken,
  );
  if (raw.kind === "network-error") return raw;
  if (raw.status === 200) return { kind: "ok", body: raw.body };
  if (raw.status === 401) return { kind: "unauthorized", status: 401 };
  const refusal = sandboxSecretsRefusalBodySchema.safeParse(raw.body);
  if (refusal.success && refusal.data.code !== null) {
    return { kind: "refused", status: raw.status, code: refusal.data.code };
  }
  // These routes take the role a grant decision takes: a signed-in member
  // who cannot change the sandbox is refused, not signed out.
  if (raw.status === 403) {
    return { kind: "refused", status: 403, code: SNOWFLAKE_SESSION_FORBIDDEN };
  }
  const failure = sharedFailureOf(raw.status);
  if (failure !== null) return failure;
  return {
    kind: "network-error",
    detail: `the broker answered HTTP ${raw.status}`,
  };
}

/**
 * `POST .../secrets/hosts/:hostId/snowflake-sessions/authorize`: a
 * single-use authorization to open a separate session on one Snowflake route.
 */
export async function authorizeSnowflakeSessionViaHttp(
  authnBaseUrl: string,
  bearerToken: string,
  environmentId: string | null,
  hostId: string,
  route: string,
): Promise<SnowflakeSessionAuthorizeFetchResult> {
  const result = await snowflakeSessionCall(
    authnBaseUrl,
    bearerToken,
    environmentId,
    hostId,
    "authorize",
    JSON.stringify({ route }),
  );
  if (result.kind !== "ok") return result;
  const parsed = snowflakeSessionAuthorizeBodySchema.safeParse(result.body);
  if (!parsed.success) {
    return {
      kind: "network-error",
      detail: "the authorization did not match the contract",
    };
  }
  return { kind: "ok", authorization: parsed.data.authorization };
}

/**
 * `POST .../secrets/hosts/:hostId/snowflake-sessions/redeem`: hand the code
 * the person's browser returned, with its verifier, to the broker.
 */
export async function redeemSnowflakeSessionViaHttp(
  authnBaseUrl: string,
  bearerToken: string,
  environmentId: string | null,
  hostId: string,
  input: SnowflakeSessionRedeemInput,
): Promise<SnowflakeSessionRedeemFetchResult> {
  const result = await snowflakeSessionCall(
    authnBaseUrl,
    bearerToken,
    environmentId,
    hostId,
    "redeem",
    JSON.stringify({
      authorizationId: input.authorizationId,
      code: input.code,
      codeVerifier: input.codeVerifier,
      redirectUri: input.redirectUri,
    }),
  );
  if (result.kind !== "ok") return result;
  const parsed = snowflakeSessionRedeemBodySchema.safeParse(result.body);
  if (!parsed.success) {
    return {
      kind: "network-error",
      detail: "the session did not match the contract",
    };
  }
  return { kind: "ok", session: parsed.data.session };
}

/** `POST .../secrets/hosts/:hostId/snowflake-sessions/end`. */
export async function endSnowflakeSessionViaHttp(
  authnBaseUrl: string,
  bearerToken: string,
  environmentId: string | null,
  hostId: string,
  route: string,
): Promise<SnowflakeSessionEndFetchResult> {
  const result = await snowflakeSessionCall(
    authnBaseUrl,
    bearerToken,
    environmentId,
    hostId,
    "end",
    JSON.stringify({ route }),
  );
  if (result.kind !== "ok") return result;
  const parsed = snowflakeSessionEndBodySchema.safeParse(result.body);
  if (!parsed.success) {
    return {
      kind: "network-error",
      detail: "the answer did not match the contract",
    };
  }
  return { kind: "ok", ended: parsed.data.ended };
}

/**
 * `GET /api/v3/teams/:teamId/environment`: the team's environment id, for a
 * sandbox created into the team. The route creates the environment and syncs
 * the member's items on its first call, so a caller reads it for a team the
 * person picked, never for every team.
 */
export async function fetchTeamEnvironmentViaHttp(
  authnBaseUrl: string,
  bearerToken: string,
  teamId: string,
): Promise<TeamEnvironmentFetchResult> {
  if (!PATH_ID_PATTERN.test(teamId)) return INVALID_ID;
  const base = authnBaseUrl.endsWith("/") ? authnBaseUrl : `${authnBaseUrl}/`;
  const raw = await call(
    new URL(`api/v3/teams/${teamId}/environment`, base).toString(),
    "GET",
    null,
    bearerToken,
  );
  if (raw.kind === "network-error") return raw;
  if (raw.status === 401) return { kind: "unauthorized", status: 401 };
  if (raw.status === 403) return { kind: "unauthorized" };
  if (raw.status === 404) return { kind: "not-a-member" };
  const parsed = environmentMeSchema.safeParse(raw.body);
  if (raw.status !== 200 || !parsed.success) {
    return {
      kind: "network-error",
      detail: "the environment answer did not match the contract",
    };
  }
  return PATH_ID_PATTERN.test(parsed.data.environmentId)
    ? { kind: "ok", environmentId: parsed.data.environmentId }
    : INVALID_ID;
}

/**
 * Whether an environment has a provider: `GET .../secrets` counted by
 * `kind === "provider"` (its API keys) and `GET .../secrets/harness-connections`
 * counted by `status === "connected"` (its linked plans). Any member may read
 * both. A failure of either read is the result.
 */
export async function fetchEnvironmentProvidersViaHttp(
  authnBaseUrl: string,
  bearerToken: string,
  environmentId: string,
): Promise<EnvironmentProvidersFetchResult> {
  if (!PATH_ID_PATTERN.test(environmentId)) return INVALID_ID;
  const [secrets, connections] = await Promise.all([
    // No trailing slash: the list route is `.../secrets` itself.
    call(
      environmentsUrl(authnBaseUrl, `${environmentId}/secrets`),
      "GET",
      null,
      bearerToken,
    ),
    call(
      secretsUrl(authnBaseUrl, environmentId, "harness-connections"),
      "GET",
      null,
      bearerToken,
    ),
  ]);
  for (const raw of [secrets, connections]) {
    if (raw.kind === "network-error") return raw;
    const failure = sharedFailureOf(raw.status);
    if (failure !== null) return failure;
    if (raw.status !== 200) {
      return {
        kind: "network-error",
        detail: `the broker answered HTTP ${raw.status}`,
      };
    }
  }
  const kinds =
    secrets.kind === "response"
      ? secretKindsSchema.safeParse(secrets.body)
      : null;
  const statuses =
    connections.kind === "response"
      ? connectionStatusesSchema.safeParse(connections.body)
      : null;
  if (
    kinds === null ||
    statuses === null ||
    !kinds.success ||
    !statuses.success
  ) {
    return {
      kind: "network-error",
      detail: "the providers answer did not match the contract",
    };
  }
  return {
    kind: "ok",
    counts: {
      providerSecretCount: kinds.data.secrets.filter(
        (secret) => secret.kind === PROVIDER_SECRET_KIND,
      ).length,
      connectedPlanCount: statuses.data.connections.filter(
        (connection) => connection.status === CONNECTED_STATUS,
      ).length,
    },
  };
}

export const ENVIRONMENT_API_KEY_REPLACE_HARNESSES = [
  "claude",
  "codex",
] as const;

export interface EnvironmentApiKeyReplaceRequest {
  readonly environmentId: string;
  readonly profileId: string;
  readonly harnessId: string;
  readonly key: string;
  /** The computer the person acted from, or null when the environment was named some other way. */
  readonly expectedHostId: string | null;
}

/** `host-not-bound`: the named computer has left `environmentId`, and nothing was written. */
export type EnvironmentApiKeyReplaceResult = {
  readonly kind:
    | "ok"
    | "binding-changed"
    | "host-not-bound"
    | "malformed-key"
    | "unauthorized"
    | "forbidden"
    | "account-unproven"
    | "removed"
    | "failed";
};

const connectionBindingsSchema = z.object({
  connections: z.array(
    z.object({
      profileId: z.string(),
      bindingVersion: z.number().int().positive().nullable().optional(),
    }),
  ),
});
const replacedConnectionSchema = z.object({
  profileId: z.string(),
  harnessId: z.string(),
  kind: z.literal("api_key"),
  status: z.literal("connected"),
});
const refusalCodeSchema = z.object({ code: z.string() });

/**
 * Read by exact record id on the same session just before the write. No server
 * text or transport error escapes.
 */
export async function replaceEnvironmentApiKeyViaHttp(
  authnBaseUrl: string,
  bearer: string,
  request: EnvironmentApiKeyReplaceRequest,
): Promise<EnvironmentApiKeyReplaceResult> {
  if (
    !PATH_ID_PATTERN.test(request.environmentId) ||
    !/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(request.profileId) ||
    !ENVIRONMENT_API_KEY_REPLACE_HARNESSES.some(
      (id) => id === request.harnessId,
    )
  )
    return { kind: "failed" };
  try {
    const list = await call(
      secretsUrl(authnBaseUrl, request.environmentId, "harness-connections"),
      "GET",
      null,
      bearer,
    );
    if (list.kind !== "response" || list.status !== 200)
      return { kind: "failed" };
    const parsed = connectionBindingsSchema.safeParse(list.body);
    if (!parsed.success) return { kind: "failed" };
    const rows = parsed.data.connections.filter(
      (row) => row.profileId === request.profileId,
    );
    if (rows.length !== 1 || rows[0].bindingVersion == null)
      return { kind: "failed" };
    const result = await callWithHeaders(
      secretsUrl(
        authnBaseUrl,
        request.environmentId,
        `harness-connections/${request.profileId}/connect`,
      ),
      "POST",
      JSON.stringify({
        kind: "api_key",
        harnessId: request.harnessId,
        key: request.key,
        expectedBindingVersion: rows[0].bindingVersion,
      }),
      bearer,
      expectedHostHeaders(request.expectedHostId),
    );
    if (result.kind !== "response") return { kind: "failed" };
    if (result.status === 401) return { kind: "unauthorized" };
    if (result.status === 403) return { kind: "forbidden" };
    if (isHostNotBound(result.status, result.body))
      return { kind: "host-not-bound" };
    const code = refusalCodeSchema.safeParse(result.body);
    if (code.success) {
      if (result.status === 409 && code.data.code === "binding-changed")
        return { kind: "binding-changed" };
      if (result.status === 422 && code.data.code === "harness_token_shape")
        return { kind: "malformed-key" };
      if (
        result.status === 409 &&
        code.data.code === "profile_record_account_unproven"
      )
        return { kind: "account-unproven" };
      if (
        result.status === 404 &&
        code.data.code === "profile_record_not_found"
      )
        return { kind: "removed" };
    }
    const saved = replacedConnectionSchema.safeParse(result.body);
    return {
      kind:
        result.status === 200 &&
        saved.success &&
        saved.data.profileId === request.profileId &&
        saved.data.harnessId === request.harnessId
          ? "ok"
          : "failed",
    };
  } catch {
    return { kind: "failed" };
  }
}
