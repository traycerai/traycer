import type { SchemaVersion } from "@traycer/protocol/framework/index";
import {
  PROVIDER_DISPLAY_NAMES,
  type ProviderId,
} from "@traycer/protocol/host/provider-schemas";
import {
  PROVIDERS_ADD_CUSTOM_PATH_ANTIGRAVITY_CLI_REQUIRED_HOST_VERSION,
  PROVIDERS_ENSURE_PACK_ANTIGRAVITY_CLI_REQUIRED_HOST_VERSION,
  PROVIDERS_LIST_ANTIGRAVITY_CLI_REQUIRED_HOST_VERSION,
  PROVIDERS_REMOVE_CUSTOM_PATH_ANTIGRAVITY_CLI_REQUIRED_HOST_VERSION,
  PROVIDERS_SET_SELECTION_ANTIGRAVITY_CLI_REQUIRED_HOST_VERSION,
} from "@traycer/protocol/host/registry";
import { useHostMethodSchemaVersion } from "@/hooks/host/use-host-supports-method";

export const ANTIGRAVITY_CLI_MIN_VERSION = "1.5.23";

/**
 * Whether the user may point this provider at an executable of their own
 * ("Add custom path" in the CLI section).
 *
 * A deliberate mirror of the host's `providerSupportsCustomCliPath`
 * (`traycer-host/src/domain/providers/provider-cli-path-support.ts`). Every
 * provider supports custom CLI paths on personal hosts; for Antigravity, the
 * GUI additionally gates its `agy` CLI picker on the negotiated host RPC floors
 * ({@link useAntigravityCliPickerSupport}) and on personal hosts (a team host
 * continues to serve `packId: "antigravity"`).
 */
export function providerSupportsCustomCliPath(
  _providerId: ProviderId,
): boolean {
  return true;
}

const STRICT_SEMVER_RE =
  /^v?(?<major>\d+)\.(?<minor>\d+)\.(?<patch>\d+)(?<prerelease>-[0-9A-Za-z.-]+|)(?:\+[0-9A-Za-z.-]+)?$/u;
const MIN_VERSION_PARTS = [1, 5, 23] as const;

export function isBelowAntigravityCliMinVersion(
  version: string | null,
): boolean {
  if (version === null) return false;
  const groups = STRICT_SEMVER_RE.exec(version.trim())?.groups;
  if (groups === undefined) return false;
  const major = Number(groups.major);
  const minor = Number(groups.minor);
  const patch = Number(groups.patch);
  if (major !== MIN_VERSION_PARTS[0]) return major < MIN_VERSION_PARTS[0];
  if (minor !== MIN_VERSION_PARTS[1]) return minor < MIN_VERSION_PARTS[1];
  if (patch !== MIN_VERSION_PARTS[2]) return patch < MIN_VERSION_PARTS[2];
  return groups.prerelease.length > 0;
}

/**
 * Why "Add custom path" is held for this provider at the static provider level,
 * or null when it is not. Antigravity's dynamic host/plane gate lives in
 * {@link antigravityCliCustomPathHeldReason}.
 */
export function providerCustomCliPathHeldReason(
  _providerId: ProviderId,
): string | null {
  return null;
}

function versionAtLeast(
  negotiated: SchemaVersion | null,
  required: SchemaVersion,
): boolean {
  if (negotiated === null) return false;
  return (
    negotiated.major > required.major ||
    (negotiated.major === required.major && negotiated.minor >= required.minor)
  );
}

/**
 * True when `hostId` has completed a handshake advertising every RPC floor in
 * `ANTIGRAVITY_CLI_PICKER_REQUIRED_HOST_VERSIONS`.
 */
export function useAntigravityCliPickerSupport(hostId: string | null): boolean {
  const listVersion = useHostMethodSchemaVersion(
    hostId,
    PROVIDERS_LIST_ANTIGRAVITY_CLI_REQUIRED_HOST_VERSION.method,
  );
  const setSelectionVersion = useHostMethodSchemaVersion(
    hostId,
    PROVIDERS_SET_SELECTION_ANTIGRAVITY_CLI_REQUIRED_HOST_VERSION.method,
  );
  const addCustomPathVersion = useHostMethodSchemaVersion(
    hostId,
    PROVIDERS_ADD_CUSTOM_PATH_ANTIGRAVITY_CLI_REQUIRED_HOST_VERSION.method,
  );
  const removeCustomPathVersion = useHostMethodSchemaVersion(
    hostId,
    PROVIDERS_REMOVE_CUSTOM_PATH_ANTIGRAVITY_CLI_REQUIRED_HOST_VERSION.method,
  );
  const ensurePackVersion = useHostMethodSchemaVersion(
    hostId,
    PROVIDERS_ENSURE_PACK_ANTIGRAVITY_CLI_REQUIRED_HOST_VERSION.method,
  );
  return (
    versionAtLeast(
      listVersion,
      PROVIDERS_LIST_ANTIGRAVITY_CLI_REQUIRED_HOST_VERSION.version,
    ) &&
    versionAtLeast(
      setSelectionVersion,
      PROVIDERS_SET_SELECTION_ANTIGRAVITY_CLI_REQUIRED_HOST_VERSION.version,
    ) &&
    versionAtLeast(
      addCustomPathVersion,
      PROVIDERS_ADD_CUSTOM_PATH_ANTIGRAVITY_CLI_REQUIRED_HOST_VERSION.version,
    ) &&
    versionAtLeast(
      removeCustomPathVersion,
      PROVIDERS_REMOVE_CUSTOM_PATH_ANTIGRAVITY_CLI_REQUIRED_HOST_VERSION.version,
    ) &&
    versionAtLeast(
      ensurePackVersion,
      PROVIDERS_ENSURE_PACK_ANTIGRAVITY_CLI_REQUIRED_HOST_VERSION.version,
    )
  );
}

/**
 * Why "Add custom path" is held for Antigravity on the current host, or null
 * when the `agy` CLI picker is active.
 */
export function antigravityCliCustomPathHeldReason(input: {
  readonly hostSupportsCliPicker: boolean;
  readonly isServerPackTable: boolean;
}): string | null {
  if (!input.hostSupportsCliPicker) {
    return `${PROVIDER_DISPLAY_NAMES.antigravity} runs only its own ACP server (\`agy_acp_server\`), not the \`agy\` CLI, so a custom CLI path isn't supported.`;
  }
  if (input.isServerPackTable) {
    return "Custom CLI paths aren't available on a team computer.";
  }
  return null;
}
