import type { SchemaVersion } from "@traycer/protocol/framework/index";
import { ANTIGRAVITY_CLI_PICKER_REQUIRED_HOST_VERSIONS } from "@traycer/protocol/host/registry";

/** The release host 1.5.5: every `agy` CLI picker method negotiated below its floor. */
export const ANTIGRAVITY_CLI_PICKER_RELEASE_LINES: Readonly<
  Record<string, SchemaVersion>
> = {
  "providers.list": { major: 10, minor: 7 },
  "providers.setSelection": { major: 2, minor: 3 },
  "providers.addCustomPath": { major: 2, minor: 1 },
  "providers.removeCustomPath": { major: 2, minor: 1 },
  "providers.ensurePack": { major: 1, minor: 0 },
};

/** A host at every `agy` CLI picker floor. */
export const ANTIGRAVITY_CLI_PICKER_FLOOR_LINES: Readonly<
  Record<string, SchemaVersion>
> = Object.fromEntries(
  ANTIGRAVITY_CLI_PICKER_REQUIRED_HOST_VERSIONS.map((req) => [
    req.method,
    req.version,
  ]),
);
