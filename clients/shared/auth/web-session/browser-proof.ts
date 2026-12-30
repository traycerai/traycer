import { setAuthnFetch, type AuthnFetch } from "../authn-fetch";
import { isRecord } from "../refresh-request";
import { bytesToBase64Url } from "../pkce";
import { ensureBrowserKey, readBrowserKey } from "./browser-key";
import { SlotTooNewError, type WebSessionRecord } from "./record";
import { readWebSessionRecord } from "./slot";

/** How far the server's clock is ahead of this computer's. */
let clockOffsetMs = 0;

/**
 * The time by the sign-in server's clock, as far as this page has learnt it
 * from a refused proof. A token's expiry is in that time.
 */
export function serverNowMs(): number {
  return Date.now() + clockOffsetMs;
}

/**
 * Makes every request this page sends to the sign-in or configured task server
 * carry a proof that this browser holds its key, and returns that `fetch` for
 * the page's own calls. Call it before the first request.
 *
 * `unboundSignIn` is for a browser that does not keep the key while nobody is
 * signed in. The public website refuses: a sign-in made there would not be tied
 * to its browser. A contributor's local copy sends without a proof.
 *
 * | Stored sign-in   | Key store   | Sent                                      |
 * | ---------------- | ----------- | ----------------------------------------- |
 * | none, or `v: 1`  | works       | with a proof, making the key if needed    |
 * | none             | fails       | per `unboundSignIn`                       |
 * | `v: 1`           | fails       | without a proof: it was never tied        |
 * | `v: 2`           | works       | with a proof                              |
 * | `v: 2`           | key is gone | without one: the server ends the sign-in  |
 * | `v: 2`           | fails       | nothing, as when the network fails        |
 */
export function installBrowserProof(options: {
  readonly authnBaseUrl: string;
  /** The dashboard reaches the task server through the sign-in server. */
  readonly serverBaseUrl: string | null;
  readonly unboundSignIn: "refuse" | "allow";
}): AuthnFetch {
  const bases = [options.authnBaseUrl, options.serverBaseUrl]
    .filter((base) => base !== null)
    .map((base) => new URL(base));
  const keyForRequest = async (): Promise<CryptoKeyPair | null> => {
    const { v, session } = storedRecord();
    if (session !== null && v === 2) return readBrowserKey();
    try {
      return await ensureBrowserKey();
    } catch (error) {
      if (session === null && options.unboundSignIn === "refuse") throw error;
      return null;
    }
  };

  const fetchWithBrowserProof: AuthnFetch = async (url, init) => {
    const target = new URL(url);
    const trusted = bases.some((base) => {
      const prefix = base.pathname.replace(/\/$/, "");
      return (
        target.origin === base.origin &&
        (target.pathname === prefix || target.pathname.startsWith(`${prefix}/`))
      );
    });
    if (!trusted) return fetch(url, init);
    const key = await keyForRequest();
    if (key === null) return fetch(url, init);
    const send = async (): Promise<Response> => {
      const headers = new Headers(init.headers);
      headers.set(
        "DPoP",
        await signProof(key, {
          method: (init.method ?? "GET").toUpperCase(),
          // Without the query or the fragment, as RFC 9449 has it.
          url: `${target.origin}${target.pathname}`,
          bearer: bearerOf(headers),
          issuedAtMs: serverNowMs(),
        }),
      );
      return fetch(url, { ...init, headers });
    };
    const response = await send();
    if (!(await refusedForClock(response))) return response;
    const serverNow = Date.parse(response.headers.get("date") ?? "");
    if (Number.isNaN(serverNow)) return response;
    clockOffsetMs = serverNow - Date.now();
    return send();
  };
  setAuthnFetch(fetchWithBrowserProof);
  return fetchWithBrowserProof;
}

/** The stored sign-in. Storage that cannot be read holds none. */
function storedRecord(): WebSessionRecord {
  try {
    return readWebSessionRecord();
  } catch (error) {
    if (error instanceof SlotTooNewError) throw error;
    return { v: 1, session: null };
  }
}

/**
 * Whether only the proof's time was wrong. The reason decides: a plain 428 is
 * the code sign-in's "not approved yet".
 */
async function refusedForClock(response: Response): Promise<boolean> {
  if (response.status !== 428) return false;
  const body: unknown = await response
    .clone()
    .json()
    .catch(() => null);
  return isRecord(body) && body.reason === "proof_clock";
}

/** Read as the server reads it, which hashes exactly what follows. */
function bearerOf(headers: Headers): string | null {
  const authorization = headers.get("authorization");
  return authorization?.startsWith("Bearer ") ? authorization.slice(7) : null;
}

/** The `DPoP` header's value (RFC 9449), as authn-v3's `browser-proof` checks it. */
async function signProof(
  key: CryptoKeyPair,
  request: {
    readonly method: string;
    readonly url: string;
    readonly bearer: string | null;
    readonly issuedAtMs: number;
  },
): Promise<string> {
  const { kty, crv, x, y } = await crypto.subtle.exportKey(
    "jwk",
    key.publicKey,
  );
  const unsigned = [
    { typ: "dpop+jwt", alg: "ES256", jwk: { kty, crv, x, y } },
    {
      jti: crypto.randomUUID(),
      htm: request.method,
      htu: request.url,
      iat: Math.floor(request.issuedAtMs / 1000),
      ...(request.bearer === null
        ? {}
        : { ath: bytesToBase64Url(await sha256(request.bearer)) }),
    },
  ]
    .map((part) => bytesToBase64Url(utf8(JSON.stringify(part))))
    .join(".");
  const signature = await crypto.subtle.sign(
    { name: "ECDSA", hash: "SHA-256" },
    key.privateKey,
    utf8(unsigned),
  );
  return `${unsigned}.${bytesToBase64Url(new Uint8Array(signature))}`;
}

async function sha256(text: string): Promise<Uint8Array> {
  return new Uint8Array(await crypto.subtle.digest("SHA-256", utf8(text)));
}

function utf8(text: string): Uint8Array<ArrayBuffer> {
  return new TextEncoder().encode(text);
}
