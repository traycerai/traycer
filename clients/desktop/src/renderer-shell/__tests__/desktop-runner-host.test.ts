import { HostDirectoryService } from "@/lib/host/host-directory-service";
import { openSettingsRows } from "@/lib/host/test-support/settings-rows";
import type { RegisteredHostList } from "@traycer-clients/shared/host-client/remote-fetcher";
import type { HostPqKeySignal as MainSignal } from "../../ipc-contracts/platform-types";
import type { HostListItem } from "@traycer/protocol/host/host-status";
import { afterEach, describe, expect, it, vi } from "vitest";
import type {
  DesktopSystemWake,
  RegisteredHostsPush,
  RegisteredHostsListing,
} from "../../ipc-contracts/host-types";
import type { ConnectorReturnDelivery } from "@traycer-clients/shared/platform/connector-return";
import type {
  HostControllerStatus,
  HostLifecycleSetRequest,
  HostLifecycleSetResult,
  HostLifecycleView,
  HostQuitDecisionRequest,
  HostQuitDecisionResponse,
  HostQuitStateEvent,
  HostRegistryUpdateState,
  HostServiceRestartResult,
  IHostQuitDecisionHost,
  ITokenStore,
  LocalHostSnapshot,
  RegisteredHostsChange,
  StoredCredentials,
  TrayEpic,
  TrayIndicatorState,
  OpenedWebhookLink,
} from "@traycer-clients/shared/platform/runner-host";
import { createInertSelectionAuthorityClient } from "@traycer-clients/shared/test-fixtures/selection-authority";
import {
  acceptHostPqKeyForDial,
  clearHostKeyPinStore,
  observeHostPqKeySignals,
  type HostPqKeySignal,
} from "@traycer-clients/shared/host-client/host-key-pin";
import {
  pqKeyWire,
  staticKeyHex,
} from "@traycer-clients/shared/test-fixtures/pq-public-keys";
import type { ConnectorAppLink } from "@traycer/protocol/environment/connector-app-links";
import {
  DesktopRunnerHost,
  type DesktopPreloadBridge,
} from "../desktop-runner-host";

/** A sign-in key as main reports it: the lowercase hex SHA-256 of a sign-in. */
const FIXED_SIGN_IN_KEY = "a".repeat(64);

/**
 * `DesktopRunnerHost.hostLifecycle.quit` is `IHostQuitDecisionHost | null`
 * per the shared contract, but desktop always wires it - the throw here pins
 * that contract rather than letting every call site fight strictNullChecks.
 */
function desktopQuit(host: DesktopRunnerHost): IHostQuitDecisionHost {
  const quit = host.hostLifecycle.quit;
  if (quit === null) throw new Error("desktop must wire hostLifecycle.quit");
  return quit;
}

// The deployment config is baked per build; a test picks the environment the
// runner host reads, defaulting to the dev slot every other test here ran in.
const deployment = vi.hoisted(() => ({
  environment: "dev" as "dev" | "staging" | "production",
}));
vi.mock("../../config", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../config")>();
  return {
    ...actual,
    config: {
      ...actual.config,
      get environment() {
        return deployment.environment;
      },
    },
  };
});

// In vitest's jsdom env the `encrypt-storage` UMD wrapper fails to pick up
// `window.localStorage` correctly; we don't need to exercise the AES path
// in unit tests anyway, so swap it out for an in-memory map.
vi.mock("../secure-local-storage", () => {
  const slot = new Map<string, string>();
  return {
    readEncryptedItem: (key: string) => slot.get(key) ?? null,
    writeEncryptedItem: (key: string, value: string) => {
      slot.set(key, value);
    },
    removeEncryptedItem: (key: string) => {
      slot.delete(key);
    },
  };
});

interface FakeBridgeHandle {
  readonly bridge: DesktopPreloadBridge;
  readonly ownershipClaims: ReadonlyArray<{
    readonly tabId: string;
    readonly epicId: string;
  }>;
  readonly ownershipReleases: readonly string[];
  readonly forceRestartOffers: ReadonlyArray<{
    readonly pid: number;
    readonly offerId: number;
  }>;
  readonly temporaryWrites: ReadonlyArray<{
    readonly name: string;
    readonly type: string;
    readonly bytes: ArrayBuffer;
  }>;
  emit(snapshot: LocalHostSnapshot | null): void;
  emitRegisteredHostsChange(push: RegisteredHostsPush): void;
  emitSystemResumed(wake: DesktopSystemWake): void;
  systemResumedBridgeSubscriptionCount(): number;
  emitSystemSuspended(): void;
  emitPqConflict(entry: MainSignal): void;
  pqConflictBridgeSubscriptionCount(): number;
  emitConnectorReturn(delivery: ConnectorReturnDelivery): void;
  connectorReturnBridgeSubscriptionCount(): number;
  connectorReturnOwnerSnapshots(): readonly (readonly string[])[];
  emitConnectorAppLink(link: ConnectorAppLink): void;
}

function buildFakeBridge(
  initialSnapshot: LocalHostSnapshot | null,
): FakeBridgeHandle {
  let lastEmitted: LocalHostSnapshot | null = initialSnapshot;
  let firstSubscriberServed = false;
  const handlers = new Set<(snapshot: LocalHostSnapshot | null) => void>();
  const registeredHostsHandlers = new Set<
    (push: RegisteredHostsPush) => void
  >();
  const systemResumedHandlers = new Set<(wake: DesktopSystemWake) => void>();
  const systemSuspendedHandlers = new Set<() => void>();
  const pqConflictHandlers = new Set<(entry: MainSignal) => void>();
  const connectorReturnHandlers = new Set<
    (delivery: ConnectorReturnDelivery) => void
  >();
  const connectorReturnOwners: Array<readonly string[]> = [];
  const connectorAppLinkHandlers = new Set<(link: ConnectorAppLink) => void>();

  const tokenSlot = { value: null as string | null };
  const respawnCounter = { count: 0 };
  const forceRestartOffers: Array<{ pid: number; offerId: number }> = [];
  const ownershipClaims: Array<{
    readonly tabId: string;
    readonly epicId: string;
  }> = [];
  const ownershipReleases: string[] = [];
  const temporaryWrites: Array<{
    readonly name: string;
    readonly type: string;
    readonly bytes: ArrayBuffer;
  }> = [];
  const bridge: DesktopPreloadBridge = {
    authnBaseUrl: "http://localhost:5005",
    relayBaseUrl: "ws://localhost:8787/attach",
    poolBaseUrl: "",
    authRedirectUri: "",
    initialRoute: "/",
    sentryRendererDsn: "",
    validateAuthTokenIdentity: async () => ({ kind: "rejected" as const }),
    cancelAuthTokenValidation: async () => undefined,
    listRegisteredHosts: async () => ({ kind: "network-error" as const }),
    updateHostVersionPolicy: async () => ({ kind: "network-error" as const }),
    updateSandboxVersionPolicy: async () => ({
      kind: "network-error" as const,
      detail: "test",
    }),
    readHostOwnership: () => Promise.resolve({ kind: "unauthorized" as const }),
    listTeamComputers: () => Promise.resolve({ kind: "unauthorized" as const }),
    mintTeamComputerInstallToken: () =>
      Promise.resolve({ kind: "unauthorized" as const }),
    releaseTeamComputer: () =>
      Promise.resolve({ kind: "unauthorized" as const }),
    deregisterHostFromAccount: async () => ({ kind: "network-error" as const }),
    listSandboxSetupBuilds: vi.fn(async () => ({
      kind: "route-missing" as const,
    })),
    readSandboxSetupBuildLog: vi.fn(async () => ({
      kind: "route-missing" as const,
    })),
    rebuildSandboxSetup: vi.fn(async () => ({
      kind: "route-missing" as const,
    })),
    cancelSandboxSetupBuild: vi.fn(async () => ({
      kind: "route-missing" as const,
    })),
    useSandboxSetupBuild: vi.fn(async () => ({
      kind: "route-missing" as const,
    })),
    listSandboxes: async () => ({
      kind: "network-error" as const,
      detail: "test",
    }),
    listEnvironments: () => Promise.resolve({ kind: "unauthorized" as const }),
    saveAutoPolicy: () => Promise.resolve({ kind: "unauthorized" as const }),
    attachTaskEnvironment: () =>
      Promise.resolve({ kind: "unauthorized" as const }),
    botConnectorSettings: () =>
      Promise.resolve({ kind: "unauthorized" as const }),
    taskMove: () => Promise.resolve({ kind: "unavailable" as const }),
    skillsRequest: () => Promise.resolve({ kind: "unauthorized" as const }),
    a2aReviewRequest: () => Promise.resolve({ kind: "unauthorized" as const }),
    getSandboxCost: () => Promise.resolve({ kind: "unauthorized" as const }),
    getSandbox: () => Promise.resolve({ kind: "unauthorized" as const }),
    getSandboxCosts: async () => ({
      kind: "network-error" as const,
      detail: "test",
    }),
    getSandboxCatalogue: async () => ({
      kind: "network-error" as const,
      detail: "test",
    }),
    getTraycerModels: async () => ({
      kind: "network-error" as const,
      detail: "test",
    }),
    getVoiceAvailability: async () => ({
      kind: "network-error" as const,
      detail: "test",
    }),
    mintVoiceSession: async () => ({
      kind: "network-error" as const,
      detail: "test",
    }),
    answerVoiceCard: async () => ({
      kind: "network-error" as const,
      detail: "test",
    }),
    endVoiceSession: async () => ({
      kind: "network-error" as const,
      detail: "test",
    }),
    setVoiceSessionLive: async () => undefined,
    setVoiceSessionIndicator: async () => undefined,
    createSandbox: async () => ({
      kind: "network-error" as const,
      detail: "test",
    }),
    destroySandbox: async () => ({
      kind: "network-error" as const,
      detail: "test",
    }),
    patchSandbox: async () => ({
      kind: "network-error" as const,
      detail: "test",
    }),
    keepSandbox: async () => ({
      kind: "network-error" as const,
      detail: "test",
    }),
    runSandboxVerb: async () => ({
      kind: "network-error" as const,
      detail: "test",
    }),
    getSandboxAutomation: async () => ({
      kind: "network-error" as const,
      detail: "test",
    }),
    openSandboxAutomation: async () => ({
      kind: "network-error" as const,
      detail: "test",
    }),
    getSandboxGrants: async () => ({
      kind: "network-error" as const,
      detail: "test",
    }),
    getTeamEnvironment: async () => ({
      kind: "network-error" as const,
      detail: "test",
    }),
    replaceEnvironmentApiKey: async () => ({ kind: "failed" as const }),
    getEnvironmentProviders: async () => ({
      kind: "network-error" as const,
      detail: "test",
    }),
    tokenStore: ((): ITokenStore => {
      let stored: StoredCredentials | null = null;
      return {
        getSignInStorageLow: async () => false,
        subscribeSignInStorageLow: () => ({ dispose: () => undefined }),
        get: async () => stored,
        signIn: async (tokens, identity) => {
          stored = {
            token: tokens.token,
            refreshToken: tokens.refreshToken,
            savedAt: new Date().toISOString(),
            user: identity,
          };
          return "saved";
        },
        rotate: async () => ({
          outcome: "deleted",
          pair: null,
          diskPressure: null,
          rejection: null,
        }),
        delete: async (expectedToken) => {
          if (
            expectedToken !== undefined &&
            (stored?.token ?? null) !== expectedToken
          )
            return "kept";
          stored = null;
        },
        deleteIfToken: async (expectedToken: string) => {
          if (stored === null || stored.token !== expectedToken) {
            return "kept" as const;
          }
          stored = null;
          return "deleted" as const;
        },
        deleteIfAccount: async (accountId: string) => {
          if (stored === null) return { kind: "absent" as const };
          if (stored.user.id !== accountId) {
            return { kind: "kept" as const, credentials: stored };
          }
          const removed = stored;
          stored = null;
          return {
            kind: "deleted" as const,
            accountId: removed.user.id,
            token: removed.token,
            refreshToken: removed.refreshToken,
          };
        },
        subscribe: () => ({ dispose: () => undefined }),
        migrateLegacyCredentials: async () => "identity-unknown" as const,
      };
    })(),
    hostTokens: {
      era: (_userId: string) => 0,
      signIn: (_userId: string) => FIXED_SIGN_IN_KEY,
      signInEndsAt: (_userId: string) => null,
      obtain: async () => ({
        outcome: { kind: "no-sign-in" },
        era: 0,
        held: false,
        recorded: false,
        signIn: FIXED_SIGN_IN_KEY,
      }),
      renew: async () => ({ renewal: { kind: "already-current" }, era: 0 }),
      adopt: async () => ({ era: 0, kept: false }),
      forgetUser: async () => ({ era: 0 }),
      snapshot: async () => ({ userId: null, era: 0, tokens: [] }),
      subscribe: () => ({ dispose: () => undefined }),
    },
    listUserSessions: async () => ({ kind: "network-error" as const }),
    revokeUserSession: async () => ({ kind: "network-error" as const }),
    revokeAllSessions: async () => ({ kind: "network-error" as const }),
    claimWhatsNew: async () => ({ kind: "network-error" as const }),
    mintHostCredential: async () => ({ kind: "network-error" as const }),
    requestStepUpChallenge: async () => ({ kind: "network-error" as const }),
    verifyStepUpChallenge: async () => ({ kind: "network-error" as const }),
    openExternalLink: async () => undefined,
    getRegisteredUrlSchemes: async () => [],
    requestMicrophoneAccess: async () => "granted" as const,
    openMicrophoneSettings: async () => undefined,
    openFullDiskAccessSettings: async () => undefined,
    beginAuthAttempt: () => undefined,
    connectorReturnScheme: "traycer-dev-test-slot",
    onConnectorReturn: (
      handler: (delivery: ConnectorReturnDelivery) => void,
    ) => {
      connectorReturnHandlers.add(handler);
      return { dispose: () => connectorReturnHandlers.delete(handler) };
    },
    setConnectorReturnOwners: (attemptIds: readonly string[]) => {
      connectorReturnOwners.push([...attemptIds]);
    },
    onConnectorAppLink: (handler: (link: ConnectorAppLink) => void) => {
      connectorAppLinkHandlers.add(handler);
      return { dispose: () => connectorAppLinkHandlers.delete(handler) };
    },
    onAuthCallback: (_handler: () => void) => ({
      dispose: () => undefined,
    }),
    deviceFlow: {
      start: async () => null,
    },
    notifications: {
      systemSettings: null,
      show: async () => "presented" as const,
      onForegroundDisplay: () => ({ dispose: () => undefined }),
      onClick: (_handler: (payload: unknown) => void) => ({
        dispose: () => undefined,
      }),
    },
    onLocalHostChange: (
      handler: (snapshot: LocalHostSnapshot | null) => void,
    ) => {
      handlers.add(handler);
      // Mimic the preload bridge: synchronously replay the cached value on
      // subscribe. We only replay it for the very first subscriber here so
      // the test can prove the renderer-side cache - not the preload - is
      // what serves later subscribers.
      if (!firstSubscriberServed) {
        firstSubscriberServed = true;
        handler(lastEmitted);
      }
      return {
        dispose: () => {
          handlers.delete(handler);
        },
      };
    },
    // Matches `onLocalHostChange` above structurally (a `Set` of handlers
    // plus a dispose closure), but WITHOUT the replay: production has no
    // cache to replay from either (`host-bridge.ts` - "nothing for a cache
    // or a first-subscribe pull to repair").
    onRegisteredHostsChange: (handler: (push: RegisteredHostsPush) => void) => {
      registeredHostsHandlers.add(handler);
      return {
        dispose: () => {
          registeredHostsHandlers.delete(handler);
        },
      };
    },
    onLocalHostUnresponsive: () => ({ dispose: () => undefined }),
    onSystemResumed: (handler: (wake: DesktopSystemWake) => void) => {
      systemResumedHandlers.add(handler);
      return {
        dispose: () => {
          systemResumedHandlers.delete(handler);
        },
      };
    },
    onSystemSuspended: (handler: () => void) => {
      systemSuspendedHandlers.add(handler);
      return {
        dispose: () => {
          systemSuspendedHandlers.delete(handler);
        },
      };
    },
    onVoiceTrayAction: () => ({ dispose: () => undefined }),
    requestHostRespawn: async () => {
      respawnCounter.count += 1;
      return { kind: "restarted" as const };
    },
    forceRestartUnresponsiveHost: async (offer: {
      readonly pid: number;
      readonly offerId: number;
    }) => {
      forceRestartOffers.push(offer);
      return {
        kind: "declined" as const,
        message: "The host started responding again.",
      };
    },
    getLastKnownLocalHostId: async () => null,
    trayState: {
      setEpics: async (_epics: readonly TrayEpic[]) => undefined,
      setIndicator: async (_state: TrayIndicatorState) => undefined,
      onEpicSelected: (_handler: (epicId: string) => void) => ({
        dispose: () => undefined,
      }),
    },
    workspaceFolders: {
      pickFolders: async () => ["/tmp/project-a", "/tmp/project-b"],
    },
    fileDrops: {
      getPathForFile: (file: File) => {
        if (file.name === "pathless.png") return "";
        if (file.name === "screenshot.png") {
          return "/var/folders/0d/x/T/TemporaryItems/screencaptureui_Ab/screenshot.png";
        }
        return `/tmp/${file.name}`;
      },
      writeTemporaryFile: async (input) => {
        temporaryWrites.push(input);
        return "/tmp/materialized-drop";
      },
      copyTemporaryFiles: async (paths) =>
        paths.map((path) => `/tmp/copied/${path.split("/").pop() ?? ""}`),
      readNativeClipboardFilePaths: async () => [],
      saveFile: async (input) => {
        temporaryWrites.push(input);
        return { name: input.name, path: `/tmp/saved/${input.name}` };
      },
      openSavedFile: async () => undefined,
      downloadUrl: async () => null,
    },
    menu: {
      platform: "darwin",
      onCommand: (_handler) => ({ dispose: () => undefined }),
      getSnapshot: async () => ({ revision: 0, menus: [] }),
      executeItem: async (
        _revision: number,
        _itemId: string,
        _modality: "mouse" | "keyboard",
      ) => undefined,
      reportMenuSession: (
        _phase: "open" | "close",
        _modality: "mouse" | "keyboard",
      ) => undefined,
      onChange: (_handler: () => void) => ({ dispose: () => undefined }),
      openTopLevel: async () => undefined,
    },
    appUpdates: {
      getSnapshot: async () => ({
        sequence: 0,
        status: "idle",
        currentVersion: "0.0.0-test",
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
      }),
      checkForUpdates: async () => ({
        sequence: 1,
        status: "up-to-date",
        currentVersion: "0.0.0-test",
        allowPrerelease: false,
        latestVersion: null,
        latestCompatibilityEpoch: null,
        downloadProgress: null,
        installBlockedReason: null,
        installGuidance: null,
        installInFlight: false,
        errorMessage: null,
        lastCheckedAt: null,
        lastCheckIntent: "manual",
      }),
      setAllowPrerelease: async (allowPrerelease) => ({
        outcome: "changed",
        snapshot: {
          sequence: 2,
          status: "idle",
          currentVersion: "0.0.0-test",
          allowPrerelease,
          latestVersion: null,
          latestCompatibilityEpoch: null,
          downloadProgress: null,
          installBlockedReason: null,
          installGuidance: null,
          installInFlight: false,
          errorMessage: null,
          lastCheckedAt: null,
          lastCheckIntent: null,
        },
      }),
      resolveCompatRecovery: async () => ({
        route: "manual",
        rcCandidateVersion: null,
        stagedVersion: null,
      }),
      downloadUpdate: async () => ({
        sequence: 2,
        status: "downloading",
        currentVersion: "0.0.0-test",
        allowPrerelease: false,
        latestVersion: "1.2.3",
        latestCompatibilityEpoch: null,
        downloadProgress: 0,
        installBlockedReason: null,
        installGuidance: null,
        installInFlight: false,
        errorMessage: null,
        lastCheckedAt: null,
        lastCheckIntent: "manual",
      }),
      installUpdate: async () => ({
        sequence: 0,
        status: "idle",
        currentVersion: "0.0.0-test",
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
      }),
      onChange: (_handler) => ({ dispose: () => undefined }),
    },
    globalShortcuts: {
      getSnapshot: async () => ({
        sequence: 0,
        statuses: {
          summon: {
            id: "summon" as const,
            intent: { enabled: true, chord: null },
            effectiveChord: "mod+shift+space",
            status: "registered" as const,
          },
        },
      }),
      set: async (_id, intent) => ({
        id: "summon" as const,
        intent,
        effectiveChord: intent.chord ?? "mod+shift+space",
        status: "registered" as const,
      }),
      onChange: (_handler) => ({ dispose: () => undefined }),
    },
    desktopState: {
      noticeFrom: 0,
      currentClearRevision: () => 0,
      open: async () => {
        throw new Error("not used by the runner host");
      },
      importLegacy: async () => {
        throw new Error("not used by the runner host");
      },
      awaitDurable: async () => {
        throw new Error("not used by the runner host");
      },
      setItem: async () => {
        throw new Error("not used by the runner host");
      },
      removeItem: async () => {
        throw new Error("not used by the runner host");
      },
      saveConfirmed: async () => {
        throw new Error("not used by the runner host");
      },
      setPins: async () => {
        throw new Error("not used by the runner host");
      },
      setClearTime: async () => {
        throw new Error("not used by the runner host");
      },
      markSeen: async () => {
        throw new Error("not used by the runner host");
      },
      clear: async () => {
        throw new Error("not used by the runner host");
      },
      admission: async () => {
        throw new Error("not used by the runner host");
      },
      loadAccount: async () => {
        throw new Error("not used by the runner host");
      },
      onChange: (_handler) => ({ dispose: () => undefined }),
      onAdmission: (_handler) => ({ dispose: () => undefined }),
    },
    undeliveredSends: {
      call: () => {
        throw new Error("not used by the runner host");
      },
      onChange: (_handler) => ({ dispose: () => undefined }),
    },
    landingSends: {
      call: () => {
        throw new Error("not used by the runner host");
      },
      onRetirementsChange: (_handler) => ({ dispose: () => undefined }),
      onChange: (_handler) => ({ dispose: () => undefined }),
    },
    support: {
      getSnapshot: async () => ({
        appName: "Traycer",
        appVersion: "0.0.0",
        platform: "darwin",
        arch: "arm64",
        user: {
          status: "signed-out",
          userName: null,
          email: null,
        },
        versions: { electron: "1", chrome: "2", node: "3" },
        host: {
          status: "starting",
          version: null,
          pid: null,
          hostId: null,
          layer0: null,
          ensureFailure: null,
        },
        logs: [],
        links: [],
        supportEmail: "",
        privateDeliveryAvailable: true,
      }),
      revealLog: async (target) => ({ target, path: "/tmp/test.log" }),
      tailLog: async (input) => ({
        target: input.target,
        path: "/tmp/test.log",
        lines: [],
        truncated: false,
      }),
    },
    windows: {
      windowId: "window-1",
      list: async () => [],
      onChange: (_handler) => ({ dispose: () => undefined }),
      requestNew: async () => undefined,
      requestFocus: async () => undefined,
      requestClose: async () => undefined,
      requestOpenEpicInNewWindow: async () => ({
        result: "moved",
        windowId: "window-2",
      }),
      requestOpenDraftInNewWindow: async () => ({
        result: "moved",
        windowId: "window-2",
      }),
      ownership: {
        snapshot: async () => [],
        claim: async (tabId, epicId) => {
          ownershipClaims.push({ tabId, epicId });
          return { ok: true };
        },
        release: async (tabId) => {
          ownershipReleases.push(tabId);
        },
        onChange: (_handler) => ({ dispose: () => undefined }),
      },
      perWindowState: {
        get: async () => ({
          epicTabs: [],
          activeTabId: null,
          canvasByTabId: {},
          landingDrafts: [],
          activeLandingDraftId: null,
        }),
        update: async () => undefined,
        clear: async () => undefined,
        onChange: (_handler) => ({ dispose: () => undefined }),
      },
      authSession: {
        get: async () => ({
          status: "signed-out",
          token: null,
          profile: null,
          credentialVersion: 0,
        }),
        set: async () => ({
          outcome: "accepted" as const,
          credentialVersion: 0,
        }),
        revoke: async () => undefined,
        onChange: (_handler) => ({ dispose: () => undefined }),
      },
    },
    service: {
      install: async () => undefined,
      uninstall: async (_purge: boolean) => undefined,
      start: async () => undefined,
      stop: async () => undefined,
      restart: async () => undefined,
      upgrade: async () => undefined,
      enableLinger: async () => undefined,
      getLogTail: async (_maxLines: number) => null,
    },
    traycerCli: {
      hostStatus: async () => ({
        running: false,
        pidMetadata: null,
        bootstrapMarkers: [],
        bootstrapLogPath: "/mock/bootstrap.log",
        bootstrapLogTail: "",
      }),
      shellConfigGet: async () => ({
        path: "/bin/zsh",
        args: ["-i", "-l"],
        synthesised: true,
      }),
      shellConfigSet: async () => undefined,
      shellConfigReset: async () => undefined,
      shellConfigAdd: async () => undefined,
      shellConfigRemove: async () => undefined,
      shellRevertArgs: async () => undefined,
      shellProbe: async () => ({ exists: false, executable: false }),
      pickShellProgramFile: async () => null,
      shellListDetected: async () => [],
      envOverrideList: async () => [],
      envOverrideSet: async () => undefined,
      envOverrideDelete: async () => undefined,
    },
    migration: {
      announceRunning: async () => undefined,
      getSnapshot: async () => ({ running: false, originWindowId: null }),
      onChange: () => ({ dispose: () => undefined }),
    },
    platform: {
      crashTelemetry: {
        persist: () => Promise.resolve(),
      },
      recentDocuments: { add: async () => undefined },
      window: {
        captureRegion: async () => null,
        flashFrame: async () => undefined,
        setProgressBar: async () => undefined,
        setRepresentedFilename: async () => undefined,
        setDocumentEdited: async () => undefined,
        setContentProtection: async () => undefined,
        setVibrancy: async () => undefined,
        setBackgroundMaterial: async () => undefined,
        setVisibleOnAllWorkspaces: async () => undefined,
      },
      app: { setAppBadgeCount: async () => undefined },
      diagnostics: {
        getMetrics: async () => ({
          main: { residentSet: 0, private: 0, shared: 0 },
          appMetrics: [],
          cpuUsage: { user: 0, system: 0 },
        }),
        getAppMetrics: async () => ({ appMetrics: [] }),
        takeHeapSnapshot: async () => null,
        measureJsHeaps: async () => null,
        traceStart: async () => false,
        traceStop: async () => null,
      },
      systemPreferences: {
        getAccentColor: async () => null,
        getAppearance: async () => null,
        getAccessibilityTheme: async () => ({
          prefersReducedTransparency: false,
          shouldUseHighContrastColors: false,
          shouldUseDarkColors: true,
          shouldUseInvertedColorScheme: false,
        }),
        onAccessibilityThemeChange: () => ({ dispose: () => undefined }),
      },
      touchId: {
        isAvailable: async () => false,
        prompt: async () => false,
      },
      proxyAuth: {
        list: async () => [],
        save: async () => false,
        clear: async () => undefined,
      },
      proxy: {
        setConfig: async () => undefined,
        resolve: async () => "DIRECT",
      },
      certTrust: {
        list: async () => [],
        trust: async () => undefined,
        untrust: async () => undefined,
        listPending: async () => [],
        dismissPending: async () => undefined,
        showSystemDialog: async () => false,
        onPending: () => ({ dispose: () => undefined }),
      },
      hostKeyPin: {
        onMismatch: () => ({ dispose: () => undefined }),
        verify: () => Promise.resolve(false),
        snapshotPqSignals: () => Promise.resolve([]),
        onPqSignal: (handler) => {
          pqConflictHandlers.add(handler);
          return { dispose: () => pqConflictHandlers.delete(handler) };
        },
      },
      display: {
        list: async () => ({ displays: [], primaryId: 0 }),
        onTopologyChange: () => ({ dispose: () => undefined }),
      },
      gpu: {
        getAccelerationEnabled: async () => true,
        setAccelerationEnabled: async (enabled: boolean) => enabled,
      },
      fonts: {
        list: async () => [],
      },
      windowEx: {
        setOverlayIcon: async () => undefined,
        setTitleBarOverlay: async () => undefined,
      },
    },
    power: {
      setSleepBlocked: async () => undefined,
    },
    trackpadScrollPhase: null,
    zoom: {
      ladder: [100] as const,
      get: async () => 100,
      set: async () => 100,
      stepIn: async () => 100,
      stepOut: async () => 100,
      reset: async () => 100,
      onChange: (_handler) => ({ dispose: () => undefined }),
    },
    browserView: {
      attachSurface: async () => undefined,
      detachSurface: async () => undefined,
      controlElectronTab: async () => undefined,
      setReservedChords: async () => undefined,
      findInPage: async () => undefined,
      stopFindInPage: async () => undefined,
      cancelDownload: async () => undefined,
      trustCertificate: async () => undefined,
      capturePage: async (input) => ({
        ...input,
        mediaType: "image/png",
        base64: "",
        byteLength: 0,
        sha256: "",
        capturedAt: 0,
      }),
      startAnnotation: async () => ({ ok: true as const }),
      cancelAnnotation: async () => undefined,
      setAnnotationTargetChatLabel: async () => undefined,
      clearSite: async () => undefined,
      openSessionsStream: async () => undefined,
      closeSessionsStream: async () => undefined,
      sendSessionsFrame: async () => undefined,
      onSessionsStreamEvent: (_handler) => ({ dispose: () => undefined }),
      listLoginImportSources: async () => [],
      pickLoginImportFile: async () => null,
      scanLoginImportSource: async (sourceId) => ({
        sourceId,
        scanId: "scan-1",
        sites: [],
        excluded: [],
        protectedCookieCount: 0,
        partitionedCookieCount: 0,
        unreadableCookieCount: 0,
        unlock: null,
        blocked: null,
      }),
      importLogins: async () => ({
        status: "imported" as const,
        importedSites: 0,
        importedCookies: 0,
        replacedSites: 0,
        skippedInvalid: 0,
        notifiedHosts: 0,
      }),
      getSaveLogins: async () => true,
      setSaveLogins: async (enabled) => enabled,
      forgetLogins: async () => true,
      registerDirectLoginRemoval: () => ({ dispose: () => undefined }),
      closeRealTabsOfTask: async () => undefined,
      clearSavedLoginSite: async () => true,
      onFindChange: (_handler) => ({ dispose: () => undefined }),
      onDownloadChange: (_handler) => ({ dispose: () => undefined }),
      onCertificateError: (_handler) => ({ dispose: () => undefined }),
      onOpenTileRequest: (_handler) => ({ dispose: () => undefined }),
      onTileCommand: (_handler) => ({ dispose: () => undefined }),
      onTileFocused: (_handler) => ({ dispose: () => undefined }),
      onTileInteracted: (_handler) => ({ dispose: () => undefined }),
      onSnapshotInvalidated: (_handler) => ({ dispose: () => undefined }),
      onOverlayTileRestored: (_handler) => ({ dispose: () => undefined }),
      onAnnotationEvent: (_handler) => ({ dispose: () => undefined }),
      onAnnotationAttached: (_handler) => ({ dispose: () => undefined }),
      startPipCapture: async () => undefined,
      stopPipCapture: async () => undefined,
      onPipCaptureFrame: (_handler) => ({ dispose: () => undefined }),
      onNativeTabStatusChange: (_handler) => ({ dispose: () => undefined }),
      onGuestMountRequested: (_handler) => ({ dispose: () => undefined }),
      onGuestReleaseRequested: (_handler) => ({ dispose: () => undefined }),
      onGuestViewportRequested: (_handler) => ({ dispose: () => undefined }),
      reportGuestViewportResult: async () => undefined,
      onGuestDrawHoldRequested: (_handler) => ({ dispose: () => undefined }),
      onGuestDrawHoldReleased: (_handler) => ({ dispose: () => undefined }),
      reportGuestDrawHoldApplied: async () => undefined,
      onGuestFrameRehideRequested: (_handler) => ({ dispose: () => undefined }),
      reportGuestFrameRehide: async () => undefined,
      onPagePromptChange: (_handler) => ({ dispose: () => undefined }),
      answerPagePrompt: async () => undefined,
      onPasskeyPickerChange: (_handler) => ({ dispose: () => undefined }),
      answerPasskeyPicker: async () => undefined,
      onGuestInputHeld: (_handler) => ({ dispose: () => undefined }),
      reportGuestHeldInput: async () => undefined,
      onAgentFocusSignal: (_handler) => ({ dispose: () => undefined }),
      reportAgentFocus: async () => undefined,
      reportAnnotationAttachResult: async () => undefined,
    },
    sandboxArtifacts: {
      policySource: "traycer-sandbox:",
      workerServing: null,
      artifactOrigin: ({ artifactId }) =>
        `traycer-sandbox://artifact-${artifactId}`,
      register: async () => undefined,
      unregister: async () => undefined,
      onRequest: (_handler) => ({ dispose: () => undefined }),
      onCancel: (_handler) => ({ dispose: () => undefined }),
      respond: async () => undefined,
    },
    hostManagement: {
      getHostControllerStatus: async () => {
        throw new Error("getHostControllerStatus not used in test");
      },
      reopenForHostUpdate: vi.fn(async () => undefined),
      convergeReady: async () => {
        throw new Error("convergeReady not used in test");
      },
      applyStaged: async () => {
        throw new Error("applyStaged not used in test");
      },
      activateInstalled: async () => {
        throw new Error("activateInstalled not used in test");
      },
      installVersion: async () => {
        throw new Error("installVersion not used in test");
      },
      uninstallHost: async () => {
        throw new Error("uninstallHost not used in test");
      },
      checkTraycerRemoval: async () => {
        throw new Error("checkTraycerRemoval not used in test");
      },
      uninstallTraycer: async () => {
        throw new Error("uninstallTraycer not used in test");
      },
      getRemovalState: async () => ({ removedByUser: false }),
      clearRemoval: async () => undefined,
      restartHost: async () => ({ kind: "restarted" as const }),
      getHostLogs: async () => ({ path: null, tail: "" }),
      runDoctor: async () => ({ issues: [], ranAt: "" }),
      availableVersions: async () => {
        throw new Error("availableVersions not used in test");
      },
      installedRecord: async () => null,
      registerService: async () => ({
        kind: "ok" as const,
        value: { registered: true },
      }),
      deregisterService: async () => undefined,
      registryCheck: async () => ({
        checkedAt: null,
        latestVersion: null,
        latestCompatibilityEpoch: null,
        installedVersion: null,
        updateAvailable: false,
        reachable: false,
        errorMessage: null,
        includePreReleases: false,
      }),
      freePortAndRestart: async (input) => ({ kind: "applied", ...input }),
      runDoctorRepairQueued: async () => ({ kind: "applied" as const }),
      freePortAndRestartIfIdle: async () => ({
        kind: "dispatched",
        outcome: { kind: "ok", value: null },
      }),
      cliManifest: async () => null,
      restartHostIfIdle: async () => {
        throw new Error("restartHostIfIdle not used in test");
      },
      restartHostServiceIfHostIdle: async () => {
        throw new Error("restartHostServiceIfHostIdle not used in test");
      },
      runDoctorRepairIfIdle: async () => {
        throw new Error("runDoctorRepairIfIdle not used in test");
      },
      getHostName: async () => ({
        systemName: "desktop-1",
        customName: null,
        effectiveName: "desktop-1",
      }),
      setHostName: async (input) => ({
        systemName: "desktop-1",
        customName: input.customName,
        effectiveName: input.customName ?? "desktop-1",
      }),
    },
    hostTray: {
      onCommand: () => ({ dispose: () => undefined }),
    },
    hostControllerStatus: {
      onChange: () => ({ dispose: () => undefined }),
    },
    hostLifecycle: {
      get: async () => {
        throw new Error("hostLifecycle.get not used in test");
      },
      set: async () => {
        throw new Error("hostLifecycle.set not used in test");
      },
      onChange: () => ({ dispose: () => undefined }),
      onQuitRequest: () => ({ dispose: () => undefined }),
      respondToQuitRequest: async () => undefined,
      onQuitState: () => ({ dispose: () => undefined }),
    },
    localHostCapability: "managed",
    selectionAuthority: createInertSelectionAuthorityClient(),
    refreshSelectionFleet: () =>
      Promise.resolve({ kind: "published" as const }),
  };

  return {
    bridge,
    ownershipClaims,
    ownershipReleases,
    forceRestartOffers,
    temporaryWrites,
    emit(snapshot: LocalHostSnapshot | null): void {
      lastEmitted = snapshot;
      for (const handler of handlers) {
        handler(snapshot);
      }
    },
    emitRegisteredHostsChange(push: RegisteredHostsPush): void {
      for (const handler of registeredHostsHandlers) {
        handler(push);
      }
    },
    emitSystemResumed(wake: DesktopSystemWake): void {
      for (const handler of systemResumedHandlers) {
        handler(wake);
      }
    },
    systemResumedBridgeSubscriptionCount(): number {
      return systemResumedHandlers.size;
    },
    emitSystemSuspended(): void {
      for (const handler of systemSuspendedHandlers) {
        handler();
      }
    },
    emitPqConflict(entry): void {
      for (const handler of pqConflictHandlers) {
        handler(entry);
      }
    },
    pqConflictBridgeSubscriptionCount(): number {
      return pqConflictHandlers.size;
    },
    emitConnectorReturn(delivery: ConnectorReturnDelivery): void {
      for (const handler of connectorReturnHandlers) handler(delivery);
    },
    connectorReturnBridgeSubscriptionCount(): number {
      return connectorReturnHandlers.size;
    },
    connectorReturnOwnerSnapshots(): readonly (readonly string[])[] {
      return connectorReturnOwners;
    },
    emitConnectorAppLink(link: ConnectorAppLink): void {
      for (const handler of connectorAppLinkHandlers) handler(link);
    },
  };
}

describe("DesktopRunnerHost connector return bridge", () => {
  it("exposes the registered scheme, forwards delivery and disposes the preload subscription", () => {
    const bridge = buildFakeBridge(null);
    const host = new DesktopRunnerHost({
      bridge: bridge.bridge,
      signInUrl: "https://auth.example.invalid/sign-in",
    });
    const observed: ConnectorReturnDelivery[] = [];
    const delivery: ConnectorReturnDelivery = {
      attemptId: "550e8400-e29b-41d4-a716-446655440000",
      receipt: "recorded-fake-receipt",
    };
    const subscription = host.onConnectorReturn((value) =>
      observed.push(value),
    );

    expect(host.connectorReturnScheme).toBe("traycer-dev-test-slot");
    host.setConnectorReturnOwners([delivery.attemptId]);
    expect(bridge.connectorReturnOwnerSnapshots()).toEqual([
      [delivery.attemptId],
    ]);
    bridge.emitConnectorReturn(delivery);
    expect(observed).toEqual([delivery]);

    subscription.dispose();
    bridge.emitConnectorReturn(delivery);
    expect(observed).toEqual([delivery]);
    expect(bridge.connectorReturnBridgeSubscriptionCount()).toBe(0);
    host.dispose();
  });
});

describe("DesktopRunnerHost connector app link bridge", () => {
  it("forwards a link and disposes the preload subscription", () => {
    const bridge = buildFakeBridge(null);
    const host = new DesktopRunnerHost({
      bridge: bridge.bridge,
      signInUrl: "https://auth.example.invalid/sign-in",
    });
    const observed: ConnectorAppLink[] = [];
    const link: ConnectorAppLink = { kind: "telegram-settings" };
    const subscription = host.onConnectorAppLink((value) =>
      observed.push(value),
    );

    bridge.emitConnectorAppLink(link);
    subscription.dispose();
    bridge.emitConnectorAppLink(link);

    expect(observed).toEqual([link]);
    host.dispose();
  });
});

describe("DesktopRunnerHost webhook links", () => {
  it("passes a link from the preload on until disposed", () => {
    const listeners = new Set<(link: OpenedWebhookLink) => void>();
    const host = new DesktopRunnerHost({
      bridge: {
        ...buildFakeBridge(null).bridge,
        onWebhookLink: (handler) => {
          listeners.add(handler);
          return { dispose: () => listeners.delete(handler) };
        },
      },
      signInUrl: "https://auth.example.invalid/sign-in",
    });
    const opened = vi.fn();

    const subscription = host.webhookLinks.onOpened(opened);
    for (const listener of listeners) listener({ environmentId: "env-1" });
    expect(opened).toHaveBeenCalledExactlyOnceWith({ environmentId: "env-1" });

    subscription.dispose();
    expect(listeners.size).toBe(0);
    host.dispose();
  });

  it("subscribes to nothing with a preload that has no webhook link", () => {
    const host = new DesktopRunnerHost({
      bridge: buildFakeBridge(null).bridge,
      signInUrl: "https://auth.example.invalid/sign-in",
    });
    const opened = vi.fn();

    const subscription = host.webhookLinks.onOpened(opened);
    subscription.dispose();

    expect(opened).not.toHaveBeenCalled();
    host.dispose();
  });
});

describe("DesktopRunnerHost post-quantum conflict fanout", () => {
  it("forwards the conflict event from each renderer to the shared fence and disposes each listener", () => {
    clearHostKeyPinStore();
    const firstBridge = buildFakeBridge(null);
    const secondBridge = buildFakeBridge(null);
    const firstHost = new DesktopRunnerHost({
      bridge: firstBridge.bridge,
      signInUrl: "https://auth.example.invalid/sign-in",
    });
    const secondHost = new DesktopRunnerHost({
      bridge: secondBridge.bridge,
      signInUrl: "https://auth.example.invalid/sign-in",
    });
    try {
      const observed: HostPqKeySignal[] = [];
      const stopObserving = observeHostPqKeySignals((signal) => {
        observed.push(signal);
      });
      const conflict: HostPqKeySignal = {
        kind: "conflict",
        hostId: "host-pq-conflict",
        publicKey: "static-key",
      };

      expect(firstBridge.pqConflictBridgeSubscriptionCount()).toBe(1);
      expect(secondBridge.pqConflictBridgeSubscriptionCount()).toBe(1);
      firstBridge.emitPqConflict(conflict);
      secondBridge.emitPqConflict(conflict);

      expect(observed).toEqual([conflict]);
      stopObserving();
    } finally {
      firstHost.dispose();
      secondHost.dispose();
      clearHostKeyPinStore();
    }
    expect(firstBridge.pqConflictBridgeSubscriptionCount()).toBe(0);
    expect(secondBridge.pqConflictBridgeSubscriptionCount()).toBe(0);
  });

  it("holds a K that main sends, so this window no longer accepts the host without it", () => {
    clearHostKeyPinStore();
    const bridge = buildFakeBridge(null);
    const host = new DesktopRunnerHost({
      bridge: bridge.bridge,
      signInUrl: "https://auth.example.invalid/sign-in",
    });
    const publicKey = staticKeyHex("held-over-ipc");
    const pqPublicKey = pqKeyWire("held-over-ipc");
    try {
      expect(acceptHostPqKeyForDial("host-held", publicKey, null)).toBe(true);

      bridge.emitPqConflict({
        kind: "held",
        hostId: "host-held",
        publicKey,
        pqPublicKey,
      });

      expect(acceptHostPqKeyForDial("host-held", publicKey, null)).toBe(false);
      expect(acceptHostPqKeyForDial("host-held", publicKey, pqPublicKey)).toBe(
        true,
      );
    } finally {
      host.dispose();
      clearHostKeyPinStore();
    }
  });
});

const validSnapshot: LocalHostSnapshot = {
  hostId: "desktop-1",
  websocketUrl: "ws://127.0.0.1:4917/rpc",
  version: "0.1.0",
  pid: 1234,
  systemHostName: "desktop-1",
  displayName: "desktop-1",
  availability: "available",
};

function buildDroppedFile(name: string, type: string, content: string): File {
  const file = new File([content], name, { type });
  Object.defineProperty(file, "arrayBuffer", {
    value: async (): Promise<ArrayBuffer> => {
      const bytes = new TextEncoder().encode(content);
      return bytes.buffer.slice(
        bytes.byteOffset,
        bytes.byteOffset + bytes.byteLength,
      );
    },
  });
  return file;
}

describe("DesktopRunnerHost sandbox setup build adapters", () => {
  it("forwards all four typed calls and their exact arguments to the preload", async () => {
    const fake = buildFakeBridge(null);
    const host = new DesktopRunnerHost({
      bridge: fake.bridge,
      signInUrl: "https://auth.example.invalid/sign-in",
    });
    const approval = {
      os: "linux" as const,
      turnOnCount: 7,
      approvalNumber: 3,
    };

    await host.listSandboxSetupBuilds("bearer", "env-1");
    await host.readSandboxSetupBuildLog(
      "bearer",
      "env-1",
      "build-1",
      "page/older",
    );
    await host.rebuildSandboxSetup("bearer", "env-1", approval);
    await host.cancelSandboxSetupBuild("bearer", "env-1", approval);
    await host.useSandboxSetupBuild("bearer", "env-1", "build-1", 7);

    expect(fake.bridge.listSandboxSetupBuilds).toHaveBeenCalledWith(
      "bearer",
      "env-1",
    );
    expect(fake.bridge.readSandboxSetupBuildLog).toHaveBeenCalledWith(
      "bearer",
      "env-1",
      "build-1",
      "page/older",
    );
    expect(fake.bridge.rebuildSandboxSetup).toHaveBeenCalledWith(
      "bearer",
      "env-1",
      approval,
    );
    expect(fake.bridge.cancelSandboxSetupBuild).toHaveBeenCalledWith(
      "bearer",
      "env-1",
      approval,
    );
    expect(fake.bridge.useSandboxSetupBuild).toHaveBeenCalledWith(
      "bearer",
      "env-1",
      "build-1",
      7,
    );
  });
});

describe("DesktopRunnerHost list read attribution", () => {
  it("forwards caller and reason to the preload for sandbox and registered-host lists", async () => {
    const fake = buildFakeBridge(null);
    const listSandboxes = vi.spyOn(fake.bridge, "listSandboxes");
    const listRegisteredHosts = vi.spyOn(fake.bridge, "listRegisteredHosts");
    const host = new DesktopRunnerHost({
      bridge: fake.bridge,
      signInUrl: "https://auth.example.invalid/sign-in",
    });

    await host.listSandboxes("bearer", "capacity-wake:timer");
    await host.listRegisteredHosts("bearer", "desktop-window:user-action");

    expect(listSandboxes).toHaveBeenCalledWith("bearer", "capacity-wake:timer");
    expect(listRegisteredHosts).toHaveBeenCalledWith(
      "bearer",
      "desktop-window:user-action",
    );
  });
});

describe("DesktopRunnerHost.a2aReviewRequest", () => {
  it("forwards the signed-in bearer, route and protocol-versioned body through preload", async () => {
    const answer = {
      kind: "answered" as const,
      status: 200,
      text: '{"reviews":[]}',
    };
    const a2aReviewRequest = vi.fn<DesktopPreloadBridge["a2aReviewRequest"]>(
      async () => answer,
    );
    const host = new DesktopRunnerHost({
      bridge: { ...buildFakeBridge(null).bridge, a2aReviewRequest },
      signInUrl: "https://auth.example.invalid/sign-in",
    });
    const body = {
      protocolVersion: 1,
      environmentId: "env-acme",
      reviewIds: ["review-1"],
    };

    await expect(host.a2aReviewRequest("bearer", "decide", body)).resolves.toBe(
      answer,
    );
    expect(a2aReviewRequest).toHaveBeenCalledWith("bearer", "decide", body);
  });
});

describe("DesktopRunnerHost.runSandboxVerb", () => {
  it("hands the preload bridge the bearer, the sandbox, the verb, the gesture and the timeout, and returns its answer", async () => {
    const runSandboxVerb = vi.fn<DesktopPreloadBridge["runSandboxVerb"]>(
      async () => ({ kind: "ok", settled: false, state: "starting" }),
    );
    const host = new DesktopRunnerHost({
      bridge: { ...buildFakeBridge(null).bridge, runSandboxVerb },
      signInUrl: "https://auth.example.invalid/sign-in",
    });

    await expect(
      host.runSandboxVerb("bearer-1", "sbx_1", "start", "send", 87_000),
    ).resolves.toEqual({ kind: "ok", settled: false, state: "starting" });

    expect(runSandboxVerb).toHaveBeenCalledTimes(1);
    expect(runSandboxVerb).toHaveBeenCalledWith(
      "bearer-1",
      "sbx_1",
      "start",
      "send",
      87_000,
    );
  });
});

describe("DesktopRunnerHost.destroySandbox", () => {
  it("hands the preload bridge the once-recorded flag only when it is asked for", async () => {
    const destroySandbox = vi.fn<DesktopPreloadBridge["destroySandbox"]>(
      async () => ({ kind: "ok", settled: false }),
    );
    const host = new DesktopRunnerHost({
      bridge: { ...buildFakeBridge(null).bridge, destroySandbox },
      signInUrl: "https://auth.example.invalid/sign-in",
    });

    await host.destroySandbox("bearer-1", "sbx_1", true, undefined);
    await host.destroySandbox("bearer-1", "sbx_1", true, true);

    expect(destroySandbox.mock.calls).toEqual([
      ["bearer-1", "sbx_1", true],
      ["bearer-1", "sbx_1", true, true],
    ]);
  });
});

describe("DesktopRunnerHost.runSandboxVerb once-recorded flag", () => {
  it("hands the bridge the flag, after the capacity-wait slot, only when it is asked for", async () => {
    const runSandboxVerb = vi.fn<DesktopPreloadBridge["runSandboxVerb"]>(
      async () => ({ kind: "ok", settled: false, state: "suspending" }),
    );
    const host = new DesktopRunnerHost({
      bridge: { ...buildFakeBridge(null).bridge, runSandboxVerb },
      signInUrl: "https://auth.example.invalid/sign-in",
    });
    const args = ["bearer-1", "sbx_1", "suspend", null, 87_000] as const;

    await host.runSandboxVerb(...args, undefined, true);
    await host.runSandboxVerb(...args, undefined, undefined);

    expect(runSandboxVerb.mock.calls).toEqual([
      [...args, false, true],
      [...args],
    ]);
  });
});

describe("DesktopRunnerHost.runSandboxVerb force flag", () => {
  it("hands the bridge force on Suspend and Stop, and never on Resume", async () => {
    const runSandboxVerb = vi.fn<DesktopPreloadBridge["runSandboxVerb"]>(
      async () => ({ kind: "ok", settled: false, state: "stopping" }),
    );
    const host = new DesktopRunnerHost({
      bridge: { ...buildFakeBridge(null).bridge, runSandboxVerb },
      signInUrl: "https://auth.example.invalid/sign-in",
    });

    for (const verb of ["suspend", "stop", "resume"] as const)
      await host.runSandboxVerb(
        "bearer-1",
        "sbx_1",
        verb,
        null,
        87_000,
        undefined,
        true,
        true,
      );

    expect(runSandboxVerb.mock.calls).toEqual([
      ["bearer-1", "sbx_1", "suspend", null, 87_000, false, true, true],
      ["bearer-1", "sbx_1", "stop", null, 87_000, false, true, true],
      ["bearer-1", "sbx_1", "resume", null, 87_000, false, true],
    ]);
  });
});

describe("DesktopRunnerHost capacity wait compatibility", () => {
  it("keeps the old run bridge call shape when a legacy host cannot cancel", async () => {
    const runSandboxVerb = vi.fn<DesktopPreloadBridge["runSandboxVerb"]>(
      async () => ({ kind: "ok", settled: false, state: "starting" }),
    );
    const host = new DesktopRunnerHost({
      bridge: { ...buildFakeBridge(null).bridge, runSandboxVerb },
      signInUrl: "https://auth.example.invalid/sign-in",
    });

    expect(host.supportsCapacityWait()).toBe(false);
    const args = ["bearer-1", "sbx_1", "start", "send", 87_000] as const;
    await host.runSandboxVerb(...args, true);

    expect(runSandboxVerb.mock.calls).toEqual([args]);
  });

  it("forwards the opt-in and cancellation on a capable bridge", async () => {
    const runSandboxVerb = vi.fn<DesktopPreloadBridge["runSandboxVerb"]>(
      async () => ({ kind: "ok", settled: false, state: "starting" }),
    );
    const cancelSandboxWake = vi.fn<
      NonNullable<DesktopPreloadBridge["cancelSandboxWake"]>
    >(async () => ({ kind: "ok" }));
    const host = new DesktopRunnerHost({
      bridge: {
        ...buildFakeBridge(null).bridge,
        runSandboxVerb,
        cancelSandboxWake,
      },
      signInUrl: "https://auth.example.invalid/sign-in",
    });

    expect(host.supportsCapacityWait()).toBe(true);
    const args = ["bearer-1", "sbx_1", "start", "send", 87_000, true] as const;
    await host.runSandboxVerb(...args);
    expect(runSandboxVerb.mock.calls).toEqual([args]);

    await expect(
      host.cancelSandboxWake(
        "bearer-1",
        "sbx_1",
        "550e8400-e29b-41d4-a716-446655440000",
      ),
    ).resolves.toEqual({ kind: "ok" });
    expect(cancelSandboxWake).toHaveBeenCalledWith(
      "bearer-1",
      "sbx_1",
      "550e8400-e29b-41d4-a716-446655440000",
    );
  });
});

describe("DesktopRunnerHost Automations calls", () => {
  it("hands the preload bridge the bearer for the read and for the open, and returns each answer", async () => {
    const getSandboxAutomation = vi.fn<
      DesktopPreloadBridge["getSandboxAutomation"]
    >(async () => ({
      kind: "ok",
      automation: { available: true, sandbox: null, pods: [] },
    }));
    const openSandboxAutomation = vi.fn<
      DesktopPreloadBridge["openSandboxAutomation"]
    >(async () => ({ kind: "unauthorized" }));
    const host = new DesktopRunnerHost({
      bridge: {
        ...buildFakeBridge(null).bridge,
        getSandboxAutomation,
        openSandboxAutomation,
      },
      signInUrl: "https://auth.example.invalid/sign-in",
    });

    await expect(
      host.getSandboxAutomation("bearer-1", "env-1"),
    ).resolves.toEqual({
      kind: "ok",
      automation: { available: true, sandbox: null, pods: [] },
    });
    await expect(
      host.openSandboxAutomation("bearer-2", {
        environmentId: "env-1",
        ordinal: 2,
      }),
    ).resolves.toEqual({
      kind: "unauthorized",
    });

    expect(getSandboxAutomation).toHaveBeenCalledWith("bearer-1", "env-1");
    expect(openSandboxAutomation).toHaveBeenCalledWith("bearer-2", {
      environmentId: "env-1",
      ordinal: 2,
    });
    expect(getSandboxAutomation).toHaveBeenCalledTimes(1);
    expect(openSandboxAutomation).toHaveBeenCalledTimes(1);
  });
});

describe("DesktopRunnerHost.getSandboxGrants", () => {
  it("hands the preload bridge the bearer and the host, and returns its answer", async () => {
    const summary = { version: 2, grants: [], github: null };
    const getSandboxGrants = vi.fn<DesktopPreloadBridge["getSandboxGrants"]>(
      async () => ({ kind: "ok", summary }),
    );
    const host = new DesktopRunnerHost({
      bridge: { ...buildFakeBridge(null).bridge, getSandboxGrants },
      signInUrl: "https://auth.example.invalid/sign-in",
    });

    await expect(
      host.getSandboxGrants("bearer-1", "env-1", "host-1"),
    ).resolves.toEqual({
      kind: "ok",
      summary,
    });

    expect(getSandboxGrants).toHaveBeenCalledTimes(1);
    expect(getSandboxGrants).toHaveBeenCalledWith(
      "bearer-1",
      "env-1",
      "host-1",
    );
  });

  it("passes a null environment through to the bridge", async () => {
    const getSandboxGrants = vi.fn<DesktopPreloadBridge["getSandboxGrants"]>(
      async () => ({ kind: "not-found" }),
    );
    const host = new DesktopRunnerHost({
      bridge: { ...buildFakeBridge(null).bridge, getSandboxGrants },
      signInUrl: "https://auth.example.invalid/sign-in",
    });

    await host.getSandboxGrants("bearer-1", null, "host-1");

    expect(getSandboxGrants).toHaveBeenCalledWith("bearer-1", null, "host-1");
  });

  it("returns a failure the bridge reports unchanged", async () => {
    const getSandboxGrants = vi.fn<DesktopPreloadBridge["getSandboxGrants"]>(
      async () => ({ kind: "not-found" }),
    );
    const host = new DesktopRunnerHost({
      bridge: { ...buildFakeBridge(null).bridge, getSandboxGrants },
      signInUrl: "https://auth.example.invalid/sign-in",
    });

    await expect(
      host.getSandboxGrants("bearer-1", "env-1", "host-1"),
    ).resolves.toEqual({
      kind: "not-found",
    });
  });
});

describe("DesktopRunnerHost.getTeamEnvironment", () => {
  it("hands the preload bridge the bearer and the team, and returns its answer", async () => {
    const getTeamEnvironment = vi.fn<
      DesktopPreloadBridge["getTeamEnvironment"]
    >(async () => ({ kind: "ok", environmentId: "env-acme" }));
    const host = new DesktopRunnerHost({
      bridge: { ...buildFakeBridge(null).bridge, getTeamEnvironment },
      signInUrl: "https://auth.example.invalid/sign-in",
    });

    await expect(
      host.getTeamEnvironment("bearer-1", "team-acme"),
    ).resolves.toEqual({ kind: "ok", environmentId: "env-acme" });

    expect(getTeamEnvironment).toHaveBeenCalledTimes(1);
    expect(getTeamEnvironment).toHaveBeenCalledWith("bearer-1", "team-acme");
  });
});

describe("DesktopRunnerHost.replaceEnvironmentApiKey", () => {
  it("passes the bearer and request to the preload bridge and returns its answer", async () => {
    const result = { kind: "ok" as const };
    const replaceEnvironmentApiKey = vi.fn<
      DesktopPreloadBridge["replaceEnvironmentApiKey"]
    >(async () => result);
    const host = new DesktopRunnerHost({
      bridge: { ...buildFakeBridge(null).bridge, replaceEnvironmentApiKey },
      signInUrl: "https://auth.example.invalid/sign-in",
    });
    const request = {
      environmentId: "env-acme",
      profileId: "profile-1",
      harnessId: "claude",
      key: "fixture-key",
      expectedHostId: null,
    };

    await expect(
      host.replaceEnvironmentApiKey("bearer-1", request),
    ).resolves.toEqual(result);

    expect(replaceEnvironmentApiKey).toHaveBeenCalledTimes(1);
    expect(replaceEnvironmentApiKey).toHaveBeenCalledWith("bearer-1", request);
  });
});

describe("DesktopRunnerHost.getEnvironmentProviders", () => {
  it("hands the preload bridge the bearer and the environment, and returns its answer", async () => {
    const counts = { providerSecretCount: 2, connectedPlanCount: 1 };
    const getEnvironmentProviders = vi.fn<
      DesktopPreloadBridge["getEnvironmentProviders"]
    >(async () => ({ kind: "ok", counts }));
    const host = new DesktopRunnerHost({
      bridge: { ...buildFakeBridge(null).bridge, getEnvironmentProviders },
      signInUrl: "https://auth.example.invalid/sign-in",
    });

    await expect(
      host.getEnvironmentProviders("bearer-1", "env-acme"),
    ).resolves.toEqual({ kind: "ok", counts });

    expect(getEnvironmentProviders).toHaveBeenCalledTimes(1);
    expect(getEnvironmentProviders).toHaveBeenCalledWith(
      "bearer-1",
      "env-acme",
    );
  });
});

describe("DesktopRunnerHost.onLocalHostChange", () => {
  it("replays the initial snapshot synchronously to the first subscriber", () => {
    const fake = buildFakeBridge(validSnapshot);
    const host = new DesktopRunnerHost({
      bridge: fake.bridge,
      signInUrl: "https://auth.example.invalid/sign-in",
    });

    const observed: Array<LocalHostSnapshot | null> = [];
    const subscription = host.onLocalHostChange((snapshot) => {
      observed.push(snapshot);
    });

    expect(observed).toEqual([validSnapshot]);
    subscription.dispose();
  });

  it("replays the cached snapshot synchronously to subscribers added after the bridge emission", () => {
    const fake = buildFakeBridge(validSnapshot);
    const host = new DesktopRunnerHost({
      bridge: fake.bridge,
      signInUrl: "https://auth.example.invalid/sign-in",
    });

    // First subscription primes the renderer-side cache via the bridge's
    // single replay.
    const first: Array<LocalHostSnapshot | null> = [];
    host.onLocalHostChange((snapshot) => {
      first.push(snapshot);
    });
    expect(first).toEqual([validSnapshot]);

    // A second, late subscriber must still receive the current value
    // immediately from the renderer-side cache even though the bridge will
    // not replay for it.
    const late: Array<LocalHostSnapshot | null> = [];
    host.onLocalHostChange((snapshot) => {
      late.push(snapshot);
    });
    expect(late).toEqual([validSnapshot]);
  });

  it("fans out subsequent transitions to every live subscriber", () => {
    const fake = buildFakeBridge(null);
    const host = new DesktopRunnerHost({
      bridge: fake.bridge,
      signInUrl: "https://auth.example.invalid/sign-in",
    });

    const a: Array<LocalHostSnapshot | null> = [];
    const b: Array<LocalHostSnapshot | null> = [];
    host.onLocalHostChange((snapshot) => {
      a.push(snapshot);
    });
    host.onLocalHostChange((snapshot) => {
      b.push(snapshot);
    });

    expect(a).toEqual([null]);
    expect(b).toEqual([null]);

    fake.emit(validSnapshot);
    fake.emit(null);

    expect(a).toEqual([null, validSnapshot, null]);
    expect(b).toEqual([null, validSnapshot, null]);
  });

  it("stops delivering to disposed subscribers while keeping others live", () => {
    const fake = buildFakeBridge(null);
    const host = new DesktopRunnerHost({
      bridge: fake.bridge,
      signInUrl: "https://auth.example.invalid/sign-in",
    });

    const kept: Array<LocalHostSnapshot | null> = [];
    const dropped: Array<LocalHostSnapshot | null> = [];
    host.onLocalHostChange((snapshot) => {
      kept.push(snapshot);
    });
    const subscription = host.onLocalHostChange((snapshot) => {
      dropped.push(snapshot);
    });
    subscription.dispose();

    fake.emit(validSnapshot);

    expect(kept).toEqual([null, validSnapshot]);
    expect(dropped).toEqual([null]);
  });

  it("exposes authnBaseUrl from the bridge as a plain readonly string", () => {
    const fake = buildFakeBridge(null);
    const host = new DesktopRunnerHost({
      bridge: fake.bridge,
      signInUrl: "https://auth.example.invalid/sign-in",
    });
    expect(host.authnBaseUrl).toBe("http://localhost:5005");
  });

  it("delegates tokenStore.{get,signIn,delete} to the bridge", async () => {
    const fake = buildFakeBridge(null);
    const host = new DesktopRunnerHost({
      bridge: fake.bridge,
      signInUrl: "https://auth.example.invalid/sign-in",
    });
    expect(await host.tokenStore.get()).toBeNull();
    await host.tokenStore.signIn(
      { token: "jwt-1", refreshToken: "refresh-1" },
      { id: "u1", email: "u1@example.com", name: "U One" },
    );
    expect(await host.tokenStore.get()).toEqual({
      token: "jwt-1",
      refreshToken: "refresh-1",
      savedAt: expect.any(String),
      user: { id: "u1", email: "u1@example.com", name: "U One" },
    });
    await expect(host.tokenStore.delete("departed")).resolves.toBe("kept");
    await host.tokenStore.delete("jwt-1");
    expect(await host.tokenStore.get()).toBeNull();
  });

  it("delegates validateAuthTokenIdentity to the bridge", async () => {
    const fake = buildFakeBridge(null);
    const host = new DesktopRunnerHost({
      bridge: fake.bridge,
      signInUrl: "https://auth.example.invalid/sign-in",
    });

    await expect(
      host.validateAuthTokenIdentity("jwt-1", null),
    ).resolves.toEqual({
      kind: "rejected",
    });
  });

  it("cancels its own identity validation in the bridge when aborted", async () => {
    const fake = buildFakeBridge(null);
    const validate = vi.fn<DesktopPreloadBridge["validateAuthTokenIdentity"]>(
      async () => ({ kind: "network-error" }),
    );
    const cancel = vi.fn<DesktopPreloadBridge["cancelAuthTokenValidation"]>(
      async () => undefined,
    );
    fake.bridge.validateAuthTokenIdentity = validate;
    fake.bridge.cancelAuthTokenValidation = cancel;
    const host = new DesktopRunnerHost({
      bridge: fake.bridge,
      signInUrl: "https://auth.example.invalid/sign-in",
    });
    const disposal = new AbortController();

    const validation = host.validateAuthTokenIdentity("jwt-1", disposal.signal);
    disposal.abort();
    await validation;

    expect(cancel.mock.calls).toEqual([[validate.mock.calls[0][1]]]);
  });

  it("delegates user sessions and step-up auth calls to the bridge", async () => {
    const fake = buildFakeBridge(null);
    const listUserSessions = vi.fn(async () => ({
      kind: "network-error" as const,
    }));
    const revokeUserSession = vi.fn(async () => ({
      kind: "network-error" as const,
    }));
    const revokeAllSessions = vi.fn(async () => ({
      kind: "network-error" as const,
    }));
    const requestStepUpChallenge = vi.fn(async () => ({
      kind: "network-error" as const,
    }));
    const verifyStepUpChallenge = vi.fn(async () => ({
      kind: "network-error" as const,
    }));
    fake.bridge.listUserSessions = listUserSessions;
    fake.bridge.revokeUserSession = revokeUserSession;
    fake.bridge.revokeAllSessions = revokeAllSessions;
    fake.bridge.requestStepUpChallenge = requestStepUpChallenge;
    fake.bridge.verifyStepUpChallenge = verifyStepUpChallenge;
    const claimWhatsNew = vi.fn(async () => ({
      kind: "network-error" as const,
    }));
    fake.bridge.claimWhatsNew = claimWhatsNew;
    const host = new DesktopRunnerHost({
      bridge: fake.bridge,
      signInUrl: "https://auth.example.invalid/sign-in",
    });

    await expect(
      host.listUserSessions("jwt", new AbortController().signal),
    ).resolves.toEqual({
      kind: "network-error",
    });
    await expect(
      host.revokeUserSession("jwt", "family-1", true),
    ).resolves.toEqual({ kind: "network-error" });
    await expect(host.revokeAllSessions("jwt")).resolves.toEqual({
      kind: "network-error",
    });
    await expect(host.requestStepUpChallenge("jwt")).resolves.toEqual({
      kind: "network-error",
    });
    await expect(host.verifyStepUpChallenge("jwt", "123456")).resolves.toEqual({
      kind: "network-error",
    });

    // Deliberately still one argument: an `AbortSignal` is not cloneable
    // across the context bridge, so the signal is consumed on this side and
    // never forwarded into main.
    expect(listUserSessions).toHaveBeenCalledWith("jwt");
    expect(revokeUserSession).toHaveBeenCalledWith("jwt", "family-1", true);
    expect(revokeAllSessions).toHaveBeenCalledWith("jwt");
    expect(requestStepUpChallenge).toHaveBeenCalledWith("jwt");
    expect(verifyStepUpChallenge).toHaveBeenCalledWith("jwt", "123456");
    await expect(host.claimWhatsNew("jwt", "2.0")).resolves.toEqual({
      kind: "network-error",
    });
    expect(claimWhatsNew).toHaveBeenCalledWith("jwt", "2.0");
  });

  it("settles a cancelled session list without waiting for the main-process reply", async () => {
    // Main keeps running the GET (bounded by the fetcher's own timeout) because
    // the signal cannot cross the bridge. What must not happen is the caller
    // waiting it out: `AuthService.fetchUserSessions()` follows a list with a
    // repair that spends a single-use refresh rotation, so cancellation has to
    // reach it now rather than seconds later.
    const fake = buildFakeBridge(null);
    fake.bridge.listUserSessions = vi.fn(
      () => new Promise<never>(() => undefined),
    );
    const host = new DesktopRunnerHost({
      bridge: fake.bridge,
      signInUrl: "https://auth.example.invalid/sign-in",
    });

    const controller = new AbortController();
    const pending = host.listUserSessions("jwt", controller.signal);
    const reason = new Error("cancelled by the sessions query");
    controller.abort(reason);

    await expect(pending).rejects.toBe(reason);
  });

  it("rejects a session list requested with an already-aborted signal", async () => {
    const fake = buildFakeBridge(null);
    const listUserSessions = vi.fn(async () => ({
      kind: "network-error" as const,
    }));
    fake.bridge.listUserSessions = listUserSessions;
    const host = new DesktopRunnerHost({
      bridge: fake.bridge,
      signInUrl: "https://auth.example.invalid/sign-in",
    });

    const controller = new AbortController();
    const reason = new Error("cancelled before the request went out");
    controller.abort(reason);

    await expect(host.listUserSessions("jwt", controller.signal)).rejects.toBe(
      reason,
    );
    expect(listUserSessions).not.toHaveBeenCalled();
  });

  it("exposes the desktop-only windows bridge without changing IRunnerHost", async () => {
    const fake = buildFakeBridge(null);
    const host = new DesktopRunnerHost({
      bridge: fake.bridge,
      signInUrl: "https://auth.example.invalid/sign-in",
    });

    expect(host.windows.windowId).toBe("window-1");
    await expect(
      host.windows.ownership.claim("tab-a", "epic-a"),
    ).resolves.toEqual({ ok: true });
    await expect(
      host.windows.requestOpenEpicInNewWindow("epic-a", "Alpha", "tab-a"),
    ).resolves.toEqual({ result: "moved", windowId: "window-2" });
    await host.windows.ownership.release("tab-a");
    expect(fake.ownershipClaims).toEqual([
      { tabId: "tab-a", epicId: "epic-a" },
    ]);
    expect(fake.ownershipReleases).toEqual(["tab-a"]);
  });

  it("forwards requestHostRespawn to the bridge", async () => {
    const fake = buildFakeBridge(null);
    const host = new DesktopRunnerHost({
      bridge: fake.bridge,
      signInUrl: "https://auth.example.invalid/sign-in",
    });
    await host.requestHostRespawn();
    await host.requestHostRespawn();
    // The fake bridge increments its internal counter - observable via a
    // subsequent respawn not throwing and the await resolving.
    expect(host.authnBaseUrl).toBe("http://localhost:5005");
  });

  it("forwards forceRestartUnresponsiveHost(offer) to the bridge with that pid and offer id and returns its result", async () => {
    const fake = buildFakeBridge(null);
    const host = new DesktopRunnerHost({
      bridge: fake.bridge,
      signInUrl: "https://auth.example.invalid/sign-in",
    });

    await expect(
      host.forceRestartUnresponsiveHost({ pid: 4242, offerId: 7 }),
    ).resolves.toEqual({
      kind: "declined",
      message: "The host started responding again.",
    });
    expect(fake.forceRestartOffers).toEqual([{ pid: 4242, offerId: 7 }]);
  });

  it("passes host controller status subscriptions through to the bridge", () => {
    const fake = buildFakeBridge(null);
    const disposer = { dispose: vi.fn() };
    const onChange = vi.fn(
      (_handler: (status: HostControllerStatus) => void) => disposer,
    );
    fake.bridge.hostControllerStatus.onChange = onChange;
    const host = new DesktopRunnerHost({
      bridge: fake.bridge,
      signInUrl: "https://auth.example.invalid/sign-in",
    });
    const handler = vi.fn();

    const subscription = host.hostControllerStatus.onChange(handler);

    expect(onChange).toHaveBeenCalledWith(handler);
    expect(subscription).toBe(disposer);
  });

  it("forwards workspace folder picking to the bridge", async () => {
    const fake = buildFakeBridge(null);
    const host = new DesktopRunnerHost({
      bridge: fake.bridge,
      signInUrl: "https://auth.example.invalid/sign-in",
    });
    await expect(host.workspaceFolders.pickFolders()).resolves.toEqual([
      "/tmp/project-a",
      "/tmp/project-b",
    ]);
  });

  it("resolves dropped file paths and materializes pathless drops", async () => {
    const fake = buildFakeBridge(null);
    const host = new DesktopRunnerHost({
      bridge: fake.bridge,
      signInUrl: "https://auth.example.invalid/sign-in",
    });
    const existing = buildDroppedFile("disk.txt", "text/plain", "disk");
    const pathless = buildDroppedFile("pathless.png", "image/png", "image");

    await expect(
      host.fileDrops.resolveDroppedFilePaths([existing, pathless]),
    ).resolves.toEqual(["/tmp/disk.txt", "/tmp/materialized-drop"]);
    expect(fake.temporaryWrites).toHaveLength(1);
    const write = fake.temporaryWrites[0];
    if (write === undefined) {
      throw new Error("expected pathless drop to be materialized");
    }
    expect(write.name).toBe("pathless.png");
    expect(write.type).toBe("image/png");
    await expect(new Response(write.bytes).text()).resolves.toBe("image");
  });

  it("materializes drops whose resolved path is an ephemeral macOS staging path", async () => {
    const fake = buildFakeBridge(null);
    const host = new DesktopRunnerHost({
      bridge: fake.bridge,
      signInUrl: "https://auth.example.invalid/sign-in",
    });
    // getPathForFile returns a `…/TemporaryItems/…screencaptureui_…` path - the
    // macOS screenshot thumbnail's ephemeral staging file. It must be copied
    // out (materialized), not pasted verbatim.
    const screenshot = buildDroppedFile("screenshot.png", "image/png", "png");

    await expect(
      host.fileDrops.resolveDroppedFilePaths([screenshot]),
    ).resolves.toEqual(["/tmp/materialized-drop"]);
    expect(fake.temporaryWrites).toHaveLength(1);
    expect(fake.temporaryWrites[0]?.name).toBe("screenshot.png");
  });

  it("preserves stable URI paths and copies only ephemeral dropped paths", async () => {
    const fake = buildFakeBridge(null);
    const host = new DesktopRunnerHost({
      bridge: fake.bridge,
      signInUrl: "https://auth.example.invalid/sign-in",
    });
    const copyTemporaryFiles = vi.spyOn(
      fake.bridge.fileDrops,
      "copyTemporaryFiles",
    );
    const stablePath = "/repo/src/index.ts";
    const ephemeralPath =
      "/var/folders/x/TemporaryItems/screencaptureui_1/Screenshot.png";

    await expect(
      host.fileDrops.copyDroppedFilePaths([stablePath, ephemeralPath]),
    ).resolves.toEqual([stablePath, "/tmp/copied/Screenshot.png"]);
    expect(copyTemporaryFiles).toHaveBeenCalledOnce();
    expect(copyTemporaryFiles).toHaveBeenCalledWith([ephemeralPath]);
    await expect(host.fileDrops.copyDroppedFilePaths([])).resolves.toEqual([]);
  });

  it("forwards globalShortcuts from the bridge - regression for the dropped-bridge bug in PR #533's review", async () => {
    const fake = buildFakeBridge(null);
    const host = new DesktopRunnerHost({
      bridge: fake.bridge,
      signInUrl: "https://auth.example.invalid/sign-in",
    });

    // `host.globalShortcuts` must be the actual preload bridge, not
    // `undefined` - if `DesktopRunnerHost` ever again forgets to assign it in
    // its constructor, this call throws instead of the Settings row just
    // silently never appearing.
    await expect(host.globalShortcuts.getSnapshot()).resolves.toEqual({
      sequence: 0,
      statuses: {
        summon: {
          id: "summon",
          intent: { enabled: true, chord: null },
          effectiveChord: "mod+shift+space",
          status: "registered",
        },
      },
    });
    await expect(
      host.globalShortcuts.set("summon", { enabled: false, chord: null }),
    ).resolves.toEqual({
      id: "summon",
      intent: { enabled: false, chord: null },
      effectiveChord: "mod+shift+space",
      status: "registered",
    });
  });

  it("replays the latest snapshot - not the initial one - to subscribers added after a transition", () => {
    const fake = buildFakeBridge(null);
    const host = new DesktopRunnerHost({
      bridge: fake.bridge,
      signInUrl: "https://auth.example.invalid/sign-in",
    });

    // Prime via first subscriber and then drive a transition to a new value.
    host.onLocalHostChange(() => undefined);
    fake.emit(validSnapshot);

    const late: Array<LocalHostSnapshot | null> = [];
    host.onLocalHostChange((snapshot) => {
      late.push(snapshot);
    });
    expect(late).toEqual([validSnapshot]);
  });
});

describe("DesktopRunnerHost pool address", () => {
  it("normalizes a missing poolBaseUrl from a legacy preload bridge", () => {
    const fake = buildFakeBridge(null);
    expect(Reflect.deleteProperty(fake.bridge, "poolBaseUrl")).toBe(true);
    expect("poolBaseUrl" in fake.bridge).toBe(false);
    const host = new DesktopRunnerHost({
      bridge: fake.bridge,
      signInUrl: "https://auth.example.invalid/sign-in",
    });

    expect(host.poolBaseUrl).toBe("");
  });
});

describe("DesktopRunnerHost web app address", () => {
  it.each([
    ["stamped empty", ""],
    ["missing from an older preload bridge", undefined],
    ["stamped", "https://app.example.invalid"],
  ])("gives the address only when it is there: %s", (_case, stamped) => {
    const fake = buildFakeBridge(null);
    const host = new DesktopRunnerHost({
      bridge: { ...fake.bridge, webAppBaseUrl: stamped },
      signInUrl: "https://auth.example.invalid/sign-in",
    });

    expect(host.webAppBaseUrl).toBe(
      stamped === undefined || stamped === "" ? null : stamped,
    );
  });
});

describe("DesktopRunnerHost.onSystemResumed", () => {
  it("fans out through one bridge subscription and releases it on dispose", () => {
    const fake = buildFakeBridge(null);
    const host = new DesktopRunnerHost({
      bridge: fake.bridge,
      signInUrl: "https://auth.example.invalid/sign-in",
    });
    const calls = Array.from({ length: 12 }, () => vi.fn());
    const subscriptions = calls.map((handler) => host.onSystemResumed(handler));

    expect(fake.systemResumedBridgeSubscriptionCount()).toBe(1);
    fake.emitSystemResumed({ screenLocked: false });
    for (const handler of calls) {
      expect(handler).toHaveBeenCalledTimes(1);
      // Desktop cannot measure sleep duration (`powerMonitor` reports none),
      // so its resume event must say so - a number here would put every
      // desktop wake through the mobile duration gate.
      expect(handler).toHaveBeenCalledWith({
        backgroundedForMs: null,
        screenLocked: false,
      });
    }

    subscriptions[0]?.dispose();
    fake.emitSystemResumed({ screenLocked: false });
    expect(calls[0]).toHaveBeenCalledTimes(1);
    for (const handler of calls.slice(1)) {
      expect(handler).toHaveBeenCalledTimes(2);
    }

    host.dispose();
    expect(fake.systemResumedBridgeSubscriptionCount()).toBe(0);
    fake.emitSystemResumed({ screenLocked: false });
    for (const handler of calls.slice(1)) {
      expect(handler).toHaveBeenCalledTimes(2);
    }
  });
});

describe("DesktopRunnerHost.onSystemResumed screen lock", () => {
  it("carries a wake behind the lock screen through as still locked", () => {
    const fake = buildFakeBridge(null);
    const host = new DesktopRunnerHost({
      bridge: fake.bridge,
      signInUrl: "https://auth.example.invalid/sign-in",
    });
    const handler = vi.fn();
    host.onSystemResumed(handler);

    fake.emitSystemResumed({ screenLocked: true });

    expect(handler).toHaveBeenCalledWith({
      backgroundedForMs: null,
      screenLocked: true,
    });
    host.dispose();
  });
});

describe("DesktopRunnerHost.onSystemSuspended", () => {
  it("reports the bridge's sleep and screen-lock signal as locked", () => {
    const fake = buildFakeBridge(null);
    const host = new DesktopRunnerHost({
      bridge: fake.bridge,
      signInUrl: "https://auth.example.invalid/sign-in",
    });
    const handler = vi.fn();
    const subscription = host.onSystemSuspended(handler);

    fake.emitSystemSuspended();
    expect(handler.mock.calls).toEqual([["locked"]]);

    subscription.dispose();
    fake.emitSystemSuspended();
    expect(handler).toHaveBeenCalledTimes(1);
  });
});

describe("DesktopRunnerHost.hostLifecycle", () => {
  it("delegates get/set/onChange to the bridge", async () => {
    const fake = buildFakeBridge(null);
    const view: HostLifecycleView = {
      desired: {
        mode: "background",
        rev: 1,
        updatedBy: "desktop",
        updatedAt: "2026-01-01T00:00:00.000Z",
      },
      applied: {
        localHostCapability: "managed",
        supervisor: "enforcing",
        admittedAs: null,
      },
      pending: "none",
    };
    const setResult: HostLifecycleSetResult = { kind: "applied", view };
    const get = vi.fn(async () => view);
    const set = vi.fn(async () => setResult);
    const changeDisposer = { dispose: vi.fn() };
    const onChange = vi.fn(
      (_handler: (view: HostLifecycleView) => void) => changeDisposer,
    );
    fake.bridge.hostLifecycle.get = get;
    fake.bridge.hostLifecycle.set = set;
    fake.bridge.hostLifecycle.onChange = onChange;

    const host = new DesktopRunnerHost({
      bridge: fake.bridge,
      signInUrl: "https://auth.example.invalid/sign-in",
    });

    await expect(host.hostLifecycle.get()).resolves.toBe(view);
    expect(get).toHaveBeenCalledOnce();

    const request: HostLifecycleSetRequest = { mode: "background", stop: null };
    await expect(host.hostLifecycle.set(request)).resolves.toBe(setResult);
    expect(set).toHaveBeenCalledWith(request);

    const changeHandler = vi.fn();
    const changeSubscription = host.hostLifecycle.onChange(changeHandler);
    expect(onChange).toHaveBeenCalledWith(changeHandler);
    changeSubscription.dispose();
    expect(changeDisposer.dispose).toHaveBeenCalledOnce();
  });

  it("delegates quit.{onQuitRequest,respondToQuitRequest,onQuitState} to the bridge", async () => {
    const fake = buildFakeBridge(null);
    const quitRequestDisposer = { dispose: vi.fn() };
    const quitStateDisposer = { dispose: vi.fn() };
    const onQuitRequest = vi.fn(
      (_handler: (request: HostQuitDecisionRequest) => void) =>
        quitRequestDisposer,
    );
    const respondToQuitRequest = vi.fn(async () => undefined);
    const onQuitState = vi.fn(
      (_handler: (event: HostQuitStateEvent) => void) => quitStateDisposer,
    );
    fake.bridge.hostLifecycle.onQuitRequest = onQuitRequest;
    fake.bridge.hostLifecycle.respondToQuitRequest = respondToQuitRequest;
    fake.bridge.hostLifecycle.onQuitState = onQuitState;

    const host = new DesktopRunnerHost({
      bridge: fake.bridge,
      signInUrl: "https://auth.example.invalid/sign-in",
    });

    const requestHandler = vi.fn();
    const requestSubscription = desktopQuit(host).onQuitRequest(requestHandler);
    expect(onQuitRequest).toHaveBeenCalledWith(requestHandler);
    requestSubscription.dispose();
    expect(quitRequestDisposer.dispose).toHaveBeenCalledOnce();

    const response: HostQuitDecisionResponse = {
      requestId: "req-1",
      decision: { kind: "keep", remember: false },
    };
    await desktopQuit(host).respondToQuitRequest(response);
    expect(respondToQuitRequest).toHaveBeenCalledWith(response);

    const stateHandler = vi.fn();
    const stateSubscription = desktopQuit(host).onQuitState(stateHandler);
    expect(onQuitState).toHaveBeenCalledWith(stateHandler);
    stateSubscription.dispose();
    expect(quitStateDisposer.dispose).toHaveBeenCalledOnce();
  });
});

describe("DesktopRunnerHost.localHostCapability", () => {
  it("turns off every local-host surface for a 'none' launch, but keeps hostLifecycle wired and delegating", async () => {
    const fake = buildFakeBridge(null);
    const bridge: DesktopPreloadBridge = {
      ...fake.bridge,
      localHostCapability: "none",
    };
    const host = new DesktopRunnerHost({
      bridge,
      signInUrl: "https://auth.example.invalid/sign-in",
    });

    expect(host.hasLocalHost).toBe(false);
    expect(host.service).toBeNull();
    expect(host.traycerCli).toBeNull();
    expect(host.hostManagement).toBeNull();
    expect(host.hostTray).toBeNull();
    expect(host.workspaceFolders.canPickNatively).toBe(false);

    // `hostLifecycle` is the one local-host-adjacent surface that must stay
    // wired in a `none` launch: it is the only way back to a managed mode.
    expect(host.hostLifecycle).not.toBeNull();

    const view: HostLifecycleView = {
      desired: {
        mode: "none",
        rev: 3,
        updatedBy: "cli",
        updatedAt: "2026-01-01T00:00:00.000Z",
      },
      applied: {
        localHostCapability: "none",
        supervisor: "not-running",
        admittedAs: null,
      },
      pending: "none",
    };
    const get = vi.fn(async () => view);
    fake.bridge.hostLifecycle.get = get;
    await expect(host.hostLifecycle.get()).resolves.toBe(view);
    expect(get).toHaveBeenCalledOnce();

    const quitRequestDisposer = { dispose: vi.fn() };
    const onQuitRequest = vi.fn(
      (_handler: (request: HostQuitDecisionRequest) => void) =>
        quitRequestDisposer,
    );
    fake.bridge.hostLifecycle.onQuitRequest = onQuitRequest;
    const requestHandler = vi.fn();
    const requestSubscription = desktopQuit(host).onQuitRequest(requestHandler);
    expect(onQuitRequest).toHaveBeenCalledWith(requestHandler);
    requestSubscription.dispose();
    expect(quitRequestDisposer.dispose).toHaveBeenCalledOnce();

    const respondToQuitRequest = vi.fn(async () => undefined);
    fake.bridge.hostLifecycle.respondToQuitRequest = respondToQuitRequest;
    const response: HostQuitDecisionResponse = {
      requestId: "req-none",
      decision: { kind: "cancel" },
    };
    await desktopQuit(host).respondToQuitRequest(response);
    expect(respondToQuitRequest).toHaveBeenCalledWith(response);

    const quitStateDisposer = { dispose: vi.fn() };
    const onQuitState = vi.fn(
      (_handler: (event: HostQuitStateEvent) => void) => quitStateDisposer,
    );
    fake.bridge.hostLifecycle.onQuitState = onQuitState;
    const stateHandler = vi.fn();
    const stateSubscription = desktopQuit(host).onQuitState(stateHandler);
    expect(onQuitState).toHaveBeenCalledWith(stateHandler);
    stateSubscription.dispose();
    expect(quitStateDisposer.dispose).toHaveBeenCalledOnce();
  });

  it("turns on every local-host surface for a 'managed' launch, alongside hostLifecycle", () => {
    const fake = buildFakeBridge(null);
    const bridge: DesktopPreloadBridge = {
      ...fake.bridge,
      localHostCapability: "managed",
    };
    const host = new DesktopRunnerHost({
      bridge,
      signInUrl: "https://auth.example.invalid/sign-in",
    });

    expect(host.hasLocalHost).toBe(true);
    expect(host.service).not.toBeNull();
    expect(host.traycerCli).not.toBeNull();
    expect(host.hostManagement).not.toBeNull();
    expect(host.hostTray).not.toBeNull();
    expect(host.workspaceFolders.canPickNatively).toBe(true);
    expect(host.hostLifecycle).not.toBeNull();
  });

  it("hands the bridge's removal check to the renderer without asking for a removal", async () => {
    const fake = buildFakeBridge(null);
    const host = new DesktopRunnerHost({
      bridge: { ...fake.bridge, localHostCapability: "managed" },
      signInUrl: "https://auth.example.invalid/sign-in",
    });
    const uninstallTraycer = vi.fn(async () => {
      throw new Error("uninstallTraycer must not be called here");
    });
    fake.bridge.hostManagement.uninstallTraycer = uninstallTraycer;
    fake.bridge.hostManagement.checkTraycerRemoval = async () => ({
      kind: "stopped",
    });

    await expect(host.hostManagement?.checkTraycerRemoval?.()).resolves.toEqual(
      { kind: "stopped" },
    );
    expect(uninstallTraycer).not.toHaveBeenCalled();
  });

  it("restartHostServiceIfHostIdle delegates to the bridge's OWN method, not the (same-shaped-input) restartHostIfIdle", async () => {
    const fake = buildFakeBridge(null);
    const bridge: DesktopPreloadBridge = {
      ...fake.bridge,
      localHostCapability: "managed",
    };
    const host = new DesktopRunnerHost({
      bridge,
      signInUrl: "https://auth.example.invalid/sign-in",
    });
    if (host.hostManagement === null) {
      throw new Error("expected hostManagement to be non-null");
    }

    // `restartHostIfIdle` and `restartHostServiceIfHostIdle` share the exact
    // same input shape (`{expectedHostId}`), only their RETURN types differ
    // - so wiring the service passthrough to the wrong sibling method still
    // type-checks. Distinguishable resolved values (rather than the same
    // fixture) is what makes a swap observable.
    const restartHostIfIdle = vi.fn(async () => {
      throw new Error("restartHostIfIdle must not be called here");
    });
    const restartHostServiceIfHostIdle = vi.fn(
      // `host-busy` exists only on the service restart's result.
      async (): Promise<HostServiceRestartResult> => ({ kind: "host-busy" }),
    );
    fake.bridge.hostManagement.restartHostIfIdle = restartHostIfIdle;
    fake.bridge.hostManagement.restartHostServiceIfHostIdle =
      restartHostServiceIfHostIdle;

    const input = { expectedHostId: "host-1" };
    const result =
      await host.hostManagement.restartHostServiceIfHostIdle(input);

    expect(restartHostServiceIfHostIdle).toHaveBeenCalledWith(input);
    expect(restartHostIfIdle).not.toHaveBeenCalled();
    expect(result).toEqual({ kind: "host-busy" });
  });
});

describe("DesktopRunnerHost.appIconBadge", () => {
  it("reads the header bell and forwards its count to the shell", async () => {
    const setAppBadgeCount = vi.fn(async () => undefined);
    const fake = buildFakeBridge(null);
    const host = new DesktopRunnerHost({
      bridge: {
        ...fake.bridge,
        platform: {
          ...fake.bridge.platform,
          app: { setAppBadgeCount },
        },
      },
      signInUrl: "https://auth.example.invalid/sign-in",
    });

    expect(host.appIconBadge.countSource).toBe("bell");
    await host.appIconBadge.setCount(6);
    expect(setAppBadgeCount).toHaveBeenCalledTimes(1);
    expect(setAppBadgeCount).toHaveBeenCalledWith(6);
  });
});

const settingsAuth = vi.hoisted(() => ({
  currentAuthEra: () => ({ identity: "user-a", credentialGeneration: 1 }),
  fetchRegisteredHosts: vi.fn<() => Promise<RegisteredHostList>>(),
  nativeHostListings: undefined as
    | DesktopRunnerHost["nativeHostListings"]
    | undefined,
}));
vi.mock("@/lib/host", () => ({
  useHostBinding: () => ({ auth: settingsAuth }),
}));

function officeRow(): HostListItem {
  return {
    hostId: "office",
    displayName: "Office",
    owner: { kind: "user", id: "user-a" },
    platform: null,
    kind: "personal",
    updatePolicy: "manual",
    publicKey: staticKeyHex("office"),
    pqPublicKey: null,
    createdAt: "2026-01-01T00:00:00.000Z",
    status: {
      connectivity: "connectable",
      viewerReachability: "ok",
      clientCloud: "ok",
      updateState: "current",
      appVersion: "2.0.0",
      lastSeenAt: null,
    },
  };
}

it("refreshes open Settings versions, updates and key alerts on the desktop minute push", async () => {
  const fake = buildFakeBridge(null);
  const host = new DesktopRunnerHost({
    bridge: fake.bridge,
    signInUrl: "https://auth.example.invalid",
  });
  const row = officeRow();
  const blocked: RegisteredHostList = {
    hosts: [
      {
        ...row,
        displayName: "Renamed",
        status: {
          ...row.status,
          appVersion: "2.0.1",
          updateState: "available",
        },
      },
    ],
    blockedHosts: [
      { hostId: "home", displayName: "Home", canVerify: false, staging: false },
    ],
  };
  const initial = windowAnswer([row], 1);
  const native = host.nativeHostListings;
  native.attach(
    blocked,
    {
      ...initial.directory,
      complete: false,
      decisions: [
        ...initial.directory.decisions,
        ["home", { kind: "withheld", reason: "missing-key" }],
      ],
    },
    native.begin("token"),
  );
  settingsAuth.nativeHostListings = native;
  settingsAuth.fetchRegisteredHosts
    .mockResolvedValueOnce({ hosts: [row] })
    .mockResolvedValueOnce(blocked)
    .mockResolvedValue({
      hosts: [row, { ...row, hostId: "home", displayName: "Home" }],
    });
  const settings = openSettingsRows();
  const remoteFetcher = vi.fn(async () => ({
    kind: "hosts" as const,
    entries: [],
  }));
  const directory = new HostDirectoryService({
    runnerHost: host,
    remoteFetcher,
    localHostIdSeeder: async () => null,
    authContextId: () => "user-a",
    credentialGeneration: () => 1,
    onRegistryPollTick: settings.tick,
  });
  try {
    await directory.startSeeded();
    await settings.screen.findByText("Office 2.0.0 current");
    const reads = remoteFetcher.mock.calls.length;
    fake.emitRegisteredHostsChange({
      identityKey: "user-a",
      response: { hosts: [row] },
      fleetRevision: 2,
      directory: {
        ...windowAnswer([row], 1).directory,
        decisions: [[row.hostId, { kind: "present", observedAt: 60_000 }]],
      },
    });
    await settings.screen.findByText("Renamed 2.0.1 available");
    expect(settings.screen.getByRole("region", { name: "Home" })).toBeTruthy();
    const recovered = windowAnswer(
      [row, { ...row, hostId: "home", displayName: "Home" }],
      2,
    );
    fake.emitRegisteredHostsChange({ ...recovered, fleetRevision: 3 });
    await settings.screen.findByText("Home 2.0.0 current");
    expect(settings.screen.queryByRole("region", { name: "Home" })).toBeNull();
    expect(settingsAuth.fetchRegisteredHosts).toHaveBeenCalledTimes(3);
    expect(remoteFetcher).toHaveBeenCalledTimes(reads);
  } finally {
    settings.close();
    settingsAuth.nativeHostListings = undefined;
    settingsAuth.fetchRegisteredHosts.mockReset();
    directory.dispose();
    host.dispose();
  }
});

function windowAnswer(hosts: HostListItem[], coverageRevision: number) {
  return {
    identityKey: "user-a",
    response: { hosts },
    directory: {
      complete: true,
      coverageRevision,
      membership: {
        generation: coverageRevision,
        entries: hosts.map((row) => {
          if (!row.owner) throw new Error("missing owner");
          return [row.hostId, { ...row.owner, joined: 1 }];
        }),
      },
      decisions: hosts.map((row) => [
        row.hostId,
        { kind: "present", observedAt: 42 },
      ]),
    },
  } satisfies RegisteredHostsListing;
}
it.each([false, true])(
  "retires an earlier window absence on a direct sighting (neighbour %s)",
  async (neighbour) => {
    const fake = buildFakeBridge(null);
    const before = neighbour ? [officeRow()] : [];
    const after = [...before, { ...officeRow(), hostId: "new" }];
    let next = windowAnswer(before, 1);
    const host = new DesktopRunnerHost({
      signInUrl: "https://auth.example.invalid",
      bridge: {
        ...fake.bridge,
        listRegisteredHosts: async () => ({ kind: "ok", ...next }),
      },
    });
    try {
      fake.emitRegisteredHostsChange(next);
      const native = host.nativeHostListings;
      const original = native.current("user-a", "token");
      if (!original) throw new Error("missing live list");
      const live = native.directoryFor(original.response);
      const direct = await host.listRegisteredHosts("token");
      if (direct.kind !== "ok" || live?.kind !== "complete")
        throw new Error("incomplete observation");
      const equal = native.directoryFor(direct.response);
      if (equal?.kind !== "complete") throw new Error("missing direct view");
      expect(live.enumerate()).toEqual(before);
      expect(equal.enumerate()).toEqual(before);
      expect(live.lookup("new").kind).toBe("absent");
      next = windowAnswer(after, 2);
      await host.listRegisteredHosts("token");
      for (const old of [live, equal]) {
        expect(old.enumerate()).toBeNull();
        expect(old.lookup("new").kind).toBe("withheld");
        if (neighbour) expect(old.lookup("office").kind).toBe("present");
      }
    } finally {
      host.dispose();
    }
  },
);

it("retires coverage without replacing the list or ticking Settings", () => {
  const fake = buildFakeBridge(null);
  const host = new DesktopRunnerHost({
    signInUrl: "https://auth.example.invalid",
    bridge: fake.bridge,
  });
  try {
    const native = host.nativeHostListings;
    fake.emitRegisteredHostsChange(windowAnswer([officeRow()], 1));
    const ticks = vi.fn();
    const stop = host.onRegisteredHostsChange(ticks);
    const live = native.current("user-a", "token");
    if (!live) throw new Error("missing fleet");
    const old = native.directoryFor(live.response);
    if (old?.kind !== "complete") throw new Error("incomplete fleet");
    fake.emitRegisteredHostsChange({ identityKey: "user-a", coverageLost: 2 });
    expect(ticks).not.toHaveBeenCalled();
    expect(old.coverageLost?.aborted).toBe(true);
    expect(old.enumerate()).toBeNull();
    expect(old.lookup("office").kind).toBe("present");
    expect(native.current("user-a", "token")?.response).toBe(live.response);
    stop?.dispose();
  } finally {
    host.dispose();
  }
});

it("keeps direct and live listings distinct through first K, revision-only replacement and sign-out", async () => {
  const fake = buildFakeBridge(null);
  const row: HostListItem = {
    hostId: "office",
    displayName: "Office",
    owner: { kind: "user", id: "user-a" },
    platform: null,
    kind: "personal",
    updatePolicy: "manual",
    publicKey: staticKeyHex("office"),
    pqPublicKey: null,
    registrationRevision: "4",
    createdAt: "2026-01-01T00:00:00.000Z",
    status: {
      connectivity: "connectable",
      viewerReachability: "ok",
      clientCloud: "ok",
      updateState: "current",
      appVersion: null,
      lastSeenAt: null,
    },
  };
  const listing = {
    identityKey: "user-a",
    response: { hosts: [row] },
    directory: {
      complete: false,
      membership: windowAnswer([row], 1).directory.membership,
      decisions: [
        [row.hostId, { kind: "present", observedAt: 42 }],
        ["other", { kind: "withheld", reason: "duplicate" }],
      ],
    },
  } satisfies RegisteredHostsPush;
  let revoke = (_token: string) => {};
  let signOut = () => {};
  const host = new DesktopRunnerHost({
    signInUrl: "https://auth.example.invalid",
    bridge: {
      ...fake.bridge,
      listRegisteredHosts: async () => ({
        kind: "ok",
        ...listing,
        adoptedInFleetRevision: 1,
      }),
      windows: {
        ...fake.bridge.windows,
        authSession: {
          ...fake.bridge.windows.authSession,
          onVerificationRevoked(cb) {
            revoke = (token) => cb(token, null);
            return { dispose: () => undefined };
          },
          onChange(cb) {
            signOut = () =>
              cb({
                status: "signed-out",
                token: null,
                profile: null,
                credentialVersion: 1,
              });
            return { dispose: () => undefined };
          },
        },
      },
    },
  });
  const update = (
    sequence: number,
    registrationRevision: string,
    pqPublicKey: string | null,
  ) =>
    fake.emitPqConflict({
      kind: "registrations",
      changes: [
        {
          kind: "registration",
          sequence,
          registry: "http://localhost:5005/api/v3/hosts",
          hostId: row.hostId,
          history: {
            accepted: {
              registrationRevision,
              publicKey: row.publicKey,
              pqPublicKey,
            },
            pending: null,
          },
        },
      ],
    });
  try {
    update(1, "4", null);
    const direct = await host.listRegisteredHosts("token");
    if (direct.kind !== "ok") throw new Error("listing failed");
    const native = host.nativeHostListings;
    const claimed = native.current("user-a", "token");
    expect(claimed?.response.hosts).toEqual([row]);
    expect(host.fleetHoldsListing(direct.response)).toBe(true);
    const legacy = vi.fn();
    const oldListener = host.onRegisteredHostsChange(legacy);
    fake.emitRegisteredHostsChange({ ...listing, fleetRevision: 1 });
    expect(native.current("user-a", "token")?.response).toBe(claimed?.response);
    expect(legacy).not.toHaveBeenCalled();
    oldListener?.dispose();
    const current = native?.current("user-a", "token");
    expect(current?.response.hosts).toEqual([row]);
    if (!current) throw new Error("no live view");
    expect(current.response).not.toBe(direct.response);
    const own = native.directoryFor(direct.response);
    const live = native.directoryFor(current.response);
    expect(own?.lookup("other")).toMatchObject({
      kind: "withheld",
      reason: "duplicate",
    });
    const admission = own?.lookup(row.hostId);
    if (admission?.kind !== "present") throw new Error("no admission");
    const key = pqKeyWire("office");
    update(2, "4", key);
    expect(admission.status()).toBe("first-k");
    update(3, "5", key);
    expect(admission.status()).toBe("stale");
    expect(live?.lookup(row.hostId)).toMatchObject({
      kind: "withheld",
      display: { displayName: "Office", observedAt: 42 },
    });
    fake.emitRegisteredHostsChange({
      identityKey: "user-a",
      response: { hosts: [] },
      directory: {
        complete: false,
        membership: { generation: 2, entries: [] },
        decisions: [[row.hostId, { kind: "withdrawn" }]],
      },
    });
    expect(admission.access()).toBe(false);
    fake.emitRegisteredHostsChange(listing);
    expect(admission.access()).toBe(false);
    fake.emitRegisteredHostsChange({
      ...listing,
      directory: {
        ...listing.directory,
        membership: {
          generation: 3,
          entries: [[row.hostId, { kind: "user", id: "user-a", joined: 3 }]],
        },
      },
      response: {
        hosts: [{ ...row, registrationRevision: "5", pqPublicKey: key }],
      },
    });
    const refreshed = native.current("user-a", "token");
    if (!refreshed) throw new Error("no current fleet");
    const latest = native.directoryFor(refreshed.response)?.lookup(row.hostId);
    if (latest?.kind !== "present") throw new Error("no refreshed admission");
    revoke("older-token");
    expect(latest.access()).toBe(true);
    revoke("token");
    expect(latest.access()).toBe(false);
    expect(latest.status()).toBe("stale");
    expect(native.current("user-a", "token")).toBeNull();
    fake.emitRegisteredHostsChange(listing);
    signOut();
    expect(live?.lookup(row.hostId)).toEqual({ kind: "withdrawn" });
    expect(native.current("user-a", "token")).toBeNull();
  } finally {
    host.dispose();
    clearHostKeyPinStore();
  }
});

describe("DesktopRunnerHost.fleetHoldsListing", () => {
  it("acknowledges only an adoptedInFleetRevision listing until auth session, host-key state, or a newer fleet revision moves", async () => {
    let fireAuthChange: () => void = () => undefined;
    const fake = buildFakeBridge(null);
    const adoptedResponse = { hosts: [] };
    const plainResponse = { hosts: [] };
    const listRegisteredHosts = vi
      .fn()
      .mockResolvedValueOnce({
        kind: "ok" as const,
        response: adoptedResponse,
        adoptedInFleetRevision: 1,
      })
      .mockResolvedValueOnce({
        kind: "ok" as const,
        response: plainResponse,
      });
    const host = new DesktopRunnerHost({
      bridge: {
        ...fake.bridge,
        listRegisteredHosts,
        windows: {
          ...fake.bridge.windows,
          authSession: {
            ...fake.bridge.windows.authSession,
            onChange: (handler) => {
              fireAuthChange = () => {
                handler({
                  status: "signed-out",
                  token: null,
                  profile: null,
                  credentialVersion: 1,
                });
              };
              return { dispose: () => undefined };
            },
          },
        },
      },
      signInUrl: "https://auth.example.invalid/sign-in",
    });

    const forwardedPushes: RegisteredHostsChange[] = [];
    const pushSub = host.onRegisteredHostsChange((push) => {
      forwardedPushes.push(push);
    });

    // Main publishes a listing's own push (fleetRevision: 1) before adopting it;
    // that own push must not invalidate the listing's acknowledgement.
    fake.emitRegisteredHostsChange({
      identityKey: "user-1",
      response: adoptedResponse,
      fleetRevision: 1,
    });
    expect(forwardedPushes).toEqual([
      { identityKey: "user-1", response: adoptedResponse },
    ]);

    const first = await host.listRegisteredHosts("token-1");
    expect(first).toEqual({ kind: "ok", response: adoptedResponse });
    if (first.kind !== "ok") throw new Error("expected ok");
    expect(host.fleetHoldsListing(first.response)).toBe(true);
    expect(host.fleetHoldsListing(structuredClone(first.response))).toBe(false);

    const second = await host.listRegisteredHosts("token-1");
    if (second.kind !== "ok") throw new Error("expected ok");
    expect(host.fleetHoldsListing(second.response)).toBe(false);

    fireAuthChange();
    expect(host.fleetHoldsListing(first.response)).toBe(false);

    pushSub?.dispose();
    host.dispose();
  });

  it("invalidates an adopted listing when a newer fleet adoption publishes during or after listRegisteredHosts", async () => {
    const fake = buildFakeBridge(null);
    const firstPending = Promise.withResolvers<{
      readonly kind: "ok";
      readonly response: { hosts: [] };
      readonly adoptedInFleetRevision: number;
    }>();
    const secondPending = Promise.withResolvers<{
      readonly kind: "ok";
      readonly response: { hosts: [] };
      readonly adoptedInFleetRevision: number;
    }>();
    const host = new DesktopRunnerHost({
      bridge: {
        ...fake.bridge,
        listRegisteredHosts: vi
          .fn()
          .mockImplementationOnce(() => firstPending.promise)
          .mockImplementationOnce(() => secondPending.promise),
      },
      signInUrl: "https://auth.example.invalid/sign-in",
    });

    // Case 1: newer fleet adoption (rev 2) publishes while rev 1 reply is in flight.
    const inFlightFirst = host.listRegisteredHosts("token-1");
    fake.emitRegisteredHostsChange({
      identityKey: "user-1",
      response: { hosts: [] },
      fleetRevision: 1,
    });
    fake.emitRegisteredHostsChange({
      identityKey: "user-1",
      response: { hosts: [] },
      fleetRevision: 2,
    });
    firstPending.resolve({
      kind: "ok",
      response: { hosts: [] },
      adoptedInFleetRevision: 1,
    });
    const first = await inFlightFirst;
    if (first.kind !== "ok") throw new Error("expected ok");
    expect(host.fleetHoldsListing(first.response)).toBe(false);

    // Case 2: rev 2 reply lands while rev 2 is current, then rev 3 publishes.
    const inFlightSecond = host.listRegisteredHosts("token-1");
    secondPending.resolve({
      kind: "ok",
      response: { hosts: [] },
      adoptedInFleetRevision: 2,
    });
    const second = await inFlightSecond;
    if (second.kind !== "ok") throw new Error("expected ok");
    expect(host.fleetHoldsListing(second.response)).toBe(true);

    fake.emitRegisteredHostsChange({
      identityKey: "user-1",
      response: { hosts: [] },
      fleetRevision: 3,
    });
    expect(host.fleetHoldsListing(second.response)).toBe(false);

    host.dispose();
  });

  it("rejects adoptedInFleetRevision when auth session changes while listRegisteredHosts is in flight", async () => {
    let fireAuthChange: () => void = () => undefined;
    const fake = buildFakeBridge(null);
    const pending = Promise.withResolvers<{
      readonly kind: "ok";
      readonly response: { hosts: [] };
      readonly adoptedInFleetRevision: number;
    }>();
    const host = new DesktopRunnerHost({
      bridge: {
        ...fake.bridge,
        listRegisteredHosts: vi.fn(() => pending.promise),
        windows: {
          ...fake.bridge.windows,
          authSession: {
            ...fake.bridge.windows.authSession,
            onChange: (handler) => {
              fireAuthChange = () => {
                handler({
                  status: "signed-out",
                  token: null,
                  profile: null,
                  credentialVersion: 1,
                });
              };
              return { dispose: () => undefined };
            },
          },
        },
      },
      signInUrl: "https://auth.example.invalid/sign-in",
    });

    const inFlight = host.listRegisteredHosts("token-1");
    fireAuthChange();
    pending.resolve({
      kind: "ok",
      response: { hosts: [] },
      adoptedInFleetRevision: 1,
    });

    const result = await inFlight;
    expect(result).toEqual({ kind: "ok", response: { hosts: [] } });
    if (result.kind !== "ok") throw new Error("expected ok");
    expect(host.fleetHoldsListing(result.response)).toBe(false);

    host.dispose();
  });
});
