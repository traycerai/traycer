import {
  hostVersionPolicyResponseSchema,
  type HostUpdatePolicy,
} from "@traycer/protocol/host/host-status";
import { composeRequestAbort, untilAborted } from "../auth/request-abort";

/**
 * Desktop uses Electron main via `IRunnerHost.updateHostVersionPolicy`
 * because authn-v3 CORS blocks the renderer. Browser and dev shells
 * can call directly.
 *
 * Registry writes work without a live host session. Quote the token
 * refresh interval (~10 minutes) in UI copy. A room nudge can shorten
 * it to seconds for a live session, but clients cannot tell in advance.
 */

/** Per-request budget, mirrors `HOST_LIST_FETCH_TIMEOUT_MS`. */
const HOST_VERSION_POLICY_FETCH_TIMEOUT_MS = 10_000;

/**
 * Request body for `PATCH /api/v3/hosts/:hostId`. Every field is tri-state
 * (`undefined` = leave untouched) — mirrors authn-v3's own `PatchHostBody` /
 * `UpdateHostVersionPolicyInput` exactly, so the wire contract stays a single
 * source of truth. At least one field must be non-`undefined` (the server
 * 400s otherwise); callers are responsible for that invariant.
 */
export type UpdateHostVersionPolicyInput = {
  readonly updatePolicy: HostUpdatePolicy | undefined;
  /** `null` clears the desired version (hold — no pending update). */
  readonly desiredVersion: string | null | undefined;
  /**
   * "Apply now — ends N sessions" (the drain-gate force). `true` authorizes
   * the host to bypass waiting for open sessions for whatever
   * `desiredVersion` this call leaves in place; omitted/`false` is never an
   * implicit force.
   */
  readonly force: boolean | undefined;
};

export type HostVersionPolicyResult = {
  readonly hostId: string;
  readonly updatePolicy: HostUpdatePolicy;
  readonly desiredVersion: string | null;
};

/**
 * Keep results structured-clone-safe for Electron IPC. A 404 hides other
 * owners' hosts. Surface validation failures separately so caller bugs
 * cannot look like outages. Malformed 2xx bodies count as network errors.
 */
export type UpdateHostVersionPolicyFetchResult =
  | { readonly kind: "ok"; readonly result: HostVersionPolicyResult }
  | { readonly kind: "not-found" }
  | { readonly kind: "invalid" }
  | { readonly kind: "unauthorized" }
  | { readonly kind: "network-error" };

function hostPatchUrl(authnBaseUrl: string, hostId: string): string {
  const base = authnBaseUrl.endsWith("/") ? authnBaseUrl : `${authnBaseUrl}/`;
  return new URL(`api/v3/hosts/${encodeURIComponent(hostId)}`, base).toString();
}

/**
 * Applies a version-policy write for one host with the user bearer. Never
 * throws — every failure collapses into the discriminated result so callers
 * branch on `kind` instead of `try`/`catch`.
 */
export async function updateHostVersionPolicyViaHttp(
  authnBaseUrl: string,
  bearerToken: string,
  hostId: string,
  input: UpdateHostVersionPolicyInput,
): Promise<UpdateHostVersionPolicyFetchResult> {
  // Not `AbortSignal.timeout`, which the iOS WebView floor lacks; see
  // `request-abort.ts`. Cleared once the body is read, which the timeout also
  // bounds.
  const abort = composeRequestAbort(null, HOST_VERSION_POLICY_FETCH_TIMEOUT_MS);
  try {
    return await updateHostVersionPolicyWithSignal(
      authnBaseUrl,
      bearerToken,
      hostId,
      input,
      abort.signal,
    );
  } finally {
    abort.clear();
  }
}

async function updateHostVersionPolicyWithSignal(
  authnBaseUrl: string,
  bearerToken: string,
  hostId: string,
  input: UpdateHostVersionPolicyInput,
  signal: AbortSignal,
): Promise<UpdateHostVersionPolicyFetchResult> {
  let response: Response;
  try {
    response = await untilAborted(
      fetch(hostPatchUrl(authnBaseUrl, hostId), {
        method: "PATCH",
        headers: {
          Authorization: `Bearer ${bearerToken}`,
          Accept: "application/json",
          "Content-Type": "application/json",
        },
        // `JSON.stringify` drops `undefined`-valued keys entirely, so an
        // untouched field never reaches the server — exactly the tri-state
        // contract `UpdateHostVersionPolicyInput` and authn-v3's parser share.
        body: JSON.stringify({
          updatePolicy: input.updatePolicy,
          desiredVersion: input.desiredVersion,
          force: input.force,
        }),
        redirect: "manual",
        signal,
      }),
      signal,
    );
  } catch {
    // A thrown `fetch` — transport failure or the per-attempt timeout — is
    // transient and retriable.
    return { kind: "network-error" };
  }

  if (response.status === 401 || response.status === 403) {
    return { kind: "unauthorized" };
  }
  if (response.status === 404) {
    return { kind: "not-found" };
  }
  if (response.status === 400) {
    return { kind: "invalid" };
  }
  if (response.status < 200 || response.status >= 300) {
    return { kind: "network-error" };
  }

  let body: unknown;
  try {
    body = await untilAborted(response.json(), signal);
  } catch {
    return { kind: "network-error" };
  }

  const parsed = hostVersionPolicyResponseSchema.safeParse(body);
  if (!parsed.success) {
    // A 2xx that does not match the contract is treated as transient rather
    // than mis-rendered — fails closed like the other host HTTP helpers.
    return { kind: "network-error" };
  }
  return {
    kind: "ok",
    result: {
      hostId: parsed.data.host_id,
      updatePolicy: parsed.data.update_policy,
      desiredVersion: parsed.data.desired_version,
    },
  };
}
