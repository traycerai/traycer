import { existsSync } from "node:fs";
import { join } from "node:path";
import { readKeyText, signRs256WithNodeCrypto } from "./google-service-account";
import {
  createIapIdTokenProvider,
  type IapProxyTokenProvider,
} from "./iap-id-token";

export type { IapProxyTokenProvider } from "./iap-id-token";

/**
 * The IAP proxy token on Node (`iap-id-token.ts`): the staging desktop's
 * sandbox control-plane calls and the staging CLI's.
 *
 * The service-account key is written at build time from the release secret
 * and packaged only by a staging build (`set-deploy-target.cjs`,
 * `release-target-electron-builder.cjs`); the audience is stamped into
 * `config.iapAudience` from the client target stamp.
 */

/** Must match `IAP_KEY_FILENAME` in `scripts/set-deploy-target.cjs`. */
const IAP_KEY_FILENAME = "iap-service-account.json";

export interface IapTokenProviderOptions {
  /** The packaged key, or `null` when this build ships none. */
  readonly keyFilePath: string | (() => Promise<string>) | null;
  /** The IAP OAuth client id; empty when this build is not behind IAP. */
  readonly audience: string;
  readonly fetch: typeof fetch;
  readonly now: () => number;
  /** Told why an acquisition failed, never with the key or a token. */
  readonly warn: (message: string) => void;
}

/** The packaged key under `resources/keys/`, or `null` outside a packaged staging app. */
export function resolveIapKeyFilePath(
  resourcesPath: string | undefined,
): string | null {
  if (resourcesPath === undefined || resourcesPath.length === 0) return null;
  const candidate = join(resourcesPath, "keys", IAP_KEY_FILENAME);
  return existsSync(candidate) ? candidate : null;
}

export function createCachedIapTokenProvider(
  options: IapTokenProviderOptions,
): IapProxyTokenProvider {
  const { keyFilePath, ...rest } = options;
  return createIapIdTokenProvider({
    ...rest,
    readKey: keyFilePath === null ? null : () => readKeyText(keyFilePath),
    sign: signRs256WithNodeCrypto,
  });
}
