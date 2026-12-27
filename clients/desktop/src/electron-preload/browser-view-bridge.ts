import { invokeRunnerHost } from "./runner-host-invoke";
import {
  RunnerHostEvent,
  RunnerHostInvoke,
} from "../ipc-contracts/ipc-channels";
import type {
  BrowserSessionsStreamEventEnvelope,
  BrowserViewAgentFocusSignal,
  BrowserViewBridge,
  BrowserViewCapturePageResult,
  BrowserViewCertificateErrorChange,
  BrowserViewDownloadChange,
  BrowserViewFindChange,
  BrowserViewOpenTileRequest,
  BrowserViewSnapshotInvalidatedChange,
  BrowserViewTileCommandEvent,
  BrowserViewTileKey,
  BrowserViewNativeTabCapability,
  BrowserViewNativeTabStatusChange,
  BrowserViewGuestMountRequested,
  BrowserViewGuestReleaseRequested,
  BrowserViewGuestViewportEvent,
  BrowserViewGuestDrawHoldRequested,
  BrowserViewGuestDrawHoldReleased,
  BrowserViewGuestFrameRehideRequested,
  BrowserViewGuestInputHeld,
  BrowserViewPagePromptChange,
  BrowserViewPasskeyPickerChange,
  LoginImportResult,
  LoginImportScan,
  LoginImportSource,
} from "@traycer-clients/shared/platform/browser-view";
import type {
  BrowserAnnotationAttachedIpcEvent,
  BrowserAnnotationSessionIpcEvent,
  BrowserAnnotationStartResult,
} from "../ipc-contracts/browser-annotation-types";
import type { PipCaptureIpcPayload } from "../ipc-contracts/pip-capture-types";
import { claimGuestPresses } from "./guest-press-claims";
import { subscribe } from "./subscribe";

export function buildBrowserViewBridge(): { browserView: BrowserViewBridge } {
  claimGuestPresses();
  const direct = new Map<string, () => boolean>();
  const report = (payload: object) =>
    invokeRunnerHost<boolean>(
      RunnerHostInvoke.browserViewDirectRemoval,
      payload,
    );
  subscribe<{ streamId: string; requestId: string; expiresAt: number }>(
    RunnerHostEvent.browserViewDirectRemoval,
    ({ streamId, requestId, expiresAt }) => {
      // A claim may itself arrive back after main has stopped waiting.
      const dispatch = async () => {
        let sent = false;
        try {
          if (!(await report({ kind: "claim", requestId }))) return;
          sent = Date.now() < expiresAt && direct.get(streamId)?.() === true;
        } catch {
          // A failed claim or write is final for this request.
        }
        await report({ kind: "result", requestId, sent });
      };
      // Main also settles a lost result on window loss or expiry.
      void dispatch().catch(() => undefined);
    },
  );
  return {
    browserView: {
      registerDirectLoginRemoval: (userId, hostId, send) => {
        const streamId = crypto.randomUUID();
        direct.set(streamId, send);
        void report({ kind: "open", userId, hostId, streamId }).catch(() =>
          direct.delete(streamId),
        );
        return {
          dispose: () => {
            direct.delete(streamId);
            void report({ kind: "close", streamId }).catch(() => undefined);
          },
        };
      },
      openSessionsStream: (input) =>
        invokeRunnerHost(
          RunnerHostInvoke.browserViewSessionsOpen,
          input,
        ) as Promise<void>,
      closeSessionsStream: (key) =>
        invokeRunnerHost(
          RunnerHostInvoke.browserViewSessionsClose,
          key,
        ) as Promise<void>,
      sendSessionsFrame: (input) =>
        invokeRunnerHost(
          RunnerHostInvoke.browserViewSessionsSend,
          input,
        ) as Promise<void>,
      onSessionsStreamEvent: (handler) =>
        subscribe<BrowserSessionsStreamEventEnvelope>(
          RunnerHostEvent.browserViewSessionsEvent,
          handler,
        ),
      attachSurface: (input) =>
        invokeRunnerHost(
          RunnerHostInvoke.browserViewAttachSurface,
          input,
        ) as Promise<void>,
      detachSurface: (input) =>
        invokeRunnerHost(
          RunnerHostInvoke.browserViewDetachSurface,
          input,
        ) as Promise<void>,
      controlElectronTab: (input) =>
        invokeRunnerHost(
          RunnerHostInvoke.browserViewControlElectronTab,
          input,
        ) as Promise<void>,
      setReservedChords: async (chords) => {
        await invokeRunnerHost(RunnerHostInvoke.browserViewSetReservedChords, {
          chords,
        });
      },
      findInPage: (input) =>
        invokeRunnerHost(
          RunnerHostInvoke.browserViewFindInPage,
          input,
        ) as Promise<void>,
      stopFindInPage: (input) =>
        invokeRunnerHost(
          RunnerHostInvoke.browserViewStopFindInPage,
          input,
        ) as Promise<void>,
      cancelDownload: (input) =>
        invokeRunnerHost(
          RunnerHostInvoke.browserViewCancelDownload,
          input,
        ) as Promise<void>,
      trustCertificate: (input) =>
        invokeRunnerHost(
          RunnerHostInvoke.browserViewTrustCertificate,
          input,
        ) as Promise<void>,
      capturePage: (input) =>
        invokeRunnerHost(
          RunnerHostInvoke.browserViewCapturePage,
          input,
        ) as Promise<BrowserViewCapturePageResult>,
      startAnnotation: (input) =>
        invokeRunnerHost(
          RunnerHostInvoke.browserViewStartAnnotation,
          input,
        ) as Promise<BrowserAnnotationStartResult>,
      cancelAnnotation: (input) =>
        invokeRunnerHost(
          RunnerHostInvoke.browserViewCancelAnnotation,
          input,
        ) as Promise<void>,
      setAnnotationTargetChatLabel: (input) =>
        invokeRunnerHost(
          RunnerHostInvoke.browserViewSetAnnotationTargetChatLabel,
          input,
        ) as Promise<void>,
      reportAnnotationAttachResult: (input) =>
        invokeRunnerHost(
          RunnerHostInvoke.browserViewAnnotationAttachResult,
          input,
        ) as Promise<void>,
      getSaveLogins: () =>
        invokeRunnerHost(
          RunnerHostInvoke.browserViewSaveLoginsGet,
        ) as Promise<boolean>,
      setSaveLogins: (enabled) =>
        invokeRunnerHost(
          RunnerHostInvoke.browserViewSaveLoginsSet,
          enabled,
        ) as Promise<boolean>,
      forgetLogins: () =>
        invokeRunnerHost(
          RunnerHostInvoke.browserViewForgetLogins,
        ) as Promise<boolean>,
      closeRealTabsOfTask: (epicId) =>
        invokeRunnerHost(RunnerHostInvoke.browserViewCloseRealTabsOfTask, {
          epicId,
        }) as Promise<void>,
      // A domain, and main confirms it before a single frame leaves: the
      // renderer may ask for one row to be cleared, and may not perform it.
      clearSavedLoginSite: (domain) =>
        invokeRunnerHost(RunnerHostInvoke.browserViewClearSavedLoginSite, {
          domain,
        }) as Promise<boolean>,
      // The tile key, not a domain: main derives the site from that tile's own
      // URL, so no renderer can name a site it is not looking at.
      clearSite: (input) =>
        invokeRunnerHost(
          RunnerHostInvoke.browserViewClearSite,
          input,
        ) as Promise<void>,
      listLoginImportSources: () =>
        invokeRunnerHost(
          RunnerHostInvoke.browserViewLoginImportListSources,
        ) as Promise<readonly LoginImportSource[]>,
      pickLoginImportFile: () =>
        invokeRunnerHost(
          RunnerHostInvoke.browserViewLoginImportPickFile,
        ) as Promise<LoginImportSource | null>,
      scanLoginImportSource: (sourceId) =>
        invokeRunnerHost(RunnerHostInvoke.browserViewLoginImportScan, {
          sourceId,
        }) as Promise<LoginImportScan>,
      importLogins: (input) =>
        invokeRunnerHost(
          RunnerHostInvoke.browserViewLoginImportRun,
          input,
        ) as Promise<LoginImportResult>,
      onFindChange: (handler) =>
        subscribe<BrowserViewFindChange>(
          RunnerHostEvent.browserViewFindChange,
          handler,
        ),
      onDownloadChange: (handler) =>
        subscribe<BrowserViewDownloadChange>(
          RunnerHostEvent.browserViewDownloadChange,
          handler,
        ),
      onCertificateError: (handler) =>
        subscribe<BrowserViewCertificateErrorChange>(
          RunnerHostEvent.browserViewCertificateError,
          handler,
        ),
      onOpenTileRequest: (handler) =>
        subscribe<BrowserViewOpenTileRequest>(
          RunnerHostEvent.browserViewOpenTileRequest,
          handler,
        ),
      onTileCommand: (handler) =>
        subscribe<BrowserViewTileCommandEvent>(
          RunnerHostEvent.browserViewTileCommand,
          handler,
        ),
      onTileFocused: (handler) =>
        subscribe<BrowserViewTileKey>(
          RunnerHostEvent.browserViewTileFocused,
          handler,
        ),
      onTileInteracted: (handler) =>
        subscribe<BrowserViewTileKey>(
          RunnerHostEvent.browserViewTileInteracted,
          handler,
        ),
      onSnapshotInvalidated: (handler) =>
        subscribe<BrowserViewSnapshotInvalidatedChange>(
          RunnerHostEvent.browserViewSnapshotInvalidated,
          handler,
        ),
      onOverlayTileRestored: (handler) =>
        subscribe<BrowserViewTileKey>(
          RunnerHostEvent.browserViewOverlayRestored,
          handler,
        ),
      onAnnotationEvent: (handler) =>
        subscribe<BrowserAnnotationSessionIpcEvent>(
          RunnerHostEvent.browserViewAnnotationEvent,
          handler,
        ),
      onAnnotationAttached: (handler) =>
        subscribe<BrowserAnnotationAttachedIpcEvent>(
          RunnerHostEvent.browserViewAnnotationAttached,
          handler,
        ),
      startPipCapture: (input) =>
        invokeRunnerHost(
          RunnerHostInvoke.pipCaptureStart,
          input,
        ) as Promise<void>,
      stopPipCapture: () =>
        invokeRunnerHost(RunnerHostInvoke.pipCaptureStop) as Promise<void>,
      onPipCaptureFrame: (handler) =>
        subscribe<PipCaptureIpcPayload>(
          RunnerHostEvent.pipCaptureFrame,
          (payload) => {
            handler(payload.frame, payload.jpegBytes);
          },
        ),
      onNativeTabStatusChange: (handler) =>
        subscribe<BrowserViewNativeTabStatusChange>(
          RunnerHostEvent.browserViewNativeTabStatusChange,
          handler,
        ),
      onGuestMountRequested: (handler) =>
        subscribe<BrowserViewGuestMountRequested>(
          RunnerHostEvent.browserViewGuestMountRequested,
          handler,
        ),
      onGuestReleaseRequested: (handler) =>
        subscribe<BrowserViewGuestReleaseRequested>(
          RunnerHostEvent.browserViewGuestReleaseRequested,
          handler,
        ),
      onGuestViewportRequested: (handler) =>
        subscribe<BrowserViewGuestViewportEvent>(
          RunnerHostEvent.browserViewGuestViewportRequested,
          handler,
        ),
      reportGuestViewportResult: (input) =>
        invokeRunnerHost(
          RunnerHostInvoke.browserViewGuestViewportResult,
          input,
        ) as Promise<void>,
      onGuestDrawHoldRequested: (handler) =>
        subscribe<BrowserViewGuestDrawHoldRequested>(
          RunnerHostEvent.browserViewGuestDrawHoldRequested,
          handler,
        ),
      onGuestDrawHoldReleased: (handler) =>
        subscribe<BrowserViewGuestDrawHoldReleased>(
          RunnerHostEvent.browserViewGuestDrawHoldReleased,
          handler,
        ),
      reportGuestDrawHoldApplied: (input) =>
        invokeRunnerHost(
          RunnerHostInvoke.browserViewGuestDrawHoldApplied,
          input,
        ) as Promise<void>,
      onGuestFrameRehideRequested: (handler) =>
        subscribe<BrowserViewGuestFrameRehideRequested>(
          RunnerHostEvent.browserViewGuestFrameRehideRequested,
          handler,
        ),
      reportGuestFrameRehide: (input) =>
        invokeRunnerHost(
          RunnerHostInvoke.browserViewGuestFrameRehideResult,
          input,
        ) as Promise<void>,
      onPagePromptChange: (handler) =>
        subscribe<BrowserViewPagePromptChange>(
          RunnerHostEvent.browserViewPagePromptChange,
          handler,
        ),
      answerPagePrompt: (input) =>
        invokeRunnerHost(
          RunnerHostInvoke.browserViewPagePromptAnswer,
          input,
        ) as Promise<void>,
      onPasskeyPickerChange: (handler) =>
        subscribe<BrowserViewPasskeyPickerChange>(
          RunnerHostEvent.browserViewPasskeyPickerChange,
          handler,
        ),
      answerPasskeyPicker: (input) =>
        invokeRunnerHost(
          RunnerHostInvoke.browserViewPasskeyPickerAnswer,
          input,
        ) as Promise<void>,
      onGuestInputHeld: (handler) =>
        subscribe<BrowserViewGuestInputHeld>(
          RunnerHostEvent.browserViewGuestInputHeld,
          handler,
        ),
      reportGuestHeldInput: (input) =>
        invokeRunnerHost(
          RunnerHostInvoke.browserViewGuestHeldInputReport,
          input,
        ) as Promise<void>,
      onAgentFocusSignal: (handler) =>
        subscribe<BrowserViewAgentFocusSignal>(
          RunnerHostEvent.browserViewAgentFocusSignal,
          handler,
        ),
      reportAgentFocus: (input) =>
        invokeRunnerHost(
          RunnerHostInvoke.browserViewAgentFocusReport,
          input,
        ) as Promise<void>,
    },
  };
}
