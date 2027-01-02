import { CLIENT_CAPABILITY_HOST_RECOVERY } from "../ipc-contracts/platform-types";
import { invokeRunnerHost } from "./runner-host-invoke";
import type { WindowCaptureRect } from "../ipc-contracts/window-capture-types";
import {
  RunnerHostEvent,
  RunnerHostInvoke,
} from "../ipc-contracts/ipc-channels";
import type {
  AppMetricsSnapshot,
  AccessibilityThemeSnapshot,
  BackgroundMaterial,
  DisplayTopology,
  FeatureSettingsSnapshot,
  InstalledFont,
  CertificateTrustScope,
  LogLevel,
  LogLevelScope,
  HostKeyPinMismatch,
  HostPqKeySignal,
  LogLevelsSnapshot,
  PendingCertificateError,
  ProcessMetricsSnapshot,
  RendererJsHeapBreakdown,
  TrustedCertificateEntry,
  Vibrancy,
} from "../ipc-contracts/platform-types";
import { subscribe, type Disposable, type Listener } from "./subscribe";
import type { RendererCrashTelemetryInput } from "@traycer-clients/shared/platform/runner-host";

export type {
  AccessibilityThemeSnapshot,
  BackgroundMaterial,
  DisplaySnapshot,
  DisplayTopology,
  HostKeyPinMismatch,
  InstalledFont,
  PendingCertificateError,
  ProcessMetricsSnapshot,
  RendererJsHeapBreakdown,
  TrustedCertificateEntry,
  Vibrancy,
} from "../ipc-contracts/platform-types";

export interface PlatformBridgeSurface {
  crashTelemetry: {
    persist(input: RendererCrashTelemetryInput): Promise<void>;
  };
  clipboard: {
    writeImage(input: {
      readonly type: string;
      readonly bytes: ArrayBuffer;
    }): Promise<void>;
  };
  recentDocuments: {
    add(path: string): Promise<void>;
  };
  window: {
    captureRegion(rect: WindowCaptureRect): Promise<ArrayBuffer | null>;
    flashFrame(shouldFlash: boolean): Promise<void>;
    setProgressBar(value: number): Promise<void>;
    setRepresentedFilename(path: string): Promise<void>;
    setDocumentEdited(edited: boolean): Promise<void>;
    setContentProtection(enabled: boolean): Promise<void>;
    setVibrancy(vibrancy: Vibrancy | null): Promise<void>;
    setBackgroundMaterial(material: BackgroundMaterial): Promise<void>;
    setVisibleOnAllWorkspaces(visible: boolean): Promise<void>;
  };
  app: {
    setAppBadgeCount(count: number): Promise<void>;
  };
  diagnostics: {
    getMetrics(): Promise<ProcessMetricsSnapshot>;
    getAppMetrics(): Promise<AppMetricsSnapshot>;
    takeHeapSnapshot(): Promise<string | null>;
    measureJsHeaps(): Promise<RendererJsHeapBreakdown | null>;
    traceStart(): Promise<boolean>;
    traceStop(): Promise<string | null>;
  };
  systemPreferences: {
    getAccentColor(): Promise<string | null>;
    getAppearance(): Promise<"dark" | "light" | null>;
    getAccessibilityTheme(): Promise<AccessibilityThemeSnapshot>;
    onAccessibilityThemeChange(
      handler: Listener<AccessibilityThemeSnapshot>,
    ): Disposable;
  };
  touchId: {
    isAvailable(): Promise<boolean>;
    prompt(reason: string): Promise<boolean>;
  };
  proxyAuth: {
    list(): Promise<
      ReadonlyArray<{ readonly key: string; readonly username: string }>
    >;
    save(
      host: string,
      realm: string,
      username: string,
      password: string,
    ): Promise<boolean>;
    clear(host: string, realm: string): Promise<void>;
  };
  proxy: {
    setConfig(config: unknown): Promise<void>;
    resolve(url: string): Promise<string>;
  };
  certTrust: {
    list(): Promise<ReadonlyArray<TrustedCertificateEntry>>;
    trust(hostname: string, certificate: unknown): Promise<unknown>;
    untrust(
      scope: CertificateTrustScope,
      fingerprint: string,
      hostname: string,
    ): Promise<void>;
    listPending(): Promise<ReadonlyArray<PendingCertificateError>>;
    dismissPending(id: string): Promise<void>;
    showSystemDialog(certificate: unknown, message: string): Promise<boolean>;
    onPending(handler: Listener<PendingCertificateError>): Disposable;
  };
  hostKeyPin: {
    /** Fires when main refused a host whose static key changed (H11). */
    onMismatch(handler: Listener<HostKeyPinMismatch>): Disposable;
    onPqSignal(handler: Listener<HostPqKeySignal>): Disposable;
    verify(hostId: string, code: string): Promise<boolean>;
    snapshotPqSignals(): Promise<readonly HostPqKeySignal[]>;
  };
  display: {
    list(): Promise<DisplayTopology>;
    onTopologyChange(
      handler: Listener<{
        readonly reason:
          | "display-added"
          | "display-removed"
          | "display-metrics-changed";
        readonly topology: DisplayTopology;
      }>,
    ): Disposable;
  };
  gpu: {
    getAccelerationEnabled(): Promise<boolean>;
    setAccelerationEnabled(enabled: boolean): Promise<boolean>;
  };
  logLevels: {
    get(): Promise<LogLevelsSnapshot>;
    set(scope: LogLevelScope, level: LogLevel): Promise<LogLevelsSnapshot>;
  };
  featureSettings: {
    get(): Promise<FeatureSettingsSnapshot>;
    setAgentFeedbackEnabled(enabled: boolean): Promise<FeatureSettingsSnapshot>;
  };
  fonts: {
    list(): Promise<readonly InstalledFont[]>;
  };
  windowEx: {
    setOverlayIcon(image: string | null, description: string): Promise<void>;
    setTitleBarOverlay(
      color: string,
      symbolColor: string,
      themeSource: "system" | "light" | "dark",
    ): Promise<void>;
  };
}

export function buildPlatformBridge(): PlatformBridgeSurface {
  return {
    crashTelemetry: {
      persist: (input) =>
        invokeRunnerHost(RunnerHostInvoke.rendererCrashPersist, input),
    },
    clipboard: {
      writeImage: (input) =>
        invokeRunnerHost(RunnerHostInvoke.clipboardWriteImage, input),
    },
    recentDocuments: {
      add: (path) => invokeRunnerHost(RunnerHostInvoke.recentDocumentAdd, path),
    },
    window: {
      captureRegion: (rect) =>
        invokeRunnerHost(
          RunnerHostInvoke.windowCaptureRegion,
          rect,
        ) as Promise<ArrayBuffer | null>,
      flashFrame: (shouldFlash) =>
        invokeRunnerHost(RunnerHostInvoke.windowFlashFrame, shouldFlash),
      setProgressBar: (value) =>
        invokeRunnerHost(RunnerHostInvoke.windowSetProgressBar, value),
      setRepresentedFilename: (path) =>
        invokeRunnerHost(RunnerHostInvoke.windowSetRepresentedFilename, path),
      setDocumentEdited: (edited) =>
        invokeRunnerHost(RunnerHostInvoke.windowSetDocumentEdited, edited),
      setContentProtection: (enabled) =>
        invokeRunnerHost(RunnerHostInvoke.windowSetContentProtection, enabled),
      setVibrancy: (vibrancy) =>
        invokeRunnerHost(RunnerHostInvoke.windowSetVibrancy, vibrancy),
      setBackgroundMaterial: (material) =>
        invokeRunnerHost(
          RunnerHostInvoke.windowSetBackgroundMaterial,
          material,
        ),
      setVisibleOnAllWorkspaces: (visible) =>
        invokeRunnerHost(
          RunnerHostInvoke.windowSetVisibleOnAllWorkspaces,
          visible,
        ),
    },
    app: {
      setAppBadgeCount: (count) =>
        invokeRunnerHost(RunnerHostInvoke.appSetBadgeCount, count),
    },
    diagnostics: {
      getMetrics: () =>
        invokeRunnerHost(
          RunnerHostInvoke.diagnosticsGetMetrics,
        ) as Promise<ProcessMetricsSnapshot>,
      getAppMetrics: () =>
        invokeRunnerHost(
          RunnerHostInvoke.diagnosticsGetAppMetrics,
        ) as Promise<AppMetricsSnapshot>,
      takeHeapSnapshot: () =>
        invokeRunnerHost(
          RunnerHostInvoke.diagnosticsTakeHeapSnapshot,
        ) as Promise<string | null>,
      measureJsHeaps: () =>
        invokeRunnerHost(
          RunnerHostInvoke.diagnosticsMeasureJsHeaps,
        ) as Promise<RendererJsHeapBreakdown | null>,
      traceStart: () =>
        invokeRunnerHost(
          RunnerHostInvoke.diagnosticsTraceStart,
        ) as Promise<boolean>,
      traceStop: () =>
        invokeRunnerHost(RunnerHostInvoke.diagnosticsTraceStop) as Promise<
          string | null
        >,
    },
    systemPreferences: {
      getAccentColor: () =>
        invokeRunnerHost(
          RunnerHostInvoke.systemPreferencesAccentColor,
        ) as Promise<string | null>,
      getAppearance: () =>
        invokeRunnerHost(
          RunnerHostInvoke.systemPreferencesAppearance,
        ) as Promise<"dark" | "light" | null>,
      getAccessibilityTheme: () =>
        invokeRunnerHost(
          RunnerHostInvoke.systemPreferencesAccessibilityTheme,
        ) as Promise<AccessibilityThemeSnapshot>,
      onAccessibilityThemeChange: (handler) =>
        subscribe<AccessibilityThemeSnapshot>(
          RunnerHostEvent.accessibilityThemeChange,
          handler,
        ),
    },
    touchId: {
      isAvailable: () =>
        invokeRunnerHost(RunnerHostInvoke.touchIdAvailable) as Promise<boolean>,
      prompt: (reason) =>
        invokeRunnerHost(
          RunnerHostInvoke.touchIdPrompt,
          reason,
        ) as Promise<boolean>,
    },
    proxyAuth: {
      list: () =>
        invokeRunnerHost(RunnerHostInvoke.proxyAuthList) as Promise<
          ReadonlyArray<{ readonly key: string; readonly username: string }>
        >,
      save: (host, realm, username, password) =>
        invokeRunnerHost(
          RunnerHostInvoke.proxyAuthSave,
          host,
          realm,
          username,
          password,
        ) as Promise<boolean>,
      clear: (host, realm) =>
        invokeRunnerHost(
          RunnerHostInvoke.proxyAuthClear,
          host,
          realm,
        ) as Promise<void>,
    },
    proxy: {
      setConfig: (config) =>
        invokeRunnerHost(
          RunnerHostInvoke.proxySetConfig,
          config,
        ) as Promise<void>,
      resolve: (url) =>
        invokeRunnerHost(RunnerHostInvoke.proxyResolve, url) as Promise<string>,
    },
    certTrust: {
      list: () =>
        invokeRunnerHost(RunnerHostInvoke.certTrustList) as Promise<
          ReadonlyArray<TrustedCertificateEntry>
        >,
      trust: (hostname, certificate) =>
        invokeRunnerHost(RunnerHostInvoke.certTrustAdd, hostname, certificate),
      untrust: (scope, fingerprint, hostname) =>
        invokeRunnerHost(
          RunnerHostInvoke.certTrustRemove,
          scope,
          fingerprint,
          hostname,
        ) as Promise<void>,
      listPending: () =>
        invokeRunnerHost(RunnerHostInvoke.certTrustListPending) as Promise<
          ReadonlyArray<PendingCertificateError>
        >,
      dismissPending: (id) =>
        invokeRunnerHost(
          RunnerHostInvoke.certTrustDismissPending,
          id,
        ) as Promise<void>,
      showSystemDialog: (certificate, message) =>
        invokeRunnerHost(
          RunnerHostInvoke.certTrustSystemDialog,
          certificate,
          message,
        ) as Promise<boolean>,
      onPending: (handler) =>
        subscribe(RunnerHostEvent.certificateErrorPending, handler),
    },
    hostKeyPin: {
      onMismatch: (handler) =>
        subscribe(RunnerHostEvent.hostKeyPinMismatch, handler),
      onPqSignal: (handler) =>
        subscribe(RunnerHostEvent.hostPqKeySignal, handler),
      verify: (hostId, code) =>
        invokeRunnerHost(RunnerHostInvoke.verifyHostKey, hostId, code),
      snapshotPqSignals: () =>
        invokeRunnerHost(
          RunnerHostInvoke.hostPqKeySignalsSnapshot,
          CLIENT_CAPABILITY_HOST_RECOVERY,
        ),
    },
    display: {
      list: () =>
        invokeRunnerHost(
          RunnerHostInvoke.displayList,
        ) as Promise<DisplayTopology>,
      onTopologyChange: (handler) =>
        subscribe(RunnerHostEvent.displayTopologyChange, handler),
    },
    gpu: {
      getAccelerationEnabled: () =>
        invokeRunnerHost(
          RunnerHostInvoke.gpuAccelerationGet,
        ) as Promise<boolean>,
      setAccelerationEnabled: (enabled) =>
        invokeRunnerHost(
          RunnerHostInvoke.gpuAccelerationSet,
          enabled,
        ) as Promise<boolean>,
    },
    logLevels: {
      get: () =>
        invokeRunnerHost(
          RunnerHostInvoke.logLevelsGet,
        ) as Promise<LogLevelsSnapshot>,
      set: (scope, level) =>
        invokeRunnerHost(RunnerHostInvoke.logLevelsSet, {
          scope,
          level,
        }) as Promise<LogLevelsSnapshot>,
    },
    featureSettings: {
      get: () =>
        invokeRunnerHost(
          RunnerHostInvoke.featureSettingsGet,
        ) as Promise<FeatureSettingsSnapshot>,
      setAgentFeedbackEnabled: (enabled) =>
        invokeRunnerHost(
          RunnerHostInvoke.agentFeedbackEnabledSet,
          enabled,
        ) as Promise<FeatureSettingsSnapshot>,
    },
    fonts: {
      list: () =>
        invokeRunnerHost(RunnerHostInvoke.fontsList) as Promise<
          readonly InstalledFont[]
        >,
    },
    windowEx: {
      setOverlayIcon: (image, description) =>
        invokeRunnerHost(
          RunnerHostInvoke.windowSetOverlayIcon,
          image,
          description,
        ) as Promise<void>,
      setTitleBarOverlay: (color, symbolColor, themeSource) =>
        invokeRunnerHost(
          RunnerHostInvoke.windowSetTitleBarOverlay,
          color,
          symbolColor,
          themeSource,
        ) as Promise<void>,
    },
  };
}
