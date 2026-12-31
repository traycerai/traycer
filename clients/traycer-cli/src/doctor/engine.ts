import {
  currentCliAuthMode,
  isManagedAnswerLate,
  MANAGED_ACCOUNT_UNCONFIRMED,
} from "../internal/managed-host-auth";
import { execFileSync } from "node:child_process";
import { readCliBinaryVersion } from "../store/cli-binary-version";
import {
  access,
  lstat,
  readdir,
  readFile,
  readlink,
  stat,
} from "node:fs/promises";
import { constants as fsConstants } from "node:fs";
import { dirname } from "node:path";
import { connect, type Socket } from "node:net";
import {
  cliCredentialsPath,
  hostCredentialPath,
  hostDevIdentityPoolRoot,
  hostHomeDir,
  hostIdentityNeedsReauthPath,
  hostNeedsReauthPath,
  hostUpdateProgressMarkerLockPath,
} from "../store/paths";
import { lockHolderLivenessGivenPublisher } from "@traycer-clients/shared/host-lock/cross-process-lock";
import { verifyProcessIdentityAsync } from "@traycer-clients/shared/host-lock/process-identity";
import { updateAttemptLockPath } from "@traycer-clients/shared/host-update";
import {
  pendingUpgradeFinalisable,
  readPendingCliUpgrade,
} from "../commands/cli-upgrade";
// The SAME predicate `finalizePendingCliUpgrade` declines a publication
// with, so the card and the publish path cannot disagree about whether a
// staged record will ever be applied.
import {
  versionForDowngradeCheck,
  wouldDowngradeCli,
} from "../upgrade/downgrade-floor";
import {
  markerDescribesUpgrade,
  readPostFinalizeMarker,
  type PostFinalizeMarkerRead,
} from "../upgrade/finalize-helper";
import {
  readBootstrapMarkers,
  type BootstrapLogEntry,
} from "../host/bootstrap-log";
import { isFatalSignal } from "../host/crash-diagnostics";
import {
  publishedHostProcessGone,
  readHostPidMetadata,
  type HostLayer0Record,
  type HostPidMetadata,
} from "../host/pid-metadata";
import {
  callHostRpcAtEndpoint,
  hostRpcGateEndingOf,
  hostRpcWroteNoRequest,
  isManagedDoorRefusal,
  isManagedHostStoppingRefusal,
  isOlderManagedDoorRefusal,
} from "../internal/host-rpc";
import { isNamedTeamMembershipRefusal } from "../internal/local-open-auth";
import { readCliAuthModeSync } from "@traycer/protocol/config/managed-cli-auth";
import type { HostStatusCrossHostMessaging } from "@traycer/protocol/host/status/contracts";
import { resolveHostAuth } from "../internal/host-auth";
import {
  HostRpcError,
  HostTransportFailureError,
} from "../../../shared/host-transport/host-messenger";
import {
  earlierRefusalOf,
  finalRefusalOf,
} from "../../../shared/host-transport/retrying-messenger";
import { TEAM_MEMBERSHIP_REQUIRED_MESSAGE } from "../../../shared/host-transport/local-open-auth";
import { hostRefusalOf } from "../../../shared/host-transport/host-door-state";
import { isRpcRequestTimeout } from "../../../shared/host-transport/rpc-request-timeout";
import type { HostTransportEndpoint } from "../../../shared/host-transport/ws-rpc-client";
import {
  readHostInstallRecord,
  type HostInstallRecord,
} from "../manifest/host-install";
import {
  readCliManifest,
  type CliInstallSource,
} from "../manifest/cli-manifest";
import {
  effectiveUpgradeGuidance,
  isHostBelowCompatibilityFloor,
  clientCompatibilityRecoveryHintForVector,
  resolveCompatRecovery,
  type CompatRecoveryPlan,
} from "../host/compat-recovery";
import { readCliFeedCompatibilityEpoch } from "../registry/cli-versions";
import type { IncompatibilityUpgradeGuidance } from "@traycer/protocol/framework/index";
import type { Environment } from "../runner/environment";
import { isHostNotYet, retryWhileHostNotYet } from "./host-not-yet";
import { probeCliShadowedOnPath } from "./cli-on-path";
import { probeUpdateMarkerLock } from "./update-marker-lock";
import { probeUpdateAttemptLock } from "./update-attempt-lock";
import {
  readHostLifecycleSnapshot,
  type HostLifecycleSnapshot,
} from "../host/lifecycle-snapshot";
import { CLI_ERROR_CODES, CliError } from "../runner/errors";
import {
  createServiceController,
  serviceLabelFor,
  type ServiceLabel,
  type ServiceStatus,
} from "../service";
import { smAppServiceAgentLabelId } from "../service/label";
import {
  createServiceDefinitionRefresher,
  type ServiceDefinitionRefresher,
} from "../service/definition-refresh";
import {
  readServiceRegistrationDisabled,
  SERVICE_REGISTRATION_DISABLED_MESSAGE,
} from "../service/registration-disabled";
import { readServiceRegistrationOwnership } from "../service/registration-owner";
import {
  SERVICE_TASK_NOT_OWNED_MESSAGE,
  type WindowsTaskNotOwnedReason,
} from "../service/platforms/windows-task-gate";
import {
  SERVICE_REFRESH_COMMAND,
  SERVICE_REINSTALL_COMMAND,
  type ServiceDefinitionState,
} from "../service/service-definition";
import type { HostLifecycleMode } from "@traycer/protocol/config/host-lifecycle-policy";
import {
  createRealLaunchdPrintRunner,
  probeMacosWedgedJob,
} from "./launchd-wedge";
import {
  createRealSystemdProbeRunner,
  probeLinuxSystemdHealth,
} from "./systemd-health";
import {
  DOCTOR_ISSUE_CODES,
  type DoctorIssue,
  type DoctorResult,
} from "./issues";
import {
  createRealRunCommand,
  resolvePortConflict,
  type ResolvePortConflictDeps,
} from "./port-conflict";

// Terminal output and NDJSON result.data share one issue list.
// Keep codes stable. Severity drives Desktop cards and fixAction
// selects the CLI repair. Desktop must not invent its own.

export interface RunDoctorOptions {
  readonly environment: Environment;
  // Pass null for real port probes. Tests can avoid spawning system tools.
  readonly portConflictDeps: ResolvePortConflictDeps | null;
}

export async function runDoctor(opts: RunDoctorOptions): Promise<DoctorResult> {
  const issues: DoctorIssue[] = [];

  // ---- 1. Install record + executable integrity ----
  let record: HostInstallRecord | null;
  try {
    record = await readHostInstallRecord(opts.environment);
  } catch (err) {
    if (err instanceof CliError) {
      issues.push({
        code: DOCTOR_ISSUE_CODES.HOST_INSTALL_RECORD_INVALID,
        severity: "error",
        title: "Host install record is invalid",
        message: err.message,
        fixAction: "host-install-latest",
        terminalCommand: `traycer host install`,
        details: err.details,
      });
      record = null;
    } else {
      throw err;
    }
  }
  if (record === null) {
    issues.push({
      code: DOCTOR_ISSUE_CODES.HOST_NOT_INSTALLED,
      severity: "error",
      title: "Host not installed",
      message: `No host is installed for environment=${opts.environment}.`,
      fixAction: "host-install-latest",
      terminalCommand: `traycer host install`,
      details: { environment: opts.environment },
    });
  } else if (
    !(await access(record.executablePath).then(
      () => true,
      () => false,
    ))
  ) {
    issues.push({
      code: DOCTOR_ISSUE_CODES.HOST_BINARY_MISSING,
      severity: "error",
      title: "Installed host binary missing",
      message: `Install record points at an executable that does not exist on disk: ${record.executablePath}`,
      fixAction: "host-install-latest",
      terminalCommand: `traycer host install`,
      details: {
        executablePath: record.executablePath,
        version: record.version,
        source: record.source,
      },
    });
  } else if (record.signatureKeyId === "local-file:unsigned") {
    issues.push({
      code: DOCTOR_ISSUE_CODES.HOST_BINARY_UNVERIFIED,
      severity: "info",
      title: "Host installed from a local file (unsigned)",
      message: `The installed host (${record.version}) was staged from a local file and has no minisign signature.`,
      fixAction: null,
      terminalCommand: null,
      details: { source: record.source, archiveSha256: record.archiveSha256 },
    });
  }

  // ---- 2. Service registration ----
  const label = serviceLabelFor(opts.environment);
  let serviceStatus: ServiceStatus | null = null;
  let stoppedServiceIssue: DoctorIssue | null = null;
  // Whose registration this is comes first: a task another user owns is not
  // this account's missing, stopped, stale or disabled service, and every fix
  // those issues offer (Register service, Start host, Update service) is a
  // write the ownership gate refuses. So it is the one service issue shown,
  // with no fix, and the checks below that would offer one are skipped.
  const taskNotOwnedReason = await serviceTaskNotOwnedBestEffort(label);
  const taskNotOwned = taskNotOwnedReason !== null;
  if (taskNotOwnedReason !== null) {
    issues.push(serviceTaskNotOwnedIssue(taskNotOwnedReason));
  }
  try {
    serviceStatus = taskNotOwned
      ? null
      : await createServiceController().status(label);
  } catch (err) {
    issues.push({
      code: DOCTOR_ISSUE_CODES.SERVICE_NOT_REGISTERED,
      severity: "error",
      title: "Service status check failed",
      message: err instanceof Error ? err.message : String(err),
      fixAction: "service-install",
      terminalCommand: `traycer host service install`,
      details: { label: label.id },
    });
  }
  if (serviceStatus !== null) {
    if (serviceStatus.state === "not-installed") {
      issues.push({
        code: DOCTOR_ISSUE_CODES.SERVICE_NOT_REGISTERED,
        severity: "error",
        title: "Service not registered",
        message: `The OS service '${label.id}' is not registered for this user.`,
        fixAction: "service-install",
        terminalCommand: `traycer host service install`,
        details: { label: label.id },
      });
    } else if (serviceStatus.state === "externally-managed") {
      // Desktop's SMAppService registration is healthy. A normal service
      // install would refuse to replace it.
      issues.push({
        code: DOCTOR_ISSUE_CODES.SERVICE_EXTERNALLY_MANAGED,
        severity: "info",
        title: "Service managed by Traycer Desktop",
        message: `The OS service for '${label.id}' is registered by the Traycer Desktop app (SMAppService login item); the CLI manages the host's lifecycle cooperatively but not its registration. Use the Traycer app to repair or remove the host on this machine. If the app itself is the broken part, take registration over from the CLI with 'traycer host service install --takeover'.`,
        // Changing ownership needs explicit consent. Offer a copyable
        // command without a one-click takeover.
        fixAction: null,
        terminalCommand: `traycer host service install --takeover`,
        details: { label: label.id },
      });
    } else if (serviceStatus.state === "stopped") {
      // Desktop maps host-start to a nonblocking restart. In a terminal,
      // host start runs the supervisor, blocking the shell and risking a
      // second supervisor on the same socket. Use the service controller.
      stoppedServiceIssue = {
        code: DOCTOR_ISSUE_CODES.SERVICE_STOPPED,
        severity: "warning",
        title: "Service registered but host stopped",
        message: `The OS service '${label.id}' is registered but the host process is not running.`,
        fixAction: "host-start",
        terminalCommand: `traycer host restart`,
        details: { label: label.id },
      };
    }
  }

  // ---- 3. Pid metadata freshness ----
  // Keep restart available under Desktop management. It asks the host to
  // stand down over RPC and kickstarts the agent without changing registration.
  const isExternallyManaged = serviceStatus?.state === "externally-managed";
  const pidMetadata = await readHostPidMetadata(opts.environment);
  // Liveness AND identity: a crashed host's pid recycled onto an unrelated
  // process is "alive" to a signal probe and would otherwise pass every
  // pid-keyed check below as the host, including the port-conflict path's
  // "that pid is the host, not a conflict" exclusion.
  const hostProcessAlive =
    pidMetadata !== null && !publishedHostProcessGone(pidMetadata);
  if (!hostProcessAlive && stoppedServiceIssue !== null) {
    issues.push(stoppedServiceIssue);
  }
  if (pidMetadata === null) {
    if (serviceStatus?.state === "running") {
      issues.push({
        code: DOCTOR_ISSUE_CODES.PID_METADATA_MISSING,
        severity: "error",
        title: "Host pid metadata missing",
        message:
          "Service reports running but no pid metadata has been published - host may still be initialising or failed to write its endpoint.",
        fixAction: "host-restart",
        terminalCommand: `traycer host restart`,
        details: null,
      });
    }
  } else if (!hostProcessAlive) {
    issues.push({
      code: DOCTOR_ISSUE_CODES.PID_METADATA_STALE,
      severity: "warning",
      title: "Stale host pid metadata",
      message: `pid.json references pid=${pidMetadata.pid} which is no longer alive, or now belongs to an unrelated process.`,
      fixAction: "host-restart",
      terminalCommand: `traycer host restart`,
      details: { pid: pidMetadata.pid, version: pidMetadata.version },
    });
  } else {
    // Independent of reachability: a degraded host is usually perfectly
    // reachable, which is exactly why this would otherwise never be noticed.
    const layer0Issue = layer0GuaranteeIssue(pidMetadata);
    if (layer0Issue !== null) {
      issues.push(layer0Issue);
    }
    const reachable = await probeWebsocketUrl(pidMetadata.websocketUrl);
    if (!reachable) {
      const portInfo = parseWebsocketPort(pidMetadata.websocketUrl);
      const conflictDeps: ResolvePortConflictDeps =
        opts.portConflictDeps !== null
          ? opts.portConflictDeps
          : {
              runCommand: createRealRunCommand(),
              platform: process.platform,
            };
      const conflict =
        portInfo !== null
          ? await resolvePortConflict(
              portInfo.port,
              new Set([pidMetadata.pid]),
              conflictDeps,
            )
          : null;
      if (conflict !== null && portInfo !== null) {
        // True port conflict: a *different* process is listening on the
        // host's port. Surface PID/name so the GUI's Free Port +
        // Restart card can ask for confirmation by identity (Flow 4).
        issues.push({
          code: DOCTOR_ISSUE_CODES.PORT_CONFLICT,
          severity: "error",
          title: "Host port held by another process",
          message: `Port ${portInfo.port} (${pidMetadata.websocketUrl}) is held by ${conflict.processName} (pid=${conflict.pid}), not the host (pid=${pidMetadata.pid}).`,
          // Safe under Desktop management too: freeing the port kills the
          // FOREIGN holder, and the restart that follows goes through the
          // same cooperative controller path.
          fixAction: "host-free-port-and-restart",
          terminalCommand: `traycer host free-port-and-restart --pid ${conflict.pid} --port ${portInfo.port}`,
          details: {
            pid: pidMetadata.pid,
            websocketUrl: pidMetadata.websocketUrl,
            port: portInfo.port,
            conflictingPid: conflict.pid,
            conflictingProcess: conflict.processName,
          },
        });
      } else {
        // Only offer termination for a known foreign listener on a valid port.
        // An unknown PID or port zero makes termination unsafe.
        issues.push({
          code: DOCTOR_ISSUE_CODES.PORT_UNREACHABLE,
          severity: "error",
          title: "Host endpoint unreachable",
          message: `Host process (pid=${pidMetadata.pid}) is running but its endpoint ${pidMetadata.websocketUrl} did not accept a TCP connection. No identifiable foreign listener on this port - restart the service.`,
          fixAction: "host-restart",
          terminalCommand: `traycer host restart`,
          details: {
            pid: pidMetadata.pid,
            websocketUrl: pidMetadata.websocketUrl,
            port: portInfo?.port ?? null,
            conflictingPid: null,
            conflictingProcess: null,
          },
        });
      }
    } else {
      // A bare TCP connect proves only that the port is open - not that a
      // client can actually talk to the host (the renderer still has to
      // complete the WS upgrade, present its bearer, and pass the protocol
      // handshake). Probe that authenticated path so doctor reflects what
      // the app experiences instead of staying green on a TCP accept. Pass the
      // already-resolved endpoint so the RPC probe hits the exact same host
      // URL the TCP probe just checked (no re-resolve that could race a
      // restart).
      const rpcIssue = await probeHostRpc(
        {
          hostId: pidMetadata.hostId,
          websocketUrl: pidMetadata.websocketUrl,
          hostVersion: pidMetadata.version,
        },
        opts.environment,
        pidMetadata.pid,
      );
      if (rpcIssue !== null) {
        issues.push(rpcIssue);
      }
    }
  }

  // ---- 4. Pending CLI upgrade ----
  // Preserve evidence across doctor runs. Only host restart should consume
  // this marker and reconcile pendingUpgrade in the manifest.
  const finalizeMarker = await readPostFinalizeMarker({
    environment: opts.environment,
  });
  // Read here rather than at section 6 because the finalize marker's
  // service-start report needs this history: "is the host up right now" cannot
  // distinguish a start failure the host never recovered from, from one it
  // recovered from before a later, unrelated stop.
  const bootstrapMarkers = await readBootstrapMarkers(opts.environment, 20);
  // An invalid marker affects restart even without a pending upgrade.
  if (finalizeMarker.status === "invalid") {
    // Reconciliation uses safeUnlink, which hides failures. Check parent
    // writability before offering restart. Even with W_OK, sticky directories
    // or Windows ACLs can prevent deletion, so avoid promising success.
    const markerDirWritable = await access(
      dirname(finalizeMarker.path),
      fsConstants.W_OK,
    ).then(
      () => true,
      () => false,
    );
    issues.push({
      code: DOCTOR_ISSUE_CODES.CLI_UPGRADE_MARKER_UNPARSEABLE,
      severity: "warning",
      title: "CLI upgrade finalize marker is not readable as a marker",
      message:
        `The finalize helper's marker at ${finalizeMarker.path} could not be parsed: ` +
        `${finalizeMarker.errorMessage}. Doctor cannot tell whether a staged CLI swap completed. ` +
        (markerDirWritable
          ? "Run 'traycer host restart': its reconcile step attempts to discard a marker it cannot parse. " +
            "If this warning is still here afterwards, the file's own ownership or permissions are preventing deletion " +
            "(a marker left by another user, for example) - remove it by hand. " +
            "If a CLI upgrade still appears stuck after that, re-run 'traycer cli upgrade' to re-stage it."
          : "Its directory is not writable by this user, so 'traycer host restart' cannot delete it either - " +
            "its reconcile step would complete while leaving this warning in place. " +
            "Fix the ownership or permissions on that directory first."),
      // Only restart attempts to discard an unparseable marker. CLI upgrade
      // leaves the receipt alone.
      fixAction: markerDirWritable ? "host-restart" : null,
      terminalCommand: markerDirWritable ? `traycer host restart` : null,
      details: {
        markerPath: finalizeMarker.path,
        errorMessage: finalizeMarker.errorMessage,
        markerDirWritable,
      },
    });
  }
  // No repair command for read failures. Reconciliation needs the same
  // read and leaves the file untouched if it fails.
  if (finalizeMarker.status === "unreadable") {
    issues.push({
      code: DOCTOR_ISSUE_CODES.CLI_UPGRADE_MARKER_UNREADABLE,
      severity: "warning",
      title: "Cannot read the CLI upgrade finalize marker",
      message:
        `The finalize helper's marker at ${finalizeMarker.path} exists but could not be read: ` +
        `${finalizeMarker.errorMessage}. Doctor cannot tell whether a staged CLI swap completed, and neither can ` +
        "'traycer host restart' - its reconcile step reads the same file and will leave it in place. " +
        "Check the ownership and permissions on that file and its directory; they should belong to the user Traycer runs as.",
      fixAction: null,
      terminalCommand: null,
      details: {
        markerPath: finalizeMarker.path,
        errorMessage: finalizeMarker.errorMessage,
      },
    });
  }

  // `traycer cli upgrade` stages a new binary and records
  // `pendingUpgrade` when the live binary is locked (Windows: the
  // supervisor holds the .exe; cross-platform: read-only filesystem).
  // Doctor surfaces the staged upgrade so the user knows a swap is
  // queued, and offers `host restart` as the fix - restarting the
  // service releases the binary lock and the next CLI invocation (or
  // the finalize hook on `host restart`) completes the swap.
  const pendingUpgrade = await readPendingCliUpgrade({
    environment: opts.environment,
  });
  // A successful swap clears pendingUpgrade before the helper starts the
  // service and records any error. The marker can be the only explanation
  // for an outage even after a newer upgrade is staged. Suppress a duplicate
  // only when the pending card covers that same attempt.
  const matchingPendingMarker =
    pendingUpgrade !== null &&
    finalizeMarker.status === "present" &&
    (finalizeMarker.marker.status === "swapped" ||
      finalizeMarker.marker.status === "swap-failed") &&
    markerDescribesUpgrade(finalizeMarker.marker, {
      stagedBinaryPath: pendingUpgrade.pending.stagedBinaryPath,
      livePath: pendingUpgrade.binaryPath,
      stagedAt: pendingUpgrade.pending.stagedAt,
    })
      ? finalizeMarker.marker
      : null;
  const markerCoveredByPendingCard = matchingPendingMarker !== null;
  const pendingMarkerServiceStartError =
    matchingPendingMarker?.serviceStartError ?? null;
  if (
    !markerCoveredByPendingCard &&
    finalizeMarker.status === "present" &&
    finalizeMarker.marker.serviceStartError !== null
  ) {
    const markerSwapCompleted = finalizeMarker.marker.status === "swapped";
    const startObservation = finalizeMarker.marker.serviceObservation?.status;
    const startUnconfirmed =
      startObservation === "not-ready" ||
      startObservation === "not-observed" ||
      finalizeMarker.marker.status === "start-only" ||
      finalizeMarker.marker.status === "swap-unknown";
    // Empty paths are the explicit identity-less marker written when the
    // detached helper discovers that no pending manifest remains. Every
    // attempted swap carries both paths, even if its manifest is later
    // cleared or replaced, so preserve that failed-swap history instead of
    // describing all uncovered markers as empty finalization.
    const markerAttemptedSwap =
      finalizeMarker.marker.livePath !== "" ||
      finalizeMarker.marker.stagedBinaryPath !== "";
    const markerOutcomeMessage = markerSwapCompleted
      ? "The upgrade itself succeeded - the new CLI is live - so this is not an upgrade to retry. "
      : finalizeMarker.marker.status !== "swap-failed"
        ? ""
        : markerAttemptedSwap
          ? `The CLI swap from ${finalizeMarker.marker.stagedBinaryPath} to ${finalizeMarker.marker.livePath} failed: ` +
            `${finalizeMarker.marker.errorMessage ?? "no error message recorded"}. `
          : "No pending CLI upgrade remained for the helper to apply. ";
    // Only current liveness determines severity and whether to offer restart.
    // The helper records a past attempt. A later `starting` entry can suggest
    // a different cause for today's outage, but it precedes opening the log
    // and spawning the child, so it cannot prove recovery.
    const markerAt = Date.parse(finalizeMarker.marker.attemptedAt);
    const startAttemptedSince = bootstrapMarkers.some((entry) => {
      if (entry.phase !== "starting") return false;
      const entryAt = Date.parse(entry.timestamp);
      return (
        Number.isFinite(entryAt) &&
        Number.isFinite(markerAt) &&
        entryAt > markerAt
      );
    });
    const hostRunningNow =
      hostProcessAlive || serviceStatus?.state === "running";
    issues.push({
      code: DOCTOR_ISSUE_CODES.CLI_UPGRADE_SERVICE_START_FAILED,
      severity: hostRunningNow ? "info" : "warning",
      title: startUnconfirmed
        ? "The prior service start could not be confirmed."
        : hostRunningNow
          ? "Host briefly failed to start after CLI finalization (since recovered)"
          : markerSwapCompleted
            ? "CLI upgrade completed but the host service did not start"
            : "CLI finalization ended without restarting the host service",
      message: startUnconfirmed
        ? `${markerOutcomeMessage}${finalizeMarker.marker.serviceStartError}`
        : hostRunningNow
          ? `The finalize helper ran at ${finalizeMarker.marker.attemptedAt} and could not start the host service: ` +
            `${finalizeMarker.marker.serviceStartError}. ${markerOutcomeMessage}` +
            "The host is running now, so this is a record of a past outage rather than a live fault - " +
            "quote it if you are investigating why the host was briefly unavailable around that time."
          : `The finalize helper ran at ${finalizeMarker.marker.attemptedAt} and then failed to start the host service: ` +
            `${finalizeMarker.marker.serviceStartError}. ` +
            markerOutcomeMessage +
            (startAttemptedSince
              ? "The host has been started at least once since then, so the outage you are looking at now may have a different cause - check the recent activity below. "
              : "") +
            "Either way the host is down; start it with 'traycer host restart'.",
      fixAction: hostRunningNow ? null : "host-restart",
      terminalCommand: hostRunningNow ? null : `traycer host restart`,
      details: {
        markerPath: finalizeMarker.path,
        attemptedAt: finalizeMarker.marker.attemptedAt,
        serviceStartError: finalizeMarker.marker.serviceStartError,
        livePath: finalizeMarker.marker.livePath,
        stagedBinaryPath: finalizeMarker.marker.stagedBinaryPath,
        errorMessage: finalizeMarker.marker.errorMessage,
        // Keep observed liveness separate from start history.
        hostRunningNow,
        startAttemptedSinceFailure: startAttemptedSince,
      },
    });
  }
  if (pendingUpgrade !== null) {
    // A marker that already settled the swap outranks everything below it:
    // the manifest still says "pending", but the disk says otherwise, and
    // reporting the manifest alone would send the reader to re-stage an
    // upgrade that has already happened.
    const stagedExists = await pendingUpgradeFinalisable({
      stagedBinaryPath: pendingUpgrade.pending.stagedBinaryPath,
    });
    const declaredVersion = await readCliBinaryVersion(
      pendingUpgrade.binaryPath,
    );
    const installedVersion = versionForDowngradeCheck(
      declaredVersion,
      pendingUpgrade.currentVersion,
    );
    // Match finalizePendingCliUpgrade on ordering and consent. A requested
    // downgrade with --allow-downgrade still needs the restart.
    const supersededByOrdering =
      wouldDowngradeCli({
        installedVersion,
        candidateVersion: pendingUpgrade.pending.version,
      }) && !pendingUpgrade.pending.allowDowngrade;
    // A refused downgrade can record a failed service start without trying
    // the swap. Retrying with restart would hit the same refusal, so prefer
    // supersession over swap-failed and carry the service error forward.
    // A matching swapped marker wins unless the live binary declares a
    // version that conflicts with the pending version.
    const supersededOverFailedMarker =
      supersededByOrdering &&
      finalizeMarker.status === "present" &&
      finalizeMarker.marker.status === "swap-failed";
    const settled = postFinalizeMarkerIssue(
      finalizeMarker,
      {
        version: pendingUpgrade.pending.version,
        stagedBinaryPath: pendingUpgrade.pending.stagedBinaryPath,
        currentVersion: pendingUpgrade.currentVersion,
        binaryPath: pendingUpgrade.binaryPath,
        stagedAt: pendingUpgrade.pending.stagedAt,
      },
      stagedExists,
      declaredVersion,
    );
    if (settled !== null && !supersededOverFailedMarker) {
      issues.push(settled);
    } else if (!stagedExists) {
      // The staged binary has been deleted out from under the manifest
      // (cleanup, AV, ...). There is no machine-driven recovery -
      // surface the terminal command so the user can re-run upgrade
      // explicitly, but don't offer a Doctor auto-fix button (the
      // Desktop bridge doesn't proxy `cli upgrade` through the host
      // management IPC surface).
      issues.push({
        code: DOCTOR_ISSUE_CODES.CLI_UPGRADE_PENDING,
        severity: "warning",
        title: "CLI upgrade staged but staged binary is missing",
        message:
          `cli upgrade has pendingUpgrade=${pendingUpgrade.pending.version} but ` +
          `the staged binary at ${pendingUpgrade.pending.stagedBinaryPath} ` +
          "is no longer on disk. Re-run 'traycer cli upgrade' to re-stage." +
          (pendingMarkerServiceStartError === null
            ? ""
            : ` The finalize helper also could not restart the host service: ${pendingMarkerServiceStartError}`),
        fixAction: null,
        terminalCommand: `traycer cli upgrade`,
        details: {
          stagedVersion: pendingUpgrade.pending.version,
          stagedBinaryPath: pendingUpgrade.pending.stagedBinaryPath,
          stagedAt: pendingUpgrade.pending.stagedAt,
          reason: pendingUpgrade.pending.reason,
          currentVersion: pendingUpgrade.currentVersion,
          binaryPath: pendingUpgrade.binaryPath,
          finalizeMarker: finalizeMarkerDetail(finalizeMarker),
          serviceStartError: pendingMarkerServiceStartError,
        },
      });
    } else if (supersededByOrdering) {
      // Preserve the record as evidence of the requested version. Desktop
      // cannot run cli upgrade, and restart would refuse the downgrade again.
      // Offer both flags for explicit consent. The feed serves one build, so
      // --target may no longer resolve it. E_CLI_UPGRADE_TARGET_UNAVAILABLE
      // covers manual installation and re-anchoring.
      issues.push({
        code: DOCTOR_ISSUE_CODES.CLI_UPGRADE_PENDING,
        severity: "warning",
        title: `CLI upgrade staged but superseded (${pendingUpgrade.pending.version})`,
        message:
          `cli upgrade staged ${pendingUpgrade.pending.version} at ` +
          `${pendingUpgrade.pending.stagedBinaryPath}, but the installed cli is ` +
          `${installedVersion}, which is newer. The swap will not be ` +
          `applied. To install ${pendingUpgrade.pending.version} anyway, run ` +
          // The whole quoted command stays inside ONE literal. The
          // parseability guard scans this source for single-quoted traycer
          // references and parses each against the real command tree;
          // line-wrapping the quote across a `+` put the JS seam inside the
          // command, which it read as three positionals to `cli upgrade`.
          // (A quoted example in a comment is scanned too - this sentence
          // deliberately carries none.)
          `'traycer cli upgrade --target ${pendingUpgrade.pending.version} --allow-downgrade' ` +
          "while the release feed still serves it." +
          (pendingMarkerServiceStartError === null
            ? ""
            : ` The finalize helper also could not restart the host service: ${pendingMarkerServiceStartError}`),
        fixAction: null,
        terminalCommand: `traycer cli upgrade --target ${pendingUpgrade.pending.version} --allow-downgrade`,
        details: {
          stagedVersion: pendingUpgrade.pending.version,
          stagedBinaryPath: pendingUpgrade.pending.stagedBinaryPath,
          stagedAt: pendingUpgrade.pending.stagedAt,
          reason: pendingUpgrade.pending.reason,
          currentVersion: installedVersion,
          binaryPath: pendingUpgrade.binaryPath,
          source: pendingUpgrade.source,
          finalizeMarker: finalizeMarkerDetail(finalizeMarker),
          serviceStartError: pendingMarkerServiceStartError,
        },
      });
    } else {
      issues.push({
        code: DOCTOR_ISSUE_CODES.CLI_UPGRADE_PENDING,
        severity: "warning",
        title: `CLI upgrade pending (${pendingUpgrade.pending.version})`,
        message:
          `cli upgrade staged ${pendingUpgrade.pending.version} at ` +
          `${pendingUpgrade.pending.stagedBinaryPath}; ` +
          `live binary at ${pendingUpgrade.binaryPath} is locked ` +
          `(reason=${pendingUpgrade.pending.reason}). ` +
          "Restart the host service to finalise the swap.",
        fixAction: "host-restart",
        terminalCommand: `traycer host restart`,
        details: {
          stagedVersion: pendingUpgrade.pending.version,
          stagedBinaryPath: pendingUpgrade.pending.stagedBinaryPath,
          stagedAt: pendingUpgrade.pending.stagedAt,
          reason: pendingUpgrade.pending.reason,
          currentVersion: pendingUpgrade.currentVersion,
          binaryPath: pendingUpgrade.binaryPath,
          source: pendingUpgrade.source,
          finalizeMarker: finalizeMarkerDetail(finalizeMarker),
        },
      });
    }
  }

  // ---- 4a. macOS launchd job wedge ----
  // Registration presence is not health: launchd can hold the label loaded
  // while the job is unable to run, and every ownership-keyed check reads
  // that as "healthy". Read the job's run state directly.
  if (process.platform === "darwin") {
    const wedgeIssue = await probeMacosWedgedJob({
      labelId: label.id,
      agentLabelId: smAppServiceAgentLabelId(label),
      hasPidMetadata: pidMetadata !== null,
      runner: createRealLaunchdPrintRunner(),
    });
    if (wedgeIssue !== null) issues.push(wedgeIssue);
  }

  // ---- 4a-linux. systemd user-manager health ----
  // The Linux counterpart of the launchd wedge probe. Reads the manager's
  // actual run state: no reachable user bus (WSL without systemd, sudo su),
  // a failed / restart-looping unit ("stopped" everywhere else, since
  // liveness deliberately keys off pid metadata), a start skipped because
  // the CLI binary is gone, and disabled lingering.
  if (process.platform === "linux") {
    const systemdIssues = await probeLinuxSystemdHealth({
      labelId: label.id,
      unitFileInstalled:
        serviceStatus !== null && serviceStatus.state !== "not-installed",
      runner: createRealSystemdProbeRunner(),
    });
    issues.push(...systemdIssues);
  }

  // ---- 4b. CLI slot binary health ----
  // The manifest's binaryPath may be a symlink into the Desktop app
  // bundle; a bundle remove/replace leaves it dangling, and the only
  // repair is the app's own cli-reconcile at its next successful launch.
  const cliSlotIssue = await probeDanglingCliSlotBinary(opts.environment);
  if (cliSlotIssue !== null) issues.push(cliSlotIssue);

  // ---- 4b-path. The CLI a bare `traycer` runs ----
  const cliOnPathIssue = await probeCliShadowedOnPath(opts.environment);
  if (cliOnPathIssue !== null) issues.push(cliOnPathIssue);

  // ---- 4c. Host delegated-credential health ----
  // Local, cheap, and the only surface that reports this at all: the host
  // reports `needs-reauth` to CLIENTS on every stream open, but a user whose
  // client cannot get far enough to see that has nothing else to look at.
  const credentialIssue = await probeHostCredentialNeedsReauth(
    opts.environment,
  );

  // ---- 4d. Host identity-plane health ----
  // The OTHER needs-reauth marker. Same filename, different directory,
  // different plane, and a recovery that is the opposite of 4c's - so it gets
  // its own probe and its own codes rather than a branch inside that one.
  //
  // Unlike 4c this probe can never say "clean", because the location it reads
  // is only the DEFAULT identity home and the host may have acquired another.
  // `hostProcessAlive` is passed so the deferral names something the reader
  // can act on: a running host answers this authoritatively.
  const identityIssue = await probeHostIdentityNeedsReauth(
    opts.environment,
    hostProcessAlive,
  );
  if (credentialIssue !== null || identityIssue !== null) {
    const personalSignInUnavailable =
      readCliAuthModeSync(hostHomeDir(opts.environment)) !== "interactive";
    for (const issue of [credentialIssue, identityIssue]) {
      if (issue === null) continue;
      issues.push(
        personalSignInUnavailable &&
          (issue.code === DOCTOR_ISSUE_CODES.HOST_CREDENTIAL_NEEDS_REAUTH ||
            issue.code === DOCTOR_ISSUE_CODES.HOST_IDENTITY_NEEDS_REAUTH)
          ? {
              ...issue,
              title: MANAGED_ACCOUNT_UNCONFIRMED,
              message: MANAGED_ACCOUNT_UNCONFIRMED,
              terminalCommand: null,
            }
          : issue,
      );
    }
  }

  // ---- 4e. Host update progress-marker lock ----
  // `host update` takes a short lock beside its progress marker for every
  // conditional write and answers `failed` for a write it could not make
  // after a bounded wait. A holder that stays - a hung updater, or a lock
  // whose holder cannot be verified and so is never broken - fails the
  // marker step of every later update with nothing on disk that says why
  // but the lock file itself. Read-only: doctor never breaks it.
  const markerLockIssue = await probeUpdateMarkerLock({
    lockPath: hostUpdateProgressMarkerLockPath(opts.environment),
    delay: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  });
  if (markerLockIssue !== null) issues.push(markerLockIssue);

  // ---- 4f. Host update-attempt lock no acquisition will release ----
  // A maintenance lease whose supervisor died after handing liveness to the
  // installer tree leaves a record that, on Windows, the lock's own rule can
  // never judge stale - so every later scripted install and uninstall is
  // refused as if an update were running, and this file is the only trace. A
  // lock this user cannot read is refused the same way, for whoever cannot
  // read it. Read-only:
  // removing it needs a person to confirm no installer is running.
  const attemptLockIssue = await probeUpdateAttemptLock({
    lockPath: updateAttemptLockPath(hostHomeDir(opts.environment)),
    verifyPublisher: verifyProcessIdentityAsync,
    livenessGivenPublisher: lockHolderLivenessGivenPublisher,
  });
  if (attemptLockIssue !== null) issues.push(attemptLockIssue);

  // ---- 5. Windows credentials ACL ----
  // Windows ignores POSIX mode bits on the credentials file. On a
  // shared / VDI host, other users may have read access via default
  // Windows ACL inheritance. Probe `icacls` and warn if any
  // non-owner principal has read permission.
  if (process.platform === "win32") {
    const aclIssue = await probeWindowsCredentialsAcl(opts.environment);
    if (aclIssue !== null) issues.push(aclIssue);
  }

  // ---- 5b. Windows Script Host policy ----
  // The scheduled task launches the host through wscript.exe. With the WSH
  // Enabled=0 policy set (common enterprise hardening), the launcher never
  // executes and nothing surfaces - probed live: `//B` suppresses even the
  // block dialog, so the host silently never starts at login. Install-time
  // verification can't see a policy applied later; this can.
  if (
    process.platform === "win32" &&
    serviceStatus !== null &&
    serviceStatus.state !== "not-installed"
  ) {
    const wshIssue = probeWindowsScriptHostPolicy();
    if (wshIssue !== null) issues.push(wshIssue);
  }

  // ---- 6. Recent bootstrap markers ----
  const recentMarkers = bootstrapMarkers;
  const recentCrash = lastCrashMarker(recentMarkers);
  if (recentCrash !== null) {
    const fields = recentCrash.entry.fields;
    const baseTitle =
      recentCrash.entry.phase === "failed-to-spawn"
        ? "Host failed to spawn recently"
        : "Host crashed recently";
    issues.push({
      code: DOCTOR_ISSUE_CODES.RECENT_CRASH_MARKERS,
      severity: recentCrash.recovered
        ? "warning"
        : hostProcessAlive || serviceStatus?.state === "running"
          ? "warning"
          : "error",
      title: recentCrash.recovered
        ? `${baseTitle} (recovered by restart)`
        : baseTitle,
      message: formatMarkerMessage(recentCrash.entry),
      fixAction: "host-logs",
      terminalCommand: `traycer host logs --tail 200`,
      details: {
        phase: recentCrash.entry.phase,
        timestamp: recentCrash.entry.timestamp,
        recovered: recentCrash.recovered,
        fields,
      },
    });
  }

  // ---- 7. Host lifecycle policy ----
  const lifecycle = await readHostLifecycleSnapshot(
    opts.environment,
    hostProcessAlive,
  );
  issues.push(...lifecycleIssues(lifecycle, hostProcessAlive));
  if (!taskNotOwned) {
    issues.push(
      ...(await serviceDefinitionIssues(
        opts.environment,
        lifecycle.policy.mode,
      )),
    );
    issues.push(...(await serviceRegistrationIssues(opts.environment)));
  }

  return { issues, lifecycle };
}

// The gate refuses a hidden task like another user's task, but access
// denied alone does not identify the owner. Doctor distinguishes the two.
type DoctorTaskReason = WindowsTaskNotOwnedReason | "hidden-from-caller";

// Why the registration is not this account's, or `null` when it is (or there
// is none). A read that cannot answer is not an issue: the other checks run as
// before, and every write they could lead to still asks the gate itself.
async function serviceTaskNotOwnedBestEffort(
  label: ServiceLabel,
): Promise<DoctorTaskReason | null> {
  try {
    const ownership = await readServiceRegistrationOwnership(
      label,
      process.platform,
    );
    if (ownership.kind !== "not-owned") return null;
    return ownership.probe === "hidden-from-caller"
      ? ownership.probe
      : ownership.reason;
  } catch {
    return null;
  }
}

const TASK_OWNERSHIP_MESSAGES: Record<DoctorTaskReason, string> = {
  "other-owner": SERVICE_TASK_NOT_OWNED_MESSAGE,
  "hidden-from-caller":
    "Windows won't let this account see who owns the Traycer Host task. If someone else uses Traycer on this PC, connect to a remote computer instead.",
  unconfirmed:
    "Traycer couldn't confirm that the Traycer Host task on this PC belongs to your Windows account, so it left the task alone. Run the checks again.",
};

function serviceTaskNotOwnedIssue(reason: DoctorTaskReason): DoctorIssue {
  return {
    code: DOCTOR_ISSUE_CODES.HOST_SERVICE_TASK_NOT_OWNED,
    severity: "error",
    title:
      reason === "other-owner"
        ? "Host task is owned by another user"
        : "Couldn't confirm the host task is yours",
    message: TASK_OWNERSHIP_MESSAGES[reason],
    // Nothing this account runs repairs it: no button, and no command to
    // copy that would only be refused.
    fixAction: null,
    terminalCommand: null,
    details: null,
  };
}

/**
 * A registration its owner switched off: the state `host ensure` refuses to
 * re-register over, named here with the same two repairs, in any lifecycle
 * mode. A read that fails is not an issue; the ensure escalates as before.
 */
async function serviceRegistrationIssues(
  environment: Environment,
): Promise<DoctorIssue[]> {
  const registration = await readServiceRegistrationDisabled(
    serviceLabelFor(environment),
    process.platform,
  );
  if (registration.kind !== "disabled") return [];
  return [
    {
      code: DOCTOR_ISSUE_CODES.HOST_SERVICE_REGISTRATION_DISABLED,
      severity: "error",
      title: "Traycer Host task is disabled in Task Scheduler",
      message: `${SERVICE_REGISTRATION_DISABLED_MESSAGE}. Nothing starts the host while it is disabled; installing the service registers the task enabled again and restarts the host.`,
      fixAction: "service-install",
      terminalCommand: SERVICE_REINSTALL_COMMAND,
      details: null,
    },
  ];
}

/**
 * The registered service definition, read back under a mode that parks.
 * The same predicate `host service refresh` acts on, so this is the retry
 * path when a mode change's own refresh failed - and the only signal when
 * the mode was already set, since re-choosing it is not a transition.
 */
async function serviceDefinitionIssues(
  environment: Environment,
  mode: HostLifecycleMode,
): Promise<DoctorIssue[]> {
  if (mode === "background") return [];
  let refresher: ServiceDefinitionRefresher;
  try {
    refresher = createServiceDefinitionRefresher(null);
  } catch {
    // Unsupported platform: there is no definition to judge.
    return [];
  }
  // `inspect` reports an unreadable definition as `unrecognized` rather
  // than throwing, so nothing else is swallowed here.
  const state: ServiceDefinitionState = await refresher.inspect(
    serviceLabelFor(environment),
  );
  // A stale stop budget does not change how the host is launched, so it does
  // not affect parking; the supervisor's own start refreshes it.
  if (state.kind === "stale" && state.form !== "exit-timeout") {
    return [
      {
        code: DOCTOR_ISSUE_CODES.HOST_SERVICE_DEFINITION_STALE,
        severity: "warning",
        title: "Login starts may not follow the lifecycle mode",
        message: `The lifecycle mode is '${mode}', but the registered host service is older than this CLI's launcher. The mode parks only labelled service starts, and an older launcher can start the host at login without its label, which then runs instead of being parked. Refreshing the definition starts and stops nothing${state.appliesAt === "next-login" ? "; on macOS it applies at the next login, not to a respawn before then" : "; the new launcher applies from the host's next start"}.`,
        // Desktop's "Update service" runs the same `host service refresh`
        // its own mode change runs; the terminal command is the same verb.
        fixAction: "service-refresh",
        terminalCommand: SERVICE_REFRESH_COMMAND,
        details: { mode, form: state.form, appliesAt: state.appliesAt },
      },
    ];
  }
  if (state.kind === "unrecognized") {
    return [
      {
        code: DOCTOR_ISSUE_CODES.HOST_SERVICE_DEFINITION_UNRECOGNIZED,
        severity: "warning",
        title: "Host service definition is not recognized",
        message: `The lifecycle mode is '${mode}', but the registered host service could not be read as one Traycer wrote (${state.reason}), so it is left alone and cannot be relied on to park login starts. Re-registering the service replaces it; that restarts the host.`,
        fixAction: "service-install",
        terminalCommand: SERVICE_REINSTALL_COMMAND,
        details: { mode, reason: state.reason },
      },
    ];
  }
  return [];
}

/**
 * The lifecycle facts are always in the report (`DoctorResult.lifecycle`);
 * these are the two states that need a person to act.
 */
function lifecycleIssues(
  lifecycle: HostLifecycleSnapshot,
  hostProcessAlive: boolean,
): DoctorIssue[] {
  const issues: DoctorIssue[] = [];
  const { policy, supervisor } = lifecycle;
  if (policy.state === "invalid" || policy.state === "unreadable") {
    issues.push({
      code: DOCTOR_ISSUE_CODES.HOST_LIFECYCLE_POLICY_UNREADABLE,
      severity: "warning",
      title:
        policy.state === "invalid"
          ? "Host lifecycle policy file is corrupt"
          : "Host lifecycle policy file cannot be read",
      message: `${policy.path} is ${policy.state === "invalid" ? "not a valid lifecycle policy" : "unreadable"}, so the host runs in Background mode: it starts at login and keeps running after the app quits, whatever mode was chosen. Choose the mode again in Traycer's settings, or with 'traycer host lifecycle set <mode>'.`,
      // No Desktop button: which mode to restore is the user's choice.
      fixAction: null,
      terminalCommand: "traycer host lifecycle set background",
      details: { path: policy.path, state: policy.state },
    });
  }
  if (
    policy.mode !== "background" &&
    hostProcessAlive &&
    !supervisor.enforcesLifecyclePolicy
  ) {
    issues.push({
      code: DOCTOR_ISSUE_CODES.HOST_LIFECYCLE_POLICY_NOT_ENFORCED,
      severity: "warning",
      title: "Host lifecycle mode is not enforced yet",
      message: `The lifecycle mode is '${policy.mode}', but the running host supervisor does not enforce lifecycle modes (it predates them, or it exited without cleaning up). The mode takes effect after the host restarts.`,
      fixAction: "host-restart",
      terminalCommand: "traycer host restart",
      details: {
        mode: policy.mode,
        supervisorRecord: supervisor.state,
        supervisorLiveness: supervisor.liveness,
      },
    });
  }
  return issues;
}

/**
 * Keep degraded and unreadable lock records distinct from missing legacy
 * fields. pid.json preserves startup evidence when the status pipe has no
 * reader and the degraded warning has scrolled out of the log tail.
 */
type UnguaranteedLayer0Record = Exclude<
  HostLayer0Record,
  { readonly status: "acquired" }
>;

function layer0GuaranteeIssue(
  pidMetadata: HostPidMetadata,
): DoctorIssue | null {
  // `?? null` rather than a bare null check: a pid.json older than this field
  // decodes without the key at all, and so does any in-process fixture that
  // predates it. Both mean "not recorded".
  const record = pidMetadata.layer0 ?? null;
  // A dev pool host needs both locks. Either home can lose the single-writer
  // guarantee even when the other reports acquired.
  const slotRecord = pidMetadata.layer0Slot ?? null;
  const degraded: { home: string; record: UnguaranteedLayer0Record }[] = [];
  for (const entry of [
    { home: "identity", record },
    { home: "slot", record: slotRecord },
  ]) {
    if (entry.record === null || entry.record.status === "acquired") continue;
    degraded.push({ home: entry.home, record: entry.record });
  }
  if (degraded.length === 0) {
    return null;
  }
  const detail = degraded
    .map(({ home, record: entry }) =>
      entry.status === "degraded"
        ? `${home} home: cause=${entry.cause} evidence=${entry.evidence}`
        : `${home} home: this CLI does not recognise the record it published (${entry.raw})`,
    )
    .join("; ");
  return {
    code: DOCTOR_ISSUE_CODES.HOST_LAYER0_NOT_GUARANTEED,
    severity: "warning",
    title: "Host is running without the single-writer guarantee",
    message:
      `Host pid=${pidMetadata.pid} started without Layer 0's single-writer ` +
      `lock on its data directory: ${detail}. The host is serving normally - ` +
      "this is a deliberate degradation, not a failure. Quote this in any " +
      "report of duplicated or corrupted host state.",
    // No CLI fix exists: the remedy depends on the cause (a reinstall for a
    // missing native addon, relocating the data directory off a network
    // filesystem for fs-unsupported). Offering `host restart` would just
    // reproduce the same degradation.
    fixAction: null,
    terminalCommand: null,
    details: {
      pid: pidMetadata.pid,
      hostId: pidMetadata.hostId,
      layer0: record,
      // Reported alongside rather than folded into `layer0`: an investigator
      // reading this needs to know WHICH home lost the lock, and a merged
      // value would answer a question nobody asked.
      layer0Slot: slotRecord,
    },
  };
}

/**
 * Project only the manifest fields needed for read-only reporting.
 */
interface PendingUpgradeFacts {
  readonly version: string;
  readonly stagedBinaryPath: string;
  readonly currentVersion: string;
  readonly binaryPath: string;
  readonly stagedAt: string;
}

/**
 * Turns a post-finalize marker into the issue that DESCRIBES it, for the two
 * marker states that contradict the manifest's `pendingUpgrade` record.
 *
 * `null` means "this marker does not override the manifest" - absent (the
 * helper never ran or is still running), invalid, or `parent-still-alive`
 * (the helper gave up waiting, so the upgrade really is still pending and the
 * ordinary pending card is the honest report). Those fall through to the
 * caller's existing branches, which carry the marker status in `details`.
 * Doctor leaves the marker intact for host restart to reconcile.
 */
function postFinalizeMarkerIssue(
  read: PostFinalizeMarkerRead,
  pending: PendingUpgradeFacts,
  stagedExists: boolean,
  declaredVersion: string | null,
): DoctorIssue | null {
  if (read.status !== "present") return null;
  const marker = read.marker;
  // Share restart's identity check so a stale marker cannot settle a newer
  // upgrade. The staged filename identifies the version, the live path can
  // change on re-anchor, and the staging timestamp identifies the attempt.
  // For older markers without it, reject attempts before staging.
  if (
    !markerDescribesUpgrade(marker, {
      stagedBinaryPath: pending.stagedBinaryPath,
      livePath: pending.binaryPath,
      stagedAt: pending.stagedAt,
    })
  ) {
    return null;
  }
  // A failed swap needs staged bytes for restart to retry. If missing,
  // defer to the re-staging guidance. A successful swap moves those bytes
  // to the live path, so their absence is expected.
  if (marker.status === "swap-failed" && !stagedExists) return null;
  if (marker.status === "swapped") {
    if (declaredVersion !== null && declaredVersion !== pending.version)
      return null;
    // The bytes are already swapped; only the manifest is behind. INFO, not
    // warning: nothing is broken and nothing is at risk, so this must not
    // flip `host doctor`'s exit code (which keys off error/fatal) for a
    // machine that is, in every way that matters, already upgraded.
    return {
      code: DOCTOR_ISSUE_CODES.CLI_UPGRADE_FINALIZED_UNRECONCILED,
      severity: "info",
      title: `CLI upgrade to ${pending.version} already applied`,
      message:
        `The finalize helper swapped ${pending.stagedBinaryPath} onto ` +
        `${pending.binaryPath} at ${marker.attemptedAt}, so the new CLI is ` +
        `already live. The install manifest still records the upgrade as ` +
        `pending (version=${pending.currentVersion}) because nothing has ` +
        "folded the helper's result in yet - 'traycer host doctor' only " +
        "reports state, it does not change it. The next 'traycer host " +
        "restart' reconciles the record; until then this is bookkeeping " +
        "drift, not a failure." +
        (marker.serviceStartError === null
          ? ""
          : ` Note the helper could not start the host service afterwards: ${marker.serviceStartError}`),
      fixAction: "host-restart",
      terminalCommand: `traycer host restart`,
      details: {
        stagedVersion: pending.version,
        stagedBinaryPath: pending.stagedBinaryPath,
        currentVersion: pending.currentVersion,
        binaryPath: pending.binaryPath,
        markerStatus: marker.status,
        attemptedAt: marker.attemptedAt,
        serviceStartError: marker.serviceStartError,
      },
    };
  }
  if (marker.status === "swap-failed") {
    // Distinct from the ordinary pending card, which says "the live binary is
    // locked, restart to finalise". That advice is wrong here: a helper
    // already ran with the lock released and the swap itself failed, so
    // repeating the restart is not obviously the cure and the operator needs
    // the helper's error to decide.
    return {
      code: DOCTOR_ISSUE_CODES.CLI_UPGRADE_FINALIZE_FAILED,
      severity: "warning",
      title: `CLI upgrade to ${pending.version} failed to finalize`,
      message:
        `The finalize helper ran at ${marker.attemptedAt} and could not swap ` +
        `${pending.stagedBinaryPath} onto ${pending.binaryPath}: ` +
        `${marker.errorMessage ?? "no error message recorded"}. ` +
        `The CLI is still ${pending.currentVersion} and the upgrade remains ` +
        "pending. 'traycer host restart' retries the whole flow; if it keeps " +
        "failing, the live binary's directory is likely not writable by this " +
        "user." +
        (marker.serviceStartError === null
          ? ""
          : ` The helper also could not restart the host service: ${marker.serviceStartError}`),
      fixAction: "host-restart",
      terminalCommand: `traycer host restart`,
      details: {
        stagedVersion: pending.version,
        stagedBinaryPath: pending.stagedBinaryPath,
        currentVersion: pending.currentVersion,
        binaryPath: pending.binaryPath,
        markerStatus: marker.status,
        attemptedAt: marker.attemptedAt,
        errorMessage: marker.errorMessage,
        serviceStartError: marker.serviceStartError,
      },
    };
  }
  return null;
}

/**
 * Compact, always-safe projection of the marker read for an issue's
 * `details`. Support bundles want to know which of the five states doctor
 * saw even when the marker did not change the verdict.
 */
function finalizeMarkerDetail(read: PostFinalizeMarkerRead): string {
  if (read.status === "absent") return "absent";
  if (read.status === "invalid") return `invalid: ${read.errorMessage}`;
  if (read.status === "unreadable") return `unreadable: ${read.errorMessage}`;
  return read.marker.status;
}

function lastCrashMarker(
  entries: readonly BootstrapLogEntry[],
): { readonly entry: BootstrapLogEntry; readonly recovered: boolean } | null {
  let recovered = false;
  for (let i = entries.length - 1; i >= 0; i -= 1) {
    const entry = entries[i];
    if (entry === undefined) continue;
    if (
      entry.phase === "crashed" ||
      entry.phase === "failed-to-spawn" ||
      // A fatal signal (SIGABRT et al.) is a crash wearing the killed phase:
      // Node fatal aborts on POSIX surface as signal deaths, and skipping
      // them here would hide exactly the evidence the enrichment attaches.
      (entry.phase === "killed" && isFatalSignal(entry.fields.signal))
    ) {
      return { entry, recovered };
    }
    if (entry.phase === "starting") {
      // A later start attempt can lower severity but does not erase the
      // crash or prove that the child started successfully.
      recovered = true;
    }
  }
  return null;
}

function formatMarkerMessage(entry: BootstrapLogEntry): string {
  const parts: string[] = [`phase=${entry.phase}`, `at=${entry.timestamp}`];
  if (entry.fields.code !== undefined) parts.push(`code=${entry.fields.code}`);
  if (entry.fields.exitMeaning !== undefined)
    parts.push(`meaning=${entry.fields.exitMeaning}`);
  if (entry.fields.signal !== undefined)
    parts.push(`signal=${entry.fields.signal}`);
  if (entry.fields.error !== undefined)
    parts.push(`error=${entry.fields.error}`);
  if (entry.fields.report !== undefined)
    parts.push(`report=${entry.fields.report}`);
  return parts.join(" ");
}

// Probe `icacls <credentialsPath>` and return a Doctor issue if any
// principal other than the file owner / well-known system principals
// has read access. Returns null when the file is owner-only or when
// the probe itself fails (icacls missing, transient error).
/**
 * Reads the Windows Script Host Enabled policy from both hives. `0` in
 * either disables wscript.exe for this user, which kills the host's
 * scheduled-task launch chain silently. HKCU wins over HKLM only in the
 * sense that EITHER being 0 blocks; a missing value means enabled.
 */
function probeWindowsScriptHostPolicy(): DoctorIssue | null {
  const disabledIn: string[] = [];
  for (const hive of ["HKLM", "HKCU"]) {
    let stdout: string;
    try {
      stdout = execFileSync(
        "reg",
        [
          "query",
          `${hive}\\Software\\Microsoft\\Windows Script Host\\Settings`,
          "/v",
          "Enabled",
        ],
        // execFileSync copies a failing child's stderr into this process's
        // stderr unless `stdio` is given; captured here, never forwarded.
        {
          encoding: "utf8",
          windowsHide: true,
          timeout: 5000,
          stdio: ["ignore", "pipe", "pipe"],
        },
      );
    } catch {
      // Key or value absent - WSH enabled by default.
      continue;
    }
    if (/Enabled\s+REG_DWORD\s+0x0\b/i.test(stdout)) disabledIn.push(hive);
  }
  if (disabledIn.length === 0) return null;
  return {
    code: DOCTOR_ISSUE_CODES.WINDOWS_SCRIPT_HOST_DISABLED,
    severity: "error",
    title: "Windows Script Host is disabled by policy",
    message:
      `The host's scheduled task starts through wscript.exe, and the Windows Script Host Enabled=0 policy is set in ${disabledIn.join(" and ")}. ` +
      "The launcher never executes and nothing surfaces an error, so the host silently never starts at login. " +
      "Remove the policy (or have your administrator exempt this machine) to restore host auto-start.",
    fixAction: null,
    terminalCommand: `reg query "${disabledIn[0]}\\Software\\Microsoft\\Windows Script Host\\Settings" /v Enabled`,
    details: { disabledIn },
  };
}

async function probeWindowsCredentialsAcl(
  environment: Environment,
): Promise<DoctorIssue | null> {
  const credentialsPath = cliCredentialsPath(environment);
  try {
    await stat(credentialsPath);
  } catch {
    // No credentials file means nothing to probe.
    return null;
  }
  let stdout: string;
  try {
    stdout = execFileSync("icacls", [credentialsPath], {
      encoding: "utf8",
      windowsHide: true,
      timeout: 5000,
      stdio: ["ignore", "pipe", "pipe"],
    });
  } catch {
    return null;
  }
  // icacls prints lines like:
  //   C:\Users\me\.traycer\cli\credentials NT AUTHORITY\SYSTEM:(F)
  //                                         BUILTIN\Administrators:(F)
  //                                         DOMAIN\me:(F)
  // We accept owner-only + the conventional SYSTEM / Administrators
  // anchors and flag anything else with read (R) or full (F) access.
  const acceptedPrincipals = [
    /\\SYSTEM(?::|\s|$)/i,
    /\\Administrators(?::|\s|$)/i,
    new RegExp(
      `\\\\${(process.env.USERNAME ?? "").replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?::|\\s|$)`,
      "i",
    ),
  ];
  const lines = stdout.split(/\r?\n/).map((l) => l.trim());
  const permissive: string[] = [];
  for (const line of lines) {
    if (line.length === 0) continue;
    if (!line.includes(":(")) continue;
    if (acceptedPrincipals.some((re) => re.test(line))) continue;
    permissive.push(line);
  }
  if (permissive.length === 0) return null;
  return {
    code: DOCTOR_ISSUE_CODES.WINDOWS_CREDENTIALS_ACL_PERMISSIVE,
    severity: "warning",
    title: "Credentials file has non-owner read access (Windows)",
    message: `${credentialsPath} grants access to principals beyond the file owner / SYSTEM. On a shared or VDI machine those principals can read the bearer token. Use icacls to remove the unexpected grants, or move the file to a per-user profile location.`,
    fixAction: null,
    terminalCommand: null,
    details: { credentialsPath, permissivePrincipals: permissive },
  };
}

function parseWebsocketPort(
  url: string,
): { readonly host: string; readonly port: number } | null {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return null;
  }
  const port = Number(parsed.port);
  if (!Number.isFinite(port) || port <= 0) return null;
  return { host: parsed.hostname || "127.0.0.1", port };
}

function probeWebsocketUrl(url: string): Promise<boolean> {
  // ws://host:port/path → just probe the TCP socket. Doctor doesn't
  // need a full handshake to know whether the endpoint is alive.
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return Promise.resolve(false);
  }
  const port = Number(parsed.port);
  const host = parsed.hostname || "127.0.0.1";
  if (!Number.isFinite(port) || port <= 0) return Promise.resolve(false);
  return new Promise((resolve) => {
    let settled = false;
    const socket: Socket = connect(port, host);
    const finish = (ok: boolean) => {
      if (settled) return;
      settled = true;
      socket.destroy();
      resolve(ok);
    };
    socket.setTimeout(750);
    socket.once("connect", () => finish(true));
    socket.once("error", () => finish(false));
    socket.once("timeout", () => finish(false));
  });
}

// The one issue a gate ending shares with a host's own UNAUTHORIZED.
function hostRejectedCredentialsIssue(
  websocketUrl: string | null,
  rpcCode: string,
): DoctorIssue {
  return {
    code: DOCTOR_ISSUE_CODES.HOST_RPC_UNAUTHORIZED,
    severity: "error",
    title: "Host rejected the stored credentials",
    message:
      "The host is listening but rejected the authenticated RPC connection (UNAUTHORIZED) even after a bearer refresh. Sign in again.",
    fixAction: null,
    terminalCommand: "traycer login",
    details: { websocketUrl, rpcCode },
  };
}

/**
 * The stored sign-in is not a member of the team this computer belongs to,
 * whether authn refused its host-only token or the host's own door refused
 * it and named its reason. The refusal is about the account, not the host:
 * no restart, and the fix is the sign-in.
 */
function notAMemberIssue(
  websocketUrl: string | null,
  rpcCode: string,
): DoctorIssue {
  return {
    code: DOCTOR_ISSUE_CODES.TEAM_MEMBERSHIP_REQUIRED,
    severity: "warning",
    title: "This account is not a member of this computer's team",
    message: TEAM_MEMBERSHIP_REQUIRED_MESSAGE,
    fixAction: null,
    terminalCommand: "traycer login",
    details: { websocketUrl, rpcCode },
  };
}

const HOST_RPC_PROBE_FAILED_TITLE = "Host RPC probe failed";

// Local transport timers share their error class with socket errors.
const LOCAL_RPC_TIMEOUT_REASON =
  /^WebSocket (?:dial|frame) timed out after \d+ms$/;

const STATUS_NOT_READ =
  "The host's status could not be read. Try again in a moment.";

/**
 * The error for a managed `host.status` that got no answer, or `null` for a
 * failure that is not one. Once the request went out, the door had confirmed
 * the account, so nothing after it is about the account. The answer was late
 * or lost, the host kept saying "not ready yet", failed the request or
 * answered with an error of its own, the transport lost it, or the door
 * refused the method. A host restarting or stopping, even one that refused
 * the open, did not have its status read either. A status check changes
 * nothing, so each is simply asked for again. Any other host that could not
 * be reached before the request keeps the error's own words.
 */
function unansweredStatus(
  error: unknown,
): { readonly message: string; readonly rpcCode: string } | null {
  // The managed path passes the host's own failure of a sent request on as it is.
  if (error instanceof HostRpcError)
    return hostRpcWroteNoRequest(error)
      ? null
      : { message: STATUS_NOT_READ, rpcCode: error.code };
  if (!(error instanceof CliError)) return null;
  // The door's refusal of the method, made after the request went out.
  if (isManagedDoorRefusal(error) && !isOlderManagedDoorRefusal(error))
    return { message: STATUS_NOT_READ, rpcCode: error.code };
  if (error.code === CLI_ERROR_CODES.HOST_UNREACHABLE)
    return {
      message:
        hostRpcWroteNoRequest(error) && !isManagedHostStoppingRefusal(error)
          ? error.message
          : STATUS_NOT_READ,
      rpcCode: error.code,
    };
  if (error.code !== CLI_ERROR_CODES.HOST_REQUEST_OUTCOME_UNKNOWN) return null;
  return {
    message: isManagedAnswerLate(error)
      ? "The host is taking longer than expected to answer. Try again in a moment."
      : STATUS_NOT_READ,
    rpcCode: error.code,
  };
}

// Exercise the *real* authenticated RPC path (the cheap, no-arg
// `host.status`) so doctor catches the WS-handshake / auth / protocol
// failures a TCP probe is blind to - the layer where "Desktop can't
// connect" actually lives. Returns null when the round-trip succeeds.
// Never throws: a probe failure becomes a DoctorIssue, never a doctor
// crash.
async function probeHostRpc(
  endpoint: HostTransportEndpoint,
  environment: Environment,
  pid: number,
): Promise<DoctorIssue | null> {
  const { websocketUrl } = endpoint;
  const mode = currentCliAuthMode();
  if (mode === "unreadable") return null;
  const managed = mode === "managed";
  if (!managed && (await resolveHostAuth("optional")) === null) {
    // Without a bearer we can't verify the authenticated path. Don't claim
    // healthy (TCP-open ≠ usable) nor broken - surface as info.
    return {
      code: DOCTOR_ISSUE_CODES.HOST_RPC_UNVERIFIED,
      severity: "info",
      title: "Host connection not fully verified (not signed in)",
      message:
        "The host's port is open, but verifying the authenticated RPC connection the app uses requires sign-in.",
      fixAction: null,
      terminalCommand: "traycer login",
      details: { websocketUrl },
    };
  }
  const startedAt = performance.now();
  try {
    const status = await retryWhileHostNotYet(
      () => callHostRpcAtEndpoint("host.status", {}, endpoint),
      // A restarting or stopping host is not ready yet on a managed machine
      // too, though its refusal reaches the doctor as an unreachable host.
      (error) =>
        isHostNotYet(error) || (managed && isManagedHostStoppingRefusal(error)),
    );
    return crossHostMessagingIssue(status.crossHostMessaging);
  } catch (caught) {
    if (managed) {
      const err = finalRefusalOf(caught);
      if (
        err instanceof HostRpcError &&
        (err.code === "INCOMPATIBLE" || err.code === "DOWNGRADE_UNSUPPORTED")
      )
        return incompatibleRpcIssue(endpoint, err, environment);
      const unanswered = unansweredStatus(caught);
      return {
        code: DOCTOR_ISSUE_CODES.HOST_RPC_UNVERIFIED,
        severity: unanswered === null ? "info" : "error",
        title: "Could not verify the connection",
        message: unanswered?.message ?? MANAGED_ACCOUNT_UNCONFIRMED,
        fixAction: null,
        terminalCommand: null,
        details: {
          websocketUrl,
          ...(unanswered === null ? {} : { rpcCode: unanswered.rpcCode }),
        },
      };
    }
    // A call the CLI's own gate ended is no host answer and no transport
    // failure: it is read from the gate's typed ending. A rejected sign-in is
    // the issue a host's own UNAUTHORIZED already raises.
    const ending = hostRpcGateEndingOf(caught);
    if (ending !== null) {
      if (ending.kind === "sign-in-rejected")
        return hostRejectedCredentialsIssue(websocketUrl, "UNAUTHORIZED");
      if (ending.failure === "not-a-member")
        return notAMemberIssue(websocketUrl, ending.failure);
      // No request reached the host: nothing here is the host's to restart, and
      // no sign-in is known to be at fault. The words stay as they were; only
      // the restart is gone.
      return {
        code: DOCTOR_ISSUE_CODES.PORT_UNREACHABLE,
        severity: "warning",
        title: HOST_RPC_PROBE_FAILED_TITLE,
        message: `Could not complete an RPC handshake with the host: ${
          caught instanceof Error ? caught.message : String(caught)
        }`,
        fixAction: null,
        terminalCommand: null,
        details: { websocketUrl, rpcCode: ending.failure },
      };
    }
    if (isHostNotYet(caught)) return null;
    const earlier = earlierRefusalOf(caught);
    const err = earlier ?? finalRefusalOf(caught);
    if (err instanceof HostRpcError) {
      // A door's refusal is carried as the close's details, or beside the
      // error when the socket stayed up.
      const refusal = hostRefusalOf(err);
      if (refusal !== null && isNamedTeamMembershipRefusal(refusal))
        return notAMemberIssue(websocketUrl, refusal.code);
      if (err.code === "UNAUTHORIZED") {
        const issue = hostRejectedCredentialsIssue(websocketUrl, err.code);
        return earlier === null
          ? issue
          : { ...issue, message: earlier.message };
      }
      if (err.code === "INCOMPATIBLE" || err.code === "DOWNGRADE_UNSUPPORTED") {
        return incompatibleRpcIssue(endpoint, err, environment);
      }
      if (
        err instanceof HostTransportFailureError &&
        (err.fatalDetails === null
          ? LOCAL_RPC_TIMEOUT_REASON.test(err.message)
          : isRpcRequestTimeout(err.fatalDetails))
      ) {
        const seconds = Math.floor((performance.now() - startedAt) / 1_000);
        return {
          code: DOCTOR_ISSUE_CODES.PORT_UNREACHABLE,
          severity: "error",
          title: "Host did not answer in time",
          message: `The host (pid=${String(pid)}) is running but did not answer this check within ${String(seconds)} seconds. Run 'traycer host doctor' again. If it still does not answer, restart it with 'traycer host restart --force' (running terminal sessions and in-flight agent work will be killed).`,
          fixAction: null,
          terminalCommand: null,
          details: { websocketUrl, rpcCode: err.code, reason: err.message },
        };
      }
      if (err instanceof HostTransportFailureError || earlier !== null) {
        return {
          code: DOCTOR_ISSUE_CODES.PORT_UNREACHABLE,
          severity: "error",
          title: HOST_RPC_PROBE_FAILED_TITLE,
          message: err.message,
          fixAction: null,
          terminalCommand: null,
          details: { websocketUrl, rpcCode: err.code },
        };
      }
      // The host answered, with an error: it is serving, so nothing here
      // justifies killing its work.
      return {
        code: DOCTOR_ISSUE_CODES.PORT_UNREACHABLE,
        severity: "error",
        title: "Host endpoint not answering RPC",
        message: `The host's port is open but it did not complete an RPC handshake (${err.code}). Restart the service.`,
        fixAction: "host-restart",
        terminalCommand: "traycer host restart",
        details: { websocketUrl, rpcCode: err.code },
      };
    }
    return {
      code: DOCTOR_ISSUE_CODES.PORT_UNREACHABLE,
      severity: "warning",
      title: HOST_RPC_PROBE_FAILED_TITLE,
      message: `Could not complete an RPC handshake with the host: ${
        err instanceof Error ? err.message : String(err)
      }`,
      fixAction: "host-restart",
      terminalCommand: "traycer host restart",
      details: { websocketUrl },
    };
  }
}

// The host answered, so it is reachable - but its cross-host messages can
// still be paused. `null` is a host older than `host.status@1.8`, which never
// said; that is not a claim either way, so it raises nothing.
export function crossHostMessagingIssue(
  messaging: HostStatusCrossHostMessaging | null,
): DoctorIssue | null {
  if (messaging === null || messaging.state === "ok") return null;
  const pausedSince = hostInstantText(messaging.pausedSince);
  const nextRetryAt = hostInstantText(messaging.nextRetryAt);
  const since = pausedSince === null ? "" : ` Paused since ${pausedSince}.`;
  const retry =
    nextRetryAt === null
      ? " It retries on its own."
      : ` It retries on its own; next attempt at ${nextRetryAt}.`;
  return {
    code: DOCTOR_ISSUE_CODES.HOST_CROSS_HOST_MESSAGES_PAUSED,
    severity: "warning",
    title: "Degraded: cross-host messages paused",
    message: `The host is running, but messages to and from agents on your other devices are paused.${since}${retry}`,
    fixAction: null,
    terminalCommand: null,
    details: {
      pausedSince: messaging.pausedSince,
      nextRetryAt: messaging.nextRetryAt,
      cause: messaging.cause,
    },
  };
}

// A host-reported epoch-ms instant as ISO text, or `null` when there is none
// or it lies outside what `Date` can hold. The schema bounds it below only, and
// `toISOString()` throws `RangeError` past 8.64e15 - inside the RPC probe's
// `try`, which would then report this healthy, answering host as a failed RPC
// handshake. The raw value still travels in `details`.
function hostInstantText(epochMs: number | null): string | null {
  if (epochMs === null) return null;
  const instant = new Date(epochMs);
  return Number.isNaN(instant.getTime()) ? null : instant.toISOString();
}

// Use the install source from the manifest to tailor client update advice.
async function incompatibleRpcIssue(
  endpoint: HostTransportEndpoint,
  err: HostRpcError,
  environment: Environment,
): Promise<DoctorIssue> {
  const { websocketUrl, hostVersion } = endpoint;
  const source = await readInstallSource(environment);
  const routing = routeIncompatibleRecovery(
    err.code,
    err.fatalDetails?.upgradeGuidance ?? null,
    source,
    hostVersion,
  );

  // For hosts at the floor or with an unknown version, a required client
  // epoch gives more specific advice through the CLI's install source.
  const epochHint = await clientCompatibilityRecoveryHintForVector({
    requirement: isHostBelowCompatibilityFloor(hostVersion)
      ? null
      : (err.fatalDetails?.clientCompatibilityRequirement ?? null),
    source,
    readFeedEpoch: readCliFeedCompatibilityEpoch,
  });

  return {
    code: DOCTOR_ISSUE_CODES.HOST_RPC_INCOMPATIBLE,
    severity: "error",
    title: "Host/CLI protocol mismatch",
    message:
      epochHint === null
        ? `The host is reachable but its RPC protocol is incompatible with this client. ${routing.plan.summary}`
        : `The host is reachable but ${epochHint}.`,
    fixAction: routing.fixAction,
    terminalCommand: routing.terminalCommand,
    details: {
      websocketUrl,
      rpcCode: err.code,
      installSource: source,
      hostShouldUpgrade: routing.plan.reinstallHost,
      clientShouldUpgrade: routing.plan.clientUpgrade !== null,
    },
  };
}

export interface IncompatibleRecoveryRouting {
  readonly fixAction: "host-install-latest" | "host-restart" | null;
  readonly terminalCommand: string | null;
  readonly plan: CompatRecoveryPlan;
}

// Keep routing testable without filesystem or WebSocket probes. Follow
// reinstallHost even when both sides are stale. A package manager may own
// the CLI, so client updates get guidance only. Restart when neither side
// needs an update. DOWNGRADE_UNSUPPORTED can lack fatal details but still
// means the host is older. An ordinary restart cannot upgrade it.
export function routeIncompatibleRecovery(
  rpcCode: string,
  upgradeGuidance: IncompatibilityUpgradeGuidance | null,
  source: CliInstallSource,
  hostVersion: string | null | undefined,
): IncompatibleRecoveryRouting {
  const plan = resolveCompatRecovery(
    effectiveUpgradeGuidance(rpcCode, upgradeGuidance, hostVersion),
    source,
  );

  const fixAction = plan.reinstallHost
    ? "host-install-latest"
    : plan.clientUpgrade !== null
      ? null
      : "host-restart";
  const terminalCommand =
    fixAction === "host-install-latest"
      ? "traycer host update"
      : fixAction === "host-restart"
        ? "traycer host restart"
        : null;
  return { fixAction, terminalCommand, plan };
}

// The host deletes its credential before writing the reauth marker and
// clears the marker on successful adoption or refresh. Check the marker
// alone. Unreadable or malformed contents lose diagnostic detail only.
// Keep this probe advisory so a read error cannot abort doctor.
async function probeHostCredentialNeedsReauth(
  environment: Environment,
): Promise<DoctorIssue | null> {
  const markerPath = hostNeedsReauthPath(environment);
  let raw: string | null;
  try {
    raw = await readFile(markerPath, "utf8");
  } catch (err) {
    if (isFileNotFoundError(err)) {
      // The only clean answer: this host has no burn on record.
      return null;
    }
    // An unsearchable parent can return EACCES even for an absent file.
    // Check the directory before diagnosing a credential failure.
    const parent = await probeAuthDirectory(dirname(markerPath));
    if (parent === "absent") {
      // No directory, so no marker inside it. Clean, for the same reason
      // ENOENT on the file itself is.
      return null;
    }
    if (parent === "unprobeable") {
      return authDirectoryInaccessibleIssue(dirname(markerPath));
    }
    // Parent is a directory we can search, so the failure really is about
    // this file: something is there and we cannot read it. Report the burn.
    raw = null;
  }
  try {
    const marker = parseMarkerFields(raw);
    const reason = marker.reason;
    const recordedAt = marker.recordedAt;
    const credentialPresent = await access(
      hostCredentialPath(environment),
    ).then(
      () => true,
      () => false,
    );
    return {
      code: DOCTOR_ISSUE_CODES.HOST_CREDENTIAL_NEEDS_REAUTH,
      severity: "error",
      title: "Host credential needs re-authorization",
      message:
        `This host's own delegated credential was rejected in a way refreshing cannot repair (${reason}, recorded ${recordedAt}), ` +
        "so the host stopped using it. Until it is replaced, work the host does on your behalf - opening Tasks, notifications, shared artifacts - can fail with sign-in-looking errors. " +
        "To replace it, sign in as this host's owner while the host is running: run `traycer login` on this machine, or open the Traycer desktop app and let it connect. Either one provisions a new credential.",
      // `traycer login` IS a repair here, but only for a RUNNING host: after
      // storing the sign-in it hands the host on this machine a fresh
      // delegated credential (`provisionRunningHostCredential`), exactly as a
      // connected Desktop does. That condition is why the message names it -
      // with the host stopped, login signs the human in and leaves the host
      // as it was. Desktop's failure card renders "Open in Terminal" for a
      // non-null command (`host-doctor-issue-card.tsx`), and on a machine
      // without Desktop that button is the whole recovery path.
      fixAction: null,
      terminalCommand: `traycer login`,
      details: {
        markerPath,
        reason,
        recordedAt,
        // True only in the delete-failed shape above. Carried because a
        // support bundle wants to know which of the two it is looking at.
        credentialFilePresent: credentialPresent,
        // Distinguishes "the host told us why" from "a marker is there and we
        // could not read it" - the two lead to the same verdict but not to the
        // same support conversation.
        markerReadable: raw !== null && reason !== UNKNOWN_MARKER_FIELD,
      },
    };
  } catch {
    // Nothing above should throw, but a probe that cannot answer must not be
    // the reason `doctor` fails.
    return null;
  }
}

const UNKNOWN_MARKER_FIELD = "unknown";

/**
 * After a marker read error, both probes check for a readable,
 * searchable parent. A regular file can pass access yet fail every
 * child lookup with ENOTDIR. Report failures as data.
 */
async function probeAuthDirectory(
  dirPath: string,
): Promise<"ok" | "absent" | "unprobeable"> {
  try {
    await access(dirPath, fsConstants.R_OK | fsConstants.X_OK);
  } catch (err) {
    return isFileNotFoundError(err) ? "absent" : "unprobeable";
  }
  try {
    const info = await stat(dirPath);
    return info.isDirectory() ? "ok" : "unprobeable";
  } catch (err) {
    return isFileNotFoundError(err) ? "absent" : "unprobeable";
  }
}

/**
 * An inaccessible auth directory leaves credential state unknown.
 * Re-provisioning cannot fix directory permissions.
 */
function authDirectoryInaccessibleIssue(dirPath: string): DoctorIssue {
  return {
    code: DOCTOR_ISSUE_CODES.HOST_AUTH_DIR_INACCESSIBLE,
    severity: "warning",
    title: "Cannot inspect this host's credential state",
    message:
      `This host's auth directory (${dirPath}) could not be read, so doctor cannot tell whether the host's own delegated credential is healthy or was burned. ` +
      "Check the directory's ownership and permissions - it should be readable and searchable by the user the host runs as. " +
      "This is not itself a credential fault; it means this one check could not run.",
    fixAction: null,
    terminalCommand: null,
    details: { authDirPath: dirPath },
  };
}

/**
 * Best-effort read of the marker's diagnostic fields. A `null` body (unreadable
 * file) or unparseable/incomplete JSON yields `unknown` rather than changing
 * the verdict - the verdict was already decided by the file existing.
 */
function parseMarkerFields(raw: string | null): {
  readonly reason: string;
  readonly recordedAt: string;
} {
  if (raw === null) {
    return { reason: UNKNOWN_MARKER_FIELD, recordedAt: UNKNOWN_MARKER_FIELD };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return { reason: UNKNOWN_MARKER_FIELD, recordedAt: UNKNOWN_MARKER_FIELD };
  }
  const marker = isRecord(parsed) ? parsed : {};
  return {
    reason:
      typeof marker.reason === "string" && marker.reason.length > 0
        ? marker.reason
        : UNKNOWN_MARKER_FIELD,
    recordedAt:
      typeof marker.recordedAt === "string" && marker.recordedAt.length > 0
        ? marker.recordedAt
        : UNKNOWN_MARKER_FIELD,
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** ENOENT - the file genuinely is not there, as opposed to unreadable. */
function isFileNotFoundError(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    error.code === "ENOENT"
  );
}

// ---- Identity plane ------------------------------------------------------ //

// A connected owner client replaces the host's delegated credential.
// The identity marker instead records a pause after a rejected refresh.
// A newer bearer in shared CLI credentials lifts that pause.
// The CLI sees the default identity home. A dev pool override lives only
// in the host process, so a missing marker here cannot rule out a pause
// in the pool. The host's own host.doctor supplies the live verdict.
// Keep this probe advisory even on read errors.
async function probeHostIdentityNeedsReauth(
  environment: Environment,
  hostProcessAlive: boolean,
): Promise<DoctorIssue | null> {
  const markerPath = hostIdentityNeedsReauthPath(environment);
  const identityDirPath = dirname(markerPath);
  try {
    let raw: string | null;
    try {
      raw = await readFile(markerPath, "utf8");
    } catch (err) {
      if (isFileNotFoundError(err)) {
        return await identityHomeUnverifiedIssue(
          environment,
          markerPath,
          identityDirPath,
          hostProcessAlive,
        );
      }
      const parent = await probeAuthDirectory(identityDirPath);
      if (parent === "absent") {
        // No identity directory, so no marker inside it - as unremarkable as
        // ENOENT on the file, and scoped the same way.
        return await identityHomeUnverifiedIssue(
          environment,
          markerPath,
          identityDirPath,
          hostProcessAlive,
        );
      }
      if (parent === "unprobeable") {
        return identityDirectoryInaccessibleIssue(identityDirPath);
      }
      // Searchable directory, unreadable file: something is there. Present is
      // the verdict; the contents were only ever diagnostics.
      raw = null;
    }
    const marker = parseIdentityMarkerFields(raw);
    return {
      code: DOCTOR_ISSUE_CODES.HOST_IDENTITY_NEEDS_REAUTH,
      severity: "error",
      title: "Host identity needs re-authorization",
      message:
        `The host identity in ${identityDirPath} is paused: a credential refresh was rejected without a revoke (${marker.reason}, since ${marker.since}), so the host stopped re-enrolling and its remote plane - relay attach, cloud-linked Tasks, anything that needs this machine reachable from outside - stays down until the pause lifts. ` +
        "It lifts on its own as soon as a user bearer NEWER than that marker reaches the shared CLI credentials file: run `traycer login` on this machine, or sign in from the Traycer app here, and the host re-enrolls itself. " +
        "This is NOT the host's own delegated credential (HOST_CREDENTIAL_NEEDS_REAUTH), which signing in as the host's owner while the host is running replaces. If both are reported they are two separate faults, each needing its own repair. " +
        "Scope: this is the DEFAULT identity home. A host that acquired a dev-pool identity home resolves a different one in-process, so its own `host.doctor` is the authority on whether this marker is the one it is holding.",
      fixAction: null,
      // Login can supply the newer bearer even when the host is stopped.
      terminalCommand: `traycer login`,
      details: {
        markerPath,
        identityDirPath,
        reason: marker.reason,
        since: marker.since,
        // "The host told us why" vs "a marker is there and we could not read
        // it" - one verdict, two different support conversations.
        markerReadable: raw !== null && marker.reason !== UNKNOWN_MARKER_FIELD,
        // Both markers share a filename; this is what keeps a support bundle
        // from confusing them.
        plane: "identity",
        scope: "default-identity-home",
        authoritative: false,
      },
    };
  } catch {
    // Nothing above should throw, but a probe that cannot answer must not be
    // the reason `doctor` fails.
    return null;
  }
}

/**
 * A missing marker is conclusive outside dev or when no pool exists.
 * Match the host's dev gate because Environment allows future slot names.
 * Check only pool existence, since the CLI cannot identify the chosen home.
 * Avoid mirroring isEffectiveHomeCanonical here. The host may have an
 * unseen --host-data-dir that makes a dev instance eligible for the pool.
 */
async function identityHomeUnverifiedIssue(
  environment: Environment,
  markerPath: string,
  identityDirPath: string,
  hostProcessAlive: boolean,
): Promise<DoctorIssue | null> {
  if (environment !== "dev") {
    return null;
  }
  const poolRoot = hostDevIdentityPoolRoot();
  if (!(await devIdentityPoolExists(poolRoot))) {
    return null;
  }
  const authority = hostProcessAlive
    ? "A host process is running on this machine and resolves its own identity home, so its `host.doctor` answers this definitively - read that report (the Traycer app's host Doctor asks the host directly) rather than this line."
    : "No host process is running on this machine, so the authoritative check could not run at all. Start the host and re-run doctor through it for a definitive answer.";
  return {
    code: DOCTOR_ISSUE_CODES.HOST_IDENTITY_HOME_UNVERIFIED,
    severity: "info",
    title: "Host identity state not verified here",
    message:
      `No identity-plane re-auth marker in the default identity home (${identityDirPath}) - but this machine has a dev identity pool (${poolRoot}), and a host that acquired an identity from it keeps its marker under that identity's own home instead. ` +
      "This check reads the default location only, so its silence is not a clean bill of health for the identity plane. " +
      authority,
    // Nothing to press and nothing to copy: this is a statement about
    // coverage, not a fault with a repair.
    fixAction: null,
    terminalCommand: null,
    details: {
      probedMarkerPath: markerPath,
      probedIdentityDirPath: identityDirPath,
      devIdentityPoolRoot: poolRoot,
      // The eligibility fact this caption rests on - a support bundle should
      // not have to infer why the caption is here rather than absent.
      environment,
      hostProcessAlive,
      plane: "identity",
      scope: "default-identity-home",
      authoritative: false,
    },
  };
}

/**
 * Whether a dev identity pool exists on this machine - one `readdir`, existence
 * only.
 *
 * An empty pool root counts as no pool: the directory can outlive every
 * identity in it, and a pool with nothing in it cannot have given a host an
 * identity home. A readdir that fails for any reason OTHER than "not there"
 * counts as a pool, because the caller's silence is the unsafe direction: this
 * function exists to decide whether the CLI may stay quiet, and "I could not
 * tell" must not resolve to quiet.
 */
async function devIdentityPoolExists(poolRoot: string): Promise<boolean> {
  try {
    const entries = await readdir(poolRoot, { withFileTypes: true });
    return entries.some(
      (entry) => entry.isDirectory() || entry.isSymbolicLink(),
    );
  } catch (err) {
    return !isFileNotFoundError(err);
  }
}

/**
 * Name the affected identity directory. An inspection failure leaves the
 * marker state unknown, unlike a successful lookup that found no marker.
 */
function identityDirectoryInaccessibleIssue(dirPath: string): DoctorIssue {
  return {
    code: DOCTOR_ISSUE_CODES.HOST_IDENTITY_DIR_INACCESSIBLE,
    severity: "warning",
    title: "Cannot inspect this host's identity state",
    message:
      `This host's identity directory (${dirPath}) could not be read, so doctor cannot tell whether the host's coordination identity is healthy or paused waiting for a fresh sign-in. ` +
      "Check the directory's ownership and permissions - it should be readable and searchable by the user the host runs as. " +
      "This is not itself an identity fault; it means this one check could not run.",
    fixAction: null,
    terminalCommand: null,
    details: { identityDirPath: dirPath, plane: "identity" },
  };
}

/**
 * Best-effort read of the identity marker's diagnostic fields. Separate from
 * {@link parseMarkerFields} because the two markers do not agree on their
 * field names - the identity plane stamps `since`, the auth plane
 * `recordedAt` - and reusing one reader would silently report `unknown` for
 * whichever plane it was not written for.
 */
function parseIdentityMarkerFields(raw: string | null): {
  readonly reason: string;
  readonly since: string;
} {
  if (raw === null) {
    return { reason: UNKNOWN_MARKER_FIELD, since: UNKNOWN_MARKER_FIELD };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return { reason: UNKNOWN_MARKER_FIELD, since: UNKNOWN_MARKER_FIELD };
  }
  const marker = isRecord(parsed) ? parsed : {};
  return {
    reason:
      typeof marker.reason === "string" && marker.reason.length > 0
        ? marker.reason
        : UNKNOWN_MARKER_FIELD,
    since:
      typeof marker.since === "string" && marker.since.length > 0
        ? marker.since
        : UNKNOWN_MARKER_FIELD,
  };
}

// Detects the "file is both there and not found" field shape: the CLI
// manifest's binaryPath is a symlink whose target no longer exists, so
// lstat (and `ls`) succeed while exec fails ENOENT. Never throws -
// doctor probes are advisory, and an unreadable manifest or a healthy
// binary both read as "nothing to report".
async function probeDanglingCliSlotBinary(
  environment: Environment,
): Promise<DoctorIssue | null> {
  try {
    const manifest = await readCliManifest(environment);
    if (manifest === null) return null;
    const linkStat = await lstat(manifest.binaryPath);
    if (!linkStat.isSymbolicLink()) return null;
    try {
      await stat(manifest.binaryPath);
      return null;
    } catch {
      // stat follows the link; failure after a successful lstat on a
      // symlink is the dangling shape this probe exists to name.
    }
    const target = await readlink(manifest.binaryPath).catch(() => "unknown");
    const repairAdvice =
      manifest.source === "desktop"
        ? "Launch the Traycer Desktop app to repair it (the app re-stages its bundled CLI at startup); if the app has been uninstalled, reinstall it, or remove the link and reinstall the CLI another way."
        : "Reinstall the CLI, or remove the dangling link.";
    return {
      code: DOCTOR_ISSUE_CODES.CLI_SLOT_BINARY_DANGLING,
      severity: "warning",
      title: "CLI binary is a dangling symlink",
      message:
        `The CLI at ${manifest.binaryPath} is a symlink to ${target}, which no longer exists: ` +
        "listing the file succeeds but executing it fails with 'no such file or directory'. " +
        repairAdvice,
      fixAction: null,
      terminalCommand: null,
      details: {
        binaryPath: manifest.binaryPath,
        linkTarget: target,
        installSource: manifest.source,
      },
    };
  } catch {
    return null;
  }
}

// Best-effort install-vector read for recovery routing. A missing or malformed
// CLI manifest defaults to `manual` (the safe "you own the binary" vector)
// rather than throwing - Doctor never crashes on a probe.
async function readInstallSource(
  environment: Environment,
): Promise<CliInstallSource> {
  try {
    const manifest = await readCliManifest(environment);
    return manifest?.source ?? "manual";
  } catch {
    return "manual";
  }
}
