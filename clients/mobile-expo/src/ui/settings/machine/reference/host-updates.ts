import {
  dispatchAckReasonClosedStaleAttempt,
  baseDispatchAckReason,
} from "@traycer/protocol/config/host-update-ack-reason";
import type { StoredCliInstallManifest } from "@traycer/protocol/config/installation-records";
import type { SchemaVersion } from "@traycer/protocol/framework/versioned-rpc-types";
import type {
  HostAvailableManifest,
  HostIncludePreReleasesSource,
  HostUpdateCheckResponseV12,
  HostUpdateStoreFloorRefusal,
} from "@traycer/protocol/host/maintenance/index";
import {
  HOST_CLIENT_FLOOR_REASON_PREFIX,
  isHostClientFloorRefusedAsset,
} from "@traycer-clients/shared/host-version/client-floor-reason";
import {
  compareHostVersions,
  isStrictlyNewerHostVersion,
  isValidHostVersion,
} from "@traycer-clients/shared/host-version/compare-host-versions";
import {
  isCanonicalStableRelease,
  isSameReleaseLine,
} from "@traycer-clients/shared/host-version/release-line";
import {
  describeCliFloorRemedy,
  type CliFloorRemedy,
} from "@/components/settings/panels/host-overview-cli-floor-remedy";
import {
  describeCliShellFailure,
  type CliShellFailure,
  type OverviewDegradeReason,
} from "@/components/settings/panels/host-overview-model";
import {
  describeHostStoreFloorRpcRefusal,
  type HostStoreFormatRestriction,
} from "@/components/settings/panels/host-overview-store-formats";
import type { HostVersionRow } from "@/components/settings/panels/host-version-rows";
import { VERSION_LIST_PREVIEW } from "@/components/settings/panels/host-settings-panel-model";

// The pure half of the reference's `host-overview-updates-state.ts`, whose
// module also holds its data hooks and so cannot be loaded here.

export const CLI_FLOOR_RECHECK_MS = 30000;

export function comparisonBaseline(
  activationDebt: {
    readonly installedVersion: string;
  } | null,
  runningVersion: string | null,
): string | null {
  if (activationDebt !== null) return activationDebt.installedVersion;
  return runningVersion;
}

export function describeInstallRefusal(
  reason: string | null,
  storeFloor: HostUpdateStoreFloorRefusal | null,
  hostName: string,
): string | null {
  if (storeFloor !== null) return describeHostStoreFloorRpcRefusal(storeFloor);
  if (reason === "cli-too-old") {
    return "This device's Traycer CLI is too old to start the update. Update the CLI, then try again.";
  }
  if (reason === "setup-not-finished") {
    return describeSetupNotFinished(hostName);
  }
  if (reason === null) return null;
  return `${describeCliShellFailure("cli-failed", hostName)} (${reason})`;
}

export function visibleVersionRows(input: {
  readonly manifest: HostAvailableManifest | null;
  readonly installedVersion: string | null;
  readonly platformKey: string | null;
  readonly showAll: boolean;
  readonly supportsDowngrade: boolean;
  readonly storeRestrictionForVersion: (
    version: string,
  ) => HostStoreFormatRestriction | null;
}): readonly HostVersionRow[] {
  const { manifest } = input;
  if (manifest === null) return [];
  const entries = input.showAll
    ? manifest.versions
    : manifest.versions.slice(0, VERSION_LIST_PREVIEW);
  return entries.map((entry) => {
    const asset = platformAssetFor(entry.platforms, input.platformKey);
    const isInstalled = entry.version === input.installedVersion;
    const existingReason =
      assetUnavailableReason(asset) ??
      versionUnavailableReason(
        input.installedVersion,
        entry.version,
        input.supportsDowngrade,
      );
    const restriction =
      existingReason === null && !entry.yanked
        ? input.storeRestrictionForVersion(entry.version)
        : null;
    return {
      version: entry.version,
      releasedAt: entry.releasedAt,
      yanked: entry.yanked,
      isLatest: entry.version === manifest.latest,
      isInstalled,
      unavailableReason: existingReason ?? restriction?.reason ?? null,
      unavailableDetail: restriction?.detail ?? null,
      newerData: restriction?.kind === "blocked",
      storeFormatConfirmation: restriction?.confirmation ?? null,
    };
  });
}

export function offerableLatestVersion(
  candidate: SummaryUpdateCandidate | null,
): string | null {
  if (candidate === null || candidate.cliFloor !== null) return null;
  return candidate.version;
}

interface SummaryUpdateCandidate {
  readonly version: string;
  readonly cliFloor: CliFloor | null;
}

export function selectSummaryCandidate(input: {
  readonly manifest: HostAvailableManifest | null;
  readonly installedVersion: string | null;
  readonly platformKey: string | null;
  readonly source: HostIncludePreReleasesSource | null;
}): SummaryUpdateCandidate | null {
  const { manifest } = input;
  if (manifest === null) return null;
  for (const candidate of targetCandidates({
    manifest,
    installedVersion: input.installedVersion,
    source: input.source,
  })) {
    if (
      input.installedVersion !== null &&
      !latestIsStrictlyNewer(input.installedVersion, candidate)
    ) {
      continue;
    }
    const entry = manifest.versions.find(
      (version) => version.version === candidate,
    );
    if (entry === undefined || entry.yanked) continue;
    const asset = platformAssetFor(entry.platforms, input.platformKey);
    if (assetUnavailableReason(asset) === null) {
      return { version: candidate, cliFloor: null };
    }
    const cliFloor = readCliFloor(entry, input.platformKey);
    if (cliFloor !== null) return { version: candidate, cliFloor };
  }
  return null;
}

export function newerTargetVersion(input: {
  readonly manifest: HostAvailableManifest | null;
  readonly installedVersion: string | null;
  readonly source: HostIncludePreReleasesSource | null;
}): string | null {
  const { manifest, installedVersion } = input;
  if (manifest === null) return null;
  const candidates = targetCandidates({
    manifest,
    installedVersion,
    source: input.source,
  });
  if (installedVersion === null) return candidates[0] ?? null;
  return (
    candidates.find((candidate) =>
      latestIsStrictlyNewer(installedVersion, candidate),
    ) ?? null
  );
}

function targetCandidates(input: {
  readonly manifest: HostAvailableManifest;
  readonly installedVersion: string | null;
  readonly source: HostIncludePreReleasesSource | null;
}): readonly string[] {
  const installed = input.installedVersion;
  if (input.source !== "installed-rc" || installed === null) {
    return [input.manifest.latest];
  }
  const newer = input.manifest.versions
    .map((entry) => entry.version)
    .filter((version) => isStrictlyNewerHostVersion(version, installed));
  const newerStables = newer
    .filter((version) => isCanonicalStableRelease(version))
    .sort(compareNewestFirst);
  const laterOnLine = newer
    .filter(
      (version) =>
        !isCanonicalStableRelease(version) &&
        isSameReleaseLine(installed, version),
    )
    .sort(compareNewestFirst);
  return [...newerStables, ...laterOnLine];
}

export function strandedLineTarget(input: {
  readonly upToDate: boolean;
  readonly manifest: HostAvailableManifest | null;
  readonly installedVersion: string | null;
  readonly source: HostIncludePreReleasesSource | null;
}): string | null {
  if (!input.upToDate || input.source !== "installed-rc") return null;
  return newestNewerVersion(input.manifest, input.installedVersion);
}

export function resolveCheckboxState(
  override: boolean | undefined,
  effective: boolean | null,
): boolean {
  if (override !== undefined) return override;
  return effective ?? false;
}

function newestNewerVersion(
  manifest: HostAvailableManifest | null,
  installedVersion: string | null,
): string | null {
  if (manifest === null || installedVersion === null) return null;
  const newer = manifest.versions
    .map((entry) => entry.version)
    .filter((version) => isStrictlyNewerHostVersion(version, installedVersion))
    .sort(compareNewestFirst);
  return newer[0] ?? null;
}

function compareNewestFirst(a: string, b: string): number {
  if (isStrictlyNewerHostVersion(a, b)) return -1;
  if (isStrictlyNewerHostVersion(b, a)) return 1;
  return 0;
}

function latestIsStrictlyNewer(
  installedVersion: string,
  latest: string,
): boolean {
  const comparison = compareHostVersions(installedVersion, latest);
  return comparison.comparable && comparison.ordering === "less";
}

export function versionSupportsDowngrade(
  version: SchemaVersion | null,
): boolean {
  if (version === null) return false;
  return version.major > 1 || (version.major === 1 && version.minor >= 2);
}

export function versionSupportsStoreFloor(
  version: SchemaVersion | null,
): boolean {
  if (version === null) return false;
  return version.major > 1 || (version.major === 1 && version.minor >= 3);
}

function versionUnavailableReason(
  installedVersion: string | null,
  rowVersion: string,
  supportsDowngrade: boolean,
): string | null {
  if (installedVersion === null || installedVersion === rowVersion) return null;
  const comparison = compareHostVersions(installedVersion, rowVersion);
  if (!comparison.comparable) return null;
  if (comparison.ordering === "equal") {
    return `Another build of v${installedVersion} is installed. To install v${rowVersion} over it, run: traycer host update --version ${rowVersion} --allow-downgrade`;
  }
  if (comparison.ordering === "greater" && !supportsDowngrade) {
    return "Update this host to a release that supports downgrades from Settings.";
  }
  return null;
}

function platformAssetFor(
  platforms: HostAvailableManifest["versions"][number]["platforms"],
  platformKey: string | null,
): PlatformAsset | null {
  const keys = Object.keys(platforms);
  if (keys.length === 1) {
    return soleKeyBelongsToHost(keys[0], platformKey)
      ? (platforms[keys[0]] ?? null)
      : null;
  }
  if (platformKey === null) return null;
  if (platformKey in platforms) return platforms[platformKey] ?? null;
  const prefixed = keys.filter((key) => key.startsWith(`${platformKey}-`));
  if (prefixed.length === 1) return platforms[prefixed[0]] ?? null;
  return null;
}

function soleKeyBelongsToHost(
  soleKey: string,
  platformKey: string | null,
): boolean {
  if (platformKey === null) return true;
  if (soleKey === platformKey) return true;
  if (soleKey.startsWith(`${platformKey}-`)) return true;
  return platformKey === "win32-arm64" && soleKey === "win32-x64";
}

type PlatformAsset =
  HostAvailableManifest["versions"][number]["platforms"][string];

interface CliFloor {
  readonly requiredCliVersion: string | null;
  readonly repairable: boolean;
}

export interface ForceUpdateRefusal {
  readonly version: string;
  readonly text: string;
  readonly checkDataUpdatedAt: number;
}

export function deriveCliFloorAndForceGate(input: {
  readonly manifest: HostAvailableManifest | null;
  readonly summaryCandidate: SummaryUpdateCandidate | null;
  readonly stagedVersion: string | null;
  readonly platformKey: string | null;
  readonly cliManifest: StoredCliInstallManifest | null;
  readonly hostName: string;
}): {
  readonly cliFloor: CliFloor | null;
  readonly stagedEntryOfferable: boolean;
  readonly remedy: CliFloorRemedy | null;
} {
  const cliFloor = input.summaryCandidate?.cliFloor ?? null;
  return {
    cliFloor,
    stagedEntryOfferable:
      input.stagedVersion !== null &&
      describeForceUpdateRefusal({
        manifest: input.manifest,
        version: input.stagedVersion,
        platformKey: input.platformKey,
        hostName: input.hostName,
      }) === null,
    remedy:
      cliFloor === null
        ? null
        : describeCliFloorRemedy({
            isLocalMachine: false,
            platform: input.platformKey,
            cliSource: input.cliManifest?.source ?? null,
            cliBinaryPath: input.cliManifest?.binaryPath ?? null,
            cliVersion: input.cliManifest?.version ?? null,
            requiredCliVersion: cliFloor.requiredCliVersion,
            desktopUpdate: null,
            hostName: input.hostName,
          }),
  };
}

export function readCliFloorForVersion(
  manifest: HostAvailableManifest | null,
  platformKey: string | null,
  version: string | null,
): CliFloor | null {
  if (version === null) return null;
  return readCliFloor(
    manifest?.versions.find((entry) => entry.version === version),
    platformKey,
  );
}

function readCliFloor(
  entry: HostAvailableManifest["versions"][number] | undefined,
  platformKey: string | null,
): CliFloor | null {
  if (entry === undefined) return null;
  const asset = platformAssetFor(entry.platforms, platformKey);
  if (!isHostClientFloorRefusedAsset(asset)) return null;
  const reasonVersion = asset?.unavailableReason
    ?.slice(HOST_CLIENT_FLOOR_REASON_PREFIX.length)
    .match(/^(\S+) or newer\b/)?.[1];
  const requiredCliVersion = entry.requiredCliVersion ?? reasonVersion ?? null;
  return {
    requiredCliVersion,
    repairable:
      requiredCliVersion === null || isValidHostVersion(requiredCliVersion),
  };
}

export function describeForceUpdateRefusal(input: {
  readonly manifest: HostAvailableManifest | null;
  readonly version: string;
  readonly platformKey: string | null;
  readonly hostName: string;
}): string | null {
  const entry = input.manifest?.versions.find(
    (candidate) => candidate.version === input.version,
  );
  if (entry === undefined) {
    return `Traycer couldn't verify that v${input.version} can be installed on ${input.hostName}. Select Check now and try again.`;
  }
  if (entry.yanked) {
    return `v${input.version} has been withdrawn and can't be installed on ${input.hostName}. Select Check now for the current catalog.`;
  }
  if (platformAssetFor(entry.platforms, input.platformKey) === null) {
    return `Traycer couldn't verify that v${input.version} can be installed on ${input.hostName}. Select Check now and try again.`;
  }
  const declaredFloor = entry.requiredCliVersion;
  if (declaredFloor !== null && !isValidHostVersion(declaredFloor)) {
    return `Traycer couldn't verify the command-line tools version v${input.version} needs on ${input.hostName}: its catalog entry declares a requirement this page cannot read.`;
  }
  const floor = readCliFloor(entry, input.platformKey);
  if (floor !== null) {
    return floor.repairable && floor.requiredCliVersion !== null
      ? `v${input.version} needs Traycer CLI ${floor.requiredCliVersion} or newer on ${input.hostName}. Update the command-line tools first.`
      : `Traycer couldn't verify that v${input.version} can be installed on ${input.hostName}. Select Check now and try again.`;
  }
  return null;
}

interface ForceRefusalEvidence {
  readonly refusal: ForceUpdateRefusal | null;
  readonly manifest: HostAvailableManifest | null;
  readonly checkDataUpdatedAt: number;
  readonly checkSucceeded: boolean;
  readonly checkIsPlaceholderData: boolean;
  readonly platformKey: string | null;
  readonly hostName: string;
}

export function checkRefutesForceRefusal(input: ForceRefusalEvidence): boolean {
  return (
    input.refusal !== null &&
    input.checkSucceeded &&
    !input.checkIsPlaceholderData &&
    input.manifest !== null &&
    input.checkDataUpdatedAt > input.refusal.checkDataUpdatedAt &&
    describeForceUpdateRefusal({
      manifest: input.manifest,
      version: input.refusal.version,
      platformKey: input.platformKey,
      hostName: input.hostName,
    }) === null
  );
}

export function describeUpdateFailure(input: {
  readonly refusal: ForceUpdateRefusal | null;
  readonly manifest: HostAvailableManifest | null;
  readonly platformKey: string | null;
  readonly failure: CliShellFailure | null;
  readonly hostName: string;
}): string | null {
  if (
    input.refusal !== null &&
    describeForceUpdateRefusal({
      manifest: input.manifest,
      version: input.refusal.version,
      platformKey: input.platformKey,
      hostName: input.hostName,
    }) !== null
  ) {
    return input.refusal.text;
  }
  return input.failure === null
    ? null
    : describeCliShellFailure(input.failure, input.hostName);
}

function assetUnavailableReason(asset: PlatformAsset | null): string | null {
  if (asset === null) return "No asset for this platform.";
  if (asset.available) return null;
  const reason = asset.unavailableReason?.trim();
  return reason === undefined || reason.length === 0
    ? "Unavailable on this platform."
    : reason;
}

export function floorRecheckArmed(input: {
  readonly enabled: boolean;
  readonly degrade: OverviewDegradeReason | null;
  readonly cliFloor: CliFloor | null;
}): boolean {
  return (
    input.enabled &&
    input.degrade === null &&
    input.cliFloor !== null &&
    input.cliFloor.repairable
  );
}

export function resolveRegionDegrade(input: {
  readonly installDiscovered: OverviewDegradeReason | null;
  readonly checkSticky: OverviewDegradeReason | null;
  readonly checkDegrade: OverviewDegradeReason | null;
  readonly installDegrade: OverviewDegradeReason | null;
}): OverviewDegradeReason | null {
  return (
    input.installDiscovered ??
    input.checkSticky ??
    input.checkDegrade ??
    input.installDegrade
  );
}

export function stickyDegradeFor(
  outcome: CliShellFailure | "externally-managed",
): OverviewDegradeReason | null {
  if (outcome === "cli-unavailable") return "cli-unavailable";
  if (outcome === "externally-managed") return "externally-managed";
  return null;
}

export const CLI_TOO_OLD_MESSAGE =
  "This computer's Traycer CLI is too old to resume the update. Update the CLI, then try again.";

export function describeSetupNotFinished(hostName: string): string {
  return `${hostName} is still being set up, so the update can't start yet. Try again when it's ready.`;
}

export function describeIndeterminateDispatch(
  reason: string | null,
  hostName: string,
): string {
  const base = reason === null ? null : baseDispatchAckReason(reason);
  if (base === "nothing-to-do") {
    return withStaleClosure(`${hostName} is already up to date.`, reason);
  }
  if (base === "recovered-complete") return "The last update already finished.";
  if (base === "recovered-failed") return "The last update failed.";
  if (base === "refused-attempt-moved") {
    return withStaleClosure(
      `The update moved on while you were deciding, so ${hostName} did not act on it. Re-read the confirmation and confirm again.`,
      reason,
    );
  }
  if (base === "refused-attempt-gone" || base === "refused-install-changed") {
    return withStaleClosure(
      "The host changed while the update was being prepared. Try again.",
      reason,
    );
  }
  if (base === "refused-unverifiable") {
    return withStaleClosure(
      `${hostName} could not verify this request against the update record, so nothing was started.`,
      reason,
    );
  }
  return reason === null
    ? `Couldn't confirm the update started on ${hostName}. Watching for progress.`
    : `Couldn't confirm the update started on ${hostName}: ${reason}. Watching for progress.`;
}

function withStaleClosure(sentence: string, reason: string | null): string {
  if (reason === null || !dispatchAckReasonClosedStaleAttempt(reason)) {
    return sentence;
  }
  return `${sentence} An interrupted update record was also cleaned up.`;
}

export type HostOverviewAnswerKind =
  | "restart-to-finish"
  | "needs-cli"
  | "checking"
  | "unreachable"
  | "check-failed"
  | "latest"
  | "stranded"
  | "not-installable"
  | "available";

interface CheckStateAnswer {
  readonly text: string;
  readonly kind: HostOverviewAnswerKind;
}

export function describeCheckState(input: {
  readonly manifest: HostAvailableManifest | null;
  readonly unreachable: boolean;
  readonly checkFailed: boolean;
  readonly hostName: string;
  readonly upToDate: boolean;
  readonly activationDebt: {
    readonly installedVersion: string;
    readonly live: boolean;
  } | null;
  readonly remedy: CliFloorRemedy | null;
  readonly offerable: boolean;
  readonly targetVersion: string | null;
  readonly strandedOnLine: string | null;
  readonly installedVersion: string | null;
}): CheckStateAnswer {
  if (input.activationDebt !== null) {
    return {
      text: input.activationDebt.live
        ? `v${input.activationDebt.installedVersion} is installed — restart host to finish.`
        : `v${input.activationDebt.installedVersion} is installed (last known) — restart host to finish.`,
      kind: "restart-to-finish",
    };
  }
  if (input.remedy !== null) {
    return { text: input.remedy.sentence, kind: "needs-cli" };
  }
  if (input.unreachable) {
    return {
      text: `Couldn't ask ${input.hostName} which versions it can install.`,
      kind: "unreachable",
    };
  }
  if (input.checkFailed) {
    return {
      text: `Couldn't check for updates on ${input.hostName}.`,
      kind: "check-failed",
    };
  }
  if (input.manifest === null) {
    return { text: "Checking for updates…", kind: "checking" };
  }
  if (input.upToDate) {
    if (input.strandedOnLine !== null && input.installedVersion !== null) {
      return {
        text: `v${input.strandedOnLine} is a release candidate on another release line, so ${input.installedVersion} won't update to it automatically. Pick it from the versions below to move.`,
        kind: "stranded",
      };
    }
    return { text: "This host is running the latest version.", kind: "latest" };
  }
  const target = input.targetVersion;
  if (target === null) {
    return { text: "This host is running the latest version.", kind: "latest" };
  }
  if (!input.offerable) {
    return {
      text: `v${target} is available, but ${input.hostName} can't install it.`,
      kind: "not-installable",
    };
  }
  return { text: `v${target} is available.`, kind: "available" };
}

export function describeIncludePreReleasesSource(
  source: HostIncludePreReleasesSource | null,
  installedVersion: string | null,
): string | null {
  if (source !== "installed-rc") return null;
  return installedVersion === null
    ? "This host is on a release candidate, so its own line is listed."
    : `This host is on ${installedVersion}, so its own release-candidate line is listed.`;
}

export function readCheckResponse(
  response: HostUpdateCheckResponseV12 | null,
): {
  readonly manifest: HostAvailableManifest | null;
  readonly sticky: OverviewDegradeReason | null;
  readonly transient: CliShellFailure | null;
  readonly effectiveIncludePreReleases: boolean | null;
  readonly source: HostIncludePreReleasesSource | null;
} {
  if (response === null) {
    return {
      manifest: null,
      sticky: null,
      transient: null,
      effectiveIncludePreReleases: null,
      source: null,
    };
  }
  if (response.outcome === "ok") {
    return {
      manifest: response.manifest,
      sticky: null,
      transient: null,
      effectiveIncludePreReleases: response.effectiveIncludePreReleases,
      source: response.includePreReleasesSource,
    };
  }
  const sticky = stickyDegradeFor(response.outcome);
  if (sticky !== null) {
    return {
      manifest: null,
      sticky,
      transient: null,
      effectiveIncludePreReleases: null,
      source: null,
    };
  }
  return {
    manifest: null,
    sticky: null,
    transient: response.outcome,
    effectiveIncludePreReleases: null,
    source: null,
  };
}
