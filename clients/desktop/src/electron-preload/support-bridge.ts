import type {
  RemoteMcpLoginRequest,
  RemoteMcpLoginResult,
} from "@traycer/protocol/host/mcp-remote-login";
import { invokeRunnerHost } from "./runner-host-invoke";
import { ipcRenderer } from "electron";
import {
  RunnerHostEvent,
  RunnerHostInvoke,
} from "../ipc-contracts/ipc-channels";
import type {
  DesktopRuntimePlatform,
  SupportBuildPublicDraftResult,
  SupportFingerprintOccurrence,
  SupportFreezeEvidenceInput,
  SupportFreezeEvidenceResult,
  SupportFreezeOtherHostLogsInput,
  SupportFreezeOtherHostLogsResult,
  SupportLogTarget,
  SupportLogTailResult,
  SupportReadFrozenLogTailInput,
  SupportRevealLogResult,
  SupportSaveDiagnosticBundleResult,
  SupportSnapshot,
  SupportSubmitReportRequest,
  SupportSubmitReportResult,
} from "../ipc-contracts/window-types";
import type {
  DesktopNotificationFeedSource,
  DesktopNotificationFeedOccurrence,
  DesktopNotificationForegroundAppLocal,
  DesktopNotificationForegroundDisplay,
  DesktopNotificationShowOutcome,
} from "../ipc-contracts/notification-types";
import type { NotificationSenderMark } from "@traycer-clients/shared/notifications/feed-delivery";
import { subscribe, type Disposable, type Listener } from "./subscribe";

const MAX_BUFFERED_FOREGROUND_NOTIFICATION_DISPLAYS = 20;

interface ForegroundNotificationDisplayChannel {
  subscribe(
    handler: Listener<DesktopNotificationForegroundDisplay>,
  ): Disposable;
}

/**
 * Installs the main -> preload listener as soon as the bridge is built, before
 * React can mount. Events that arrive during renderer startup/reload are kept
 * until the first GUI subscriber is ready, then delivered exactly once.
 */
function createForegroundNotificationDisplayChannel(): ForegroundNotificationDisplayChannel {
  const handlers = new Set<Listener<DesktopNotificationForegroundDisplay>>();
  const buffered: DesktopNotificationForegroundDisplay[] = [];

  ipcRenderer.on(
    RunnerHostEvent.notificationForegroundDisplay,
    (_event: unknown, payload: unknown): void => {
      const display = payload as DesktopNotificationForegroundDisplay;
      if (handlers.size === 0) {
        if (buffered.length >= MAX_BUFFERED_FOREGROUND_NOTIFICATION_DISPLAYS) {
          const dropped = buffered.shift();
          console.warn(
            "[preload] dropped buffered foreground notification display",
            { deliveryKey: dropped?.deliveryKey ?? null },
          );
        }
        buffered.push(display);
        return;
      }
      for (const handler of handlers) {
        handler(display);
      }
    },
  );

  return {
    subscribe: (handler) => {
      handlers.add(handler);
      const pending = buffered.splice(0);
      for (const display of pending) {
        handler(display);
      }
      return {
        dispose: () => {
          handlers.delete(handler);
        },
      };
    },
  };
}

function reportNotificationClickListening(listening: boolean): void {
  void invokeRunnerHost(
    RunnerHostInvoke.notificationClickListening,
    listening,
  ).catch(() => {
    console.warn("[preload] notification click listening report failed");
  });
}

export interface SupportBridgeSurface {
  remoteMcpLogin(request: RemoteMcpLoginRequest): Promise<RemoteMcpLoginResult>;
  openExternalLink(url: string): Promise<void>;
  getRegisteredUrlSchemes(
    schemes: readonly string[],
  ): Promise<readonly string[]>;
  requestMicrophoneAccess(): Promise<"granted" | "denied">;
  openMicrophoneSettings(): Promise<void>;
  openFullDiskAccessSettings(): Promise<void>;
  notifications: {
    readonly systemSettings: { open(): Promise<void> } | null;
    show(
      title: string,
      body: string,
      payload: unknown,
      replaceKey: string | null,
      deliveryKey: string | null,
      feedSource: DesktopNotificationFeedSource | null,
      foregroundAppLocal: DesktopNotificationForegroundAppLocal | null,
      feedOccurrences: ReadonlyArray<DesktopNotificationFeedOccurrence> | null,
      senderMark: NotificationSenderMark | null,
    ): Promise<DesktopNotificationShowOutcome>;
    onClick(handler: Listener<unknown>): Disposable;
    onForegroundDisplay(
      handler: Listener<DesktopNotificationForegroundDisplay>,
    ): Disposable;
  };
  workspaceFolders: {
    pickFolders(): Promise<readonly string[]>;
  };
  support: {
    getSnapshot(): Promise<SupportSnapshot>;
    revealLog(target: SupportLogTarget): Promise<SupportRevealLogResult>;
    submitReport(
      form: SupportSubmitReportRequest,
    ): Promise<SupportSubmitReportResult>;
    tailLog(input: {
      readonly target: SupportLogTarget;
      readonly tailLines: number;
    }): Promise<SupportLogTailResult>;
    freezeEvidence(
      input: SupportFreezeEvidenceInput,
    ): Promise<SupportFreezeEvidenceResult>;
    discardFrozenEvidence(draftId: number): Promise<void>;
    readFrozenLogTail(
      input: SupportReadFrozenLogTailInput,
    ): Promise<SupportLogTailResult>;
    freezeOtherHostLogs(
      input: SupportFreezeOtherHostLogsInput,
    ): Promise<SupportFreezeOtherHostLogsResult>;
    saveDiagnosticBundle(
      form: SupportSubmitReportRequest,
    ): Promise<SupportSaveDiagnosticBundleResult>;
    getFingerprintOccurrence(
      fingerprint: string,
    ): Promise<SupportFingerprintOccurrence | null>;
    buildPublicDraft(
      form: SupportSubmitReportRequest,
    ): Promise<SupportBuildPublicDraftResult>;
  };
}

export function buildSupportBridge(
  platform: DesktopRuntimePlatform,
): SupportBridgeSurface {
  const foregroundNotificationDisplays =
    createForegroundNotificationDisplayChannel();
  return {
    remoteMcpLogin: (request) =>
      invokeRunnerHost(
        RunnerHostInvoke.remoteMcpLogin,
        request,
      ) as Promise<RemoteMcpLoginResult>,
    openExternalLink: (url) =>
      invokeRunnerHost(RunnerHostInvoke.openExternalLink, url),

    getRegisteredUrlSchemes: (schemes) =>
      invokeRunnerHost(
        RunnerHostInvoke.getRegisteredUrlSchemes,
        schemes,
      ) as Promise<readonly string[]>,

    requestMicrophoneAccess: () =>
      invokeRunnerHost(RunnerHostInvoke.requestMicrophoneAccess) as Promise<
        "granted" | "denied"
      >,

    openMicrophoneSettings: () =>
      invokeRunnerHost(RunnerHostInvoke.openMicrophoneSettings),
    openFullDiskAccessSettings: () =>
      invokeRunnerHost(RunnerHostInvoke.openFullDiskAccessSettings),

    notifications: {
      systemSettings:
        platform === "darwin" || platform === "win32"
          ? {
              open: () =>
                invokeRunnerHost(
                  RunnerHostInvoke.notificationOpenSystemSettings,
                ),
            }
          : null,
      show: (
        title,
        body,
        payload,
        replaceKey,
        deliveryKey,
        feedSource,
        foregroundAppLocal,
        feedOccurrences,
        senderMark,
      ) =>
        invokeRunnerHost(
          RunnerHostInvoke.notificationShow,
          title,
          body,
          payload,
          replaceKey,
          deliveryKey,
          feedSource,
          foregroundAppLocal,
          feedOccurrences,
          senderMark,
        ) as Promise<DesktopNotificationShowOutcome>,
      onClick: (handler) => {
        const subscription = subscribe<unknown>(
          RunnerHostEvent.notificationClick,
          handler,
        );
        reportNotificationClickListening(true);
        return {
          dispose: () => {
            subscription.dispose();
            reportNotificationClickListening(false);
          },
        };
      },
      onForegroundDisplay: (handler) =>
        foregroundNotificationDisplays.subscribe(handler),
    },

    workspaceFolders: {
      pickFolders: () =>
        invokeRunnerHost(RunnerHostInvoke.workspaceFoldersPick) as Promise<
          readonly string[]
        >,
    },

    support: {
      getSnapshot: () =>
        invokeRunnerHost(
          RunnerHostInvoke.supportSnapshotGet,
        ) as Promise<SupportSnapshot>,
      revealLog: (target) =>
        invokeRunnerHost(
          RunnerHostInvoke.supportRevealLog,
          target,
        ) as Promise<SupportRevealLogResult>,
      submitReport: (form) =>
        invokeRunnerHost(
          RunnerHostInvoke.supportSubmitReport,
          form,
        ) as Promise<SupportSubmitReportResult>,
      tailLog: (input) =>
        invokeRunnerHost(
          RunnerHostInvoke.supportTailLog,
          input,
        ) as Promise<SupportLogTailResult>,
      freezeEvidence: (input) =>
        invokeRunnerHost(
          RunnerHostInvoke.supportFreezeEvidence,
          input,
        ) as Promise<SupportFreezeEvidenceResult>,
      discardFrozenEvidence: (draftId) =>
        invokeRunnerHost(
          RunnerHostInvoke.supportDiscardFrozenEvidence,
          draftId,
        ),
      readFrozenLogTail: (input) =>
        invokeRunnerHost(
          RunnerHostInvoke.supportReadFrozenLogTail,
          input,
        ) as Promise<SupportLogTailResult>,
      freezeOtherHostLogs: (input) =>
        invokeRunnerHost(
          RunnerHostInvoke.supportFreezeOtherHostLogs,
          input,
        ) as Promise<SupportFreezeOtherHostLogsResult>,
      saveDiagnosticBundle: (form) =>
        invokeRunnerHost(
          RunnerHostInvoke.supportSaveDiagnosticBundle,
          form,
        ) as Promise<SupportSaveDiagnosticBundleResult>,
      getFingerprintOccurrence: (fingerprint) =>
        invokeRunnerHost(
          RunnerHostInvoke.supportGetFingerprintOccurrence,
          fingerprint,
        ) as Promise<SupportFingerprintOccurrence | null>,
      buildPublicDraft: (form) =>
        invokeRunnerHost(
          RunnerHostInvoke.supportBuildPublicDraft,
          form,
        ) as Promise<SupportBuildPublicDraftResult>,
    },
  };
}
