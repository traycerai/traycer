import { authnFetch } from "./authn-fetch";
import {
  listUserSessionsResponseSchema,
  mintHostCredentialResponseSchema,
  revokeAllSessionsResponseSchema,
  revokeUserSessionResponseSchema,
  sandboxSessionRefusalSchema,
  stepUpChallengeResponseSchema,
  verifyStepUpResponseSchema,
  type ListUserSessionsResponse,
  type MintHostCredentialRequest,
  type MintHostCredentialResponse,
  type RevokeAllSessionsResponse,
  type RevokeUserSessionResponse,
  type StepUpChallengeResponse,
  type VerifyStepUpResponse,
} from "@traycer/protocol/auth/devices-sessions";
import { z } from "zod";
import { composeRequestAbort, untilAborted } from "./request-abort";

const DEVICES_SESSIONS_FETCH_TIMEOUT_MS = 10_000;
const STEP_UP_REQUIRED_REASON = "step_up_required";

export type ListUserSessionsFetchResult =
  | { readonly kind: "ok"; readonly response: ListUserSessionsResponse }
  | { readonly kind: "unauthorized" }
  | { readonly kind: "network-error" };

export type RevokeUserSessionFetchResult =
  | { readonly kind: "ok"; readonly response: RevokeUserSessionResponse }
  /** The session is a sandbox's: stopping the one on this host ends it. */
  | { readonly kind: "sandbox"; readonly hostId: string }
  | { readonly kind: "step-up-required" }
  | { readonly kind: "not-found" }
  | { readonly kind: "unauthorized" }
  | { readonly kind: "network-error" };

export type RevokeAllSessionsFetchResult =
  | { readonly kind: "ok"; readonly response: RevokeAllSessionsResponse }
  | { readonly kind: "step-up-required" }
  | { readonly kind: "unauthorized" }
  | { readonly kind: "network-error" };

/** The releases with a What's new tour. */
export type WhatsNewRelease = "2.0";

const whatsNewClaimSchema = z.object({
  /** This sign-in is the one of the account's that shows the tour. */
  show: z.boolean(),
  /** `computer`: one of the account's computers ran the version before. */
  earlierUse: z.enum(["none", "account", "computer"]),
});

export type WhatsNewClaim = z.infer<typeof whatsNewClaimSchema>;

export type WhatsNewClaimFetchResult =
  | { readonly kind: "ok"; readonly response: WhatsNewClaim }
  | { readonly kind: "unauthorized" }
  | { readonly kind: "network-error" };

/**
 * Outcomes of the delegated host-credential mint.
 *
 * `superseded` is the 409: another client provisioned this same host
 * concurrently and won the server's ordering, so THIS request's row was retired
 * server-side. There is no credential to hand over - the caller must treat it as
 * retry-WITHOUT-handoff and never pass a 409 body to a host. The winner's
 * credential is already on its way, so the honest recovery is to do nothing and
 * let the next connection's `hostCredentialState` report `active`.
 */
export type MintHostCredentialFetchResult =
  | { readonly kind: "ok"; readonly response: MintHostCredentialResponse }
  | { readonly kind: "step-up-required" }
  | { readonly kind: "superseded" }
  | { readonly kind: "rejected" }
  | { readonly kind: "unauthorized" }
  | { readonly kind: "network-error" };

export type StepUpChallengeFetchResult =
  | { readonly kind: "ok"; readonly response: StepUpChallengeResponse }
  | { readonly kind: "unauthorized" }
  | { readonly kind: "network-error" };

export type StepUpVerifyFetchResult =
  | { readonly kind: "ok"; readonly response: VerifyStepUpResponse }
  | { readonly kind: "invalid" }
  | { readonly kind: "unauthorized" }
  | { readonly kind: "network-error" };

export type RetainedStepUpVerifyResponse = {
  readonly expires_in: number;
};

export type RetainedStepUpVerifyFetchResult =
  | { readonly kind: "ok"; readonly response: RetainedStepUpVerifyResponse }
  | { readonly kind: "invalid" }
  | { readonly kind: "unauthorized" }
  | { readonly kind: "network-error" };

function authnApiUrl(authnBaseUrl: string, path: string): string {
  return new URL(
    path.replace(/^\/+/, ""),
    authnBaseUrl.endsWith("/") ? authnBaseUrl : `${authnBaseUrl}/`,
  ).toString();
}

// authn refuses a body-less request that declares JSON (`FST_ERR_CTP_EMPTY_JSON_BODY`).
function jsonHeaders(
  bearerToken: string,
  body: RequestInit["body"],
): Record<string, string> {
  const headers = {
    Authorization: `Bearer ${bearerToken}`,
    Accept: "application/json",
  };
  return body === undefined || body === null
    ? headers
    : { ...headers, "Content-Type": "application/json" };
}

/** Statuses whose `Response` cannot carry a body, even an empty one. */
const NULL_BODY_STATUSES: ReadonlySet<number> = new Set([
  101, 103, 204, 205, 304,
]);

/**
 * Every call is bounded by the same timeout. `callerSignal` additionally lets a
 * caller abandon the request early - today only the session list, whose reader
 * is a TanStack query that can be cancelled by a refetch, an unmount, or an
 * account switch. Callers with no cancellation of their own pass `null`.
 *
 * The timeout is `composeRequestAbort`, not `AbortSignal.timeout`/`any`, which
 * the iOS WebView floor lacks (see `request-abort.ts`). It must be cleared
 * once the request settles, so the body is read here, under the same bound,
 * and handed back buffered; a body that cannot be read is a failed request.
 */
async function fetchAuthn(
  authnBaseUrl: string,
  path: string,
  bearerToken: string,
  init: Omit<RequestInit, "headers" | "signal" | "redirect">,
  callerSignal: AbortSignal | null,
): Promise<Response | null> {
  const abort = composeRequestAbort(
    callerSignal,
    DEVICES_SESSIONS_FETCH_TIMEOUT_MS,
  );
  try {
    const response = await untilAborted(
      authnFetch(authnApiUrl(authnBaseUrl, path), {
        ...init,
        headers: jsonHeaders(bearerToken, init.body),
        signal: abort.signal,
        // Carries a credential: never follow a redirect.
        redirect: "manual",
      }),
      abort.signal,
    );
    const text = await untilAborted(response.text(), abort.signal);
    return new Response(NULL_BODY_STATUSES.has(response.status) ? null : text, {
      status: response.status,
      statusText: response.statusText,
      headers: response.headers,
    });
  } catch {
    return null;
  } finally {
    abort.clear();
  }
}

/**
 * Best-effort self sign-out. Never follows redirects carrying the refresh token.
 * `keepalive` is for a page that leaves while the request is on its way.
 */
export async function signOutSessionViaHttp(
  authnBaseUrl: string,
  refreshToken: string,
  keepalive: boolean,
): Promise<void> {
  const abort = composeRequestAbort(null, 1_500);
  try {
    const response = await untilAborted(
      fetch(authnApiUrl(authnBaseUrl, "api/v3/auth/sign-out"), {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ refreshToken }),
        redirect: "manual",
        keepalive,
        signal: abort.signal,
      }),
      abort.signal,
    );
    // No response body is needed, including on older servers returning 404.
    void response.body?.cancel().catch(() => undefined);
  } catch {
    // Local sign-out must finish even offline or when fetch ignores abort.
  } finally {
    abort.clear();
  }
}

async function readJson(response: Response): Promise<unknown | null> {
  try {
    return await response.json();
  } catch {
    return null;
  }
}

function errorReason(body: unknown): string | null {
  if (body === null || typeof body !== "object" || Array.isArray(body)) {
    return null;
  }
  const reason = (body as Record<string, unknown>).reason;
  return typeof reason === "string" ? reason : null;
}

async function isStepUpRequired(response: Response): Promise<boolean> {
  if (response.status !== 401) {
    return false;
  }
  return errorReason(await readJson(response)) === STEP_UP_REQUIRED_REASON;
}

async function parseOk<T>(
  response: Response,
  schema: z.ZodType<T>,
): Promise<T | null> {
  const body = await readJson(response);
  const parsed = schema.safeParse(body);
  return parsed.success ? parsed.data : null;
}

/**
 * The shared tail of every fetcher below: once an endpoint's own status
 * branches (`unauthorized`, `not-found`, `step-up-required`, `rejected`, ...)
 * have returned, the only remaining outcomes are a 2xx that parses and
 * everything else - and "everything else" collapses to `network-error`,
 * including a 2xx whose body does not match the schema.
 *
 * Shared rather than written out per endpoint so a fetcher added later cannot
 * silently drop the status check or the parse check.
 */
async function finalizeResult<T>(
  response: Response,
  schema: z.ZodType<T>,
): Promise<
  | { readonly kind: "ok"; readonly response: T }
  | { readonly kind: "network-error" }
> {
  if (response.status < 200 || response.status >= 300) {
    return { kind: "network-error" };
  }
  const parsed = await parseOk(response, schema);
  return parsed === null
    ? { kind: "network-error" }
    : { kind: "ok", response: parsed };
}

/**
 * Reads the account session list. `signal` is the reader's own cancellation
 * (the TanStack query's); an abort collapses into `network-error` like any
 * other transport failure, because the only caller re-checks its signal before
 * interpreting this result and never reaches that branch.
 */
export async function listUserSessionsViaHttp(
  authnBaseUrl: string,
  bearerToken: string,
  signal: AbortSignal | null,
): Promise<ListUserSessionsFetchResult> {
  const response = await fetchAuthn(
    authnBaseUrl,
    "api/v3/user/sessions?include=sandbox",
    bearerToken,
    {
      method: "GET",
    },
    signal,
  );
  if (response === null) {
    return { kind: "network-error" };
  }
  if (response.status === 401 || response.status === 403) {
    return { kind: "unauthorized" };
  }
  return finalizeResult(response, listUserSessionsResponseSchema);
}

export async function revokeUserSessionViaHttp(
  authnBaseUrl: string,
  bearerToken: string,
  familyId: string,
): Promise<RevokeUserSessionFetchResult> {
  const path = `api/v3/user/sessions/${encodeURIComponent(familyId)}`;
  const response = await fetchAuthn(
    authnBaseUrl,
    path,
    bearerToken,
    // A request without a payload must not leave its content type to the
    // platform; `{}` makes `jsonHeaders` declare JSON. The route reads none.
    { method: "DELETE", body: "{}" },
    null,
  );
  if (response === null) {
    return { kind: "network-error" };
  }
  if (await isStepUpRequired(response)) {
    return { kind: "step-up-required" };
  }
  if (response.status === 401 || response.status === 403) {
    return { kind: "unauthorized" };
  }
  if (response.status === 404) {
    return { kind: "not-found" };
  }
  if (response.status === 409) {
    const refusal = await parseOk(response, sandboxSessionRefusalSchema);
    return refusal === null
      ? { kind: "network-error" }
      : { kind: "sandbox", hostId: refusal.hostId };
  }
  return finalizeResult(response, revokeUserSessionResponseSchema);
}

export async function revokeAllSessionsViaHttp(
  authnBaseUrl: string,
  bearerToken: string,
): Promise<RevokeAllSessionsFetchResult> {
  const response = await fetchAuthn(
    authnBaseUrl,
    "api/v3/user/revoke-sessions",
    bearerToken,
    {
      method: "POST",
      body: "{}",
    },
    null,
  );
  if (response === null) {
    return { kind: "network-error" };
  }
  if (await isStepUpRequired(response)) {
    return { kind: "step-up-required" };
  }
  if (response.status === 401 || response.status === 403) {
    return { kind: "unauthorized" };
  }
  return finalizeResult(response, revokeAllSessionsResponseSchema);
}

/**
 * Asks whether this sign-in may show the release's What's new tour. The first
 * of an account's devices to ask gets it, and keeps getting it when it asks
 * again. A server without the route answers `network-error`.
 */
export async function claimWhatsNewViaHttp(
  authnBaseUrl: string,
  bearerToken: string,
  release: WhatsNewRelease,
): Promise<WhatsNewClaimFetchResult> {
  const response = await fetchAuthn(
    authnBaseUrl,
    "api/v3/user/whats-new",
    bearerToken,
    { method: "POST", body: JSON.stringify({ release }) },
    null,
  );
  if (response === null) {
    return { kind: "network-error" };
  }
  if (response.status === 401 || response.status === 403) {
    return { kind: "unauthorized" };
  }
  return finalizeResult(response, whatsNewClaimSchema);
}

/**
 * Mints a device credential for `hostId` on the caller's behalf. Always
 * step-up-gated server-side, including for a host that already has one - the
 * re-mint path is exactly the shape a stolen bearer's attack takes, so it is not
 * exempted.
 *
 * `bearerToken` must be the step-up-fresh token when one is held; on desktop
 * that swap happens in the main process, so the renderer never sees it.
 */
export async function mintHostCredentialViaHttp(
  authnBaseUrl: string,
  bearerToken: string,
  request: MintHostCredentialRequest,
  signal: AbortSignal | null,
): Promise<MintHostCredentialFetchResult> {
  const response = await fetchAuthn(
    authnBaseUrl,
    "api/v3/hosts/token",
    bearerToken,
    {
      method: "POST",
      body: JSON.stringify(request),
    },
    signal,
  );
  if (response === null) {
    return { kind: "network-error" };
  }
  if (await isStepUpRequired(response)) {
    return { kind: "step-up-required" };
  }
  if (response.status === 409) {
    return { kind: "superseded" };
  }
  if (response.status === 401 || response.status === 403) {
    return { kind: "unauthorized" };
  }
  if (response.status === 400) {
    // The server refused this hostId outright (not a UUID, or oversized). No
    // retry can fix it, and a host that cannot hold a delegated credential is
    // meant to stay on the client-lease fallback - so this is terminal for the
    // host, not an error to surface to the user.
    return { kind: "rejected" };
  }
  // A non-2xx here includes 429 (the per-user mint budget): transient from the
  // client's point of view, and the fallback while it lasts is simply no host
  // credential - which is what `finalizeResult`'s `network-error` means.
  return finalizeResult(response, mintHostCredentialResponseSchema);
}

export async function requestStepUpChallengeViaHttp(
  authnBaseUrl: string,
  bearerToken: string,
): Promise<StepUpChallengeFetchResult> {
  const response = await fetchAuthn(
    authnBaseUrl,
    "api/v3/user/step-up/challenge",
    bearerToken,
    {
      method: "POST",
      body: "{}",
    },
    null,
  );
  if (response === null) {
    return { kind: "network-error" };
  }
  if (response.status === 401 || response.status === 403) {
    return { kind: "unauthorized" };
  }
  return finalizeResult(response, stepUpChallengeResponseSchema);
}

export async function verifyStepUpChallengeViaHttp(
  authnBaseUrl: string,
  bearerToken: string,
  code: string,
): Promise<StepUpVerifyFetchResult> {
  const response = await fetchAuthn(
    authnBaseUrl,
    "api/v3/user/step-up/verify",
    bearerToken,
    {
      method: "POST",
      body: JSON.stringify({ code }),
    },
    null,
  );
  if (response === null) {
    return { kind: "network-error" };
  }
  if (response.status === 400) {
    return { kind: "invalid" };
  }
  if (response.status === 401 || response.status === 403) {
    return { kind: "unauthorized" };
  }
  return finalizeResult(response, verifyStepUpResponseSchema);
}

export function toRetainedStepUpVerifyResult(
  result: StepUpVerifyFetchResult,
): RetainedStepUpVerifyFetchResult {
  if (result.kind === "ok") {
    return {
      kind: "ok",
      response: { expires_in: result.response.expires_in },
    };
  }
  return result;
}
