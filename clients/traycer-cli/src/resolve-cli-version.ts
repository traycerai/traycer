// The client floor and compatibility fence must recognize the same local
// version. The protocol supplies the compatibility epoch independently.
import { LOCAL_BUILD_VERSION } from "@traycer-clients/shared/host-version/non-release-identity";

// Local/dev fallback when the build pipeline did not inject a version
// (i.e. running under tsx / vitest or an unreleased local SEA build).
export const LOCAL_CLI_VERSION = LOCAL_BUILD_VERSION;

/**
 * The SEA loader and npm shim set TRAYCER_CLI_VERSION before startup.
 * An esbuild define alone misses reads through an alias of process.env.
 */
export function resolveCliVersion(
  env: Readonly<Record<string, string | undefined>>,
): string {
  const injected = env.TRAYCER_CLI_VERSION;
  if (typeof injected === "string" && injected.length > 0) return injected;
  return LOCAL_CLI_VERSION;
}
