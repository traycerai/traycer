import type { SnowflakeSessionOpened } from "@traycer/protocol/host/sandbox-secrets";
import {
  authorizeSnowflakeSessionViaHttp,
  redeemSnowflakeSessionViaHttp,
  type SandboxSecretsFailure,
  type SnowflakeSessionRefusal,
} from "./sandbox-secrets";

/**
 * A separate Snowflake session, approved in the person's own browser: the
 * broker issues a single-use authorization for one Snowflake route of one
 * sandbox, the person signs in to that account's own page in their default
 * browser, and the code that comes back to a loopback listener is handed,
 * with its PKCE verifier, to the broker. The session is then held for that
 * sandbox and charged to that Snowflake account.
 *
 * The verifier, the state and the code live in this function's memory only.
 * None is logged, stored or returned.
 */

/** How long the person has to finish signing in before the flow gives up. */
export const SNOWFLAKE_SIGN_IN_TIMEOUT_MS = 5 * 60_000;

/**
 * What the browser sent to the loopback listener: the query of the one
 * request that carried the expected `state`, or `null` when none came in time
 * (the person closed the tab or walked away).
 */
export interface SnowflakeLoopback {
  /** `http://127.0.0.1:<port>`, exactly as sent to the browser. */
  readonly redirectUri: string;
  waitForCallback(timeoutMs: number): Promise<URLSearchParams | null>;
  close(): void;
}

/** What only a desktop shell can supply: a loopback port and a browser. */
export interface SnowflakeBrowserSessionPlatform {
  /** Listens for the one callback that carries `expectedState`. */
  listenLoopback(expectedState: string): Promise<SnowflakeLoopback>;
  openBrowser(url: string): Promise<void>;
}

export type SnowflakeBrowserSessionResult =
  | { readonly kind: "ok"; readonly session: SnowflakeSessionOpened }
  /** This app cannot open a browser sign-in (web, mobile). */
  | { readonly kind: "unsupported" }
  /**
   * Nothing came back: the browser reported an error or a refusal, the
   * person closed the tab, or the time ran out. Nothing was approved.
   */
  | { readonly kind: "cancelled" }
  /**
   * The callback's state did not match, or the authorization named a page
   * that is not the account's own `https:` page. Nothing was sent on.
   */
  | { readonly kind: "mismatch" }
  | SnowflakeSessionRefusal
  | SandboxSecretsFailure;

export interface SnowflakeBrowserSessionRequest {
  readonly authnBaseUrl: string;
  readonly bearerToken: string;
  readonly environmentId: string | null;
  readonly hostId: string;
  readonly route: string;
}

export async function runSnowflakeBrowserSession(
  platform: SnowflakeBrowserSessionPlatform,
  request: SnowflakeBrowserSessionRequest,
): Promise<SnowflakeBrowserSessionResult> {
  const codeVerifier = randomUrlSafe(48);
  const state = randomUrlSafe(32);
  const loopback = await platform.listenLoopback(state);
  try {
    const authorized = await authorizeSnowflakeSessionViaHttp(
      request.authnBaseUrl,
      request.bearerToken,
      request.environmentId,
      request.hostId,
      request.route,
    );
    if (authorized.kind !== "ok") return authorized;
    const { authorization } = authorized;
    const signInUrl = accountSignInUrl(
      authorization.authorizeUrl,
      authorization.accountHost,
    );
    if (signInUrl === null) return { kind: "mismatch" };
    const budgetMs = Math.min(
      SNOWFLAKE_SIGN_IN_TIMEOUT_MS,
      authorization.expiresAt - Date.now(),
    );
    // No time left to sign in: the browser is not opened for nothing.
    if (budgetMs <= 0) {
      return {
        kind: "refused",
        status: 410,
        code: "snowflake_authorization_expired",
      };
    }
    signInUrl.searchParams.set("response_type", "code");
    signInUrl.searchParams.set("client_id", authorization.clientId);
    signInUrl.searchParams.set("redirect_uri", loopback.redirectUri);
    signInUrl.searchParams.set(
      "code_challenge",
      await codeChallengeOf(codeVerifier),
    );
    signInUrl.searchParams.set("code_challenge_method", "S256");
    signInUrl.searchParams.set("state", state);
    await platform.openBrowser(signInUrl.toString());
    const callback = await loopback.waitForCallback(budgetMs);
    if (callback === null) return { kind: "cancelled" };
    if (callback.get("state") !== state) return { kind: "mismatch" };
    const code = callback.get("code");
    if (code === null || code.length === 0 || code.length > 2048) {
      return { kind: "cancelled" };
    }
    return await redeemSnowflakeSessionViaHttp(
      request.authnBaseUrl,
      request.bearerToken,
      request.environmentId,
      request.hostId,
      {
        authorizationId: authorization.id,
        code,
        codeVerifier,
        redirectUri: loopback.redirectUri,
      },
    );
  } finally {
    loopback.close();
  }
}

/**
 * The account's own sign-in page, or `null` when the broker named any other
 * page: only an `https:` URL on exactly the route's account host, with no
 * credentials or port in it, is opened.
 */
export function accountSignInUrl(
  authorizeUrl: string,
  accountHost: string,
): URL | null {
  let url: URL;
  try {
    url = new URL(authorizeUrl);
  } catch {
    return null;
  }
  if (url.protocol !== "https:") return null;
  if (url.username !== "" || url.password !== "" || url.port !== "") {
    return null;
  }
  if (url.hostname.toLowerCase() !== accountHost.toLowerCase()) return null;
  return url;
}

function randomUrlSafe(byteCount: number): string {
  const bytes = new Uint8Array(byteCount);
  crypto.getRandomValues(bytes);
  return base64Url(bytes);
}

/** RFC 7636 S256: base64url(SHA-256(verifier)), unpadded. */
export async function codeChallengeOf(codeVerifier: string): Promise<string> {
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(codeVerifier),
  );
  return base64Url(new Uint8Array(digest));
}

function base64Url(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary)
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .replace(/=+$/u, "");
}
