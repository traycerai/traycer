import type { Plugin } from "vite";
import { IAP_KEY_PATH } from "../src/iap-key";
import type { MobileEnvironment } from "./mobile-environment";

/**
 * What a shipped build packages to pass staging's IAP: the audience it bakes
 * into the config, and the service-account key it writes beside the page.
 */
export interface ShippedIap {
  /** The IAP OAuth client id; `""` for a build not behind IAP. */
  readonly audience: string;
  /** The key's JSON, or `null` for a build that packages none. */
  readonly key: string | null;
}

const NO_IAP: ShippedIap = { audience: "", key: null };

/**
 * The staging lane's IAP inputs, from the release workflow: the audience is
 * the release target's `cloud.iapAudience` (`TRAYCER_IAP_AUDIENCE`), the key
 * the release secret (`TRAYCER_IAP_SA_KEY`). A production or dev build takes
 * neither, whatever the environment holds. A staging build that names an
 * audience fails here without a usable key, as the desktop's
 * `set-deploy-target.cjs` does, rather than shipping a phone whose every
 * traycer-server call IAP refuses; a staging build with no audience (a local
 * one) packages no key.
 *
 * The key is a secret: no message here prints it or the parser's error, which
 * quotes the input.
 */
export function shippedIapFromEnv(
  environment: MobileEnvironment,
  env: NodeJS.ProcessEnv,
): ShippedIap {
  if (environment !== "staging") return NO_IAP;
  const audience = env.TRAYCER_IAP_AUDIENCE?.trim() ?? "";
  if (audience.length === 0) return NO_IAP;
  const key = env.TRAYCER_IAP_SA_KEY;
  if (key === undefined || key.trim().length === 0) {
    throw new Error(
      "this staging build is behind IAP (TRAYCER_IAP_AUDIENCE) and needs the IAP service-account key in TRAYCER_IAP_SA_KEY. Never commit the key.",
    );
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(key);
  } catch {
    throw new Error(
      `TRAYCER_IAP_SA_KEY is not valid JSON (length ${key.length}); expected a GCP service-account key.`,
    );
  }
  if (
    typeof parsed !== "object" ||
    parsed === null ||
    !("private_key" in parsed) ||
    typeof parsed.private_key !== "string" ||
    !("client_email" in parsed) ||
    typeof parsed.client_email !== "string"
  ) {
    throw new Error(
      "TRAYCER_IAP_SA_KEY parsed as JSON but is not a service-account key: it needs private_key and client_email.",
    );
  }
  return { audience, key };
}

/**
 * Writes the key into the build output as `IAP_KEY_PATH`, an asset nothing
 * imports: the page reads it at run time (`src/iap-key.ts`), so it is in no
 * chunk, and the Sentry upload, which takes scripts and their maps, never
 * sends it.
 */
export function iapKeyAsset(key: string): Plugin {
  return {
    name: "traycer-iap-key-asset",
    apply: "build",
    generateBundle() {
      this.emitFile({ type: "asset", fileName: IAP_KEY_PATH, source: key });
    },
  };
}
