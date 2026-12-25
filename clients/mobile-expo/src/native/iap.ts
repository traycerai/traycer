/**
 * The proxy token staging's server asks for before it reads a sign-in. The
 * build packages the key as a file of its own (`plugins/iap-key.js`), so it is
 * in no script and no source map. A build made without one answers `null`, and
 * its calls carry no proxy token.
 */
import { File, Paths } from "expo-file-system";
import { signRs256WithWebCrypto } from "@traycer-clients/shared/auth/google-token-exchange";
import {
  createIapIdTokenProvider,
  type IapProxyTokenProvider,
} from "@traycer-clients/shared/auth/iap-id-token";

interface PackagedIap {
  /** `""` for a build that is not behind the proxy. */
  readonly audience: string;
  /** The service-account key's JSON, or `null` for a build that ships none. */
  readonly key: string | null;
}

const NO_IAP: PackagedIap = { audience: "", key: null };

function readPackagedIap(): PackagedIap {
  const file = new File(Paths.bundle, "traycer-iap.json");
  if (!file.exists) return NO_IAP;
  const value: unknown = JSON.parse(file.textSync());
  if (
    typeof value === "object" &&
    value !== null &&
    "audience" in value &&
    typeof value.audience === "string" &&
    "key" in value &&
    typeof value.key === "string"
  ) {
    return { audience: value.audience, key: value.key };
  }
  return NO_IAP;
}

const packaged = readPackagedIap();

export const iapAudience: string = packaged.audience;

export const readIapKey: (() => Promise<string>) | null =
  packaged.key === null
    ? null
    : () => {
        const { key } = readPackagedIap();
        return key === null
          ? Promise.reject(new Error("This build packages no key."))
          : Promise.resolve(key);
      };

export const iapProxyToken: IapProxyTokenProvider = createIapIdTokenProvider({
  readKey: readIapKey,
  audience: iapAudience,
  sign: signRs256WithWebCrypto,
  fetch: (input, init) => fetch(input, { ...init, redirect: "manual" }),
  now: Date.now,
  warn: (message) => console.warn(`[iap] ${message}`),
});
