import { createSign } from "node:crypto";
import { readFile } from "node:fs/promises";
import {
  createCachedGoogleTokenExchange,
  parseServiceAccountKey,
  type GoogleTokenProvider,
  type Rs256Signer,
  type ServiceAccountKey,
} from "./google-token-exchange";

export type {
  GoogleTokenProvider,
  ServiceAccountKey,
} from "./google-token-exchange";

/**
 * What a packaged Google service-account key can be turned into on Node: a
 * token from Google's JWT-bearer exchange (`google-token-exchange.ts`), signed
 * with `node:crypto`, or a local signature over something else.
 *
 * The key and every token are credentials: nothing here logs them, and a
 * failure is reported by classification only.
 */

export interface GoogleTokenOptions {
  readonly keyFilePath: string | (() => Promise<string>);
  /**
   * The claim saying what the token is for: `target_audience` asks for an
   * id-token, `scope` for an access token.
   */
  readonly grant: Readonly<Record<string, string>>;
  /** The member of the endpoint's answer that holds the token. */
  readonly tokenField: "id_token" | "access_token";
  /** Names the token in a warning. */
  readonly label: string;
  readonly fetch: typeof fetch;
  readonly now: () => number;
  /** Told why an acquisition failed, never with the key or a token. */
  readonly warn: (message: string) => void;
}

/**
 * A cached provider: one acquisition at a time, reused until five minutes
 * before its expiry. A failed acquisition answers `null` and is not cached, so
 * the next call tries again.
 */
export function createCachedGoogleToken(
  options: GoogleTokenOptions,
): GoogleTokenProvider {
  const { keyFilePath, ...exchange } = options;
  return createCachedGoogleTokenExchange({
    ...exchange,
    readKey: () => readKeyText(keyFilePath),
    sign: signRs256WithNodeCrypto,
  });
}

export async function readServiceAccountKey(
  keyFilePath: string | (() => Promise<string>),
): Promise<ServiceAccountKey | null> {
  let json: string;
  try {
    json = await readKeyText(keyFilePath);
  } catch {
    return null;
  }
  return parseServiceAccountKey(json);
}

/** The key's JSON from the packaged file, or from the caller's own loader. */
export function readKeyText(
  keyFilePath: string | (() => Promise<string>),
): Promise<string> {
  return typeof keyFilePath === "string"
    ? readFile(keyFilePath, "utf8")
    : keyFilePath();
}

export const signRs256WithNodeCrypto: Rs256Signer = async (
  signingInput,
  privateKeyPem,
) =>
  createSign("RSA-SHA256")
    .update(signingInput)
    .sign(privateKeyPem, "base64url");
