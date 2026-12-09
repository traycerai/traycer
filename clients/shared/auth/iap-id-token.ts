import {
  createCachedGoogleTokenExchange,
  type Rs256Signer,
} from "./google-token-exchange";

/**
 * The Google IAP id-token a staging client sends as `Proxy-Authorization` on
 * its traycer-server calls. Staging's traycer-server sits behind IAP, which
 * refuses a call that carries the user's bearer alone; the host crosses it the
 * same way (`createCachedIapTokenProvider` in the host's cloud-data client
 * factory).
 *
 * Only a staging build carries the service-account key and the audience; a
 * production or dev build has neither, so its provider answers `null` and
 * every request goes out exactly as before. The desktop and the CLI read the
 * key from a packaged file and sign with `node:crypto`
 * (`iap-proxy-token.ts`); the phone reads its packaged copy and signs with
 * WebCrypto.
 *
 * The token is a credential: nothing here logs it, and a failure is reported
 * by classification only.
 */
export type IapProxyTokenProvider = () => Promise<string | null>;

export interface IapIdTokenOptions {
  /** The key's JSON, or `null` when this build ships none. */
  readonly readKey: (() => Promise<string>) | null;
  /** The IAP OAuth client id; empty when this build is not behind IAP. */
  readonly audience: string;
  readonly sign: Rs256Signer;
  readonly fetch: typeof fetch;
  readonly now: () => number;
  /** Told why an acquisition failed, never with the key or a token. */
  readonly warn: (message: string) => void;
}

/**
 * The id-token provider for this build. A failed acquisition answers `null`,
 * the request then goes out without the header, and IAP's refusal is what the
 * caller reads.
 */
export function createIapIdTokenProvider(
  options: IapIdTokenOptions,
): IapProxyTokenProvider {
  const { readKey, audience, ...exchange } = options;
  if (readKey === null || audience.length === 0) {
    return async () => null;
  }
  return createCachedGoogleTokenExchange({
    ...exchange,
    readKey,
    grant: { target_audience: audience },
    tokenField: "id_token",
    label: "IAP proxy token",
  });
}
