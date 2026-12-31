import { isValidCompatibilityEpoch } from "@traycer/protocol/framework/index";
import {
  isValidStoreFormatVersion,
  type HostStoreFormats,
} from "@traycer/protocol/host/store-formats";
import { CLI_ERROR_CODES, cliError } from "../runner/errors";
import type {
  HostPlatformAsset,
  HostVersionEntry,
  HostVersionsManifest,
} from "./types";

export interface ManifestParseWarning {
  readonly entryIndex: number;
  readonly entryLabel: string;
  readonly message: string;
}

export interface HostVersionsManifestParseResult {
  readonly manifest: HostVersionsManifest;
  readonly warnings: readonly ManifestParseWarning[];
}

// Legacy documents use schema 1; verified envelope payloads use schema 2.
// Both normalize to the existing manifest API after feed acceptance.

const SUPPORTED_SCHEMA_VERSION = 1;

const PLATFORM_KEYS = [
  "darwin-arm64",
  "darwin-x64",
  "linux-arm64",
  "linux-x64",
  "win32-arm64",
  "win32-x64",
] as const;

// Skip-and-warn parser: top-level field failures (schemaVersion,
// generatedAt, latest, versions array shape) still fail-closed.
// Individual `versions[i]` entries that fail validation produce a
// structured warning and are dropped from the returned manifest, so a
// single malformed future entry never soft-bricks every install path.
//
// `parseHostVersionsManifest` keeps the legacy signature returning a
// bare manifest and throwing on top-level shape failures. Use
// `parseHostVersionsManifestWithWarnings` from new call sites that
// want to surface the warnings.
export function parseHostVersionsManifestWithWarnings(
  raw: unknown,
  sourceLabel: string,
): HostVersionsManifestParseResult {
  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) {
    throw manifestInvalid(sourceLabel, "top-level value must be a JSON object");
  }
  const obj = raw as Record<string, unknown>;
  const schemaVersion = obj.schemaVersion;
  if (schemaVersion !== SUPPORTED_SCHEMA_VERSION && schemaVersion !== 2) {
    throw cliError({
      code: CLI_ERROR_CODES.REGISTRY_UNAVAILABLE,
      message: `host registry manifest at ${sourceLabel}: unsupported schemaVersion=${String(schemaVersion)} (expected 1 or 2); upgrade the Traycer CLI`,
      details: { sourceLabel, schemaVersion },
      exitCode: 1,
    });
  }
  if (typeof obj.generatedAt !== "string") {
    throw manifestInvalid(sourceLabel, "'generatedAt' must be an ISO string");
  }
  if (typeof obj.latest !== "string" || obj.latest.length === 0) {
    throw manifestInvalid(sourceLabel, "'latest' must be a non-empty string");
  }
  if (!Array.isArray(obj.versions)) {
    throw manifestInvalid(sourceLabel, "'versions' must be an array");
  }
  const versions: HostVersionEntry[] = [];
  const warnings: ManifestParseWarning[] = [];
  const seen = new Set<string>();
  for (let i = 0; i < obj.versions.length; i += 1) {
    const entryLabel = `${sourceLabel}.versions[${i}]`;
    let entry: HostVersionEntry;
    try {
      entry = parseVersionEntry(obj.versions[i], entryLabel);
    } catch (err) {
      warnings.push({
        entryIndex: i,
        entryLabel,
        message: err instanceof Error ? err.message : String(err),
      });
      continue;
    }
    if (seen.has(entry.version)) {
      warnings.push({
        entryIndex: i,
        entryLabel,
        message: `duplicate version entry '${entry.version}' - skipped`,
      });
      continue;
    }
    seen.add(entry.version);
    versions.push(entry);
  }
  // A missing latest target means a corrupt manifest. If we dropped the
  // target during parsing, prefer the first non-yanked entry in newest-first
  // order, then the first parsed entry. Fail if none remain.
  let effectiveLatest = obj.latest;
  if (!seen.has(obj.latest)) {
    const latestNamesADroppedEntry = obj.versions.some(
      (raw) =>
        raw !== null &&
        typeof raw === "object" &&
        !Array.isArray(raw) &&
        (raw as Record<string, unknown>).version === obj.latest,
    );
    if (!latestNamesADroppedEntry) {
      throw manifestInvalid(
        sourceLabel,
        `'latest=${obj.latest}' does not appear in versions[]`,
      );
    }
    const fallback = versions.find((v) => !v.yanked) ?? versions[0] ?? null;
    if (fallback === null) {
      throw manifestInvalid(
        sourceLabel,
        `'latest=${obj.latest}' names a dropped entry and no usable version entries remain`,
      );
    }
    warnings.push({
      entryIndex: -1,
      entryLabel: `${sourceLabel}.latest`,
      message: `'latest=${obj.latest}' names a version entry that failed to parse; falling back to '${fallback.version}' for 'install latest'`,
    });
    effectiveLatest = fallback.version;
  }
  return {
    manifest: {
      schemaVersion: SUPPORTED_SCHEMA_VERSION,
      generatedAt: obj.generatedAt,
      latest: effectiveLatest,
      versions,
    },
    warnings,
  };
}

export function parseHostVersionsManifest(
  raw: unknown,
  sourceLabel: string,
): HostVersionsManifest {
  return parseHostVersionsManifestWithWarnings(raw, sourceLabel).manifest;
}

function parseVersionEntry(
  raw: unknown,
  sourceLabel: string,
): HostVersionEntry {
  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) {
    throw manifestInvalid(sourceLabel, "version entry must be an object");
  }
  const obj = raw as Record<string, unknown>;
  if (typeof obj.version !== "string" || obj.version.length === 0) {
    throw manifestInvalid(sourceLabel, "'version' must be a non-empty string");
  }
  if (typeof obj.releasedAt !== "string") {
    throw manifestInvalid(sourceLabel, "'releasedAt' must be an ISO string");
  }
  if (typeof obj.releaseNotesUrl !== "string") {
    throw manifestInvalid(sourceLabel, "'releaseNotesUrl' must be a string");
  }
  if (typeof obj.yanked !== "boolean") {
    throw manifestInvalid(sourceLabel, "'yanked' must be a boolean");
  }
  const deprecationReason = parseNullableString(
    obj.deprecationReason,
    sourceLabel,
    "deprecationReason",
  );
  // resolveAsset refuses installs below this floor. The per-method
  // handshake still governs runtime compatibility.
  const requiredCliVersion = parseNullableString(
    obj.requiredCliVersion,
    sourceLabel,
    "requiredCliVersion",
  );
  // The host build's baked compatibility floor, recorded for RELEASE TOOLING -
  // nothing on the client acts on it (the host enforces its own floor at
  // connection time from its own bytes).
  // Older publishers can omit either field. Accept null or missing values
  // but reject malformed ones to avoid silently removing a floor.
  const minimumEpoch = parseNullableEpoch(obj.minimumEpoch, sourceLabel);
  // The downgrade check uses a fixed table for pre-1.3.0 store formats.
  const storeFormats = parseNullableStoreFormats(obj.storeFormats, sourceLabel);
  if (
    obj.platforms === null ||
    typeof obj.platforms !== "object" ||
    Array.isArray(obj.platforms)
  ) {
    throw manifestInvalid(sourceLabel, "'platforms' must be an object");
  }
  const platformsIn = obj.platforms as Record<string, unknown>;
  const platforms: Record<string, HostPlatformAsset> = {};
  for (const [key, value] of Object.entries(platformsIn)) {
    if (!(PLATFORM_KEYS as readonly string[]).includes(key)) {
      throw manifestInvalid(
        sourceLabel,
        `platform key '${key}' is not one of ${PLATFORM_KEYS.join("|")}`,
      );
    }
    platforms[key] = parsePlatformAsset(
      value,
      `${sourceLabel}.platforms.${key}`,
    );
  }
  return {
    version: obj.version,
    releasedAt: obj.releasedAt,
    releaseNotesUrl: obj.releaseNotesUrl,
    yanked: obj.yanked,
    deprecationReason,
    requiredCliVersion,
    minimumEpoch,
    storeFormats,
    platforms,
  };
}

function parseNullableStoreFormats(
  raw: unknown,
  sourceLabel: string,
): HostStoreFormats | null {
  if (raw === undefined || raw === null) return null;
  if (typeof raw !== "object" || Array.isArray(raw)) {
    throw manifestInvalid(
      sourceLabel,
      "'storeFormats' must be an object, null, or absent",
    );
  }
  const obj = raw as Record<string, unknown>;
  const chatDb = obj.chatDb;
  if (!isValidStoreFormatVersion(chatDb)) {
    throw manifestInvalid(
      sourceLabel,
      "'storeFormats.chatDb' must be a positive integer",
    );
  }
  return { chatDb };
}

function parseNullableEpoch(raw: unknown, sourceLabel: string): number | null {
  if (raw === undefined || raw === null) return null;
  if (typeof raw !== "number" || !isValidCompatibilityEpoch(raw)) {
    throw manifestInvalid(
      sourceLabel,
      "'minimumEpoch' must be a positive integer, null, or absent",
    );
  }
  return raw;
}

export function parsePlatformAsset(
  raw: unknown,
  sourceLabel: string,
): HostPlatformAsset {
  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) {
    throw manifestInvalid(sourceLabel, "platform asset must be an object");
  }
  const obj = raw as Record<string, unknown>;
  if (typeof obj.available !== "boolean") {
    throw manifestInvalid(sourceLabel, "'available' must be a boolean");
  }
  const unavailableReason = parseNullableString(
    obj.unavailableReason,
    sourceLabel,
    "unavailableReason",
  );
  if (obj.available) {
    // For an available asset, every artifact field must be present and
    // non-empty. We refuse to surface partial entries - the manifest
    // publisher is expected to mark the asset unavailable instead.
    if (typeof obj.url !== "string" || obj.url.length === 0) {
      throw manifestInvalid(
        sourceLabel,
        "'url' must be a non-empty string when available=true",
      );
    }
    if (
      typeof obj.sizeBytes !== "number" ||
      !Number.isFinite(obj.sizeBytes) ||
      obj.sizeBytes <= 0
    ) {
      throw manifestInvalid(
        sourceLabel,
        "'sizeBytes' must be a positive number when available=true",
      );
    }
    if (typeof obj.sha256 !== "string" || !/^[a-f0-9]{64}$/.test(obj.sha256)) {
      throw manifestInvalid(
        sourceLabel,
        "'sha256' must be a lowercase 64-char hex digest when available=true",
      );
    }
    if (typeof obj.signatureUrl !== "string" || obj.signatureUrl.length === 0) {
      throw manifestInvalid(
        sourceLabel,
        "'signatureUrl' must be a non-empty string when available=true",
      );
    }
    if (obj.signatureAlgorithm !== "minisign") {
      throw manifestInvalid(
        sourceLabel,
        "'signatureAlgorithm' must equal 'minisign'",
      );
    }
    if (typeof obj.publicKeyId !== "string" || obj.publicKeyId.length === 0) {
      throw manifestInvalid(
        sourceLabel,
        "'publicKeyId' must be a non-empty string when available=true",
      );
    }
    return {
      ...parseAssetOrigins(obj, sourceLabel),
      available: true,
      unavailableReason,
      url: obj.url,
      sizeBytes: obj.sizeBytes,
      sha256: obj.sha256,
      signatureUrl: obj.signatureUrl,
      signatureAlgorithm: "minisign",
      publicKeyId: obj.publicKeyId,
    };
  }
  // available=false: artifact fields are still surfaced but allowed to
  // be empty/zero so the manifest reader doesn't have to special-case.
  // Callers must check `available` before trying to download.
  return {
    available: false,
    unavailableReason,
    url: typeof obj.url === "string" ? obj.url : "",
    sizeBytes:
      typeof obj.sizeBytes === "number" && Number.isFinite(obj.sizeBytes)
        ? obj.sizeBytes
        : 0,
    sha256: typeof obj.sha256 === "string" ? obj.sha256 : "",
    signatureUrl: typeof obj.signatureUrl === "string" ? obj.signatureUrl : "",
    signatureAlgorithm: "minisign",
    publicKeyId: typeof obj.publicKeyId === "string" ? obj.publicKeyId : "",
  };
}

function parseNullableString(
  value: unknown,
  sourceLabel: string,
  fieldName: string,
): string | null {
  if (value === null) return null;
  if (typeof value === "string") return value;
  throw manifestInvalid(sourceLabel, `'${fieldName}' must be a string or null`);
}

function manifestInvalid(sourceLabel: string, detail: string): Error {
  return cliError({
    code: CLI_ERROR_CODES.REGISTRY_UNAVAILABLE,
    message: `host registry manifest at ${sourceLabel}: ${detail}`,
    details: { sourceLabel, detail },
    exitCode: 1,
  });
}

function parseAssetOrigins(
  obj: Record<string, unknown>,
  label: string,
): Pick<HostPlatformAsset, "mirrors" | "descriptorUrl"> {
  const origins: {
    mirrors?: { url: string; signatureUrl: string }[];
    descriptorUrl?: string;
  } = {};
  if (obj.descriptorUrl !== undefined) {
    if (typeof obj.descriptorUrl !== "string" || obj.descriptorUrl.length === 0)
      throw manifestInvalid(label, "invalid descriptorUrl");
    origins.descriptorUrl = obj.descriptorUrl;
  }
  if (obj.mirrors !== undefined) {
    if (!Array.isArray(obj.mirrors))
      throw manifestInvalid(label, "mirrors must be an array");
    origins.mirrors = obj.mirrors.map((mirror: unknown) => {
      if (
        mirror === null ||
        typeof mirror !== "object" ||
        !("url" in mirror) ||
        typeof mirror.url !== "string" ||
        mirror.url.length === 0 ||
        !("signatureUrl" in mirror) ||
        typeof mirror.signatureUrl !== "string" ||
        mirror.signatureUrl.length === 0
      )
        throw manifestInvalid(label, "invalid mirror");
      return { url: mirror.url, signatureUrl: mirror.signatureUrl };
    });
  }
  return origins;
}
