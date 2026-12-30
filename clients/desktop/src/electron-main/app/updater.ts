import { app, autoUpdater as nativeAutoUpdater } from "electron";
import { autoUpdater } from "electron-updater";
// Type-only: erased at compile time, so it is unaffected by the unit suite's
// `electron-updater` package-root mock (which exports `autoUpdater` alone).
import type {
  UpdateDownloadedEvent,
  UpdateInfo,
  UpdateCheckResult,
  VerifyUpdateCodeSignature,
} from "electron-updater";
import { execFileSync } from "node:child_process";
import { access } from "node:fs/promises";
import { release as osRelease } from "node:os";
import { isAbsolute, join } from "node:path";
import { log } from "./logger";
import {
  buildLinuxUpdateGuidance,
  isLinuxEscalationError,
  readLinuxPackageType,
  resolveLinuxSilentInstallSupported,
  type LinuxPackageType,
} from "./linux-update-guidance";
import {
  hasNoNewPrivileges,
  installThroughUserManager,
  reopenAfterLinuxUpdate,
} from "./linux-package-update";
import { UPDATE_BLOCKED_LOCATION_REASON } from "./relocate-to-applications";
import { isScoopInstall, scoopUpdateBlockedReason } from "./scoop-install";
import { showSimpleNotification } from "../notifications";
import { compareHostVersions } from "../cli/cli-discovery";
import {
  hydrateUpdatePreferences,
  prereleaseUpdatesEnabled,
  setPrereleaseUpdatesEnabled as persistPrereleaseUpdatesEnabled,
} from "./update-preferences";
import {
  buildDesktopReleaseFeed,
  isPlatformCompatibleRelease,
  platformChannelFile,
  projectDesktopRelease,
  readCompatibilityEpoch,
  readManifestCompatibilityEpoch,
  readDesktopManifestIdentity,
  desktopManifestIdentity,
  resolveDesktopManifestRequest,
  validateDesktopReleaseManifest,
  type DesktopReleaseCandidate,
  type DesktopUpdateFeed,
} from "./desktop-release-feed";
import {
  fetchDesktopReleaseIndex,
  desktopReleaseOrigins,
} from "./desktop-release-index";
import { isCanonicalReleaseCandidate } from "@traycer-clients/shared/host-version/release-line";
import {
  AuthenticationRequiredError,
  isAuthenticationRequiredError,
} from "@traycer-clients/shared/github-release-auth";
import {
  config,
  configuredDesktopReleaseRepo,
  DESKTOP_RELEASE_CHANNEL,
} from "../../config";
import {
  AUTHENTICATION_REQUIRED_MESSAGE,
  discardStagingUpdateToken,
  cancelResponseBody,
  fetchStagingGitHubRelease,
  fetchDesktopReleaseObject,
  prepareStagingUpdateToken,
  isRateLimited,
  stagingAuthLogMessage,
  stagingReleaseAuthRequired,
} from "./staging-release-auth";
import {
  isSelectableCandidate,
  modeAllowsPrerelease,
  resolveUpdateChannelMode,
  type DesktopUpdateChannelMode,
} from "./update-channel-mode";
import type {
  DesktopAppUpdateCheckIntent,
  DesktopAppUpdateChannelChange,
  DesktopAppUpdateGuidance,
  DesktopAppUpdateSnapshot,
  DesktopAppUpdateStatus,
  DesktopCompatRecoveryPlan,
} from "../../ipc-contracts/app-update-types";

type AppUpdateListener = (snapshot: DesktopAppUpdateSnapshot) => void;
interface GitHubRepoCoordinate {
  readonly owner: string;
  readonly repo: string;
}
interface PrivateGitHubUpdateFeed {
  readonly provider: "github";
  readonly owner: string;
  readonly repo: string;
  readonly private: true;
  readonly token: string;
}
interface AppUpdateSnapshotPatch {
  readonly status?: DesktopAppUpdateStatus;
  readonly allowPrerelease?: boolean;
  readonly latestVersion?: string | null;
  readonly latestCompatibilityEpoch?: number | null;
  readonly downloadProgress?: number | null;
  readonly errorMessage?: string | null;
  readonly lastCheckedAt?: string | null;
  readonly lastCheckIntent?: DesktopAppUpdateCheckIntent | null;
}

// Set once at `installAutoUpdater` time from the `package-type` file
// (deb/rpm only - AppImage never gets this file and keeps electron-updater's
// default silent-update path untouched). Drives the `autoInstallOnAppQuit`
// gate below and scopes every other Linux-guidance code path.
let linuxPackageType: LinuxPackageType | null = null;
// Whether an in-place `dpkg -i`/`rpm -U` upgrade would actually succeed and
// replace the binary we're running from (see `linux-update-guidance.ts`).
// Only meaningful when `linuxPackageType !== null`; UX gate, not a safety
// net - `autoInstallOnAppQuit` is disabled for deb/rpm regardless of this.
let linuxSilentInstallSupported = true;
// Path electron-updater downloaded the update to, captured off the
// `update-downloaded` event. Threaded into the guidance command so the user
// runs `dpkg -i`/`rpm -U` against the file we already fetched instead of
// re-downloading by hand.
let linuxDownloadedFile: string | null = null;
// Built once, exactly when we learn silent install won't/didn't work for this
// update cycle - either decided up front (`linuxSilentInstallSupported ===
// false` at download-complete time) or discovered the hard way (a live
// "Restart to update" click hit an escalation failure despite looking safe up
// front). Echoed by reference on every subsequent `emitSnapshot` call rather
// than rebuilt fresh each time, so `sameSnapshot`'s renderer-side dedup (which
// compares this field) doesn't see spurious changes on unrelated re-emits
// while status stays "ready".
let linuxInstallGuidance: DesktopAppUpdateGuidance | null = null;

// Injected from `desktop-startup` so the updater can decide whether to raise an
// OS notification (only when no app window is focused) and bring the app
// forward when the user clicks it. Focus across all windows is only knowable in
// the main process, so the notification decision lives here rather than in any
// single renderer.
export interface AppUpdaterDeps {
  readonly isAnyWindowFocused: () => boolean;
  readonly focusPrimaryWindow: () => void;
  // Returns the user-facing reason when this install can't apply updates from
  // its current location (macOS app outside /Applications), else null. Evaluated
  // on each snapshot so it tracks the live location rather than a frozen value.
  readonly installBlockedReason: () => string | null;
}

const AUTOMATIC_RESUME_CHECK_DEBOUNCE_MS = 30_000;
const CURRENT_VERSION = app.getVersion();
const PRIVATE_UPDATE_REPO =
  process.env.VITE_TRAYCER_DESKTOP_UPDATE_REPO ??
  (config.environment === "staging" ? configuredDesktopReleaseRepo() : "");
const BAKED_PRIVATE_UPDATE_TOKEN =
  process.env.VITE_TRAYCER_DESKTOP_UPDATE_TOKEN ?? "";
let stagingUpdateToken = "";
// The token most recently discarded after an auth failure. electron-updater
// can both emit `error` and reject `downloadUpdate()` for one failure; the
// event handler clears `stagingUpdateToken` first, so the later catch still
// needs the secret to scrub from its own log line.
let discardedStagingUpdateToken = "";

function discardStagingUpdateTokenForLog(): string {
  const rejectedToken = stagingUpdateToken;
  discardStagingUpdateToken();
  stagingUpdateToken = "";
  // Only a real secret replaces the retained one. The `error` event and the
  // `downloadUpdate()` rejection are TWO calls for ONE failure, and the second
  // finds `stagingUpdateToken` already cleared - so an unconditional assignment
  // here would overwrite the retained token with `""` and leave the second
  // warning with nothing to scrub against, which is the exact leak the retained
  // copy exists to prevent.
  if (rejectedToken.length > 0) {
    discardedStagingUpdateToken = rejectedToken;
  }
  return rejectedToken;
}

function usesCdnDesktopUpdates(): boolean {
  return (
    DESKTOP_RELEASE_CHANNEL === "staging" ||
    currentPrivateUpdateToken().trim().length === 0
  );
}

function currentPrivateUpdateToken(): string {
  return config.environment === "staging"
    ? stagingUpdateToken
    : BAKED_PRIVATE_UPDATE_TOKEN;
}

class DesktopReleaseManifestUnavailableError extends Error {
  constructor() {
    super("Desktop release channel manifest unavailable");
    this.name = "DesktopReleaseManifestUnavailableError";
  }
}

// User-facing copy for the update failure classes. Deliberately generic and
// reassuring - users shouldn't see release-feed internals, HTTP bodies, or be
// asked to reason about repository visibility. The raw error is still logged,
// and the renderer offers "Report an issue" (which privately attaches logs) so
// support has the real diagnostics for anything the user can't resolve.
const UPDATE_ERROR_OFFLINE_MESSAGE =
  "Traycer couldn't connect to check for updates. Please check your internet connection and try again.";
const UPDATE_ERROR_SERVICE_MESSAGE =
  "Traycer couldn't reach the update service right now. Please try again in a little while.";
const UPDATE_ERROR_DOWNLOAD_MESSAGE =
  "Traycer couldn't download and install the latest update. Please try again in a little while.";
// The download itself succeeded and its checksum matched; what failed is the
// authenticity check on the downloaded installer. "Try again" is the wrong
// advice - a retry re-downloads bytes that were never the problem - and the
// artifact to distrust is the UPDATE, not the copy already installed.
const UPDATE_ERROR_SIGNATURE_MESSAGE =
  "Traycer couldn't verify this update and did not install it. Please download Traycer again from traycer.ai.";
const UPDATE_ERROR_GENERIC_MESSAGE =
  "Traycer ran into a problem while updating. Please try again in a little while.";
// Linux deb/rpm only: a live install attempt hit an escalation failure
// (pkexec/sudo/dpkg/rpm). Unlike the other generic messages, this one points
// at the guidance dialog rather than suggesting a retry - the escalation path
// is now known not to work on this machine, so `installGuidance` is populated
// alongside this message (see `handleUpdaterError`'s `installingUpdate`
// branch).
const UPDATE_ERROR_LINUX_MANUAL_INSTALL_MESSAGE =
  "Traycer couldn't finish installing the update automatically. Follow the instructions below to finish it manually.";

const listeners = new Set<AppUpdateListener>();
let sequence = 0;
let currentSnapshot: DesktopAppUpdateSnapshot = {
  sequence,
  status: "idle",
  currentVersion: CURRENT_VERSION,
  allowPrerelease: false,
  latestVersion: null,
  latestCompatibilityEpoch: null,
  downloadProgress: null,
  installBlockedReason: null,
  installGuidance: null,
  installInFlight: false,
  errorMessage: null,
  lastCheckedAt: null,
  lastCheckIntent: null,
};
// Resolver for the install-blocked reason, injected at `installAutoUpdater` and
// evaluated fresh for each snapshot (so it tracks the live location).
let resolveInstallBlockedReason: (() => string | null) | null = null;
// Set once at `installAutoUpdater` time: a Scoop install never downloads or
// applies an update itself (see `scoop-install.ts`).
let scoopInstall = false;
let updaterDeps: AppUpdaterDeps | null = null;

function currentInstallBlockedReason(
  latestVersion: string | null,
): string | null {
  if (scoopInstall) {
    return scoopUpdateBlockedReason(latestVersion);
  }
  return resolveInstallBlockedReason === null
    ? null
    : resolveInstallBlockedReason();
}

let installed = false;
let checkInFlight = false;
let checkSettled: Promise<void> = Promise.resolve();
let settleCheck: (() => void) | null = null;
let checkIntent: DesktopAppUpdateCheckIntent | null = null;
let checkErrorEmitted = false;
let downloadInProgress = false;
let downloadIntent: DesktopAppUpdateCheckIntent | null = null;
let selectedDesktopRelease: DesktopReleaseCandidate | null = null;
// Public origin attempts report one terminal outcome after recovery is exhausted.
let originOperation = false;
// On macOS the ZIP download completes before Squirrel.Mac has validated and
// staged the app. Only its native completion makes a restart installable.
let pendingMacUpdate: UpdateDownloadedEvent | null = null;
let lastResumeCheckAtMs = 0;
// The channel mode the updater is CONFIGURED with right now: what
// `autoUpdater.allowPrerelease` was derived from, and what the namespaced
// selector is filtering candidates for. Set once at initialization and moved
// only by a channel change that genuinely alters discovery behavior, so it can
// be compared against a freshly requested mode to tell a real transition from a
// preference write that changes nothing the updater does.
let activeChannelMode: DesktopUpdateChannelMode = "stable-only";
// Monotonic channel epoch, bumped by every `setAllowPrereleaseUpdates` call.
// A channel change makes any discovery/candidate produced under a prior
// generation stale: `checkForUpdatesNow` rejects a stale discovery before
// touching the feed, the availability/download handlers ignore stale events,
// and download/install refuse a candidate whose generation no longer matches.
let channelGeneration = 0;
// Generation the in-flight check was started under (null when idle). Compared
// against `channelGeneration` to detect a channel change mid-check.
let checkGeneration: number | null = null;
// Generation that produced the currently surfaced available/downloading/ready
// candidate (null when there is none). Guards download and install against a
// superseded channel.
let candidateGeneration: number | null = null;
// A check requested while a stale (older-generation) check was still resolving.
// Run once that check settles so the newest channel is always checked.
let pendingRecheck: {
  readonly isDev: boolean;
  readonly intent: DesktopAppUpdateCheckIntent;
} | null = null;
// Serializes the whole channel-change operation. `setAllowPrereleaseUpdates`
// enqueues onto this chain synchronously (before any await), so admission order
// equals call order and each operation's idempotence check + refusal +
// persistence + generation/feed/snapshot run to completion before the next
// begins. Without this, two windows toggling opposite directions can interleave
// - the second reads the pre-persist value, returns "unchanged", and the first
// then persists the opposite - stranding the channel on the wrong value. The
// chain swallows each operation's settlement so one rejection can't wedge every
// later change.
let channelChangeQueue: Promise<void> = Promise.resolve();
// Channel changes admitted and not yet finished. A download refuses to start
// while any is pending: the change may already be past its own download guard,
// and it resets the offer when it lands. Together with that guard, a download
// and a channel change never overlap.
let pendingChannelChanges = 0;
// GitHub release discovery walks at most this many 100-item pages. Hitting the
// cap with a still-full final page is surfaced as a discovery error rather than
// "no update", so a real release beyond the cap is never mistaken for "up to
// date".
const MAX_DISCOVERY_PAGES = 10;
// Raised the moment we hand off to `quitAndInstall`. The `before-quit`
// handler reads this to let the install-driven `app.quit()` through instead
// of intercepting it with the unsynced-edits prompt - the user already chose
// to restart, so blocking the quit would silently swallow the install.
let installingUpdate = false;
// An update can apply on quit once electron-updater stages it. On macOS this
// requires NATIVE preparation success; the wrapper's download alone leaves
// only a ZIP that Squirrel may reject. This stays raised through an install
// attempt that errors, since a failed install does not un-stage the artifact.
// A channel switch must account for that artifact even after status leaves
// "ready"; only platforms with a supported discard path can lower the flag.
let updateArtifactStaged = false;

// Serialized updater-initialization barrier. `installAutoUpdater` runs in a
// deferred startup phase, but the update IPC and the menu "Check for updates"
// affordance are wired earlier, in the window phase. Until initialization
// finishes, electron-updater's `allowPrerelease` still reflects the running
// build (an RC build implicitly allows prereleases) and no event listeners are
// attached, so an early check/action must not touch electron-updater or it would
// act on that implicit channel. Every externally reachable check/set awaits
// `updaterInitialized`; the synchronous download/install entry points are guarded
// by `updaterInitState` (they are only reachable after a candidate has been
// surfaced, which itself requires initialization). Failure is explicit: the
// barrier always settles, and a failed init refuses checks rather than letting
// them fall through to the implicit channel or leaving callers hanging.
type UpdaterInitState = "pending" | "initialized" | "failed";
let updaterInitState: UpdaterInitState = "pending";
let signalUpdaterInitialized: (() => void) | null = null;
const updaterInitialized: Promise<void> = new Promise((resolve) => {
  signalUpdaterInitialized = resolve;
});

function markUpdaterInitialized(state: "initialized" | "failed"): void {
  updaterInitState = state;
  if (signalUpdaterInitialized !== null) {
    signalUpdaterInitialized();
    signalUpdaterInitialized = null;
  }
}

/**
 * Wires `electron-updater` to the desktop release feed declared in
 * `package.json` (`build.publish`). Actual release channels, signing, and
 * promotion flows are set up in T5 (CI/CD) - here we only install the core
 * wiring so the desktop shell checks for updates at startup and surfaces
 * progress through `electron-log`.
 *
 * `isDev` (resolved once into DesktopConfig) gates updates off when the dev
 * orchestrator is in charge.
 */
export async function installAutoUpdater(
  isDev: boolean,
  deps: AppUpdaterDeps,
): Promise<void> {
  if (installed) {
    return;
  }
  installed = true;
  try {
    await configureAutoUpdater(deps);
    // Initialization is complete: the persisted channel is applied, the feed is
    // configured, and every event listener is attached. Release the barrier now,
    // BEFORE the initial check below, so the fire-and-forget check (and any early
    // IPC/menu check already parked on the barrier) runs against authoritative
    // state and never deadlocks awaiting an unresolved barrier.
    markUpdaterInitialized("initialized");
  } catch (err) {
    // Initialization failed partway. Settle the barrier as failed so parked
    // callers don't hang, and so a later check refuses rather than falling
    // through to electron-updater's implicit (build-derived) channel.
    log.error("[updater] initialization failed", err);
    markUpdaterInitialized("failed");
    return;
  }
  if (await canCheckForUpdates(isDev)) {
    void checkForUpdatesNow(isDev, "automatic");
  }
}

/**
 * Windows only: an update whose signature check could not RUN must not be
 * thrown away, but one that genuinely FAILED still must be.
 *
 * `NsisUpdater.verifySignature` settles five different ways, and only one of
 * the rejecting ones means "the verifier itself broke":
 *
 * | branch                                          | settles                | meaning                |
 * | ----------------------------------------------- | ---------------------- | ---------------------- |
 * | publisher mismatch, or `Status !== 0`           | `resolve(<reason>)`    | genuine mismatch       |
 * | Windows 6.x, or the `ConvertTo-Json` probe threw | `resolve(null)`        | can't run - upstream already proceeds |
 * | `execFile` failed and the probe passed          | `reject(execFile err)` | can't run - **ours**   |
 * | `LiteralPath` !== the file we downloaded        | `reject(new Error)`    | ANTI-SUBSTITUTION check |
 * | exit 0 but stderr non-empty                     | `reject(new Error)`    | upstream's deliberate fail-closed |
 *
 * So a blanket `catch` would also swallow the verify-one-file/install-another
 * check and upstream's fail-closed branch - downgrading two security controls
 * to a log line. Only the third row is ours to tolerate.
 *
 * The discriminator is structural, never textual: Node stamps `cmd` onto every
 * error `execFile` raises - a timeout kill and a non-zero exit alike, which are
 * exactly the two modes seen in the field - while the two rejections
 * electron-updater mints by hand carry no such property. Matching on message
 * text instead would quietly stop working the next time upstream rewords one.
 */
export function tolerateUnrunnableSignatureCheck(
  base: VerifyUpdateCodeSignature,
): VerifyUpdateCodeSignature {
  return async (publisherNames, filePath) => {
    try {
      return await base(publisherNames, filePath);
    } catch (err) {
      if (!isChildProcessFailure(err)) {
        throw err;
      }
      log.warn(
        "[updater] code-signature verification could not run; installing the downloaded update anyway",
        err,
      );
      return null;
    }
  };
}

function isChildProcessFailure(error: unknown): boolean {
  return (
    error instanceof Error && typeof Reflect.get(error, "cmd") === "string"
  );
}

// The `verifyUpdateCodeSignature` accessor exists only on `NsisUpdater`. We
// feature-detect rather than `instanceof NsisUpdater`, because importing that
// class as a VALUE would resolve to the unit suite's `electron-updater`
// package-root mock (which exports `autoUpdater` alone) and make every test
// throw on `instanceof undefined`.
interface CodeSignatureVerifyingUpdater {
  verifyUpdateCodeSignature: VerifyUpdateCodeSignature;
}

function hasCodeSignatureVerifier(
  candidate: object,
): candidate is CodeSignatureVerifyingUpdater {
  return (
    typeof Reflect.get(candidate, "verifyUpdateCodeSignature") === "function"
  );
}

function installWindowsSignatureTolerance(): void {
  if (process.platform !== "win32" || !hasCodeSignatureVerifier(autoUpdater)) {
    return;
  }
  const nsisUpdater: CodeSignatureVerifyingUpdater = autoUpdater;
  nsisUpdater.verifyUpdateCodeSignature = tolerateUnrunnableSignatureCheck(
    nsisUpdater.verifyUpdateCodeSignature,
  );
}

// Applies the persisted channel, configures the update feed, and attaches every
// electron-updater event listener. Extracted so `installAutoUpdater` can wrap it
// in a single initialization boundary that always settles the readiness barrier
// (cold-review finding 1).
async function configureAutoUpdater(deps: AppUpdaterDeps): Promise<void> {
  updaterDeps = deps;
  resolveInstallBlockedReason = deps.installBlockedReason;
  scoopInstall = isScoopInstall();
  currentSnapshot = {
    ...currentSnapshot,
    installBlockedReason: currentInstallBlockedReason(
      currentSnapshot.latestVersion,
    ),
  };
  autoUpdater.logger = log;
  // Never download on our own - the user starts the download from the header
  // button (see `startUpdateDownload`). We only check + surface availability.
  autoUpdater.autoDownload = false;
  if (process.platform === "linux") {
    linuxPackageType = readLinuxPackageType();
    if (linuxPackageType !== null) {
      linuxSilentInstallSupported =
        await resolveLinuxSilentInstallSupported(linuxPackageType);
    }
  }
  // deb/rpm installs require root escalation (pkexec/sudo) to apply -
  // unlike macOS/Windows/AppImage, that escalation can fail in ways that are
  // invisible when attempted from the quit-teardown path (see `doInstall` in
  // `DebUpdater`/`RpmUpdater`): a failure there dispatches an error, but
  // Electron's quit proceeds regardless, so the user just reopens the old
  // binary with no explanation. Disabling this unconditionally for deb/rpm -
  // regardless of `linuxSilentInstallSupported` - means a privileged install
  // is only ever attempted synchronously from the user's explicit "Restart to
  // update" click, where a failure is guaranteed to surface visibly (see
  // `handleUpdaterError`'s `installingUpdate` branch).
  autoUpdater.autoInstallOnAppQuit = linuxPackageType === null;
  if (linuxPackageType !== null) {
    // DebUpdater and RpmUpdater use app.relaunch(), which sets NoNewPrivs
    // through Chromium. BaseUpdater emits this only after a successful install.
    autoUpdater.autoRunAppAfterInstall = false;
    nativeAutoUpdater.on("before-quit-for-update", () => {
      if (installingUpdate) reopenAfterLinuxUpdate(false);
    });
  }
  // Windows: keep a completed, sha512-verified download from being discarded
  // when the Authenticode check can't execute (its PowerShell call carries a
  // hardcoded 20s timeout that a full ~138MB installer hash routinely exceeds).
  installWindowsSignatureTolerance();
  // electron-updater auto-enables prereleases when the running build is an RC,
  // and then selects the newest prerelease it can see - across release lines,
  // and across the `host-v*` / `cli-v*` tags this repository also publishes.
  // Both halves of that are wrong here, so the flag is replaced by a mode
  // derived from the persisted preference and the installed version, and every
  // prerelease check is routed through the desktop-tag selector in
  // `resolveDesktopReleaseFeed` below, which receives that mode.
  await hydrateUpdatePreferences();
  activeChannelMode = effectiveChannelMode();
  autoUpdater.allowPrerelease = modeAllowsPrerelease(activeChannelMode);
  log.debug("[updater] resolved update channel mode", {
    mode: activeChannelMode,
    currentVersion: CURRENT_VERSION,
  });
  emitSnapshot({ allowPrerelease: autoUpdater.allowPrerelease });
  // Skip feed configuration entirely when the private config is invalid: the
  // startup check below is refused by the same guard, so we must not leave a
  // partially-configured or packaged public feed in place (review amendment 2).
  if (
    !usesCdnDesktopUpdates() &&
    !autoUpdater.allowPrerelease &&
    !invalidPrivateConfig()
  ) {
    configurePrivateGitHubUpdateFeed();
  }

  autoUpdater.on("checking-for-update", () =>
    log.debug("[updater] checking for updates"),
  );
  autoUpdater.on("update-available", (info) => {
    if (!originOperation) handleUpdateAvailable(info);
  });
  autoUpdater.on("update-not-available", (info) => {
    if (!originOperation) handleUpdateNotAvailable(info);
  });
  autoUpdater.on("download-progress", (progress) => {
    log.debug("[updater] download progress", progress);
    if (currentSnapshot.status === "ready" || !downloadInProgress) {
      return;
    }
    // Progress for a download whose candidate was invalidated by a channel
    // change (which clears `candidateGeneration`) is ignored.
    if (candidateGeneration !== channelGeneration) {
      return;
    }
    emitSnapshot({
      status: "downloading",
      downloadProgress: clampPercent(progress.percent),
    });
  });
  autoUpdater.on("update-downloaded", (info) => {
    log.info("[updater] update downloaded", info);
    // Outside macOS this event arms the quit-time install. Squirrel.Mac still
    // has to prepare the ZIP, so its native success owns the staged flag below.
    // Recording it early on macOS would prevent channel changes even after
    // native preparation rejects the update.
    if (process.platform !== "darwin") {
      updateArtifactStaged = true;
    }
    if (currentSnapshot.status === "ready") {
      return;
    }
    // The channel changed while this artifact was downloading: it belongs to a
    // superseded channel, so never promote it to "ready" (installable).
    if (candidateGeneration !== channelGeneration) {
      return;
    }
    if (process.platform === "darwin") {
      pendingMacUpdate = info;
      downloadInProgress = true;
      emitSnapshot({ status: "downloading", downloadProgress: 100 });
      return;
    }
    completeUpdateDownload(info);
  });
  if (process.platform === "darwin") {
    nativeAutoUpdater.on("update-downloaded", () => {
      // Native staging cannot be withdrawn, even if an earlier error cleared
      // our pending candidate. Keep channel changes blocked in that case too.
      updateArtifactStaged = true;
      const info = pendingMacUpdate;
      pendingMacUpdate = null;
      if (info !== null && candidateGeneration === channelGeneration) {
        completeUpdateDownload(info);
      }
    });
    nativeAutoUpdater.on("error", (err) => {
      if (pendingMacUpdate === null) {
        return;
      }
      // MacUpdater forwards this error to its wrapper listener first. That
      // listener cannot distinguish a native failure from cache bookkeeping
      // failing while Squirrel still works, so only this native event releases
      // preparation ownership and allows a retry.
      pendingMacUpdate = null;
      handleUpdaterError(err, false);
    });
  }
  autoUpdater.on("error", (err) => {
    log.error("[updater] error", credentialSafeLogValue(err));
    if (!originOperation) handleUpdaterError(err, false);
  });
}

function handleUpdateAvailable(info: UpdateInfo): void {
  log.info("[updater] update available", info);
  // The channel changed after this check queried the feed: the result belongs
  // to a superseded channel, so drop it rather than surface (or later let the
  // user download) a candidate the current preference no longer selects.
  if (checkGeneration !== null && checkGeneration !== channelGeneration) {
    return;
  }
  // A downloaded build is staged and stays what the restart installs.
  if (currentSnapshot.status === "ready") {
    return;
  }
  // Builds can ship several times a day (staging does), so the build on offer
  // goes stale within hours. A newer one takes its place: the button names it
  // and the download about to start fetches it, without announcing the update
  // again. No check reaches this point once a download is fetching bytes.
  if (
    currentSnapshot.status === "available" ||
    currentSnapshot.status === "downloading" ||
    downloadInProgress
  ) {
    if (info.version !== currentSnapshot.latestVersion) {
      emitSnapshot({
        latestVersion: info.version,
        latestCompatibilityEpoch: readCandidateCompatibilityEpoch(info),
        lastCheckedAt: new Date().toISOString(),
        // Only an automatic check reaches a standing offer, since a manual one
        // shows "checking" first. Saying so keeps the toast from reading the
        // refresh as an answer to the person. A download keeps its own intent.
        lastCheckIntent:
          currentSnapshot.status === "available"
            ? "automatic"
            : currentSnapshot.lastCheckIntent,
      });
    }
    return;
  }
  const intent = checkIntent ?? "automatic";
  candidateGeneration = channelGeneration;
  emitSnapshot({
    status: "available",
    latestVersion: info.version,
    latestCompatibilityEpoch: readCandidateCompatibilityEpoch(info),
    downloadProgress: null,
    errorMessage: null,
    lastCheckedAt: new Date().toISOString(),
    lastCheckIntent: intent,
  });
  notifyUpdateWhenUnfocused("available", info.version);
}

function handleUpdateNotAvailable(info: UpdateInfo): void {
  log.debug("[updater] no update available", info);
  if (currentSnapshot.status === "ready") {
    return;
  }
  // Result belongs to a superseded channel: ignore it and let the queued
  // check for the current channel publish the authoritative outcome.
  if (checkGeneration !== null && checkGeneration !== channelGeneration) {
    return;
  }
  // A download asks again before it fetches, so a pressed Download that finds
  // nothing newer is answered like a manual check.
  const intent = downloadIntent ?? checkIntent ?? "automatic";
  downloadInProgress = false;
  downloadIntent = null;
  emitSnapshot({
    status: intent === "manual" ? "up-to-date" : "idle",
    latestVersion: info.version ?? null,
    // Read off THIS check's `info`, same as `latestVersion` above: the pair
    // describes the feed's current latest build even when it is not an
    // upgrade for us. That freshness is what recovery routing needs - a
    // previously cached epoch could describe a build the feed no longer
    // offers, and `null`ing it would hide a generation the feed does state.
    latestCompatibilityEpoch: readCandidateCompatibilityEpoch(info),
    errorMessage: null,
    lastCheckedAt: new Date().toISOString(),
    lastCheckIntent: intent,
  });
}

function completeUpdateDownload(info: UpdateDownloadedEvent): void {
  log.info("[updater] update ready to install", { version: info.version });
  linuxDownloadedFile = info.downloadedFile;
  linuxInstallGuidance =
    linuxPackageType !== null && !linuxSilentInstallSupported
      ? buildLinuxUpdateGuidance(
          linuxPackageType,
          info.version,
          linuxDownloadedFile,
        )
      : null;
  const intent = downloadIntent ?? checkIntent ?? "automatic";
  downloadInProgress = false;
  downloadIntent = null;
  emitSnapshot({
    status: "ready",
    latestVersion: info.version,
    latestCompatibilityEpoch: readCandidateCompatibilityEpoch(info),
    downloadProgress: null,
    errorMessage: null,
    lastCheckedAt: new Date().toISOString(),
    lastCheckIntent: intent,
  });
  notifyUpdateWhenUnfocused("ready", info.version);
}

/**
 * The mode a check would run under RIGHT NOW: the durable explicit preference
 * plus the installed version.
 *
 * Read from the persisted preference rather than `autoUpdater.allowPrerelease`
 * for the same reason `getAppUpdateSnapshot` reconciles: the flag is a derived
 * effect that a half-applied or not-yet-initialized updater can lag behind,
 * while the preference and the app version are always authoritative.
 */
function effectiveChannelMode(): DesktopUpdateChannelMode {
  if (DESKTOP_RELEASE_CHANNEL === "staging") {
    return "explicit-prerelease";
  }
  return resolveUpdateChannelMode(prereleaseUpdatesEnabled(), CURRENT_VERSION);
}

export async function checkForUpdatesNow(
  isDev: boolean,
  intent: DesktopAppUpdateCheckIntent,
): Promise<DesktopAppUpdateSnapshot> {
  // Serialize behind updater initialization: a check reaching here in the window
  // phase (menu / IPC) before the deferred `installAutoUpdater` runs must wait
  // for the persisted channel, feed, and listeners to be authoritative rather
  // than query electron-updater's implicit (build-derived) channel (finding 1).
  await updaterInitialized;
  if (updaterInitState === "failed") {
    // Initialization failed: never fall through to electron-updater's implicit
    // channel. Surface an explicit error for a manual check; stay quiet for an
    // automatic one.
    log.warn("[updater] refusing update check: updater initialization failed");
    if (intent === "manual") {
      emitSnapshot({
        status: "error",
        errorMessage: UPDATE_ERROR_GENERIC_MESSAGE,
        lastCheckedAt: new Date().toISOString(),
        lastCheckIntent: intent,
      });
    }
    return currentSnapshot;
  }
  // Awaited before the guards below, so nothing awaits between them and
  // claiming the check: a Download pressed meanwhile either stops this check
  // at the downloading guard or finds it in flight and waits for it.
  const canCheck = await canCheckForUpdates(isDev);
  if (currentSnapshot.status === "ready") {
    if (intent === "manual") {
      emitSnapshot({
        status: "ready",
        errorMessage: null,
        lastCheckIntent: intent,
      });
    }
    return currentSnapshot;
  }
  if (downloadInProgress || currentSnapshot.status === "downloading") {
    if (intent === "manual") {
      downloadIntent = "manual";
      emitSnapshot({
        status: "downloading",
        errorMessage: null,
        lastCheckIntent: intent,
      });
    }
    return currentSnapshot;
  }
  if (!canCheck) {
    log.debug("[updater] check skipped outside a shipped build");
    if (intent === "manual") {
      emitSnapshot({
        status: "unavailable",
        errorMessage: "Updates are not available for this build.",
        lastCheckedAt: new Date().toISOString(),
        lastCheckIntent: intent,
      });
    }
    return currentSnapshot;
  }
  // Fail closed on a misconfigured private feed: a token set against an invalid
  // repository coordinate must never fall through to the packaged/public
  // `app-update.yml`. Refuse every check (stable and RC) before any network
  // access rather than authenticate against, or move the build onto, the public
  // feed (review amendment 2).
  if (invalidPrivateConfig()) {
    log.warn(
      "[updater] refusing update check: VITE_TRAYCER_DESKTOP_UPDATE_TOKEN is set but VITE_TRAYCER_DESKTOP_UPDATE_REPO is not a valid owner/repo coordinate",
    );
    if (intent === "manual") {
      emitSnapshot({
        status: "error",
        errorMessage: UPDATE_ERROR_GENERIC_MESSAGE,
        lastCheckedAt: new Date().toISOString(),
        lastCheckIntent: intent,
      });
    }
    return currentSnapshot;
  }
  if (checkInFlight) {
    // A check is already running. If it belongs to an older channel generation
    // it will abort without publishing, so queue a fresh check for the newest
    // generation to guarantee the new channel is actually checked.
    if (checkGeneration !== null && checkGeneration !== channelGeneration) {
      pendingRecheck = { isDev, intent };
    }
    if (intent === "manual") {
      checkIntent = "manual";
      emitSnapshot({
        status: "checking",
        errorMessage: null,
        lastCheckedAt:
          currentSnapshot.lastCheckedAt ?? new Date().toISOString(),
        lastCheckIntent: intent,
      });
    }
    return currentSnapshot;
  }
  checkInFlight = true;
  checkSettled = new Promise<void>((resolve) => {
    settleCheck = resolve;
  });
  checkGeneration = channelGeneration;
  checkIntent = intent;
  checkErrorEmitted = false;
  if (intent === "manual") {
    emitSnapshot({
      status: "checking",
      errorMessage: null,
      lastCheckedAt: new Date().toISOString(),
      lastCheckIntent: intent,
    });
  }
  try {
    const asked = await checkNewestRelease();
    if (!asked && checkGeneration === channelGeneration) {
      publishNoNewerRelease(checkIntent ?? intent);
    }
  } catch (err) {
    if (isStagingAuthFailure(err)) {
      const rejectedToken = discardStagingUpdateTokenForLog();
      emitStagingAuthUnavailable(
        checkIntent ?? intent,
        err,
        rejectedToken,
        null,
      );
    } else {
      log.warn("[updater] check failed", credentialSafeLogValue(err));
      emitCheckErrorFromCatch(err, checkIntent ?? intent);
    }
  } finally {
    checkInFlight = false;
    settleCheck?.();
    settleCheck = null;
    checkGeneration = null;
    checkIntent = null;
    checkErrorEmitted = false;
    runPendingRecheck();
  }
  return currentSnapshot;
}

/**
 * Points electron-updater at the newest release this channel offers and asks
 * it whether that release is newer than the running build. Its availability
 * handlers publish the answer, and a download fetches whatever it last
 * answered, which is why a download asks again first.
 *
 * Returns false without asking when the channel offers nothing newer (or moved
 * while it was being read), leaving that outcome to the caller.
 */
async function checkNewestRelease(): Promise<boolean> {
  if (usesCdnDesktopUpdates() || modeAllowsPrerelease(activeChannelMode)) {
    const feed = await resolveDesktopReleaseFeed(activeChannelMode);
    if (feed === null) return false;
    applyDesktopReleaseFeed(feed);
  }
  if (selectedDesktopRelease?.origins === undefined) {
    await autoUpdater.checkForUpdates();
    return true;
  }
  originOperation = true;
  try {
    await checkSelectedDesktopRelease();
  } finally {
    originOperation = false;
  }
  return true;
}

function publishNoNewerRelease(intent: DesktopAppUpdateCheckIntent): void {
  // A Download waiting on this answer, even behind an automatic check, was the
  // person's own request, so it is answered with "up to date".
  const resolvedIntent = downloadIntent ?? intent;
  downloadInProgress = false;
  downloadIntent = null;
  emitSnapshot({
    status: resolvedIntent === "manual" ? "up-to-date" : "idle",
    latestVersion: CURRENT_VERSION,
    // Cleared with the version: no candidate is left for an epoch to describe.
    latestCompatibilityEpoch: null,
    errorMessage: null,
    lastCheckedAt: new Date().toISOString(),
    lastCheckIntent: resolvedIntent,
  });
}

function emitStagingAuthUnavailable(
  intent: DesktopAppUpdateCheckIntent,
  reason: unknown,
  rejectedToken: string,
  settlement: Masked404Settlement | null,
): void {
  // Two sources for one question - "has the outcome of this check already been
  // published?" - because the flags that answer it are only valid while the
  // check is running. A SYNCHRONOUS caller reads them live. A SETTLEMENT reads
  // the answer it captured when the error was observed, because by the time it
  // resolves the check's `finally` has set `checkInFlight = false` and
  // `checkErrorEmitted = false`, and the live flags would say "nothing has been
  // published" about a check that published moments ago.
  const alreadyHandled =
    settlement === null
      ? checkInFlight && checkErrorEmitted
      : settlement.duringCheck;
  if (alreadyHandled) return;
  if (checkInFlight) checkErrorEmitted = true;
  log.warn(
    "[updater] staging update unavailable",
    // All three, because on a SECOND auth event the first two are already
    // empty: the live token was cleared by the first, and this call's
    // `rejectedToken` is what that clearing returned. Only the retained copy
    // still holds the secret the error message may be carrying.
    stagingAuthLogMessage(reason, [
      rejectedToken,
      stagingUpdateToken,
      discardedStagingUpdateToken,
    ]),
  );
  if (intent === "manual") {
    emitSnapshot({
      status: "unavailable",
      errorMessage: "Updates are not available for this build.",
      lastCheckedAt: new Date().toISOString(),
      lastCheckIntent: intent,
    });
  }
}

function credentialSafeLogValue(error: unknown): unknown {
  return stagingReleaseAuthRequired()
    ? stagingAuthLogMessage(error, [
        stagingUpdateToken,
        discardedStagingUpdateToken,
      ])
    : error;
}

/**
 * A 401 that is actually an HTTP STATUS, not merely the digits 401.
 *
 * `\b401\b` matched a bounded 401 anywhere in a rendered message - an asset
 * named `traycer-401.zip`, a version `1.401.0`, an id inside a URL - and every
 * reachable caller of `isStagingAuthFailure` DISCARDS `stagingUpdateToken` and
 * reports "Updates are not available for this build." So an unrelated failure
 * could throw away a working credential and then explain itself with the wrong
 * cause, leaving the next check to fail for a new reason.
 *
 * The 403 arm already demanded a corroborating word; this holds 401 to the
 * same standard. The structured path (`isAuthenticationRequiredError`) covers
 * our own fetch wrapper, so this fallback only has to keep matching the forms
 * a THIRD party renders: electron-updater's `HttpError: 401 Unauthorized` and
 * undici/GitHub's `401 Unauthorized\nHeaders: …`, plus `HTTP 401` phrasing.
 */
const HTTP_401_MESSAGE =
  /\b401\s+unauthorized\b|\b(?:http|status)[^0-9]{0,12}401\b/u;

function isStagingAuthFailure(error: unknown): boolean {
  if (!stagingReleaseAuthRequired()) return false;
  if (isAuthenticationRequiredError(error)) return true;
  const message = rawErrorMessage(error).toLowerCase();
  return (
    HTTP_401_MESSAGE.test(message) ||
    (/\b403\b/.test(message) &&
      !isRenderedRateLimit(message) &&
      (message.includes("forbidden") || message.includes("credentials")))
  );
}

/**
 * The 403-is-a-rate-limit exception, read off a RENDERED error instead of a
 * `Response`.
 *
 * GitHub answers 403 for both "your token is no good" and "slow down", and
 * `isRateLimited` in `github-release-auth/authenticated-fetch.ts` splits them
 * on two headers - `retry-after`, or `x-ratelimit-remaining: 0`. Errors that
 * arrive here never passed through that helper: electron-updater's own
 * downloader raises them, so there is no `Response` left to read.
 *
 * The headers survive anyway. `createHttpError` in `builder-util-runtime`
 * builds every message as `<status> <statusMessage>` + the description + a
 * literal `"\nHeaders: "` and the serialized response headers, unconditionally
 * - so the same two signals the shared rule uses are present as text, already
 * lowercased by the caller. This reads them there rather than inventing a
 * second definition of "rate limited".
 *
 * The direction matters: reading a rate limit as a permission failure discards
 * a WORKING credential and tells the user to re-authenticate over what was
 * only too many requests. A rate-limited 403 falls through to the ordinary
 * error path instead, which keeps the lease and retries.
 */
function isRenderedRateLimit(lowercasedMessage: string): boolean {
  return (
    lowercasedMessage.includes('"retry-after"') ||
    /"x-ratelimit-remaining"\s*:\s*\[?\s*"?0"?/u.test(lowercasedMessage)
  );
}

// Runs the check queued while a stale (older-generation) check was resolving.
// Fire-and-forget: the queued check owns its own snapshot updates.
function runPendingRecheck(): void {
  if (pendingRecheck === null) {
    return;
  }
  const next = pendingRecheck;
  pendingRecheck = null;
  void checkForUpdatesNow(next.isDev, next.intent);
}

export type {
  DesktopAppUpdateChannelChange,
  DesktopAppUpdateChannelChangeOutcome,
} from "../../ipc-contracts/app-update-types";

export function setAllowPrereleaseUpdates(
  allowPrerelease: boolean,
): Promise<DesktopAppUpdateChannelChange> {
  // Enqueue synchronously (no await before this line) so admission order equals
  // call order: the entire operation below - idempotence, refusal, persistence,
  // generation/feed/snapshot - runs serialized, and the last admitted request
  // wins. Two windows requesting opposite channels can no longer interleave the
  // idempotence check across the async persistence and strand the wrong value.
  pendingChannelChanges += 1;
  const run = channelChangeQueue.then(() =>
    performChannelChange(allowPrerelease),
  );
  // Keep the chain alive regardless of this operation's outcome so a rejected
  // persist can't wedge every subsequent channel change.
  channelChangeQueue = run.then(
    () => {
      pendingChannelChanges -= 1;
    },
    () => {
      pendingChannelChanges -= 1;
    },
  );
  return run;
}

async function performChannelChange(
  allowPrerelease: boolean,
): Promise<DesktopAppUpdateChannelChange> {
  // Serialize behind updater initialization so a channel change can never race
  // ahead of the deferred `installAutoUpdater` and mutate a half-initialized
  // feed/listener set (finding 1). The barrier always settles, so this never
  // hangs; the preference persistence below is independent of updater health.
  await updaterInitialized;
  // Staging is its own prerelease line, not a production RC preference.
  if (DESKTOP_RELEASE_CHANNEL === "staging") {
    return {
      outcome: "unchanged",
      snapshot: emitSnapshot({ allowPrerelease: true }),
    };
  }
  // The mode this request asks for. Read inside the serialized section so the
  // persisted value it is compared against reflects any preceding queued change.
  const requestedMode = resolveUpdateChannelMode(
    allowPrerelease,
    CURRENT_VERSION,
  );
  // Idempotent set (preference unchanged): change nothing - in particular do not
  // open a new epoch or invalidate an in-flight download for a no-op toggle.
  if (prereleaseUpdatesEnabled() === allowPrerelease) {
    return {
      outcome: "unchanged",
      snapshot: emitSnapshot({
        allowPrerelease: modeAllowsPrerelease(activeChannelMode),
      }),
    };
  }
  // PAST HERE THE PREFERENCE MOVES, AND SO DOES THE EFFECTIVE MODE - always,
  // and there is deliberately no third branch for "persisted moved, mode did
  // not".
  //
  // Persisting intent and transitioning the channel are still two different
  // things, and the code below keeps them ordered accordingly. They just cannot
  // currently come apart: `resolveUpdateChannelMode(true, …)` is always
  // `explicit-prerelease` and `resolveUpdateChannelMode(false, …)` never is, so
  // a changed preference always crosses that boundary. A branch guarding the
  // other case would be unreachable defensive code, and the cold review was
  // right that shipping one - with a test that has to construct an impossible
  // updater state to reach it - is worse than not having it.
  //
  // If the derivation ever gains a mode that BOTH preference values can select,
  // this is the point that needs the split back: persist, re-emit, and return
  // `unchanged` WITHOUT running any of the destructive choreography below (epoch
  // bump, candidate invalidation, staged-artifact refusal/discard, feed
  // replacement, quit-install disarm), none of which a change that selects no
  // different candidate can justify.

  // A DOWNLOAD IN PROGRESS refuses on every platform, and this half of the
  // guard is not negotiable: `startUpdateDownload` calls
  // `autoUpdater.downloadUpdate()` with no `CancellationToken`, so there is no
  // supported way to stop the transfer that is already writing into the
  // updater's `pending/` directory. Nothing here can make that safe.
  if (downloadInProgress || currentSnapshot.status === "downloading") {
    log.warn(
      "[updater] refusing channel change while an update is downloading",
    );
    // Re-emit so every window re-reads the *unchanged* channel (a renderer
    // that optimistically flipped a control snaps back), then report the
    // refusal so the IPC boundary can raise it as a mutation error.
    return {
      outcome: "refused-update-pending",
      snapshot: emitSnapshot({}),
    };
  }
  // A STAGED ARTIFACT is where the platforms diverge, and the divergence is a
  // fact about electron-updater rather than a preference of ours.
  //
  // The original blanket refusal rested on two hazards: the artifact could
  // still auto-install on quit, and it could be reused by a later download.
  // On Windows/AppImage both are dissolved - `BaseUpdater`'s quit handler
  // RE-READS `autoInstallOnAppQuit` at quit time, so lowering the flag now
  // provably disarms it, and `DownloadedUpdateHelper` re-hashes the cached file
  // against the current feed candidate, so an RC artifact can never be mistaken
  // for the stable one it replaces. `discardStagedUpdate` performs exactly that
  // disarm, which is what makes the switch admissible here rather than a
  // hopeful one.
  //
  // On macOS neither is dissolved. Squirrel.Mac has already been handed the
  // update by `MacUpdater.updateDownloaded`, it registers no quit handler and
  // re-reads no flag, and no supported API withdraws a natively staged update.
  // The refusal therefore STANDS, and it is not a transient one the user can
  // wait out: the staged build applies at the next quit, and RC opt-in becomes
  // reachable only after that hop. `resolveCompatRecovery` routes that case to
  // `restart-to-clear-staged` so the dialog says so instead of offering a
  // button that errors.
  if (updateArtifactStaged) {
    if (!canDiscardStagedUpdate()) {
      log.warn(
        "[updater] refusing channel change: a natively staged update cannot be discarded on this platform",
      );
      return {
        outcome: "refused-update-pending",
        snapshot: emitSnapshot({}),
      };
    }
    discardStagedUpdate();
  }
  await persistPrereleaseUpdatesEnabled(allowPrerelease);
  // Open a new channel epoch: any in-flight check discovered under the prior
  // generation will reject its result rather than restore the old feed, and any
  // candidate/download/ready state below is invalidated.
  channelGeneration += 1;
  activeChannelMode = requestedMode;
  autoUpdater.allowPrerelease = modeAllowsPrerelease(activeChannelMode);
  selectedDesktopRelease = null;
  if (!usesCdnDesktopUpdates() && !autoUpdater.allowPrerelease) {
    configurePrivateGitHubUpdateFeed();
  }

  // Any not-yet-downloading candidate the previous channel produced (an
  // "available"/"checking" result) no longer matches the selected channel, so
  // drop it. Downloading/ready states never reach here - the guard above rejects
  // a switch while an artifact exists. The caller (app-update IPC) follows this
  // with a check for the new channel; if a stale check is still resolving, that
  // check is queued via `pendingRecheck`.
  downloadInProgress = false;
  downloadIntent = null;
  candidateGeneration = null;
  return {
    outcome: "changed",
    snapshot: emitSnapshot({
      allowPrerelease: autoUpdater.allowPrerelease,
      status: "idle",
      latestVersion: null,
      // Cleared WITH the version. These two describe one candidate, and a null
      // version beside a live epoch would read as "some build of unknown
      // version declares epoch N" to every consumer that treats a non-null
      // epoch as sufficient.
      latestCompatibilityEpoch: null,
      downloadProgress: null,
      errorMessage: null,
      lastCheckIntent: null,
    }),
  };
}

/**
 * Whether a staged update can be withdrawn on THIS platform.
 *
 * `darwin` is the whole of the exception and the reason is Squirrel.Mac, not
 * macOS: `MacUpdater.updateDownloaded` hands the artifact to the native updater
 * the moment the download completes (under `autoInstallOnAppQuit`, which this
 * app deliberately keeps enabled), and from then on the staging lives in
 * ShipIt's own cache with no supported API to revoke it. Reaching into
 * `~/Library/Caches/<appId>.ShipIt/` was investigated and rejected: it races
 * the already-spawned watcher and is version-fragile.
 *
 * Everywhere else the artifact is inert until something acts on it, and both
 * of the things that could act are ours to stop - see the call sites.
 */
function canDiscardStagedUpdate(): boolean {
  return process.platform !== "darwin";
}

/**
 * Disarms quit-time install for the rest of this process.
 *
 * WHY THIS IS SUFFICIENT rather than hopeful, at the pinned electron-updater:
 * `BaseUpdater` registers its quit handler once, at download completion, and
 * that handler RE-READS `this.autoInstallOnAppQuit` when the quit actually
 * arrives ("Update will not be installed on quit because autoInstallOnAppQuit
 * is set to false"). So lowering the public flag after the fact genuinely
 * disarms an already-registered handler, and lowering it before a download
 * completes stops the handler being registered at all. A contract test pins
 * that re-read, because the whole Windows/AppImage half of this policy rests
 * on it.
 *
 * It is deliberately NOT re-raised later in the process. Re-arming would mean
 * deciding, at some future download completion, that the artifact then staged
 * is one we still want applied silently - and the explicit "Restart to update"
 * affordance covers that case with the user present. deb/rpm never had it
 * raised (`configureAutoUpdater` sets it false there), so this is a no-op for
 * them.
 */
export function disarmQuitInstall(): void {
  if (!autoUpdater.autoInstallOnAppQuit) {
    return;
  }
  log.info("[updater] disarming quit-time install for a staged update");
  autoUpdater.autoInstallOnAppQuit = false;
}

/**
 * Withdraws a staged artifact from every path that could still apply it, and
 * transitions the snapshot out of the states that offer it.
 *
 * Three paths, all closed:
 *
 *  - QUIT-TIME install, by {@link disarmQuitInstall} above.
 *  - The MANUAL install affordance, by leaving `ready`: `installDownloadedUpdate`
 *    refuses unless `status === "ready"`, and every renderer affordance is gated
 *    on the same status.
 *  - REUSE by a later download, by `DownloadedUpdateHelper`'s own re-hash: it
 *    records and re-verifies the cached file's `sha512` against the CURRENT feed
 *    candidate and empties `pending/` on any mismatch. An RC artifact never
 *    matches a stable one's hash.
 *
 * The bytes on disk are deliberately left alone. `DownloadedUpdateHelper.clear()`
 * is `@private` and reachable only through a cast this repo's lint bans, and
 * deleting `pending/` by hand races a download that may be writing into it - the
 * one non-idempotent operation in this design, and the one it refuses. The
 * helper's own cleanup covers it without the race.
 *
 * Idempotent: every step is a flag or a snapshot transition, so a crash between
 * them leaves at worst "flag cleared, snapshot stale", which fails in the safe
 * direction and converges on the next call or restart.
 */
function discardStagedUpdate(): DesktopAppUpdateSnapshot {
  disarmQuitInstall();
  updateArtifactStaged = false;
  candidateGeneration = null;
  downloadInProgress = false;
  downloadIntent = null;
  linuxDownloadedFile = null;
  linuxInstallGuidance = null;
  return emitSnapshot({
    status: "idle",
    latestVersion: null,
    latestCompatibilityEpoch: null,
    downloadProgress: null,
    errorMessage: null,
    lastCheckIntent: null,
  });
}

/**
 * How many RC candidates the recovery probe will fetch a manifest for.
 *
 * The listing walk is already bounded by {@link MAX_DISCOVERY_PAGES}; this
 * bounds the SECOND cost, one HTTP round trip per surviving candidate. Newest
 * first, so the cap only ever truncates the tail - and a floor that no RC build
 * in the five newest can clear is not one an older RC build is going to clear
 * either. Truncation is logged rather than silent, because "we found nothing"
 * and "we stopped looking" are different answers.
 */
const MAX_RC_RECOVERY_MANIFEST_FETCHES = 5;

/**
 * Wall-clock ceiling for the whole RC probe.
 *
 * The fetch-count budget above bounds how many requests are made; it does not
 * bound how long one of them takes. A stalled TCP connection never rejects, so
 * without a deadline the `manual` fallback this design leans on is simply never
 * reached and the blocking dialog sits on a spinner indefinitely - the one
 * outcome every arm of this surface is written to avoid.
 *
 * THE WHOLE PROBE, not per request, and deliberately: the two fetch helpers are
 * shared with the shipping discovery path (`resolveDesktopReleaseFeed`), and
 * threading a signal through them would change update behaviour well outside
 * this recovery flow. Racing the composed probe bounds the answer without
 * touching either.
 *
 * The loser of the race is abandoned rather than cancelled - its socket closes
 * when the runtime gives up - which is acceptable because the probe is
 * read-only and mutates nothing on timeout.
 */
const RC_RECOVERY_PROBE_DEADLINE_MS = 15_000;

/**
 * In-flight RC probes, keyed by the floor they are probing for.
 *
 * Every window renders its own copy of the blocking recovery surface, and they
 * all mount at once when a host raises its floor mid-session - so without this
 * one rejection fans out into one paginated GitHub walk per window. Keyed by
 * epoch rather than shared outright because two hosts with different floors are
 * two different questions, and the cheaper answer must not be reused for the
 * stricter one.
 *
 * Only the IN-FLIGHT promise is shared; nothing is cached past settlement. A
 * probe is cheap relative to how rarely this surface opens, and a cached "no RC
 * build clears this" would outlive the publication of the build that does.
 */
const rcRecoveryProbesInFlight = new Map<
  number,
  Promise<DesktopReleaseCandidate | null>
>();

/**
 * THE recovery decision for a client the host refused at its epoch gate.
 *
 * Decided here, in main, because every input lives here - see
 * {@link DesktopCompatRecoveryPlan} for why the renderer gets a route and not
 * the facts behind it.
 *
 * `hostAllowsRcRecovery` is passed in rather than read from the requirement,
 * because the requirement is a wire object and its interpretation
 * (`hostReleaseChannelAllowsRcRecovery` - only the exact string `rc`) belongs to
 * the protocol package the renderer already imports. Main is told the verdict,
 * not the channel string, so there is no second place that could decide `dev`
 * or an unknown future line authorizes an RC hop.
 *
 * IT HAS ONE SIDE EFFECT, and only in the direction of safety: an insufficient
 * held candidate is discarded where the platform permits (§5's disarm-on-
 * detection). That is not incidental to answering the question - a Windows user
 * who quits while an insufficient build is staged installs it and relaunches
 * into the same rejection, and this is the moment we learn it is insufficient.
 */
export async function resolveCompatRecovery(input: {
  readonly minimumEpoch: number;
  readonly hostAllowsRcRecovery: boolean;
}): Promise<DesktopCompatRecoveryPlan> {
  await updaterInitialized;
  if (updaterInitState !== "initialized") {
    // No feed, no candidate, and no ability to acquire either. The manual link
    // is the only honest answer, and it is the one this surface falls back to.
    return manualRecoveryPlan();
  }
  // An automatic check deliberately leaves the public snapshot at `idle`.
  // Wait for it before deciding the selected feed cannot help; otherwise a
  // faster RC probe can offer an unnecessary prerelease opt-in while the
  // stable check is about to publish a sufficient candidate.
  while (checkInFlight) {
    await checkSettled;
  }
  const held = currentSnapshot;
  const holdsCandidate =
    held.status === "available" ||
    held.status === "downloading" ||
    held.status === "ready" ||
    // A failed Linux install keeps its download: the prepared manual steps
    // still apply it, so discarding it here would leave no way to finish.
    (held.status === "error" && held.installGuidance !== null);
  if (
    holdsCandidate &&
    held.latestCompatibilityEpoch !== null &&
    held.latestCompatibilityEpoch >= input.minimumEpoch
  ) {
    // The selected feed already holds a build that clears the floor. No channel
    // change is offered even if the host is on RC - the update the user already
    // has is the shorter path, and an RC opt-in they did not need is one they
    // cannot easily undo.
    return {
      route: "update-available",
      rcCandidateVersion: null,
      stagedVersion: null,
    };
  }
  // Past here the selected feed cannot help: either it holds nothing, or what it
  // holds is of an unknown or insufficient generation.
  if (updateArtifactStaged) {
    if (!canDiscardStagedUpdate()) {
      // macOS: the staged build applies at the next quit whatever anyone does,
      // and RC opt-in stays refused until it has. Say that, rather than offer a
      // channel change that would return `refused-update-pending`.
      return {
        route: "restart-to-clear-staged",
        rcCandidateVersion: null,
        stagedVersion: held.latestVersion,
      };
    }
    discardStagedUpdate();
  } else if (holdsCandidate && canDiscardStagedUpdate()) {
    // Nothing staged YET, but the updater is holding or fetching a candidate we
    // have just established cannot clear the floor. Lowering the flag now means
    // the download's completion never registers a quit handler at all, which is
    // better than lowering it after the artifact lands.
    //
    // GATED ON `holdsCandidate` deliberately. Disarming on the bare insufficient
    // path would also fire when the updater holds NOTHING - the common case for
    // this dialog - and quit-time install stays off for the rest of the process
    // once lowered. That would silently cost a user their auto-install for a
    // perfectly good update they fetch later in the same session, to defend
    // against an artifact that does not exist.
    disarmQuitInstall();
  }
  if (!input.hostAllowsRcRecovery) {
    return manualRecoveryPlan();
  }
  // AN ACTIVE DOWNLOAD FORECLOSES THE RC HOP, whatever the probe would find.
  // `performChannelChange` refuses unconditionally while a transfer is in
  // flight - there is no `CancellationToken` plumbed, so that refusal cannot be
  // relaxed - and offering `enable-rc` here would put up a button whose only
  // possible outcome is `refused-update-pending`, reported to the user as
  // nothing happening at all. The download settles on its own; recovery
  // re-resolves and reaches the RC offer then.
  if (downloadInProgress || currentSnapshot.status === "downloading") {
    return manualRecoveryPlan();
  }
  // THE EFFECTIVE MODE, not the persisted preference and not
  // `currentSnapshot.allowPrerelease`.
  //
  // `explicit-prerelease` is the case this guard has always covered: the feed
  // checked above WAS the prerelease feed, so there is no second line left to
  // look on, and `setAllowPrereleaseUpdates(true)` would answer `unchanged` -
  // a button that reports success and changes nothing.
  //
  // `implicit-rc-line` is the case the mode model adds, and it is worse than a
  // no-op. An RC build already receives its own line's candidates, so the
  // probe would offer an opt-in that changes no current discovery behavior
  // while PERSISTING a broad prerelease preference the user never asked for -
  // one that outlives the RC install and keeps them on prereleases after they
  // reach stable. Implicit participation is derived and must never be written
  // to disk, so the `enable-rc` route stays reserved for a stable-only app
  // giving explicit consent.
  if (effectiveChannelMode() !== "stable-only") {
    return manualRecoveryPlan();
  }
  const candidate = await probeRcRecoveryCandidate(input.minimumEpoch);
  if (candidate === null) {
    return manualRecoveryPlan();
  }
  return {
    route: "enable-rc",
    rcCandidateVersion: candidate.version,
    stagedVersion: null,
  };
}

function manualRecoveryPlan(): DesktopCompatRecoveryPlan {
  return { route: "manual", rcCandidateVersion: null, stagedVersion: null };
}

/**
 * Does an RC build exist that would clear this floor?
 *
 * READ-ONLY, and that is the property that makes it safe to run from a blocking
 * dialog on a channel the user has not opted into: no `setFeedURL`, no
 * `channelGeneration` bump, no snapshot mutation, no `autoUpdater` touch of any
 * kind. `resolveDesktopReleaseFeed` - the shipping discovery path - does all
 * four, which is exactly why this is a separate function rather than a flag on
 * that one.
 *
 * SELECTOR-FAITHFUL: enabling prereleases makes the shipping resolver consider
 * stable and RC tags together, newest-first. The probe must inspect that same
 * ordered set and decide from the FIRST usable candidate. Skipping an
 * insufficient stable candidate to offer an older sufficient RC would promise
 * a build the updater will never select after consent.
 *
 * DEEP-VALIDATED before its epoch or channel can authorize an offer, with the same
 * `validateDesktopReleaseManifest` the shipping path uses: a candidate that
 * would fail the OS floor, the architecture filter, or a missing checksum is
 * not a remedy, and offering it would spend the user's channel opt-in on a
 * build their updater then refuses to install.
 */
async function probeRcRecoveryCandidate(
  minimumEpoch: number,
): Promise<DesktopReleaseCandidate | null> {
  const existing = rcRecoveryProbesInFlight.get(minimumEpoch);
  if (existing !== undefined) {
    return existing;
  }
  const controller = new AbortController();
  const probe = withRcRecoveryProbeDeadline(
    runRcRecoveryProbe(minimumEpoch, controller.signal),
    controller,
  ).catch((error: unknown) => {
    // A probe failure is not a verdict about RC - it is "we could not find
    // out". Route it exactly like "nothing found": the manual link. Surfacing
    // a discovery error on top of "your app is too old" adds noise to a state
    // that already has one clear instruction.
    log.warn(
      "[updater] RC recovery probe failed",
      credentialSafeLogValue(error),
    );
    return null;
  });
  rcRecoveryProbesInFlight.set(minimumEpoch, probe);
  try {
    return await probe;
  } finally {
    rcRecoveryProbesInFlight.delete(minimumEpoch);
  }
}

/**
 * Resolves to the probe's answer, or to `null` once
 * {@link RC_RECOVERY_PROBE_DEADLINE_MS} elapses - whichever happens first.
 *
 * Timing out is reported as "no sufficient RC candidate", which is the same
 * conservative answer a failed probe gives. It is never reported as an error:
 * the caller's only use for the distinction would be to show it, and a network
 * diagnostic stacked on "your app is too old" is noise in a state that already
 * has one clear instruction.
 *
 * The timer is unref'd so a probe running as the app quits cannot hold the
 * process open, and cleared on the winning path so a resolved probe leaves no
 * pending handle behind.
 */
function withRcRecoveryProbeDeadline(
  probe: Promise<DesktopReleaseCandidate | null>,
  controller: AbortController,
): Promise<DesktopReleaseCandidate | null> {
  let timer: NodeJS.Timeout | null = null;
  const deadline = new Promise<DesktopReleaseCandidate | null>((resolve) => {
    timer = setTimeout(() => {
      log.warn("[updater] RC recovery probe timed out", {
        deadlineMs: RC_RECOVERY_PROBE_DEADLINE_MS,
      });
      controller.abort();
      resolve(null);
    }, RC_RECOVERY_PROBE_DEADLINE_MS);
    timer.unref?.();
  });
  return Promise.race([probe, deadline]).finally(() => {
    if (timer !== null) clearTimeout(timer);
  });
}

async function runRcRecoveryProbe(
  minimumEpoch: number,
  signal: AbortSignal,
): Promise<DesktopReleaseCandidate | null> {
  const coordinate = resolveUpdateRepo();
  if (coordinate === null) {
    return null;
  }
  const all = await collectDesktopReleaseCandidates(coordinate, signal);
  const releaseCandidates = [...all].sort((a, b) =>
    compareHostVersions(b.version, a.version),
  );
  const token = currentPrivateUpdateToken().trim();
  const channelFile = platformChannelFile();
  const currentOsRelease = osRelease();
  const isArm64Mac = process.platform === "darwin" ? isArm64MacTarget() : false;
  let fetched = 0;
  for (const candidate of releaseCandidates) {
    if (fetched >= MAX_RC_RECOVERY_MANIFEST_FETCHES) {
      log.info("[updater] RC recovery probe stopped at its fetch budget", {
        budget: MAX_RC_RECOVERY_MANIFEST_FETCHES,
        remaining: releaseCandidates.length - fetched,
      });
      return null;
    }
    if (!isPlatformCompatibleRelease(candidate, linuxPackageType)) {
      continue;
    }
    const request = resolveDesktopManifestRequest(
      coordinate.owner,
      coordinate.repo,
      candidate,
      token,
    );
    if (request === null) {
      continue;
    }
    fetched += 1;
    const rawManifest = await fetchDesktopReleaseManifest(request, signal);
    if (rawManifest === null) {
      continue;
    }
    const validation = validateDesktopReleaseManifest(
      rawManifest,
      channelFile,
      request.url,
      candidate,
      linuxPackageType,
      currentOsRelease,
      isArm64Mac,
    );
    if (validation.ok) {
      const epoch = readManifestCompatibilityEpoch(
        rawManifest,
        channelFile,
        request.url,
      );
      const isRc = isCanonicalReleaseCandidate(candidate.version);
      const isNewer =
        compareHostVersions(candidate.version, CURRENT_VERSION) > 0;
      if (!isRc || !isNewer || epoch === null || epoch < minimumEpoch) {
        log.info("[updater] RC recovery probe found no selectable RC remedy", {
          selectedVersion: candidate.version,
          compatibilityEpoch: epoch,
          minimumEpoch,
          isRc,
          isNewer,
        });
        return null;
      }
      log.info("[updater] RC recovery probe found a sufficient candidate", {
        version: candidate.version,
        compatibilityEpoch: epoch,
        minimumEpoch,
      });
      return candidate;
    }
    log.warn("[updater] RC recovery probe skipping an unusable candidate", {
      version: candidate.version,
      reason: validation.reason,
    });
  }
  return null;
}

export function checkForUpdatesAfterResume(isDev: boolean): void {
  const nowMs = Date.now();
  if (nowMs - lastResumeCheckAtMs < AUTOMATIC_RESUME_CHECK_DEBOUNCE_MS) {
    return;
  }
  lastResumeCheckAtMs = nowMs;
  void checkForUpdatesNow(isDev, "automatic");
}

/**
 * Starts downloading the newest build once the user opts into the update on
 * offer. Only valid once the feed reported an update as `available`; a second
 * call while already downloading is a no-op (re-asserts the state).
 */
export function startUpdateDownload(): DesktopAppUpdateSnapshot {
  // Readiness guard (finding 1): a download is only reachable once a candidate
  // has been surfaced as `available`, which requires initialization to have
  // completed and attached the listeners that produce that state. This synchronous
  // guard keeps the entry point (and its download/error UX) unchanged while making
  // it impossible to touch electron-updater before the persisted channel/feed are
  // authoritative or after a failed init.
  if (updaterInitState !== "initialized") {
    return currentSnapshot;
  }
  // Updates can't be installed from this location (read-only volume), so never
  // start a download that would fail at install time. The renderer also
  // disables the trigger, but guard here too. Re-emit so the live blocked
  // reason (resolved lazily) reaches the renderer instead of returning a
  // snapshot frozen at the last emit.
  if (currentInstallBlockedReason(currentSnapshot.latestVersion) !== null) {
    return emitSnapshot({});
  }
  if (currentSnapshot.status === "downloading" || downloadInProgress) {
    return currentSnapshot;
  }
  if (currentSnapshot.status !== "available") {
    return currentSnapshot;
  }
  // Refuse to download a candidate whose channel was superseded (a channel
  // change clears `candidateGeneration`); the queued re-check will surface the
  // new channel's candidate instead.
  if (candidateGeneration !== channelGeneration) {
    return currentSnapshot;
  }
  // A channel change in flight resets this offer when it lands, and its own
  // check then offers the new channel's build.
  if (pendingChannelChanges > 0) {
    return currentSnapshot;
  }
  downloadInProgress = true;
  downloadIntent = "manual";
  emitSnapshot({
    status: "downloading",
    downloadProgress: 0,
    errorMessage: null,
    lastCheckedAt: new Date().toISOString(),
    lastCheckIntent: "manual",
  });
  // Some installed updater implementations throw *synchronously* while resolving
  // the download (e.g. during file resolution) rather than returning a rejected
  // promise. Attaching `.catch` to the call result would miss that throw, leaving
  // `downloadInProgress`/`downloading` stranded forever (finding 7). Wrapping the
  // call in an async IIFE funnels both a synchronous throw and an async rejection
  // into the one `.catch`, so either way the download takes the single
  // reset/error transition in `handleUpdaterError`.
  let managedOrigins = selectedDesktopRelease?.origins !== undefined;
  void (async () => {
    // The offer can be hours old, and staging ships several builds a day. Ask
    // again and fetch the newest build, so the restart does not land on a
    // build that is already behind. A check still running finishes first, so
    // the two cannot point the updater at different releases. Either answer
    // can withdraw the offer, which ends this download.
    await checkSettled;
    if (!downloadInProgress) return;
    const asked = await checkNewestRelease();
    if (!downloadInProgress) return;
    if (!asked) {
      publishNoNewerRelease("manual");
      return;
    }
    const release = selectedDesktopRelease;
    managedOrigins = release?.origins !== undefined;
    originOperation = managedOrigins;
    try {
      try {
        await autoUpdater.downloadUpdate();
      } catch (failure) {
        const originalError = await settleStagingOriginError(failure);
        // Squirrel may already own the ZIP even if wrapper bookkeeping failed.
        if (
          pendingMacUpdate !== null ||
          currentSnapshot.status === "ready" ||
          release === null
        ) {
          throw originalError;
        }
        try {
          if (!(await advanceDesktopReleaseOrigin())) throw originalError;
          const retry = await checkCurrentDesktopOrigin();
          if (!retry.isUpdateAvailable) throw originalError;
          await autoUpdater.downloadUpdate();
        } catch (alternateError) {
          await settleStagingOriginError(alternateError);
          throw originalError;
        }
      }
    } finally {
      originOperation = false;
    }
  })().catch((err: unknown) => {
    log.warn("[updater] download failed", credentialSafeLogValue(err));
    handleUpdaterError(err, managedOrigins);
  });
  return currentSnapshot;
}

export function installDownloadedUpdate(): DesktopAppUpdateSnapshot {
  // Readiness guard (finding 1): install is only reachable once an artifact has
  // reached "ready", which requires initialization. Refuse before init (or after
  // a failed init) rather than hand off to a not-yet-configured updater.
  if (updaterInitState !== "initialized") {
    return currentSnapshot;
  }
  if (currentSnapshot.status !== "ready") {
    emitSnapshot({
      status: "error",
      errorMessage: "No downloaded update is ready to install.",
      lastCheckedAt: currentSnapshot.lastCheckedAt,
      lastCheckIntent: "manual",
    });
    return currentSnapshot;
  }
  // Re-entrancy guard. The quit this triggers is bounded but not instant, and
  // the restart affordances live in every window, so a second request can
  // arrive mid-quit. `status` is still "ready" at that point (the artifact is
  // staged until the process ends), so the check above can't catch it - handing
  // a second `quitAndInstall` to electron-updater mid-install is not something
  // we rely on it to tolerate.
  if (installingUpdate) {
    log.info("[updater] install already in flight - ignoring repeat request");
    return currentSnapshot;
  }
  installingUpdate = true;
  // Publish before handing off: this is the only signal the renderer gets that
  // an install started (a successful install emits nothing further - it ends
  // the process), and it's what disarms the restart affordances in every window.
  emitSnapshot({});
  if (linuxPackageType !== null && hasNoNewPrivileges()) {
    const file =
      typeof linuxDownloadedFile === "string" &&
      isAbsolute(linuxDownloadedFile) &&
      linuxDownloadedFile.endsWith(`.${linuxPackageType}`)
        ? linuxDownloadedFile
        : null;
    try {
      if (file === null) throw new Error("Missing downloaded Linux package");
      installThroughUserManager(linuxPackageType, file);
    } catch (err) {
      log.warn(
        "[updater] Linux package install failed",
        credentialSafeLogValue(err),
      );
      installingUpdate = false;
      // A desktop policy can keep the restriction in place across launches.
      // Keep the downloaded package available through "Finish update".
      linuxInstallGuidance =
        file === null
          ? null
          : buildLinuxUpdateGuidance(
              linuxPackageType,
              currentSnapshot.latestVersion,
              file,
            );
      emitSnapshot({
        status: "error",
        errorMessage:
          "The update didn't finish. Quit and reopen Traycer, then update again.",
        lastCheckedAt: new Date().toISOString(),
        lastCheckIntent: "manual",
      });
      return currentSnapshot;
    }
    reopenAfterLinuxUpdate(true);
    app.quit();
    return currentSnapshot;
  }
  try {
    autoUpdater.quitAndInstall(false, true);
  } catch (err) {
    // Some installed updater implementations throw *synchronously* here rather
    // than rejecting (same hazard the download path guards against). Without
    // this, `handleUpdaterError` never runs: no error snapshot is emitted, so
    // `installInFlight` stays raised and every restart affordance is left
    // permanently disabled with no way back. Route it through the same handler
    // as an async failure - its `installingUpdate` branch lowers the flag and
    // emits the error. Call it BEFORE clearing the flag; that branch is
    // selected by it.
    log.warn("[updater] install handoff threw", credentialSafeLogValue(err));
    handleUpdaterError(err, false);
  }
  return currentSnapshot;
}

/**
 * True once {@link installDownloadedUpdate} has handed off to
 * `quitAndInstall`. The `before-quit` handler uses this to authorize the
 * resulting quit rather than intercepting it with the unsynced-edits prompt.
 */
export function isInstallingUpdate(): boolean {
  return installingUpdate;
}

/**
 * `allowPrerelease` reports whether THE CURRENT CHECK effectively allows
 * prereleases - the derived effect of the mode, not the saved preference.
 *
 * An RC build following its own line reports `true` while its persisted
 * preference is `false`, and that is the honest answer to the question every
 * consumer is actually asking ("could this updater hand me an RC?"). If product
 * UI ever needs to distinguish "the user asked for prereleases" from "this
 * build follows its own line", that is a DISTINCT field - overloading this one
 * is how the recovery dialog came to offer an opt-in to a build that already
 * had one.
 */
export function getAppUpdateSnapshot(): DesktopAppUpdateSnapshot {
  const allowPrerelease = modeAllowsPrerelease(effectiveChannelMode());
  return currentSnapshot.allowPrerelease === allowPrerelease
    ? currentSnapshot
    : { ...currentSnapshot, allowPrerelease };
}

export function onAppUpdateChange(listener: AppUpdateListener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

async function canCheckForUpdates(isDev: boolean): Promise<boolean> {
  // `isDev` is the dev deploy slot (the development build) - it never has a
  // real update feed, so skip the updater entirely.
  if (isDev) return false;
  // `electron-builder --dir` (used by `make install-desktop-staging`
  // and `make install-desktop-production` for dogfood installs)
  // never emits `app-update.yml`. With no feed config on disk,
  // `electron-updater` throws ENOENT every launch and clutters the
  // log. Real CI release builds DO emit the file via the `publish`
  // configuration, so the file's presence is a faithful "has a real
  // update feed" signal.
  const feedConfigPath = join(process.resourcesPath, "app-update.yml");
  return access(feedConfigPath).then(
    () => true,
    () => false,
  );
}

function configurePrivateGitHubUpdateFeed(): void {
  const token = currentPrivateUpdateToken().trim();
  if (token.length === 0) {
    return;
  }
  const coordinate = parseGitHubRepoCoordinate(PRIVATE_UPDATE_REPO);
  if (coordinate === null) {
    log.warn(
      "[updater] private GitHub update token is configured but VITE_TRAYCER_DESKTOP_UPDATE_REPO is not a valid owner/repo coordinate",
    );
    return;
  }
  const feed: PrivateGitHubUpdateFeed = {
    provider: "github",
    owner: coordinate.owner,
    repo: coordinate.repo,
    private: true,
    token,
  };
  autoUpdater.setFeedURL(feed);
  log.debug("[updater] configured private GitHub update feed", {
    repo: `${coordinate.owner}/${coordinate.repo}`,
  });
}

// Resolves the repository the update feed targets. Without a private token, an
// unset/invalid coordinate falls back to the public production repo. WITH a
// token, an invalid coordinate returns null so callers fail closed: a private
// token must never authenticate against, or move the build onto, the public
// feed (review finding 2).
function resolveUpdateRepo(): GitHubRepoCoordinate | null {
  const parsed = parseGitHubRepoCoordinate(PRIVATE_UPDATE_REPO);
  if (
    DESKTOP_RELEASE_CHANNEL === "staging" ||
    currentPrivateUpdateToken().trim().length > 0
  ) {
    return parsed;
  }
  return parsed ?? { owner: "traycerai", repo: "traycer" };
}

// True when a private update token is configured but its repository coordinate
// is invalid. In that state no feed can be safely resolved, so every check is
// refused up front (fail closed) rather than falling through to the packaged
// public feed.
function invalidPrivateConfig(): boolean {
  return (
    (DESKTOP_RELEASE_CHANNEL === "staging" ||
      currentPrivateUpdateToken().trim().length > 0) &&
    parseGitHubRepoCoordinate(PRIVATE_UPDATE_REPO) === null
  );
}

/**
 * Resolves the compatible desktop release this mode selects from the CDN
 * index or GitHub discovery and pins electron-updater to that exact release. The repository also hosts host and CLI releases, so
 * electron-updater's built-in `allowPrerelease` GitHub path is unsafe: it
 * selects the newest prerelease without respecting the `desktop-v` namespace.
 * Returns null when no selectable desktop release exists (genuine "up to
 * date"); throws on a discovery error (surfaced as a check failure).
 */
async function resolveDesktopReleaseFeed(
  mode: DesktopUpdateChannelMode,
): Promise<DesktopUpdateFeed | null> {
  const coordinate = resolveUpdateRepo();
  if (coordinate === null) {
    throw new Error(
      "Desktop update repository is not a valid owner/repo coordinate for the configured private update token",
    );
  }
  const generation = channelGeneration;
  const release = await findNewestDesktopRelease(coordinate, mode);
  if (generation !== channelGeneration) return null;
  selectedDesktopRelease = release;
  if (release === null) return null;
  const token = currentPrivateUpdateToken().trim();
  log.debug("[updater] configured desktop release feed", {
    version: release.version,
    private: token.length > 0,
  });
  return buildDesktopReleaseFeed(
    coordinate.owner,
    coordinate.repo,
    release,
    token,
    // The private provider resolves installers through opaque asset URLs, so it
    // needs the running package's format to keep `findFile` from falling
    // through to `files[0]` and handing `dpkg -i` an AppImage. This is the same
    // value discovery filters candidates with, resolved once at install time.
    linuxPackageType,
    // Same reason, for the other filename-dependent selector: with no filename
    // in the URL, `MacUpdater.filterFilesForArch` cannot tell the arm64 ZIP
    // from the x64 one. Resolved exactly as discovery resolves it, so the
    // provider and `releaseHasApplicableInstaller` cannot disagree about which
    // build this Mac can run.
    process.platform === "darwin" ? isArm64MacTarget() : false,
  );
}

function applyDesktopReleaseFeed(feed: DesktopUpdateFeed): void {
  // The public generic feed is unauthenticated and the private custom provider
  // carries its own per-request auth headers, so clear any global header - a
  // stale token must never ride along onto the wrong feed.
  autoUpdater.requestHeaders = null;
  autoUpdater.setFeedURL(feed);
}

async function findNewestDesktopRelease(
  coordinate: GitHubRepoCoordinate,
  mode: DesktopUpdateChannelMode,
): Promise<DesktopReleaseCandidate | null> {
  const signal = usesCdnDesktopUpdates()
    ? AbortSignal.timeout(120_000)
    : undefined;
  let candidates: readonly DesktopReleaseCandidate[];
  if (!usesCdnDesktopUpdates()) {
    candidates = await collectDesktopReleaseCandidates(coordinate, undefined);
  } else {
    try {
      const index = await fetchDesktopReleaseIndex(
        DESKTOP_RELEASE_CHANNEL === "staging"
          ? "staging"
          : mode === "stable-only"
            ? "stable"
            : "rc",
        coordinate.owner,
        coordinate.repo,
        signal,
      );
      candidates =
        mode === "stable-only"
          ? index.versions.filter((it) => it.version === index.stableHead)
          : index.versions;
    } catch (error) {
      log.debug(
        "[updater] desktop index unavailable; using GitHub discovery",
        credentialSafeLogValue(error),
      );
      candidates =
        mode === "stable-only"
          ? [await fetchLatestDesktopRelease(coordinate, signal)]
          : await collectGitHubDesktopReleaseCandidates(coordinate, signal);
    }
  }
  // Evaluate candidates newest-first, actually fetching + parsing each channel
  // manifest and fully validating it (tag/version agreement, checksums,
  // referenced installer assets, applicable installer, OS compatibility). The
  // first genuinely usable release wins; a broken, partial, or incompatible
  // newer release is skipped so an older applicable one is chosen instead of
  // committing the feed to a candidate that only fails once electron-updater
  // parses its manifest (cold-review finding 4).
  //
  // MODE FILTERS FIRST, and newest-first ordering is what gives the implicit
  // line its stable priority for free: the comparator ranks stable `X.Y.Z`
  // above every `X.Y.Z-rc.M`, so once the line's stable release is published it
  // is simply the head of the ordered list. The eligibility filter is what
  // keeps `X.Y+1.0-rc.1` out of that list entirely.
  const ordered = [...candidates]
    .filter((candidate) =>
      isSelectableCandidate({
        mode,
        installedVersion: CURRENT_VERSION,
        candidateVersion: candidate.version,
        isStrictlyNewer:
          compareHostVersions(candidate.version, CURRENT_VERSION) > 0,
      }),
    )
    .sort((a, b) => compareHostVersions(b.version, a.version));
  if (mode === "implicit-rc-line") {
    log.debug("[updater] implicit RC-line candidates", {
      currentVersion: CURRENT_VERSION,
      candidates: ordered.map((candidate) => candidate.version),
    });
  }
  const channelFile = platformChannelFile();
  const currentOsRelease = osRelease();
  // Resolved consistently with MacUpdater so discovery filters manifests by the
  // same architecture the installed updater applies at download time. Only
  // meaningful on macOS; false elsewhere.
  const isArm64Mac = process.platform === "darwin" ? isArm64MacTarget() : false;
  let discoveryError: unknown = null;
  for (const candidate of ordered) {
    // Cheap asset-presence gate first: never spend a manifest fetch on a release
    // that doesn't even publish this platform's manifest + applicable installer.
    if (!isPlatformCompatibleRelease(candidate, linuxPackageType)) {
      continue;
    }
    const origins = candidate.origins;
    let firstError: unknown = null;
    for (let index = 0; index < (origins?.length ?? 1); index += 1) {
      let attempt =
        origins === undefined
          ? candidate
          : { ...candidate, origins: origins.slice(index) };
      try {
        attempt = await materializeDesktopReleaseOrigin(
          attempt,
          coordinate,
          signal,
        );
      } catch (error) {
        firstError ??= error;
        continue;
      }
      const request = resolveDesktopManifestRequest(
        coordinate.owner,
        coordinate.repo,
        attempt,
        currentPrivateUpdateToken().trim(),
      );
      if (request === null) continue;
      try {
        const rawManifest = await fetchDesktopReleaseManifest(request, signal);
        if (rawManifest === null) {
          if (origins !== undefined)
            firstError ??= new DesktopReleaseManifestUnavailableError();
          continue;
        }
        const validation = validateDesktopReleaseManifest(
          rawManifest,
          channelFile,
          request.url,
          attempt,
          linuxPackageType,
          currentOsRelease,
          isArm64Mac,
        );
        if (validation.ok) {
          return {
            ...attempt,
            manifestIdentity: readDesktopManifestIdentity(
              rawManifest,
              request.url,
            ),
          };
        }
        log.warn("[updater] skipping unusable desktop release", {
          version: candidate.version,
          reason: validation.reason,
        });
      } catch (error) {
        if (origins === undefined) throw error;
        firstError ??= error;
      }
    }
    discoveryError ??= firstError;
  }
  if (discoveryError !== null) throw discoveryError;
  return null;
}

async function ensureStagingDesktopToken(): Promise<void> {
  if (!stagingReleaseAuthRequired()) return;
  const token = await prepareStagingUpdateToken();
  if (token === null)
    throw new AuthenticationRequiredError(AUTHENTICATION_REQUIRED_MESSAGE);
  stagingUpdateToken = token;
}

async function materializeDesktopReleaseOrigin(
  release: DesktopReleaseCandidate,
  coordinate: GitHubRepoCoordinate,
  signal: AbortSignal | undefined,
): Promise<DesktopReleaseCandidate> {
  const origin = release.origins?.[0];
  if (DESKTOP_RELEASE_CHANNEL !== "staging" || origin?.blockMapAssets !== null)
    return release;
  await ensureStagingDesktopToken();
  let assets = origin.assets;
  if (assets === undefined) {
    const response = await fetchStagingGitHubRelease(
      `https://api.github.com/repos/${coordinate.owner}/${coordinate.repo}/releases/tags/${encodeURIComponent(release.tag)}`,
      {
        headers: {
          accept: "application/vnd.github+json",
          authorization: `token ${currentPrivateUpdateToken().trim()}`,
        },
        signal,
      },
    );
    if (!response.ok) {
      await cancelResponseBody(response);
      if (response.status === 404)
        await assertStagingRepositoryVisible(
          coordinate,
          {
            accept: "application/vnd.github+json",
            authorization: `token ${currentPrivateUpdateToken().trim()}`,
          },
          signal,
        );
      throw new Error(
        `GitHub exact desktop release failed with HTTP ${response.status}`,
      );
    }
    const raw: unknown = await response.json();
    const [candidate] = projectDesktopRelease(raw, "staging");
    if (candidate === undefined || candidate.tag !== release.tag)
      throw new Error(
        "GitHub retry did not identify the selected staging release",
      );
    assets = candidate.assets;
  }
  const prefix = `https://api.github.com/repos/${coordinate.owner}/${coordinate.repo}/releases/assets/`;
  if (assets.some((asset) => !asset.url.startsWith(prefix)))
    throw new Error(
      "Staging release assets must use the exact GitHub asset origin",
    );
  return { ...release, assets };
}

// CDN failures say nothing about a GitHub lease. A private-provider 404 can be
// GitHub hiding a revoked credential, so settle that verdict before the held
// updater error event is discarded or the next origin replaces this one.
async function settleStagingOriginError(error: unknown): Promise<unknown> {
  if (
    DESKTOP_RELEASE_CHANNEL !== "staging" ||
    selectedDesktopRelease?.origins?.[0]?.blockMapAssets !== null
  )
    return error;
  if (
    isStagingAuthFailure(error) ||
    (isStagingMasked404Candidate(error) &&
      (await stagingCredentialRejected(undefined)))
  ) {
    discardStagingUpdateTokenForLog();
    return isStagingAuthFailure(error)
      ? error
      : new AuthenticationRequiredError(AUTHENTICATION_REQUIRED_MESSAGE);
  }
  return error;
}

async function checkCurrentDesktopOrigin(): Promise<UpdateCheckResult> {
  let result: UpdateCheckResult | null;
  try {
    result = await autoUpdater.checkForUpdates();
  } catch (error) {
    throw await settleStagingOriginError(error);
  }
  const release = selectedDesktopRelease;
  if (
    result === null ||
    release === null ||
    result.updateInfo.version !== release.version ||
    desktopManifestIdentity(result.updateInfo) !== release.manifestIdentity
  ) {
    throw new Error(
      "Desktop update origin changed the selected version or asset identity",
    );
  }
  return result;
}

async function checkSelectedDesktopRelease(): Promise<void> {
  let result: UpdateCheckResult;
  try {
    result = await checkCurrentDesktopOrigin();
  } catch (originalError) {
    try {
      if (!(await advanceDesktopReleaseOrigin())) throw originalError;
      result = await checkCurrentDesktopOrigin();
    } catch (alternateError) {
      if (isStagingAuthFailure(alternateError))
        discardStagingUpdateTokenForLog();
      throw originalError;
    }
  }
  if (result.isUpdateAvailable) handleUpdateAvailable(result.updateInfo);
  else handleUpdateNotAvailable(result.updateInfo);
}

async function advanceDesktopReleaseOrigin(): Promise<boolean> {
  const release = selectedDesktopRelease;
  const coordinate = resolveUpdateRepo();
  if (
    isSupersededCheckGeneration() ||
    release === null ||
    coordinate === null ||
    (release.origins?.length ?? 0) < 2
  )
    return false;
  const next = await materializeDesktopReleaseOrigin(
    { ...release, origins: release.origins?.slice(1) },
    coordinate,
    undefined,
  );
  if (isSupersededCheckGeneration()) return false;
  selectedDesktopRelease = next;
  applyDesktopReleaseFeed(
    buildDesktopReleaseFeed(
      coordinate.owner,
      coordinate.repo,
      next,
      currentPrivateUpdateToken().trim(),
      linuxPackageType,
      process.platform === "darwin" ? isArm64MacTarget() : false,
    ),
  );
  return true;
}

async function fetchLatestDesktopRelease(
  coordinate: GitHubRepoCoordinate,
  signal: AbortSignal | undefined,
): Promise<DesktopReleaseCandidate> {
  const response = await fetchStagingGitHubRelease(
    `https://api.github.com/repos/${coordinate.owner}/${coordinate.repo}/releases/latest`,
    { headers: { accept: "application/vnd.github+json" }, signal },
  );
  if (!response.ok) {
    await cancelResponseBody(response);
    throw new Error(
      `GitHub desktop Latest discovery failed with HTTP ${response.status}`,
    );
  }
  const raw: unknown = await response.json();
  const [release] = projectDesktopRelease(raw, DESKTOP_RELEASE_CHANNEL);
  if (
    release === undefined ||
    !isSelectableCandidate({
      mode: "stable-only",
      candidateVersion: release.version,
      installedVersion: CURRENT_VERSION,
      isStrictlyNewer:
        compareHostVersions(release.version, CURRENT_VERSION) > 0,
    })
  ) {
    throw new Error("GitHub Latest does not identify a stable desktop release");
  }
  return {
    ...release,
    origins: desktopReleaseOrigins(
      coordinate.owner,
      coordinate.repo,
      release,
      null,
      true,
    ),
  };
}

async function collectDesktopReleaseCandidates(
  coordinate: GitHubRepoCoordinate,
  signal: AbortSignal | undefined,
): Promise<DesktopReleaseCandidate[]> {
  if (usesCdnDesktopUpdates()) {
    try {
      const index = await fetchDesktopReleaseIndex(
        DESKTOP_RELEASE_CHANNEL === "staging" ? "staging" : "rc",
        coordinate.owner,
        coordinate.repo,
        signal,
      );
      return [...index.versions];
    } catch (error) {
      if (signal?.aborted) throw error;
      log.debug(
        "[updater] desktop RC index unavailable; using GitHub discovery",
        credentialSafeLogValue(error),
      );
    }
  }
  return collectGitHubDesktopReleaseCandidates(coordinate, signal);
}

// Collects every `desktop-v*` candidate (RC-only consent applied by
// `projectDesktopRelease`) across pagination, without a manifest fetch, so the
// caller can order them and validate newest-first. Hitting the page cap with a
// still-full final page is a discovery error, not "no update", so a real release
// beyond the cap is never mistaken for "up to date".
async function collectGitHubDesktopReleaseCandidates(
  coordinate: GitHubRepoCoordinate,
  signal: AbortSignal | undefined,
): Promise<DesktopReleaseCandidate[]> {
  await ensureStagingDesktopToken();
  const token = currentPrivateUpdateToken().trim();
  const headers: Record<string, string> = {
    accept: "application/vnd.github+json",
  };
  if (token.length > 0) headers.authorization = `token ${token}`;

  const candidates: DesktopReleaseCandidate[] = [];
  for (let page = 1; page <= MAX_DISCOVERY_PAGES; page += 1) {
    const url = `https://api.github.com/repos/${coordinate.owner}/${coordinate.repo}/releases?per_page=100&page=${page}`;
    const response = await fetchStagingGitHubRelease(url, { headers, signal });
    if (!response.ok) {
      // Every arm below this point either throws or probes; none reads the
      // body. Release the socket first - see `cancelResponseBody`.
      await cancelResponseBody(response);
      // A 404 here is AMBIGUOUS, and the ambiguity is GitHub's: rather than
      // 403, it masks "this credential cannot see this repository" as "this
      // repository does not exist". A syntactically valid token without access
      // to the private staging repo therefore lands on this line, and the
      // generic Error it used to raise matched neither arm of
      // `isStagingAuthFailure` (401/403 only) - so the rejected lease was kept
      // and every later check in this process reused it, even after the user
      // re-authenticated.
      //
      // Resolved the same way the shared release-asset path resolves it, and
      // deliberately NOT by treating every 404 as an auth failure: a genuinely
      // absent repository and an unpublished tag both 404 with a perfectly
      // good token. The discriminator is the one request whose 404 cannot mean
      // anything else.
      if (response.status === 404 && token.length > 0) {
        await assertStagingRepositoryVisible(coordinate, headers, signal);
      }
      throw new Error(
        `GitHub release discovery failed with HTTP ${response.status}`,
      );
    }
    const raw: unknown = await response.json();
    if (!Array.isArray(raw)) {
      throw new Error("GitHub release discovery returned a malformed response");
    }
    candidates.push(
      ...raw.flatMap((value) =>
        projectDesktopRelease(value, DESKTOP_RELEASE_CHANNEL),
      ),
    );
    // A short page is GitHub's signal that no releases remain.
    if (raw.length < 100)
      return !usesCdnDesktopUpdates()
        ? candidates
        : candidates.map((release) => ({
            ...release,
            origins: desktopReleaseOrigins(
              coordinate.owner,
              coordinate.repo,
              release,
              null,
              true,
            ),
          }));
  }
  throw new Error(
    `GitHub release discovery exceeded the ${MAX_DISCOVERY_PAGES}-page safety limit`,
  );
}

/**
 * Turns a masked 404 from the release listing into an authentication verdict,
 * or leaves it alone.
 *
 * The repository coordinate is baked at build time, so `GET /repos/<o>/<r>`
 * returning 404 means the credential cannot see it - there is no other reading.
 * A visible repository means the 404 belonged to the listing itself and the
 * caller's original error stands, so nothing is thrown and no lease is
 * discarded. Costs one extra request, on the 404 path only.
 */
async function assertStagingRepositoryVisible(
  coordinate: GitHubRepoCoordinate,
  headers: Record<string, string>,
  signal: AbortSignal | undefined,
): Promise<void> {
  const probe = await fetchStagingGitHubRelease(
    `https://api.github.com/repos/${encodeURIComponent(coordinate.owner)}/${encodeURIComponent(coordinate.repo)}`,
    { headers, signal },
  );
  // Before the status check, not after: the visible-repository arm returns
  // without reading the body, and this probe runs once per failed update check
  // in a process that lives for days. The shared `assertRepositoryVisible` in
  // `github-release-auth/release-asset.ts` cancels in exactly this position;
  // this is the same helper, not a second copy of the idea.
  await cancelResponseBody(probe);
  if (probe.status !== 404) return;
  throw new AuthenticationRequiredError(AUTHENTICATION_REQUIRED_MESSAGE);
}

// Fetches a candidate's channel manifest bytes for validation. An HTTP error
// (403, or a 404 that survives the credential probe below - a broken or
// unpublished manifest) returns null so discovery treats the release as
// unusable and falls back to the next; a transport-level failure rejects so a
// genuine connectivity problem surfaces as a discovery error rather than a
// false "up to date". A 404 that the probe resolves to a rejected credential
// rejects too, for the same reason.
async function fetchDesktopReleaseManifest(
  request: {
    readonly url: string;
    readonly headers: Record<string, string>;
  },
  signal: AbortSignal | undefined,
): Promise<string | null> {
  const authenticatedGitHub =
    new URL(request.url).hostname === "api.github.com" &&
    request.headers.authorization !== undefined;
  const fetchManifest =
    new URL(request.url).hostname === "api.github.com"
      ? fetchStagingGitHubRelease
      : fetchDesktopReleaseObject;
  const response = await fetchManifest(request.url, {
    headers: request.headers,
    signal,
  });
  if (!response.ok) {
    await cancelResponseBody(response);
    // It is the only one whose failure mode is silent. The listing throws and
    // the download emits an error; this returns `null`, which discovery reads
    // as "unusable release, try the next one". So a credential that lost
    // access AFTER `/releases` answered - the private asset request is a
    // separate authorization - masks every candidate as unpublished, and the
    // check reports the client UP TO DATE while keeping the rejected lease
    // cached for every later check in the process. A wrong verdict that looks
    // like a right one.
    //
    // Resolved through the same probe, on the 404 path only and only when a
    // token is actually configured (`stagingCredentialRejected` gates both).
    // A probe that cannot answer - offline, rate limited - returns false and
    // leaves this release merely unusable, which is the same fail-safe
    // direction discovery and `settleMasked404` take.
    if (
      authenticatedGitHub &&
      response.status === 404 &&
      (await stagingCredentialRejected(signal))
    ) {
      throw new AuthenticationRequiredError(AUTHENTICATION_REQUIRED_MESSAGE);
    }
    // A RATE LIMIT IS NOT A MISSING MANIFEST. `fetchWithGitHubReleaseAuth`
    // deliberately hands a rate-limited 403 back rather than treating it as a
    // permission failure, and GitHub also answers 429; both arrive here as
    // "not ok" and would otherwise become `null`. Discovery reads `null` as
    // "this release is unusable, try the next" - so once the limit is hit
    // after `/releases` already answered, EVERY candidate is skipped and the
    // check reports UP TO DATE. That is the same wrong-verdict-that-looks-
    // right shape as the masked 404 above, from a transient cause.
    //
    // Thrown so it lands on the ordinary error path, exactly as the release
    // listing does for its own non-2xx: the lease is kept and the next check
    // retries. Uses the shared `isRateLimited` rather than re-reading the
    // headers here, so the rule has one definition - this call site has a real
    // `Response`, unlike the downloader path, which can only see a rendered
    // message.
    if (response.status === 429 || isRateLimited(response)) {
      throw new Error(
        `GitHub release manifest fetch was rate limited with HTTP ${response.status}`,
      );
    }
    return null;
  }
  return response.text();
}

// Whether the running macOS build should be treated as arm64 for update-file
// selection, resolved once and cached for the process. Mirrors
// `MacUpdater.doDownloadUpdate`'s determination so discovery filters the same
// architecture the installed updater will at download time.
let cachedIsArm64Mac: boolean | null = null;

function isArm64MacTarget(): boolean {
  if (cachedIsArm64Mac === null) {
    cachedIsArm64Mac = resolveIsArm64Mac();
  }
  return cachedIsArm64Mac;
}

// `TEST_UPDATER_ARCH` (the same override electron-updater's `Provider` honors)
// short-circuits the probe deterministically. Otherwise a native arm64 build is
// arm64 outright; an x64 build additionally probes for Rosetta / arm64 hardware
// (an x64 binary translated onto Apple Silicon), which MacUpdater treats as
// arm64 and offers arm64 (or universal/x64) artifacts to.
function resolveIsArm64Mac(): boolean {
  const overrideArch = process.env.TEST_UPDATER_ARCH;
  if (overrideArch !== undefined && overrideArch.length > 0) {
    return overrideArch === "arm64";
  }
  if (process.arch === "arm64") {
    return true;
  }
  return isRosettaTranslated() || unameReportsArm();
}

function isRosettaTranslated(): boolean {
  return probeMacArch("sysctl", ["sysctl.proc_translated"]).includes(
    "sysctl.proc_translated: 1",
  );
}

function unameReportsArm(): boolean {
  return probeMacArch("uname", ["-a"]).includes("ARM");
}

// Runs a short read-only architecture probe, returning "" on any failure so the
// caller falls open - matching MacUpdater, which treats a failed sysctl/uname
// probe as "not detected" rather than an error.
function probeMacArch(command: string, args: readonly string[]): string {
  try {
    // execFileSync copies a failing child's stderr into this process's
    // stderr unless `stdio` is given; captured here, never forwarded.
    return execFileSync(command, args, {
      encoding: "utf8",
      timeout: 2000,
      stdio: ["ignore", "pipe", "pipe"],
    });
  } catch {
    return "";
  }
}

function parseGitHubRepoCoordinate(value: string): GitHubRepoCoordinate | null {
  const parts = value
    .trim()
    .split("/")
    .filter((part) => part.length > 0);
  if (parts.length !== 2) {
    return null;
  }
  return { owner: parts[0], repo: parts[1] };
}

// Raises an OS notification only when none of the app's windows is focused -
// while the user is in the app the header button is the affordance, so a
// notification would be noise. Clicking the notification brings the app
// forward. Fired on the "available" and "ready" transitions only.
function notifyUpdateWhenUnfocused(
  kind: "available" | "ready",
  version: string | null,
): void {
  if (updaterDeps === null || updaterDeps.isAnyWindowFocused()) {
    return;
  }
  const focus = updaterDeps.focusPrimaryWindow;
  const versionLabel = version === null ? "" : ` v${version}`;
  if (kind === "available") {
    // When updates can't be installed from this location, point at the fix
    // instead of telling the user to download something they can't apply.
    showSimpleNotification(
      "Traycer update available",
      currentInstallBlockedReason(version) ??
        `Open Traycer to download${versionLabel}.`,
      focus,
    );
    return;
  }
  showSimpleNotification(
    "Traycer update ready",
    `Restart Traycer to install${versionLabel}.`,
    focus,
  );
}

/**
 * The compatibility epoch an updater candidate declares, read off the raw feed
 * document electron-updater parsed.
 *
 * DELEGATES to `desktop-release-feed.ts` rather than re-deriving the rule: the
 * RC probe reads the same key straight out of a channel manifest it fetched
 * itself, and a probe that called a candidate sufficient while this call site
 * later called the same candidate insufficient would offer the user a remedy
 * that immediately withdraws itself.
 *
 * WHY THE KEY SURVIVES AT ALL, verified against the pinned electron-updater
 * rather than assumed: `parseUpdateInfo` is a bare `js-yaml` load of the whole
 * document, `GitHubProvider.getLatestVersion` returns `{ tag, ...result }`,
 * `update-available` emits `result.info` unmodified, and `update-downloaded`
 * emits `{ ...updateInfo, downloadedFile }`. Every hop preserves unknown keys.
 * That is a property of a PINNED dependency, so it is pinned by a contract test
 * and must be re-checked at every dependency bump.
 *
 * ANYTHING UNREADABLE IS `null`, and `null` is insufficient everywhere it is
 * consumed. An absent key, a string `"2"`, a float, a zero: each means we could
 * not establish the candidate's generation, and a candidate whose generation is
 * unknown must never be offered as the remedy for a compatibility rejection.
 * Refusing to guess here is what keeps a wrong stamp a routing inconvenience
 * rather than a restart into the same rejection.
 */
function readCandidateCompatibilityEpoch(info: unknown): number | null {
  return readCompatibilityEpoch(info);
}

function clampPercent(percent: number): number {
  if (!Number.isFinite(percent)) {
    return 0;
  }
  return Math.min(100, Math.max(0, Math.round(percent)));
}

function emitSnapshot(patch: AppUpdateSnapshotPatch): DesktopAppUpdateSnapshot {
  sequence += 1;
  const status = patch.status ?? currentSnapshot.status;
  let downloadProgress: number | null = null;
  if (status === "downloading") {
    const nextDownloadProgress =
      patch.downloadProgress === undefined
        ? currentSnapshot.downloadProgress
        : patch.downloadProgress;
    downloadProgress = nextDownloadProgress ?? 0;
  }
  const latestVersion =
    patch.latestVersion === undefined
      ? currentSnapshot.latestVersion
      : patch.latestVersion;
  currentSnapshot = {
    ...currentSnapshot,
    sequence,
    status,
    allowPrerelease: patch.allowPrerelease ?? currentSnapshot.allowPrerelease,
    installBlockedReason: currentInstallBlockedReason(latestVersion),
    installGuidance: linuxInstallGuidance,
    // Derived, like the two above: `installingUpdate` is the single source of
    // truth, so every emit republishes the live value rather than relying on
    // each call site to thread it through the patch.
    installInFlight: installingUpdate,
    latestVersion,
    // Carried with `latestVersion` rather than derived from it: the epoch is a
    // property of the resolved CANDIDATE, and a patch that moves the version
    // without moving the epoch would leave the two describing different builds.
    latestCompatibilityEpoch:
      patch.latestCompatibilityEpoch === undefined
        ? currentSnapshot.latestCompatibilityEpoch
        : patch.latestCompatibilityEpoch,
    downloadProgress,
    errorMessage:
      patch.errorMessage === undefined
        ? currentSnapshot.errorMessage
        : patch.errorMessage,
    lastCheckedAt:
      patch.lastCheckedAt === undefined
        ? currentSnapshot.lastCheckedAt
        : patch.lastCheckedAt,
    lastCheckIntent:
      patch.lastCheckIntent === undefined
        ? currentSnapshot.lastCheckIntent
        : patch.lastCheckIntent,
  };
  for (const listener of listeners) {
    listener(currentSnapshot);
  }
  return currentSnapshot;
}

function handleUpdaterError(error: unknown, originErrorSettled: boolean): void {
  // MacUpdater resolves downloadUpdate after serving the ZIP, before Squirrel
  // finishes preparing it. A later wrapper failure (such as copying the cached
  // blockmap) does not cancel that native work. Keep its ownership until native
  // success or error; reopening retry now could overlap two preparations and
  // let the first one's success mark the second candidate ready. Callers log
  // wrapper errors; the native error listener clears pendingMacUpdate before
  // returning here to publish an actual preparation failure.
  if (pendingMacUpdate !== null) {
    return;
  }
  // An error after the user chose "Restart" (quitAndInstall) must NOT be
  // swallowed by the "ready" guard below: the install failed, the app won't
  // relaunch, and the user is left staring at a confirmation that did nothing
  // (e.g. macOS "read-only volume" / App Translocation). Surface it and clear
  // the install flag so they can retry once the cause is fixed.
  if (installingUpdate) {
    installingUpdate = false;
    // Pre-flight said this install could self-update, but the live escalation
    // attempt (pkexec/sudo/dpkg/rpm) still failed - e.g. a minimal window
    // manager with no polkit agent. We now know for certain silent install
    // doesn't work here, so switch to the same guidance a blocked pre-flight
    // would have shown instead of a generic "try again later" that just
    // invites the same doomed retry.
    const isLinuxEscalationFailure =
      linuxPackageType !== null &&
      isLinuxEscalationError(rawErrorMessage(error));
    if (isLinuxEscalationFailure && linuxPackageType !== null) {
      linuxInstallGuidance = buildLinuxUpdateGuidance(
        linuxPackageType,
        currentSnapshot.latestVersion,
        linuxDownloadedFile,
      );
    }
    emitSnapshot({
      status: "error",
      errorMessage: isLinuxEscalationFailure
        ? UPDATE_ERROR_LINUX_MANUAL_INSTALL_MESSAGE
        : readErrorMessage(error),
      lastCheckedAt: new Date().toISOString(),
      lastCheckIntent: "manual",
    });
    return;
  }
  if (currentSnapshot.status === "ready") {
    return;
  }
  if (isStagingAuthFailure(error)) {
    emitStagingAuthRejection(error, null);
    return;
  }
  // The MASKED-404 half of the same question, asked on behalf of the paths
  // that cannot ask it themselves.
  //
  // GitHub answers "this credential cannot see this repository" with 404
  // rather than 403, and `isStagingAuthFailure` matches only 401/403. Release
  // discovery already resolves that ambiguity itself, with the
  // repository-visibility probe in `collectDesktopReleaseCandidates`. The
  // DOWNLOAD cannot: `ExactReleaseAssetProvider` hands its copied token
  // straight to electron-updater's downloader via `fileExtraDownloadHeaders`
  // and never passes through `fetchStagingGitHubRelease`, so a token that
  // lost access between discovery and `downloadUpdate()` arrived here as a
  // generic error - reported as a plain failure AND leaving the rejected
  // lease cached, which every later check in the process then reused, even
  // after the user re-authenticated.
  //
  // Routed through the SAME probe rather than by widening the message match:
  // a genuinely absent repository, an unpublished tag and an asset deleted
  // mid-flight all 404 with a perfectly good token, and only the probe
  // distinguishes those from a revoked one. Costs one request, on the 404
  // path only, and only when a staging token is actually configured.
  if (!originErrorSettled && isStagingMasked404Candidate(error)) {
    // The only asynchronous branch in this handler, so it is also the only one
    // that can turn a throwing listener into an unhandled rejection instead of
    // propagating to the emitter. Terminate the chain here.
    const settlement: Masked404Settlement = { duringCheck: checkInFlight };
    void settleMasked404(error, settlement).catch((settleError: unknown) => {
      log.warn(
        "[updater] masked-404 settle failed",
        credentialSafeLogValue(settleError),
      );
    });
    return;
  }
  emitOrdinaryUpdaterError(error);
}

/**
 * What a fire-and-forget masked-404 settlement carries across its own probe.
 *
 * `settleMasked404` is the ONLY path in this module that emits after the check
 * that produced its error has finished: `handleUpdaterError` is a synchronous
 * listener, so the probe is started and not awaited, and the check's `finally`
 * clears `checkInFlight` and `checkErrorEmitted` while the request is still
 * open. So the dedup guard - `checkInFlight && checkErrorEmitted` - was reading
 * flags that are false BY CONSTRUCTION by the time it ran: on the one path that
 * needed it, it could never fire.
 *
 * The check then published its outcome twice, its own `catch` first and the
 * settlement behind it. Worse for an AUTOMATIC check, which publishes nothing
 * when it fails and therefore leaves `currentSnapshot.lastCheckIntent` holding
 * whatever the user last did: the settlement resolved its intent from that
 * field - `checkIntent` being null by then - inherited `"manual"`, and
 * announced "Updates are not available for this build." to a user who had
 * asked for nothing.
 *
 * One captured boolean, and not a captured intent as well: suppressing the
 * emission answers both, and the extra field turned out to be mechanism whose
 * removal reddened no test, which is the honest measure of whether it was
 * carrying anything.
 */
interface Masked404Settlement {
  /**
   * Whether a check was in flight when the error was observed. That check's own
   * `catch` publishes the terminal outcome for it, so a settlement arriving
   * behind one must not publish a second - it still discards the lease, which
   * is the half only it can decide.
   */
  readonly duringCheck: boolean;
}

// The rejected-credential outcome, shared by the synchronous 401/403 verdict
// and the asynchronous masked-404 one so both discard the lease identically.
// `settlement` is null for the synchronous caller, whose coordination state is
// still live.
function emitStagingAuthRejection(
  error: unknown,
  settlement: Masked404Settlement | null,
): void {
  const intent =
    downloadIntent ??
    checkIntent ??
    currentSnapshot.lastCheckIntent ??
    "automatic";
  const rejectedToken = discardStagingUpdateTokenForLog();
  downloadInProgress = false;
  downloadIntent = null;
  emitStagingAuthUnavailable(intent, error, rejectedToken, settlement);
}

/**
 * Whether `error` could be GitHub masking a lost credential as "not found".
 *
 * Only a CANDIDATE: it selects which errors are worth one probe, and never
 * decides the verdict on its own. Gated on a configured staging token because
 * without one a 404 carries no ambiguity at all - an absent or public
 * repository answers exactly the same way.
 */
function isStagingMasked404Candidate(error: unknown): boolean {
  if (!stagingReleaseAuthRequired()) return false;
  if (currentPrivateUpdateToken().trim().length === 0) return false;
  return /\b404\b/u.test(rawErrorMessage(error));
}

/**
 * Resolves a candidate masked 404 against the repository, then emits exactly
 * one outcome - never both. A probe that fails for its own reasons (offline,
 * rate limited) leaves the original error standing and the lease untouched,
 * which is the same fail-safe direction discovery takes.
 */
async function settleMasked404(
  error: unknown,
  settlement: Masked404Settlement,
): Promise<void> {
  const rejected = await stagingCredentialRejected(undefined);
  // Re-checked AFTER the probe, not before. `handleUpdaterError` applies this
  // guard on entry so a late error cannot clobber a finished download; putting
  // a request in front of the decision widens exactly that window, so the
  // guard has to be re-asserted on the far side of it rather than inherited
  // from a check made before the await.
  if (currentSnapshot.status === "ready") {
    return;
  }
  if (rejected) {
    emitStagingAuthRejection(error, settlement);
    return;
  }
  emitOrdinaryUpdaterError(error);
}

async function stagingCredentialRejected(
  signal: AbortSignal | undefined,
): Promise<boolean> {
  const coordinate = resolveUpdateRepo();
  if (coordinate === null) return false;
  const token = currentPrivateUpdateToken().trim();
  if (token.length === 0) return false;
  try {
    await assertStagingRepositoryVisible(
      coordinate,
      {
        accept: "application/vnd.github+json",
        authorization: `token ${token}`,
      },
      signal,
    );
    return false;
  } catch (probeError) {
    return isAuthenticationRequiredError(probeError);
  }
}

// The ordinary (non-authentication) error path, extracted so the masked-404
// probe can fall back to it after the fact instead of duplicating it.
function emitOrdinaryUpdaterError(error: unknown): void {
  const errorMessage = readErrorMessage(error);
  const lastCheckedAt = new Date().toISOString();
  if (downloadInProgress || currentSnapshot.status === "downloading") {
    const intent =
      downloadIntent ??
      checkIntent ??
      currentSnapshot.lastCheckIntent ??
      "automatic";
    downloadInProgress = false;
    downloadIntent = null;
    emitSnapshot({
      status: "error",
      errorMessage,
      lastCheckedAt,
      lastCheckIntent: intent,
    });
    return;
  }
  // Always false on a settlement, and deliberately so rather than by accident:
  // either a check was in flight when the error was observed, and its own catch
  // has already published that check's outcome, or none was and there is no
  // check for this error to be the outcome OF. The download arm above is the
  // only one a settlement can reach.
  if (!checkInFlight) {
    return;
  }
  emitCheckErrorFromCatch(error, checkIntent ?? "automatic");
}

// True when the in-flight check was started under a channel that has since been
// superseded by a `setAllowPrereleaseUpdates` call. Used to drop a stale check's
// terminal emission (its failure or "no stable release" outcome) so it cannot
// overwrite the current channel's snapshot; the re-check queued for the new
// channel owns the authoritative outcome (finding 8). Deliberately scoped to the
// check path only - genuine current download/install errors carry no
// `checkGeneration` and are never generation-gated, so they still surface.
function isSupersededCheckGeneration(): boolean {
  return checkGeneration !== null && checkGeneration !== channelGeneration;
}

function emitCheckErrorFromCatch(
  error: unknown,
  intent: DesktopAppUpdateCheckIntent,
): void {
  if (checkErrorEmitted) {
    return;
  }
  // The channel changed while this check was running: its failure belongs to a
  // superseded channel, so mark it handled (keeping the paired error-event/catch
  // dedup coherent) but publish nothing (finding 8).
  if (isSupersededCheckGeneration()) {
    checkErrorEmitted = true;
    return;
  }
  checkErrorEmitted = true;
  if (intent !== "manual") {
    return;
  }
  emitSnapshot({
    status: "error",
    errorMessage: readErrorMessage(error),
    lastCheckedAt: new Date().toISOString(),
    lastCheckIntent: intent,
  });
}

function rawErrorMessage(error: unknown): string {
  return error instanceof Error && error.message.length > 0
    ? error.message
    : String(error);
}

function readErrorMessage(error: unknown): string {
  if (error instanceof DesktopReleaseManifestUnavailableError) {
    return UPDATE_ERROR_SERVICE_MESSAGE;
  }
  return formatUserVisibleUpdateError(rawErrorMessage(error));
}

// Maps any `electron-updater` failure onto one of a few generic, user-safe
// messages. Crucially the raw text is NEVER returned - even an unrecognized
// error falls through to the generic message - so HTTP bodies, response
// headers, cookies, and auth-token hints can't leak into the UI. The hint sets
// below only pick which reassuring message to show, not whether to sanitize.
function formatUserVisibleUpdateError(rawMessage: string): string {
  const message = rawMessage.toLowerCase();
  // macOS-only: App Translocation / read-only volume - the user is running from
  // a read-only path so the installer can't replace the app. The remedy ("move
  // to Applications") is macOS-specific, so only map it on darwin; on
  // Windows/Linux a read-only/permission failure falls through to the generic
  // install message below.
  if (
    process.platform === "darwin" &&
    includesAny(message, READ_ONLY_VOLUME_ERROR_HINTS)
  ) {
    return UPDATE_BLOCKED_LOCATION_REASON;
  }
  // BEFORE install, and deliberately the most specific set: every phrase below
  // also contains `signature` or `not signed`, both of which INSTALL matches -
  // so the reverse order would make this bucket unreachable.
  if (includesAny(message, SIGNATURE_ERROR_HINTS)) {
    return UPDATE_ERROR_SIGNATURE_MESSAGE;
  }
  if (includesAny(message, CONNECTIVITY_ERROR_HINTS)) {
    return UPDATE_ERROR_OFFLINE_MESSAGE;
  }
  if (includesAny(message, INSTALL_ERROR_HINTS)) {
    return UPDATE_ERROR_DOWNLOAD_MESSAGE;
  }
  if (
    includesAny(message, SERVICE_ERROR_HINTS) ||
    includesHttpStatusCode(message)
  ) {
    return UPDATE_ERROR_SERVICE_MESSAGE;
  }
  return UPDATE_ERROR_GENERIC_MESSAGE;
}

function includesAny(message: string, hints: readonly string[]): boolean {
  return hints.some((hint) => message.includes(hint));
}

// A bare `"500"` hint is an unanchored substring match, so it also fires inside
// `chcp 65001` - which appears in every Windows signature-verifier error - and
// `"404"` fires inside any longer id ending in those digits. Word boundaries
// pin each code to a standalone number: `\b500\b` does NOT match `65001`,
// because the digits either side of it are word characters.
const SERVICE_HTTP_STATUS_PATTERN = /\b(?:401|403|404|500|502|503|504)\b/;

function includesHttpStatusCode(message: string): boolean {
  return SERVICE_HTTP_STATUS_PATTERN.test(message);
}

// macOS Squirrel.Mac refuses to apply an update when the running app sits on a
// read-only volume - typically Gatekeeper App Translocation running a
// quarantined copy from a randomized read-only mount. User-fixable by moving
// the app to /Applications and reopening it.
const READ_ONLY_VOLUME_ERROR_HINTS: readonly string[] = [
  "read-only volume",
  "read only volume",
  "move the application",
  "translocat",
  "app translocation",
  "downloads directory",
];

// Socket/DNS/proxy level failures the user can usually fix themselves (Wi-Fi,
// VPN, captive portal). Covers Chromium `net::ERR_*`, Node errno codes, and
// the wake-from-sleep `ERR_NETWORK_CHANGED` class.
const CONNECTIVITY_ERROR_HINTS: readonly string[] = [
  "err_internet_disconnected",
  "err_network_changed",
  "err_name_not_resolved",
  "err_connection_refused",
  "err_connection_reset",
  "err_connection_closed",
  "err_connection_timed_out",
  "err_address_unreachable",
  "err_proxy_connection_failed",
  "err_timed_out",
  "enotfound",
  "eai_again",
  "etimedout",
  "econnrefused",
  "econnreset",
  "enetunreach",
  "ehostunreach",
  "epipe",
  "getaddrinfo",
  "network change",
  "offline",
];

// The downloaded installer is not authentic, or its authenticity could not be
// established for a reason that is NOT an infrastructure failure. Exactly three
// texts reach here, all Windows, and none of them mentions a checksum - so a
// `sha512` mismatch still lands in the install bucket where it belongs:
//   1. `New version X is not signed by the application owner: …`
//      (`ERR_UPDATER_INVALID_SIGNATURE`) - the publisher genuinely mismatched.
//   2. `LiteralPath of A is different than B` - upstream's verify-one-file /
//      install-another check; rethrown by `tolerateUnrunnableSignatureCheck`.
//   3. `… Failing signature validation due to unknown stderr.` - upstream's
//      deliberate fail-closed branch; likewise rethrown.
// Each hint must match the MINTED message and not the command echo that every
// `Command failed:` error carries. `"literalpath"` alone would match the echoed
// `-LiteralPath '<file>'` present in every verifier invocation, and so would
// classify an ordinary timeout as a tampered installer.
const SIGNATURE_ERROR_HINTS: readonly string[] = [
  "is not signed by the application owner",
  "literalpath of ",
  "failing signature validation",
];

// The update was located but couldn't be downloaded, verified, or applied:
// checksum/signature mismatch, full disk, or filesystem permission errors.
const INSTALL_ERROR_HINTS: readonly string[] = [
  "sha512",
  "sha256",
  "checksum",
  "integrity",
  "signature",
  "not signed",
  "code sign",
  "enospc",
  "eacces",
  "eperm",
  "cannot find the file",
  "differential download",
];

// The update feed/service was reachable but returned an error response, or a
// raw HTTP error body leaked through (GitHub `releases.atom` 404, status codes,
// missing channel manifests). All of these are transient/server-side.
// Numeric status codes are NOT listed here as bare strings - see
// `includesHttpStatusCode`, which matches them as whole numbers instead.
const SERVICE_ERROR_HINTS: readonly string[] = [
  "releases.atom",
  "status code",
  "statuscode",
  "failed with http",
  "httperror",
  "not found",
  "forbidden",
  "unable to find",
  "no published versions",
  "latest.yml",
  "latest-mac.yml",
  "latest-linux.yml",
  "app-update.yml",
  "method: get",
  "headers:",
  "set-cookie",
  "authentication token",
];
