import {
  PROVIDER_DISPLAY_NAMES,
  type ProviderId,
  type ProviderManagedInstallErrorReason,
  type ProviderManagedVersions,
  type ProviderManagedVersionsUnavailable,
  type ProviderPackRefreshOutcome,
  type ProviderPackVersion,
  type ProviderPackVersionCertification,
  type ProviderPackVersionInstallState,
  type ProviderPackVersionUnusableReason,
  type ProvidersInstallPackVersionResult,
  type ProvidersRefreshPackDiscoveryResult,
  type ProvidersRemovePackVersionResult,
  type ProvidersUsePackVersionResult,
} from "@traycer/protocol/host/provider-schemas";
import { compareHostVersions } from "@traycer-clients/shared/host-version/compare-host-versions";

export function providerDisplayName(providerId: ProviderId): string {
  return PROVIDER_DISPLAY_NAMES[providerId];
}

/**
 * "Shared by OpenCode, Traycer, OpenRouter" — the other providers on this
 * pack, excluding the row the user opened from (already on `sharedWithProviders`).
 */
export function formatSharedWithProvidersLine(
  sharedWithProviders: readonly ProviderId[],
): string | null {
  if (sharedWithProviders.length === 0) return null;
  const names = sharedWithProviders.map(providerDisplayName);
  if (names.length === 1) return `Shared by ${names[0]}`;
  if (names.length === 2) return `Shared by ${names[0]} and ${names[1]}`;
  const head = names.slice(0, -1).join(", ");
  const tail = names[names.length - 1];
  return `Shared by ${head}, and ${tail}`;
}

export type VersionDownloadEligibility =
  | { readonly allowed: true }
  | { readonly allowed: false; readonly reason: string };

/**
 * Error rows share the Retry allow-list: non-retryable errors must not be
 * relabelled as an enabled Download.
 */
export function versionDownloadEligibility(
  version: ProviderPackVersion,
): VersionDownloadEligibility {
  switch (version.certification) {
    case "yanked":
      return {
        allowed: false,
        reason: "Withdrawn by the publisher — not available for download",
      };
    case "below-security-floor":
      return {
        allowed: false,
        reason: "Below the publisher's security minimum — cannot download",
      };
    case "host-ineligible":
      return {
        allowed: false,
        reason: "This Traycer release cannot run this version",
      };
    case "uncertified":
      return {
        allowed: false,
        reason: "No longer published — not available for re-download",
      };
    case "eligible":
      break;
  }

  switch (version.installState.status) {
    case "installed":
      return { allowed: false, reason: "Already installed" };
    case "downloading":
      return { allowed: false, reason: "Download in progress" };
    case "unusable":
      if (version.installState.reason === "condemned") {
        return {
          allowed: false,
          reason: "Install failed permanently on this computer",
        };
      }
      // quarantined / corrupt / unverified — still may re-fetch once cleared.
      return { allowed: true };
    case "absent":
      return { allowed: true };
    case "error":
      // Same default-deny allow-list as Retry. Non-retryable reasons must not
      // surface as an enabled Download under a different label.
      if (versionErrorIsRetryable(version.installState)) {
        return { allowed: true };
      }
      return {
        allowed: false,
        reason: nonRetryableErrorDownloadReason(version.installState.reason),
      };
  }
}

/**
 * Whether the row should show any install-fetch button (Download or Retry).
 * Single composition point so the panel cannot re-offer a forbidden retry as
 * Download.
 */
export function versionShowsInstallFetchAction(
  version: ProviderPackVersion,
): boolean {
  if (!versionDownloadEligibility(version).allowed) return false;
  const status = version.installState.status;
  if (status === "absent") return true;
  if (status === "error") return versionErrorIsRetryable(version.installState);
  if (status === "unusable") {
    return version.installState.reason !== "condemned";
  }
  return false;
}

export function versionInstallFetchLabel(
  version: ProviderPackVersion,
): "Download" | "Retry" {
  if (
    version.installState.status === "error" &&
    versionErrorIsRetryable(version.installState)
  ) {
    return "Retry";
  }
  return "Download";
}

export type VersionUseEligibility =
  | { readonly allowed: true }
  | { readonly allowed: false; readonly reason: string };

/**
 * Use is disabled for the current version, for rows not installed yet, and
 * for the signed positive refusals (`below-security-floor` /
 * `host-ineligible`). Nothing else gates it — a below-baseline version that
 * certifies eligible is selectable, as are installed copies marked
 * yanked or uncertified.
 */
export function versionUseEligibility(
  version: ProviderPackVersion,
): VersionUseEligibility {
  if (version.current) {
    return { allowed: false, reason: "Already current" };
  }
  if (version.installState.status !== "installed") {
    return { allowed: false, reason: "Install this version first" };
  }
  if (
    version.certification === "below-security-floor" ||
    version.certification === "host-ineligible"
  ) {
    return {
      allowed: false,
      reason: certificationBlockReason(version.certification),
    };
  }
  return { allowed: true };
}

/**
 * Use on an environment page selects the environment's pin and writes nothing
 * to the viewed computer, so the computer's own `current` and its install
 * state play no part. A computer that does not hold the pinned version
 * downloads it when the environment's setting reaches it, so a version the
 * publisher withdrew or no longer publishes, which no computer lacking it can
 * fetch, is not offered, and a signed refusal is withheld as on the
 * computer's own page.
 */
export function environmentPinUseEligibility(
  version: ProviderPackVersion,
  selected: boolean,
): VersionUseEligibility {
  if (selected) return { allowed: false, reason: "Already selected" };
  const withheld = certificationMetaLine(version.certification);
  if (withheld !== null) return { allowed: false, reason: withheld };
  return { allowed: true };
}

export type VersionDeleteEligibility =
  | { readonly allowed: true }
  | { readonly allowed: false; readonly reason: string };

/**
 * The quarantine arm mirrors a positive host rule rather than guessing: the
 * remove RPC reserves a quarantined directory as evidence of a failed
 * verification and answers `quarantine-reserved`. Offering the button anyway
 * means offering an action solely to refuse it, and the row already has a
 * better place to say why. The host stays the authority - a stale client can
 * still ask, and still gets the typed refusal.
 */
export function versionDeleteEligibility(
  version: ProviderPackVersion,
): VersionDeleteEligibility {
  if (version.current) {
    return { allowed: false, reason: "Switch to another version first" };
  }
  if (
    version.installState.status !== "installed" &&
    version.installState.status !== "unusable"
  ) {
    return { allowed: false, reason: "Not installed" };
  }
  if (
    version.installState.status === "unusable" &&
    version.installState.reason === "quarantined"
  ) {
    // Same sentence `removeResultUserMessage` gives for the refusal this
    // pre-empts, so the disabled reason and the refusal cannot drift apart.
    return {
      allowed: false,
      reason: "Held by quarantine after a failed verification",
    };
  }
  return { allowed: true };
}

/**
 * Whether the row shows a Delete control at all — enabled, or disabled with a
 * reason.
 *
 * The test is "does this version have bytes on disk", which is exactly when
 * asking to delete it is a meaningful request. A row with nothing on disk gets
 * no control: there is nothing to remove and nothing to explain. A row that HAS
 * bytes but may not drop them — the current version, a quarantined copy — gets
 * a disabled one carrying {@link versionDeleteEligibility}'s reason.
 */
export function versionShowsDeleteAction(
  version: ProviderPackVersion,
): boolean {
  return (
    version.installState.status === "installed" ||
    version.installState.status === "unusable"
  );
}

/**
 * The ONE chip a version row may wear, or none.
 *
 * Use a muted Unpublished chip. An installed copy can still work, but
 * once deleted it cannot be downloaded again.
 *
 * Priority is by consequence: what you are RUNNING, then what you cannot use,
 * then what you cannot get back, then what we merely suggest. `uncertified`
 * therefore outranks `recommended` — a version can be both, and of the two
 * only one of them changes what happens when you press delete.
 *
 * On a `current` row the chip is `Current` and the unpublished state goes
 * unsaid. That costs nothing: delete is disabled for the current version, so
 * the reversibility the chip exists to warn about is not in question there.
 */
export type VersionRowChip = {
  readonly label: string;
  readonly tone: "current" | "blocked" | "unpublished" | "recommended";
};

/**
 * Whether the signed certification BLOCKS this version, as opposed to merely
 * annotating it.
 *
 * One predicate, two consumers: the row's blocked chip and the row's dimming.
 * Keep both in sync. An uncertified copy can remain usable after the
 * channel stops listing it.
 */
export function isBlockingCertification(
  certification: ProviderPackVersionCertification,
): boolean {
  return (
    certification === "yanked" ||
    certification === "below-security-floor" ||
    certification === "host-ineligible"
  );
}

export function versionRowChip(
  version: ProviderPackVersion,
): VersionRowChip | null {
  if (version.current) return { label: "Current", tone: "current" };
  if (isBlockingCertification(version.certification)) {
    const label = certificationBadgeLabel(version.certification);
    if (label !== null) return { label, tone: "blocked" };
  }
  if (version.certification === "uncertified") {
    // Shorter than `certificationBadgeLabel`'s "No longer published": a chip
    // sits inline beside the version it annotates, where three words crowd the
    // number. The longer sentence is still what the WITHDRAWN family says,
    // because those are refusals and deserve the room.
    return { label: "Unpublished", tone: "unpublished" };
  }
  if (version.recommended) return { label: "Recommended", tone: "recommended" };
  return null;
}

export function certificationBadgeLabel(
  certification: ProviderPackVersionCertification,
): string | null {
  switch (certification) {
    case "yanked":
      return "Withdrawn";
    case "uncertified":
      return "No longer published";
    case "below-security-floor":
      return "Below security minimum";
    case "host-ineligible":
      return "Not supported on this host";
    case "eligible":
      return null;
  }
}

export function unusableReasonLabel(
  reason: ProviderPackVersionUnusableReason,
): string {
  switch (reason) {
    case "condemned":
      return "Install failed permanently on this computer";
    case "quarantined":
      return "Quarantined after a failed verification";
    case "corrupt":
      return "Installed copy is corrupt";
    case "unverified":
      // Indeterminate — must not read as damage.
      return "Could not verify this install (not necessarily damaged)";
  }
}

export function installErrorReasonLabel(
  reason: ProviderManagedInstallErrorReason,
): string {
  switch (reason) {
    case "disk-full":
      return "Not enough disk space to install";
    case "network":
      return "Download failed — network error";
    case "verification":
      return "Downloaded bytes failed verification";
    case "live-owner-stalled":
      return "Another process was downloading this and stalled";
    case "unknown":
      return "Install failed";
    case "unrepairable":
      return "This install cannot be repaired on this computer";
    case "trust-unavailable":
      return "Trust is unavailable on this host";
    case "local-storage-mismatch":
      return "The local copy does not match the published version";
  }
}

/**
 * The one sentence a row owes about its OWN health, or null when it is fine.
 *
 * Explain failures inline when controls alone leave the reason unclear.
 *
 *  - a `condemned` install offers no Download (correctly — it cannot be
 *    repaired) and no Use, so without a sentence it is a version with a delete
 *    button and no explanation of why it has nothing else;
 *  - an `error` row offers `Retry` only when the reason is retryable, so the
 *    non-retryable half is silent for the same reason;
 *  - an `unverified` install offers Download instead of Use, which without a
 *    sentence just looks like an installed version whose Use button is missing.
 *
 * Keep healthy rows compact and failures visible without hovering.
 *
 * `quarantined` is deliberately included even though its bytes are intact: the
 * disabled Delete's tooltip says the same thing, and a tooltip is not where a
 * row should first admit it is being held.
 *
 * The CURRENT row is the one other place a blocking fact has nowhere to go.
 * `versionRowChip` gives `Current` the chip slot unconditionally — the version
 * in use has to be identifiable before anything else — so a current version
 * that is later withdrawn, dropped below the security floor, or outgrown by
 * this Traycer release needs an inline explanation when the chip cannot
 * show the reason. Non-current blocked rows already have that chip.
 */
export function versionTroubleLine(
  version: ProviderPackVersion,
): string | null {
  if (version.installState.status === "unusable") {
    return unusableReasonLabel(version.installState.reason);
  }
  if (version.installState.status === "error") {
    // The typed reason ONLY. `installState.message` is documented as the
    // underlying operator-facing detail and can carry raw filesystem or
    // network text; it must never reach this surface.
    return installErrorReasonLabel(version.installState.reason);
  }
  if (version.current && isBlockingCertification(version.certification)) {
    return certificationMetaLine(version.certification);
  }
  return null;
}

export function certificationMetaLine(
  certification: ProviderPackVersionCertification,
): string | null {
  switch (certification) {
    case "yanked":
      return "Withdrawn by publisher";
    case "uncertified":
      // Do not claim "still usable" — install-state is a separate axis.
      return "No longer published · remains on disk";
    case "below-security-floor":
      return "Below the publisher's security minimum";
    case "host-ineligible":
      return "This Traycer release cannot drive this version";
    case "eligible":
      return null;
  }
}

/**
 * Typed on the protocol union rather than `string`: a `ReadonlySet<string>`
 * accepts a member the wire no longer has, and the miss is silent - the button
 * simply stops appearing for a reason it should serve. The union makes a
 * renamed or removed reason a compile error here.
 */
const VERSION_MANAGER_RETRYABLE_ERROR_REASONS: ReadonlySet<ProviderManagedInstallErrorReason> =
  new Set<ProviderManagedInstallErrorReason>([
    "disk-full",
    "network",
    "verification",
    "live-owner-stalled",
    "unknown",
  ]);

export function versionErrorIsRetryable(
  installState: ProviderPackVersionInstallState,
): boolean {
  if (installState.status !== "error") return false;
  return VERSION_MANAGER_RETRYABLE_ERROR_REASONS.has(installState.reason);
}

export function removeResultUserMessage(
  result: Extract<ProvidersRemovePackVersionResult, { ok: false }>,
): string {
  switch (result.code) {
    case "is-current":
      return result.detail ?? "Switch to another version first";
    case "holder-reserved":
      return (
        result.detail ??
        "In use by a running session — it will be free when that session ends"
      );
    case "quarantine-reserved":
      return result.detail ?? "Held by quarantine after a failed verification";
    case "deferred-locked":
      // Not a failure — queued for boot GC.
      return result.detail ?? "Removes when no longer in use";
  }
}

/**
 * Primary user copy for a typed install-pack-version refusal.
 * Exhaustive over the protocol enum — hard policy must not read as "try again
 * later." `detail` is operator-facing only; never the primary sentence.
 */
export function installPackVersionRefusalMessage(
  code: Extract<ProvidersInstallPackVersionResult, { ok: false }>["code"],
): string {
  switch (code) {
    case "condemned":
      return "Install failed permanently on this computer";
    case "unfetchable":
      return "This version is not in the current channel — reconnect or refresh to download it";
    case "invalid-version":
      return "This is not a valid version string";
    case "below-security-floor":
      return "Below the publisher's security minimum — cannot download";
    case "host-ineligible":
      return "This Traycer release cannot run this version";
    case "yanked":
      return "Withdrawn by the publisher — not available for download";
  }
}

/**
 * Primary user copy for a typed use-pack-version (Use / pin) refusal.
 * Exhaustive over the protocol enum. Hard policy codes must not invite retry
 * or say "withdrawn" (yanked/uncertified installed copies remain selectable
 * under D8 — these two refusals are signed positive ineligibility only).
 * `detail` is operator-facing only.
 */
export function packVersionUseRefusalMessage(
  result: Extract<ProvidersUsePackVersionResult, { ok: false }>,
): string {
  switch (result.code) {
    case "macos-ineligible":
      return `Needs macOS ${result.requiredMacos} or later. This Mac runs macOS ${result.runningMacos}.`;
    case "verification-failed":
      return "Could not verify this install before switching — your choice was not saved";
    case "below-security-floor":
      return "Below the publisher's security minimum — cannot select";
    case "host-ineligible":
      return "This Traycer release cannot run this version";
  }
}

export type PackDiscoveryCheckNotice = {
  readonly kind: "info" | "error";
  readonly message: string;
};

/**
 * What the footer says about a completed check, from the wire outcome.
 *
 * `moved` is deliberately NEUTRAL. It means this host's target knowledge
 * changed, which the host also reports for the first population of a
 * never-derived pack and for a sibling host's pin move on a head identical to
 * the one already running - so "found a new version" would be a claim this
 * value cannot support. The `updateAvailable` banner and the version rows,
 * refetched from `providers.list` on success, are the only things on this
 * surface that say a newer version exists.
 *
 * `unchanged` is NEUTRAL for the mirror-image reason, and this is the one that
 * is easy to get wrong twice. It means the registry's head did not move - NOT
 * that nothing newer exists. A pack pinned to an older version has
 * `updateAvailable` populated and its head perfectly still, so "Up to date."
 * would render directly under a visible banner naming the version you do not
 * have. `unchanged` is also what a never-published pack reads as. So the copy
 * reports what the CHECK did and lets the banner speak for the versions; do
 * not "improve" it back into a verdict about being current.
 *
 * The two failures are not interchangeable and do not share a sentence.
 * `unreachable` leaves knowledge in place, so it invites a retry; `unusable`
 * means the answer could not be trusted and the pack's update knowledge was
 * CLEARED, which the copy has to admit rather than hide behind "try again".
 */
export function packDiscoveryCheckOutcomeNotice(
  outcome: ProviderPackRefreshOutcome,
): PackDiscoveryCheckNotice {
  switch (outcome) {
    case "moved":
      return { kind: "info", message: "Checked the registry." };
    case "unchanged":
      return { kind: "info", message: "No changes found." };
    case "unreachable":
      return {
        kind: "error",
        message: "Couldn't reach the registry. Try again later.",
      };
    case "unusable":
      return {
        kind: "error",
        message:
          "The registry's answer couldn't be trusted. This pack's update knowledge was cleared until the next successful check.",
      };
  }
}

/**
 * Primary user copy for a typed refresh-pack-discovery refusal.
 *
 * Exhaustive over the protocol enum. Neither code invites a retry, because
 * neither clears on its own: `discovery-unavailable` is a property of the host
 * (no discovery machinery to run), and `pack-disabled` names an action the user
 * has to take first. `detail` is operator-facing only, same rule as every other
 * typed refusal in this file.
 */
export function refreshPackDiscoveryRefusalMessage(
  code: Extract<ProvidersRefreshPackDiscoveryResult, { ok: false }>["code"],
): string {
  switch (code) {
    case "discovery-unavailable":
      return "Update checks aren't available on this host right now.";
    case "pack-disabled":
      return "Enable this provider to check for updates.";
  }
}

/**
 * Whether the update-available banner may offer Download for this version.
 * Fail closed when the durable head version is not in `available` (offline /
 * expired knowledge): a missing row is not permission to download.
 */
export function updateBannerDownloadEligibility(
  available: readonly ProviderPackVersion[],
  version: string,
): VersionDownloadEligibility {
  const row = available.find((entry) => entry.version === version);
  if (row === undefined) {
    return {
      allowed: false,
      reason:
        "Can't confirm this version is fetchable — reconnect to download updates",
    };
  }
  return versionDownloadEligibility(row);
}

export function findRecommendedVersion(
  managed: ProviderManagedVersions,
): string | null {
  const recommended = managed.available.find((row) => row.recommended);
  return recommended?.version ?? null;
}

/**
 * Newest-first SemVer order via the shared host-version authority.
 * Equal precedence (incl. build-metadata-only differences) ties break by
 * version string for a stable UI order.
 */
export function comparePackVersionsDescending(
  left: string,
  right: string,
): number {
  const result = compareHostVersions(left, right);
  if (result.comparable) {
    if (result.ordering === "greater") return -1;
    if (result.ordering === "less") return 1;
  }
  if (left === right) return 0;
  return left < right ? -1 : 1;
}

function nonRetryableErrorDownloadReason(
  reason: ProviderManagedInstallErrorReason,
): string {
  switch (reason) {
    case "trust-unavailable":
      return "Trust is unavailable on this host — cannot download";
    case "local-storage-mismatch":
      return "Local storage does not match — cannot re-download";
    case "unrepairable":
      return "This install cannot be repaired on this computer";
    default:
      return "This error cannot be retried from the version manager";
  }
}

function certificationBlockReason(
  certification: "below-security-floor" | "host-ineligible",
): string {
  return certificationMetaLine(certification) ?? "Not usable";
}

/**
 * Why the version manager is not on screen, in the user's terms.
 *
 * Total over the wire enum plus the one client-side cause the host cannot
 * report (a host too old to have the RPCs at all).
 *
 * Each line says whether waiting will help, because that is the only decision
 * the reader actually has.
 */
export function managedVersionsUnavailableMessage(
  cause: ProviderManagedVersionsUnavailableCause,
): string {
  switch (cause) {
    case "host-unsupported":
      return "This host is too old to manage provider CLI versions. Update the host to turn this on.";
    case "registry-unconfigured":
      return "This build has no provider registry configured, so there are no versions to manage. Waiting will not change it.";
    case "registry-unreachable":
      return "Traycer could not verify the provider registry's signing keys — usually no network, or the registry is down. It keeps retrying in the background.";
    case "registry-not-yet-checked":
      return "Traycer has not finished checking the provider registry yet. This should resolve on its own in a moment.";
    case "install-manager-unavailable":
      return "The registry was verified, but Traycer could not start its installer, so versions cannot be listed. Restarting the host usually clears this.";
  }
}

export type ProviderManagedVersionsUnavailableCause =
  | "host-unsupported"
  | ProviderManagedVersionsUnavailable["reason"];

/**
 * Why the managed install failed, for the CLI row's warning affordance.
 *
 * DELIBERATELY NOT the row's headline. When this fires the provider is still
 * runnable - the resolver fell through to the bundled or PATH binary and the
 * row's Active chip names it - so the failure is a footnote to a working
 * state. A headline would make a working provider look broken.
 *
 * Names the version because "Install failed" alone cannot be acted on: the
 * common cause is a pinned version the registry has no artifact for, and
 * seeing WHICH version is the difference between "retry" and "this pin was
 * never published".
 *
 * Explain when retrying can help so the user can decide what to do next.
 */
export function managedInstallFailureMessage(
  reason: ProviderManagedInstallErrorReason,
  version: string | null,
): string {
  const build = version === null ? "the managed build" : `managed v${version}`;
  switch (reason) {
    case "disk-full":
      return `Not enough disk space to install ${build}. Free some space, then retry.`;
    case "network":
      return `Traycer could not download ${build}. That is usually a network problem, but it also happens when the registry carries no artifact for this version and platform - in which case retrying will not help.`;
    case "verification":
      return `${build} failed its signature check and was discarded. Traycer will not run bytes it cannot verify.`;
    case "live-owner-stalled":
      return `Another Traycer host on this computer was installing ${build} and stalled. Retrying takes the download over.`;
    case "trust-unavailable":
      return `Traycer cannot verify downloads on this host, so ${build} was not installed. Retrying will not help until the registry's signing keys load.`;
    case "local-storage-mismatch":
      return `The stored copy of ${build} does not match what Traycer expects, and it cannot be re-downloaded on this computer.`;
    case "unrepairable":
      return `${build} cannot be installed on this computer, and retrying will not change that.`;
    case "unknown":
      return `Traycer could not install ${build}.`;
  }
}
