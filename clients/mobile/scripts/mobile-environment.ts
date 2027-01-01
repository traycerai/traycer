import type { ShippedEnvironment } from "../../gui-app/vite/shipped-backends";

export type MobileEnvironment = "dev" | ShippedEnvironment;

/**
 * The build's environment from `TRAYCER_MOBILE_ENV`: `dev` when unset. Read by
 * both the web build (`vite.config.ts`) and `cap sync` (`capacitor.config.ts`),
 * so the page and the native layer report under the same name. An unknown
 * value fails the build rather than shipping a bundle that reports as nothing.
 */
export function resolveMobileEnvironment(
  raw: string | undefined,
): MobileEnvironment {
  if (raw === undefined || raw.trim().length === 0 || raw === "dev") {
    return "dev";
  }
  if (raw === "staging" || raw === "production") {
    return raw;
  }
  throw new Error(
    `TRAYCER_MOBILE_ENV must be dev, staging or production (got "${raw}")`,
  );
}
