/**
 * Where a staging build packages the IAP service-account key, under the web
 * root: a file of its own (`scripts/iap-key-asset.ts`), never inside a
 * script, so no chunk, sourcemap or crash-report upload holds it.
 */
export const IAP_KEY_PATH = "keys/iap-service-account.json";

/**
 * The packaged key's JSON, read same-origin: the app serves it from its own
 * assets, and Capacitor's bridge hands a relative URL to the web view's own
 * fetch, never to the native request. Rejects when this build packaged none;
 * the rejection names only the status.
 */
export async function readPackagedIapKey(): Promise<string> {
  const response = await fetch(`/${IAP_KEY_PATH}`);
  if (!response.ok) {
    throw new Error(`The IAP key read answered HTTP ${response.status}`);
  }
  return response.text();
}
