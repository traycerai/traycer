import { useEffect, useRef } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { ActionToastContent } from "@/components/layout/bridges/action-toast-content";
import { useDesktopAppUpdates } from "@/hooks/runner/use-desktop-app-updates";
import { useDesktopDialogStore } from "@/stores/dialogs/desktop-dialog-store";
import type {
  DesktopAppUpdateSnapshot,
  DesktopAppUpdatesBridge,
} from "@/lib/windows/types";
import { createReportIssueContext } from "@/lib/report-issue-context";
import { reportableErrorToast } from "@/lib/reportable-error-toast";
import { progressToast } from "@/lib/toast/progress-toast";
import { Analytics, AnalyticsEvent } from "@/lib/analytics";
import {
  settleUpdateDownloadOutcome,
  trackUpdateDownloadStarted,
  trackUpdateRestartRequested,
} from "@/lib/app-update-analytics";
import { requestAppUpdateInstall } from "@/lib/app-update/request-app-update-install";
import {
  narratorDialogOverApp,
  useHostReadinessController,
  useSurfaceReadiness,
} from "@/components/layout/host-readiness-controller-context";
import { useShellLocalPlaneAdmission } from "@/hooks/auth/use-shell-local-plane-admission";

const APP_UPDATE_TOAST_ID = "traycer-app-update";
const APP_UPDATE_TRANSIENT_TOAST_DURATION_MS = 4000;
const APP_UPDATE_REPORT_CONTEXT = createReportIssueContext({
  title: "Could not update Traycer",
  message: null,
  code: null,
  source: "App update",
});

type AppUpdateStatus = DesktopAppUpdateSnapshot["status"];

/**
 * The update toast the person closed, so that later snapshots do not keep
 * putting it back. A closed toast stays closed while its status lasts: a newer
 * build replacing the offer, or a download progress tick, updates an open toast
 * but never reopens a closed one.
 *
 * A closed offer reopens for the answer to a check the person ran after
 * closing it. The snapshot itself says so (a manual check, answered after the
 * close), because the "checking" in between can go unseen: renders batch, and
 * the host dialog holds toasts back.
 */
interface UpdateToastState {
  // The status of the toast this controller last put up. Sonner merges a
  // replacement into the toast it replaces, close handlers included, so a close
  // counts only for the toast still showing.
  shownStatus: AppUpdateStatus | null;
  closed: { readonly status: AppUpdateStatus; readonly atMs: number } | null;
}

function isToastClosed(
  snapshot: DesktopAppUpdateSnapshot,
  state: UpdateToastState,
): boolean {
  const closed = state.closed;
  if (closed === null) return false;
  const reopened =
    closed.status !== snapshot.status ||
    (snapshot.status === "available" &&
      answersCheckRunAfter(snapshot, closed.atMs));
  if (reopened) state.closed = null;
  return !reopened;
}

function answersCheckRunAfter(
  snapshot: DesktopAppUpdateSnapshot,
  atMs: number,
): boolean {
  if (
    snapshot.lastCheckIntent !== "manual" ||
    snapshot.lastCheckedAt === null
  ) {
    return false;
  }
  return Date.parse(snapshot.lastCheckedAt) > atMs;
}

function isToastHeldBack(
  snapshot: DesktopAppUpdateSnapshot,
  state: UpdateToastState,
  mountedAtMs: number,
): boolean {
  return (
    isToastClosed(snapshot, state) ||
    isManualReplayFromBeforeMount(snapshot, mountedAtMs)
  );
}

function recordToastClosed(
  status: AppUpdateStatus,
  state: UpdateToastState,
): void {
  if (state.shownStatus === status) {
    state.closed = { status, atMs: Date.now() };
  }
}

export function AppUpdateToastController(): null {
  const { bridge, snapshot } = useDesktopAppUpdates();
  const openInstallGuidance = useDesktopDialogStore(
    (state) => state.openInstallGuidance,
  );
  const openReportIssueWithContext = useDesktopDialogStore(
    (state) => state.openReportIssueWithContext,
  );
  const reportIssueAvailable = useDesktopDialogStore(
    (state) => state.reportIssueAvailable,
  );
  // Stay inside the readiness provider but outside the router so bridges
  // survive setup. Match NarratingWindowHostModal. The startup card leaves
  // updates clickable, including fixes for slow setup. A blocking dialog
  // over the app traps pointer events and makes the toast unusable.
  const readiness = useSurfaceReadiness("default-host", null);
  const readinessController = useHostReadinessController();
  const shellAdmission = useShellLocalPlaneAdmission();
  const narrated = narratorDialogOverApp({
    readiness,
    controller: readinessController,
    // Match HostReadyGate. An unverified local session can enter the app,
    // while an unverified relay-only session stays on the auth surface.
    signedIn: shellAdmission.admitted,
  });
  const handledSequenceRef = useRef(0);
  const handledReportCapabilityRef = useRef<boolean | null>(null);
  const bridgeRef = useRef<DesktopAppUpdatesBridge | null | undefined>(
    undefined,
  );
  const mountedAtMsRef = useRef<number | null>(null);
  const toastStateRef = useRef<UpdateToastState>({
    shownStatus: null,
    closed: null,
  });

  useEffect(() => {
    mountedAtMsRef.current ??= Date.now();
    if (bridgeRef.current !== bridge) {
      const isInitialBridge = bridgeRef.current === undefined;
      bridgeRef.current = bridge;
      handledSequenceRef.current = 0;
      handledReportCapabilityRef.current = null;
      toastStateRef.current.shownStatus = null;
      toastStateRef.current.closed = null;
      if (!isInitialBridge) {
        mountedAtMsRef.current = Date.now();
      }
    }
    if (bridge === null) return;
    if (snapshot.sequence === 0) return;
    // Defer before consuming the sequence or deduplication loses the toast.
    // Keep narrated in the dependencies to show it when the dialog closes.
    // An undismissable toast with infinite duration would linger behind it.
    if (narrated) return;
    const capabilityChangedForCurrentError =
      snapshot.status === "error" &&
      handledSequenceRef.current === snapshot.sequence &&
      handledReportCapabilityRef.current !== reportIssueAvailable;
    if (
      handledSequenceRef.current > snapshot.sequence ||
      (handledSequenceRef.current === snapshot.sequence &&
        !capabilityChangedForCurrentError)
    ) {
      return;
    }
    handledSequenceRef.current = snapshot.sequence;
    handledReportCapabilityRef.current = reportIssueAvailable;
    // Terminal download outcomes settle the window-local flow armed by a
    // download gesture; replayed snapshots in other windows are no-ops there.
    if (snapshot.status === "ready" || snapshot.status === "error") {
      settleUpdateDownloadOutcome(snapshot.status, snapshot.errorMessage);
    }
    if (
      isToastHeldBack(snapshot, toastStateRef.current, mountedAtMsRef.current)
    ) {
      return;
    }

    toastStateRef.current.shownStatus = snapshot.status;
    showAppUpdateToast(snapshot, {
      onDownload: () => {
        trackUpdateDownloadStarted("direct_ui");
        void bridge.downloadUpdate();
      },
      // Restart confirms installation. Warn separately before discarding
      // a retained editor buffer that has no transport to sync through,
      // even if agents keep running on the host.
      onRestart: () => {
        trackUpdateRestartRequested("direct_ui");
        void requestAppUpdateInstall(bridge);
      },
      onViewInstructions: () => {
        Analytics.getInstance().track(
          AnalyticsEvent.UpdateInstallGuidanceOpened,
          { source: "direct_ui" },
        );
        openInstallGuidance();
      },
      onReportIssue: reportIssueAvailable
        ? () => openReportIssueWithContext(APP_UPDATE_REPORT_CONTEXT)
        : null,
      onToastClosed: (status) =>
        recordToastClosed(status, toastStateRef.current),
    });
  }, [
    bridge,
    snapshot,
    narrated,
    openInstallGuidance,
    openReportIssueWithContext,
    reportIssueAvailable,
  ]);

  return null;
}

interface AppUpdateToastActions {
  readonly onDownload: () => void;
  readonly onRestart: () => void;
  readonly onViewInstructions: () => void;
  readonly onReportIssue: (() => void) | null;
  readonly onToastClosed: (status: AppUpdateStatus) => void;
}

function showAppUpdateToast(
  snapshot: DesktopAppUpdateSnapshot,
  actions: AppUpdateToastActions,
): void {
  switch (snapshot.status) {
    case "checking":
      if (snapshot.lastCheckIntent === "manual") {
        toast.info("Checking for Traycer updates...", {
          id: APP_UPDATE_TOAST_ID,
          description: null,
          duration: APP_UPDATE_TRANSIENT_TOAST_DURATION_MS,
          cancel: null,
        });
      }
      return;
    case "available":
      // Updates blocked by the install location (read-only volume): a brief,
      // self-dismissing heads-up explaining why it can't be installed - the
      // disabled header button + tooltip is the persistent reminder, so this
      // toast doesn't linger or stack into a nag.
      if (snapshot.installBlockedReason !== null) {
        toast("Update available", {
          id: APP_UPDATE_TOAST_ID,
          description: snapshot.installBlockedReason,
          duration: APP_UPDATE_TRANSIENT_TOAST_DURATION_MS,
          cancel: null,
          onDismiss: () => actions.onToastClosed("available"),
          onAutoClose: () => actions.onToastClosed("available"),
        });
        return;
      }
      // A quiet, dismissible heads-up - the header button is the persistent
      // fallback once it's dismissed.
      toast(
        <ActionToastContent
          toastId={APP_UPDATE_TOAST_ID}
          eyebrow={null}
          title="Update available"
          description={updateAvailableDescription(snapshot.latestVersion)}
          actionLabel="Download"
          onAction={actions.onDownload}
          onLater={null}
        />,
        {
          id: APP_UPDATE_TOAST_ID,
          description: null,
          duration: Infinity,
          cancel: null,
          onDismiss: () => actions.onToastClosed("available"),
        },
      );
      return;
    case "downloading":
      progressToast("Downloading update…", {
        id: APP_UPDATE_TOAST_ID,
        description:
          snapshot.downloadProgress === null
            ? "Starting download…"
            : `${snapshot.downloadProgress}% complete`,
        duration: Infinity,
        cancel: null,
        onDismiss: () => actions.onToastClosed("downloading"),
      });
      return;
    case "ready":
      // The restart was already requested (here, from the header tick, or from
      // another window) and the quit is draining. Replacing the action toast
      // with progress is what tells the user the click landed - the install
      // emits nothing further on success, it just ends the process - and it
      // retires the second "Restart" button before it can fire a duplicate.
      if (snapshot.installInFlight) {
        progressToast("Restarting to install update…", {
          id: APP_UPDATE_TOAST_ID,
          description: "Traycer will reopen once the update is applied.",
          duration: Infinity,
          cancel: null,
        });
        return;
      }
      // Linux deb/rpm where silent install can't/didn't work: the download
      // succeeded, but "Restart" would trigger the same doomed install
      // attempt. Point at the step-by-step dialog instead.
      toast(
        snapshot.installGuidance === null ? (
          <ActionToastContent
            toastId={APP_UPDATE_TOAST_ID}
            eyebrow={null}
            title="Update ready to install"
            description="Restart Traycer to finish updating."
            actionLabel="Restart"
            onAction={actions.onRestart}
            onLater={null}
          />
        ) : (
          <ActionToastContent
            toastId={APP_UPDATE_TOAST_ID}
            eyebrow={null}
            title="Update downloaded"
            description="One manual step finishes installing it."
            actionLabel="View instructions"
            onAction={actions.onViewInstructions}
            onLater={null}
          />
        ),
        {
          id: APP_UPDATE_TOAST_ID,
          description: null,
          duration: Infinity,
          cancel: null,
        },
      );
      return;
    case "error": {
      reportableErrorToast(
        "Couldn't update Traycer",
        {
          id: APP_UPDATE_TOAST_ID,
          cancel: null,
          description: (
            <AppUpdateErrorToastDescription
              message={snapshot.errorMessage}
              onReportIssue={actions.onReportIssue}
              onViewInstructions={
                snapshot.installGuidance === null
                  ? null
                  : actions.onViewInstructions
              }
            />
          ),
          duration: Infinity,
        },
        APP_UPDATE_REPORT_CONTEXT,
      );
      return;
    }
    case "up-to-date":
      toast.success("Traycer is up to date", {
        id: APP_UPDATE_TOAST_ID,
        description:
          snapshot.currentVersion.length === 0
            ? null
            : `Current version: v${snapshot.currentVersion}`,
        duration: APP_UPDATE_TRANSIENT_TOAST_DURATION_MS,
        cancel: null,
      });
      return;
    case "unavailable":
      toast.info("Updates are not available for this build.", {
        id: APP_UPDATE_TOAST_ID,
        description: null,
        duration: APP_UPDATE_TRANSIENT_TOAST_DURATION_MS,
        cancel: null,
      });
      return;
    case "idle":
      return;
  }
}

function updateAvailableDescription(latestVersion: string | null): string {
  if (latestVersion === null) {
    return "A new version of Traycer is ready to download.";
  }
  return `Version ${latestVersion} is ready to download.`;
}

function isManualReplayFromBeforeMount(
  snapshot: DesktopAppUpdateSnapshot,
  mountedAtMs: number,
): boolean {
  if (!isManualFeedbackSnapshot(snapshot)) {
    return false;
  }
  if (snapshot.lastCheckedAt === null) {
    return true;
  }
  const checkedAtMs = Date.parse(snapshot.lastCheckedAt);
  return Number.isFinite(checkedAtMs) && checkedAtMs < mountedAtMs;
}

function isManualFeedbackSnapshot(snapshot: DesktopAppUpdateSnapshot): boolean {
  // Errors are deliberately excluded: a failed download/install (e.g. the
  // read-only-volume install error) is a live, important event, so it surfaces
  // even in a window mounted right after - we only suppress stale, low-stakes
  // manual-check chatter ("checking" / "up to date" / "unavailable").
  return (
    snapshot.lastCheckIntent === "manual" &&
    (snapshot.status === "checking" ||
      snapshot.status === "up-to-date" ||
      snapshot.status === "unavailable")
  );
}

function AppUpdateErrorToastDescription(props: {
  readonly message: string | null;
  readonly onReportIssue: (() => void) | null;
  readonly onViewInstructions: (() => void) | null;
}) {
  return (
    <div className="flex flex-col items-start gap-3">
      {props.message === null ? null : <span>{props.message}</span>}
      <div className="flex flex-wrap gap-2">
        {props.onViewInstructions === null ? null : (
          <Button
            type="button"
            size="sm"
            variant="default"
            onClick={props.onViewInstructions}
          >
            View instructions
          </Button>
        )}
        {props.onReportIssue === null ? null : (
          <Button
            type="button"
            size="sm"
            variant="secondary"
            onClick={props.onReportIssue}
          >
            Report an issue
          </Button>
        )}
      </div>
    </div>
  );
}
