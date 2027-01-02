import { HOST_REGISTRATION_INCLUDE } from "@traycer/protocol/framework/host-registration";
import { registration } from "@traycer-clients/shared/host-client/host-registration";
import { directoryRegistrationStore } from "@traycer-clients/shared/host-client/host-key-pin";
import { hostRegistryUrl } from "@traycer-clients/shared/host-client/remote-fetcher";
import { appLogger } from "@/lib/logger";
import { buildHostScopeOptions } from "@/components/settings/host-scope/host-scope-model";
import { isMobileApp, setMobileApp } from "@/lib/mobile-app";
import { dialableHostEndpoint } from "@/lib/host/transport-key";
import {
  installSavedHosts,
  readRememberedHosts,
  rememberHosts,
} from "@/lib/host/remembered-hosts";
import { rememberedHostsKey } from "@/lib/persist";
import { assertListReadEquivalence } from "@traycer/protocol/common/__tests__/list-check-equivalence";
import {
  CHECK_BODY_BYTES,
  LIST_CHECK_HEADER,
  LIST_CHECK_ROUTES,
  PHONE_BASE_TOTAL_BYTES,
  canonicalJsonStringify,
  listAnswerDigest,
  listRowTag,
} from "@traycer/protocol/common/list-check";
import {
  fetchRegisteredHostsViaHttp,
  isRemoteHostDirectoryEntry,
} from "@traycer-clients/shared/host-client/remote-fetcher";
import { readCheckedSandboxList } from "@/hooks/sandboxes/checked-sandbox-list";
import { sandboxSummaryFixture } from "@/hooks/sandboxes/__tests__/sandbox-fixtures";
import { manualRedirectFetch } from "../src/manual-redirect-fetch";
import { nativeRequest } from "../src/native-environment-transport";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
  type Mock,
} from "vitest";
import { unsignedJwt } from "@traycer-clients/shared/test-fixtures/unsigned-jwt";
import type { HttpOptions, PluginListenerHandle } from "@capacitor/core";
import type {
  HostPageViewBridge,
  HostPageViewSupport,
} from "@traycer-clients/shared/platform/host-page-view";
import type {
  HostConnectivity,
  HostListItem,
} from "@traycer/protocol/host/host-status";
import type {
  DeviceFlowResult,
  StoredCredentials,
  SystemSuspendCause,
  TokenStoreChange,
} from "@traycer-clients/shared/platform/runner-host";
import { createAuthenticatedUserFixture } from "@traycer-clients/shared/test-fixtures/authenticated-user";
import {
  ENVIRONMENT_PROVIDERS_RESULT,
  ENVIRONMENT_SECRETS_ANSWERS,
  environmentProvidersFetch,
} from "@traycer-clients/shared/test-fixtures/environment-providers-answers";
import {
  AUTH_ERROR_STORE_UNAVAILABLE,
  AuthService,
} from "@/lib/auth/auth-service";
import type { FleetHostRow } from "@traycer-clients/shared/host-client/in-page-runner-host";
import {
  MobileRunnerHost,
  type MobileRunnerHostOptions,
} from "../src/mobile-runner-host";
import { MobileConnectorReturns } from "../src/connector-returns";
import {
  CONNECTOR_RETURN_CONFIG,
  CONNECTOR_RETURN_SCHEME,
  connectorReturnDelivery,
  connectorReturnUrl,
} from "./connector-return-fixtures";
import { createAuthBoundHostDirectory } from "@/lib/host/auth-bound-host-directory";
import type { HostDirectoryService } from "@/lib/host/host-directory-service";
import { mountTestSelectionAuthority } from "@/lib/host/test-support/selection-authority-fixture";
import { useAuthStore } from "@/stores/auth/auth-store";
import { MobileSandboxArtifacts } from "../src/sandbox-artifacts-plugin";
import {
  retiredMobilePreferredHostKeyPrefix,
  scopedPersistKey,
} from "@/lib/persist/keys";
import { clearAllPersistedStores } from "@/lib/persist/wipe";
import { deleteConfigurationMcpServer } from "@traycer-clients/shared/environment/configuration-settings";
import {
  acceptHostPqKeyForDial,
  clearHostKeyPinStore,
} from "@traycer-clients/shared/host-client/host-key-pin";
import {
  POOL_HOST_ID,
  type HostDirectoryEntry,
} from "@traycer-clients/shared/host-client/host-directory";
import {
  fleetConfirmsHostAbsent,
  SELECTION_AUTHORITY_CONTRACT_VERSION,
} from "@traycer-clients/shared/host-selection/selection-authority-contract";
import { silentAuthorityLog } from "@traycer-clients/shared/host-selection/selection-authority-engine";
import { SelectionEvidenceKernel } from "@traycer-clients/shared/host-selection/selection-evidence-kernel";
import type { HostListFetchResult } from "@traycer-clients/shared/host-client/remote-fetcher";
import {
  createDevHostRegistryMemory,
  fleetRowsOf,
  readDevHostDiscovery,
  type DevHostRegistrySource,
} from "@traycer-clients/shared/host-client/dev-host-discovery";
import {
  pqKeyWire,
  staticKeyHex,
} from "@traycer-clients/shared/test-fixtures/pq-public-keys";
import {
  MobileVoiceAudio,
  type MicrophonePermissionState,
  type VoiceAudioPluginSlice,
} from "../src/voice-audio";
import {
  MobileAuthSheet,
  type AppUrlOpenSlice,
  type AuthSessionOpenResult,
  type AuthSessionPluginSlice,
} from "../src/auth-sheet";
import {
  MobilePushRegistration,
  type CapacitorPushPermissionState,
  type PushNotificationAction,
  type PushNotificationsPluginSlice,
  type PushRegistrationError,
  type PushRegistrationToken,
} from "../src/push-registration";
import type { PushBindingPluginSlice } from "../src/push-binding";

// Clear local app state ends in a page reload, which jsdom does not implement.
vi.mock("@/lib/windows/browser-unload-protection", () => ({
  reloadRendererWindow: () => {},
}));

const nativeMocks = vi.hoisted(() => ({
  browserOpen: vi.fn(),
  canOpenUrl: vi.fn(),
  httpRequests: new Array<HttpOptions>(),
  httpAnswers: new Array<{
    readonly status: number;
    readonly data: unknown;
    readonly headers?: Record<string, string>;
  }>(),
  storageKeys: vi.fn(),
  storageGet: vi.fn(),
  storageSet: vi.fn(),
  storageRemove: vi.fn(),
  storage: new Map<string, string>(),
}));

/**
 * The App/Network plugin event bridges, faked at the package boundary like
 * every other plugin here. Handlers are captured so a test can play the
 * NATIVE side of an edge (app-state change, network-path change) directly -
 * the web implementations of these plugins would otherwise re-derive their
 * events from the same jsdom document and make the dedupe untestable.
 */
const capacitorEventMocks = vi.hoisted(() => ({
  platform: "ios",
  native: true,
  pauseListeners: new Array<() => void>(),
  resumeListeners: new Array<() => void>(),
  appStateListeners: new Array<(state: { isActive: boolean }) => void>(),
  /** When true, `App.addListener` rejects - the no-bridge dev/web shape. */
  rejectAppListeners: false,
  /** Event names whose `App.addListener` registration rejects (partial-pair). */
  rejectAppListenerEvents: new Set<string>(),
  /** Event names whose registration parks until `releaseHeldAppRegistration`. */
  holdAppListenerEvents: new Set<string>(),
  heldAppRegistrations: new Map<string, { reject: (error: Error) => void }>(),
  releaseHeldAppRegistrationWithError: (event: string) => {
    const held = capacitorEventMocks.heldAppRegistrations.get(event);
    if (held !== undefined) {
      capacitorEventMocks.heldAppRegistrations.delete(event);
      held.reject(new Error("no plugin bridge"));
    }
  },
  appHandleRemoveMode: "immediate" as "immediate" | "held" | "reject",
  pendingAppHandleRemovals: new Array<() => void>(),
  releaseAppHandleRemovals: () => {
    for (const release of capacitorEventMocks.pendingAppHandleRemovals.splice(
      0,
    )) {
      release();
    }
  },
  networkListeners: new Array<
    (status: { connected: boolean; connectionType: string }) => void
  >(),
  networkStatus: { connected: true, connectionType: "wifi" },
  /**
   * Per-call `getStatus()` answers, consumed in order; when empty,
   * `networkStatus` answers. Lets a test give the read-listen-read bootstrap
   * DIFFERENT before/after snapshots (the unobservable-gap transition).
   */
  networkStatusQueue: new Array<{
    connected: boolean;
    connectionType: string;
  }>(),
  holdNetworkSeed: false,
  /** Per-call `getStatus()` rejection flags, consumed in order. */
  networkStatusFailQueue: new Array<boolean>(),
  rejectNetworkListener: false,
  pendingSeedReleases: new Array<() => void>(),
  /** Resolves ONE parked `getStatus()` in call order (value captured at call). */
  releaseNextSeed: () => {
    const release = capacitorEventMocks.pendingSeedReleases.shift();
    if (release !== undefined) {
      release();
    }
  },
  releaseNetworkSeed: () => {
    capacitorEventMocks.holdNetworkSeed = false;
    for (const release of capacitorEventMocks.pendingSeedReleases.splice(0)) {
      release();
    }
  },
}));

vi.mock("@capacitor/core", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@capacitor/core")>();
  return {
    ...actual,
    CapacitorHttp: {
      ...actual.CapacitorHttp,
      request: async (options: HttpOptions) => {
        nativeMocks.httpRequests.push(options);
        const answer = nativeMocks.httpAnswers.shift();
        return {
          status: answer?.status ?? 302,
          data: answer?.data ?? "",
          headers: answer?.headers ?? {},
          url: options.url,
        };
      },
    },
    Capacitor: {
      ...actual.Capacitor,
      getPlatform: () => capacitorEventMocks.platform,
      isNativePlatform: () => capacitorEventMocks.native,
    },
  };
});

vi.mock("@capacitor/app", () => ({
  App: {
    addListener: (
      event: string,
      handler: ((state: { isActive: boolean }) => void) | (() => void),
    ) => {
      if (
        capacitorEventMocks.rejectAppListeners ||
        capacitorEventMocks.rejectAppListenerEvents.has(event)
      ) {
        return Promise.reject(new Error("no plugin bridge"));
      }
      if (capacitorEventMocks.holdAppListenerEvents.has(event)) {
        return new Promise((_resolve, reject) => {
          capacitorEventMocks.heldAppRegistrations.set(event, { reject });
        });
      }
      if (event === "pause") {
        capacitorEventMocks.pauseListeners.push(handler as () => void);
      } else if (event === "resume") {
        capacitorEventMocks.resumeListeners.push(handler as () => void);
      } else if (event === "appStateChange") {
        capacitorEventMocks.appStateListeners.push(
          handler as (state: { isActive: boolean }) => void,
        );
      }
      return Promise.resolve({
        remove: () => {
          if (capacitorEventMocks.appHandleRemoveMode === "reject") {
            return Promise.reject(new Error("remove failed"));
          }
          if (capacitorEventMocks.appHandleRemoveMode === "held") {
            return new Promise<void>((resolve) => {
              capacitorEventMocks.pendingAppHandleRemovals.push(resolve);
            });
          }
          return Promise.resolve();
        },
      });
    },
  },
}));

vi.mock("@capacitor/network", () => ({
  Network: {
    getStatus: () => {
      // The VALUE is captured at CALL time (native reads snapshot on entry);
      // holding defers only the promise resolution. This is what lets a test
      // model a snapshot that races the event stream: captured before a
      // newer callback, resolved after it.
      const shouldFail = capacitorEventMocks.networkStatusFailQueue.shift();
      if (shouldFail === true) {
        return Promise.reject(new Error("status read failed"));
      }
      const value =
        capacitorEventMocks.networkStatusQueue.shift() ??
        capacitorEventMocks.networkStatus;
      if (!capacitorEventMocks.holdNetworkSeed) {
        return Promise.resolve(value);
      }
      return new Promise((resolve) => {
        capacitorEventMocks.pendingSeedReleases.push(() => {
          resolve(value);
        });
      });
    },
    addListener: (
      _event: string,
      handler: (status: { connected: boolean; connectionType: string }) => void,
    ) => {
      if (capacitorEventMocks.rejectNetworkListener) {
        return Promise.reject(new Error("listener registration failed"));
      }
      capacitorEventMocks.networkListeners.push(handler);
      return Promise.resolve({ remove: () => Promise.resolve() });
    },
  },
}));

function fireAppPause(): void {
  for (const handler of capacitorEventMocks.pauseListeners) {
    handler();
  }
}

function fireAppResume(): void {
  for (const handler of capacitorEventMocks.resumeListeners) {
    handler();
  }
}

function fireAppState(isActive: boolean): void {
  for (const handler of capacitorEventMocks.appStateListeners) {
    handler({ isActive });
  }
}

/**
 * Delivers a genuine network change: the mock's current-status truth moves
 * WITH the callback, so the watcher's confirmation read agrees with it. A
 * test modelling a STALE delivery (callback contradicted by current truth)
 * sets `networkStatus` itself and calls `fireNetworkCallbackOnly`.
 */
function fireNetworkStatus(status: {
  connected: boolean;
  connectionType: string;
}): void {
  capacitorEventMocks.networkStatus = status;
  fireNetworkCallbackOnly(status);
}

function fireNetworkCallbackOnly(status: {
  connected: boolean;
  connectionType: string;
}): void {
  for (const handler of capacitorEventMocks.networkListeners) {
    handler(status);
  }
}

vi.mock("@capacitor/app-launcher", () => ({
  AppLauncher: {
    openUrl: nativeMocks.browserOpen,
    canOpenUrl: nativeMocks.canOpenUrl,
  },
}));

vi.mock("capacitor-secure-storage-plugin", () => ({
  SecureStoragePlugin: {
    keys: nativeMocks.storageKeys,
    get: nativeMocks.storageGet,
    set: nativeMocks.storageSet,
    remove: nativeMocks.storageRemove,
  },
}));

const runnerOptions: MobileRunnerHostOptions = {
  signInUrl: "http://localhost:32352/sign-in",
  authnBaseUrl: "http://localhost:32350",
  hostLabel: "test-slot",
  relayBaseUrl: "ws://localhost:8787/attach",
  poolBaseUrl: "",
  webAppBaseUrl: null,
  serverBaseUrl: "http://localhost:5010",
  iapKey: null,
  iapAudience: "",
  fleetHostIds: null,
  savedHosts: null,
  // Push lifecycle is exercised in push-registration.test.ts; the host's
  // click sink with `null` is the dev-web no-op these tests always had.
  pushRegistration: null,
  openPushSettings: null,
  returnScheme: null,
  authSheet: null,
  linkCodeScanner: null,
  deviceDescriber: null,
  linkLoginDeepLinks: null,
  webhookLinks: null,
  connectorReturns: null,
  connectorAppLinks: null,
  connectorLinks: null,
  // The native save leg has its own suite (`file-save.test.ts`); `null` is
  // the dev-web answer, and keeps the plugin pair out of these tests.
  fileSave: null,
  // Dev-web flavoured, matching `fileSave` above: a browser tab honours an
  // image clipboard write.
  canCopyImages: true,
  // The Android back adapter has its own suite (`system-back.test.ts`);
  // `null` is every other platform's answer.
  systemBack: null,
  statusBarTap: null,
  haptics: null,
  deviceDictation: null,
  appBadge: null,
  hostPageView: null,
  deliveredNotifications: null,
  voiceAudio: null,
};

function runner(returnScheme: string | null): MobileRunnerHost {
  return runnerWithPage(returnScheme, null);
}

function runnerWithPage(
  returnScheme: string | null,
  hostPageView: HostPageViewBridge | null,
): MobileRunnerHost {
  return new MobileRunnerHost({ ...runnerOptions, returnScheme, hostPageView });
}

function notifyWhen(
  host: MobileRunnerHost,
  present: boolean,
): Promise<TokenStoreChange> {
  return new Promise((resolve) => {
    let dispose = (): void => undefined;
    dispose = host.tokenStore.subscribe((change: TokenStoreChange) => {
      if (change.present !== present) return;
      dispose();
      resolve(change);
    }).dispose;
  });
}

/**
 * Another read of this app settles what `row` says: for a computer listed
 * before, a second key it lacked or a newer registration.
 */
function anotherReadSettles(row: HostListItem): void {
  const value = registration(row);
  const store = directoryRegistrationStore();
  if (value === null || store === undefined)
    throw new Error("expected a row the registry could send");
  void store.settle(
    hostRegistryUrl(runnerOptions.authnBaseUrl),
    [{ hostId: row.hostId, value, minimum: null, current: () => true }],
    () => undefined,
    () => undefined,
    undefined,
  );
}

/** The second key this app has settled for a computer, if any. */
function settledKey(hostId: string): string | null {
  const store = directoryRegistrationStore();
  const registry = hostRegistryUrl(runnerOptions.authnBaseUrl);
  const held =
    store?.get(registry, hostId)?.accepted ?? store?.legacy(registry, hostId);
  return held?.pqPublicKey ?? null;
}

/**
 * Answers registry reads by who asked: a read of the fleet, of the directory,
 * or the one further read that settles two disagreeing ones.
 */
function answersByReader(answers: {
  readonly fleet: readonly (() => Response | Promise<Response>)[];
  readonly directory: readonly (() => Response | Promise<Response>)[];
  readonly settling: () => Response;
}) {
  const left = {
    fleet: [...answers.fleet],
    directory: [...answers.directory],
  };
  return vi.fn<typeof fetch>(async (_url, init) => {
    const label = new Headers(init?.headers).get("x-traycer-list-read") ?? "";
    const next = left[label.startsWith("phone-fleet") ? "fleet" : "directory"];
    return (next.shift() ?? answers.settling)();
  });
}

/** What the phone asks of the registry, registration numbers included. */
const HOSTS_QUERY = {
  include: `sandboxState,owner,pqKey,${HOST_REGISTRATION_INCLUDE}`,
};

const CREDENTIALS_KEY = "traycer.credentials";

function credentialsRecord(userId: string): StoredCredentials {
  return {
    token: `bearer-${userId}`,
    refreshToken: `refresh-${userId}`,
    savedAt: "2026-08-05T00:00:00.000Z",
    user: { id: userId, email: `${userId}@example.com`, name: userId },
  };
}

/** `SecureStoragePlugin.get` calls for the credentials item: each one a decrypt. */
function credentialsReads(): number {
  return nativeMocks.storageGet.mock.calls.filter(
    ([input]) => input.key === CREDENTIALS_KEY,
  ).length;
}

/**
 * The phone reads its credentials item once per process start, and the
 * sign-out watch, the selection identity seed and every writer share that one
 * read. This gates it: parked until released as signed out, or failed.
 */
function gateFirstCredentialsRead(
  seed: string,
  first: "hold" | "reject",
): { releaseSignedOut: () => void } {
  let gated = false;
  let finishHeldRead = (): void => {
    throw new Error("the credentials read was not held");
  };
  nativeMocks.storage.set(CREDENTIALS_KEY, seed);
  nativeMocks.storageGet.mockImplementation(
    async ({ key }: { readonly key: string }) => {
      if (key !== CREDENTIALS_KEY || gated) {
        return { value: nativeMocks.storage.get(key) ?? "" };
      }
      gated = true;
      if (first === "reject") {
        throw new Error("credentials unreadable");
      }
      return new Promise<{ readonly value: string }>((resolve) => {
        finishHeldRead = () => {
          resolve({ value: "" });
        };
      });
    },
  );
  return {
    releaseSignedOut: () => {
      finishHeldRead();
    },
  };
}

function runnerWithFleet(
  fleetHostIds: (
    stored: StoredCredentials | null,
  ) => Promise<readonly FleetHostRow[] | null>,
): MobileRunnerHost {
  return new MobileRunnerHost({ ...runnerOptions, fleetHostIds });
}

class FakePushPlugin implements PushNotificationsPluginSlice {
  permission: CapacitorPushPermissionState = "denied";
  afterRequest: CapacitorPushPermissionState = "granted";
  private registration: ((token: PushRegistrationToken) => void) | null = null;

  readonly checkPermissions = vi.fn(async () => ({ receive: this.permission }));
  readonly requestPermissions = vi.fn(async () => ({
    receive: this.afterRequest,
  }));
  readonly register = vi.fn(async (): Promise<void> => {});

  addListener(
    eventName: "registration",
    listener: (token: PushRegistrationToken) => void,
  ): Promise<PluginListenerHandle>;
  addListener(
    eventName: "registrationError",
    listener: (error: PushRegistrationError) => void,
  ): Promise<PluginListenerHandle>;
  addListener(
    eventName: "pushNotificationActionPerformed",
    listener: (action: PushNotificationAction) => void,
  ): Promise<PluginListenerHandle>;
  async addListener(
    eventName: string,
    listener:
      | ((token: PushRegistrationToken) => void)
      | ((error: PushRegistrationError) => void)
      | ((action: PushNotificationAction) => void),
  ): Promise<PluginListenerHandle> {
    if (eventName === "registration") {
      this.registration = listener as (token: PushRegistrationToken) => void;
    }
    return { remove: async () => {} };
  }

  emitRegistration(token: string): void {
    this.registration?.({ value: token });
  }
}

function phoneRunner(input: {
  readonly plugin: FakePushPlugin;
  /** `null` stands in for a platform with no OS settings page (dev web). */
  readonly openPushSettings: (() => Promise<void>) | null;
}): MobileRunnerHost {
  return runnerAround(
    new MobilePushRegistration({
      plugin: input.plugin,
      authnBaseUrl: "http://localhost:32350",
      platform: "ios",
      environment: "sandbox",
      registerToken: async () => ({ kind: "ok" }),
      removeToken: async () => ({ kind: "ok" }),
    }),
    input.openPushSettings,
  );
}

function runnerAround(
  pushRegistration: MobilePushRegistration,
  openPushSettings: (() => Promise<void>) | null,
): MobileRunnerHost {
  return new MobileRunnerHost({
    signInUrl: "http://localhost:32352/sign-in",
    authnBaseUrl: "http://localhost:32350",
    hostLabel: "test-slot",
    relayBaseUrl: "ws://localhost:8787/attach",
    poolBaseUrl: "",
    webAppBaseUrl: null,
    serverBaseUrl: "http://localhost:5010",
    iapKey: null,
    iapAudience: "",
    fleetHostIds: null,
    savedHosts: null,
    pushRegistration,
    openPushSettings,
    returnScheme: "traycer",
    authSheet: null,
    linkCodeScanner: null,
    deviceDescriber: null,
    linkLoginDeepLinks: null,
    webhookLinks: null,
    connectorReturns: null,
    connectorAppLinks: null,
    connectorLinks: null,
    fileSave: null,
    canCopyImages: true,
    systemBack: null,
    statusBarTap: null,
    haptics: null,
    deviceDictation: null,
    appBadge: null,
    hostPageView: null,
    deliveredNotifications: null,
    voiceAudio: null,
  });
}

/**
 * `MobileAuthSheet`'s two native-boundary slices, faked at the package
 * boundary like `FakePushPlugin` above - plain classes with `vi.fn` spies,
 * never touching real Capacitor. `MobileAuthSheet` itself is exercised for
 * real here (its own behavior has a dedicated suite in
 * `auth-sheet.test.ts`); this file only cares that `MobileRunnerHost` wires
 * it correctly.
 */
class FakeAuthSessionPlugin implements AuthSessionPluginSlice {
  readonly open = vi.fn(
    async (options: {
      readonly url: string;
      readonly callbackScheme: string;
    }): Promise<AuthSessionOpenResult> => {
      void options;
      return { outcome: "opened" };
    },
  );
  readonly close = vi.fn(async (): Promise<void> => {});
}

class FakeAppUrlOpenSlice implements AppUrlOpenSlice {
  private readonly listeners: Array<(event: { readonly url: string }) => void> =
    [];

  addListener(
    eventName: "appUrlOpen",
    listener: (event: { readonly url: string }) => void,
  ): Promise<PluginListenerHandle> {
    void eventName;
    this.listeners.push(listener);
    return Promise.resolve({ remove: () => Promise.resolve() });
  }

  /** Fires `appUrlOpen`, as the OS does for an app already running. */
  fire(url: string): void {
    for (const listener of [...this.listeners]) {
      listener({ url });
    }
  }
}

/** Lets a fire-and-forget promise chain (an `addListener` attach) settle. */
async function flushMicrotasks(): Promise<void> {
  await Promise.resolve();
  await Promise.resolve();
}

function runnerWithAuthSheet(
  authSheet: MobileAuthSheet | null,
): MobileRunnerHost {
  return new MobileRunnerHost({
    signInUrl: "http://localhost:32352/sign-in",
    authnBaseUrl: "http://localhost:32350",
    hostLabel: "test-slot",
    relayBaseUrl: "ws://localhost:8787/attach",
    poolBaseUrl: "",
    webAppBaseUrl: null,
    serverBaseUrl: "http://localhost:5010",
    iapKey: null,
    iapAudience: "",
    fleetHostIds: null,
    savedHosts: null,
    pushRegistration: null,
    openPushSettings: null,
    returnScheme: "traycer",
    authSheet,
    linkCodeScanner: null,
    deviceDescriber: null,
    linkLoginDeepLinks: null,
    webhookLinks: null,
    connectorReturns: null,
    connectorAppLinks: null,
    connectorLinks: null,
    fileSave: null,
    canCopyImages: true,
    systemBack: null,
    statusBarTap: null,
    haptics: null,
    deviceDictation: null,
    appBadge: null,
    hostPageView: null,
    deliveredNotifications: null,
    voiceAudio: null,
  });
}

interface FakeVoiceAudioPlugin extends VoiceAudioPluginSlice {
  readonly checkMicrophone: Mock<VoiceAudioPluginSlice["checkMicrophone"]>;
  readonly requestMicrophone: Mock<VoiceAudioPluginSlice["requestMicrophone"]>;
  readonly setLive: Mock<VoiceAudioPluginSlice["setLive"]>;
  readonly removeInterruptionListener: Mock<() => Promise<void>>;
  /** Resolves once the host's `addListener` registration has settled. */
  readonly interruptionRegistered: () => Promise<void>;
  fireInterrupted(): void;
}

function fakeVoiceAudioPlugin(
  permission: MicrophonePermissionState,
  promptAnswer: MicrophonePermissionState,
): FakeVoiceAudioPlugin {
  const listeners: Array<() => void> = [];
  let registration: Promise<PluginListenerHandle> | null = null;
  const removeInterruptionListener = vi.fn<() => Promise<void>>(() =>
    Promise.resolve(),
  );
  return {
    checkMicrophone: vi.fn<VoiceAudioPluginSlice["checkMicrophone"]>(() =>
      Promise.resolve({ state: permission }),
    ),
    requestMicrophone: vi.fn<VoiceAudioPluginSlice["requestMicrophone"]>(() =>
      Promise.resolve({ state: promptAnswer }),
    ),
    setLive: vi.fn<VoiceAudioPluginSlice["setLive"]>(() => Promise.resolve()),
    removeInterruptionListener,
    addListener: (_eventName, listener) => {
      listeners.push(listener);
      registration = Promise.resolve({ remove: removeInterruptionListener });
      return registration;
    },
    interruptionRegistered: async () => {
      await registration;
    },
    fireInterrupted: () => {
      for (const listener of listeners) {
        listener();
      }
    },
  };
}

function runnerWithVoiceAudio(voiceAudio: MobileVoiceAudio): MobileRunnerHost {
  return new MobileRunnerHost({
    signInUrl: "http://localhost:32352/sign-in",
    authnBaseUrl: "http://localhost:32350",
    hostLabel: "test-slot",
    relayBaseUrl: "ws://localhost:8787/attach",
    poolBaseUrl: "",
    webAppBaseUrl: null,
    serverBaseUrl: "http://localhost:5010",
    iapKey: null,
    iapAudience: "",
    fleetHostIds: null,
    savedHosts: null,
    pushRegistration: null,
    openPushSettings: null,
    returnScheme: null,
    authSheet: null,
    linkCodeScanner: null,
    deviceDescriber: null,
    linkLoginDeepLinks: null,
    webhookLinks: null,
    connectorReturns: null,
    connectorAppLinks: null,
    connectorLinks: null,
    fileSave: null,
    canCopyImages: true,
    systemBack: null,
    statusBarTap: null,
    haptics: null,
    deviceDictation: null,
    appBadge: null,
    hostPageView: null,
    deliveredNotifications: null,
    voiceAudio,
  });
}

const DEVICE_AUTHORIZE_RESPONSE = {
  device_code: "device-code",
  user_code: "ABCDE-FGHIJ",
  verification_uri: "https://app.traycer.test/device",
  verification_uri_complete:
    "https://app.traycer.test/device?user_code=ABCDE-FGHIJ",
  expires_in: 600,
  interval: 1,
};

describe("MobileRunnerHost", () => {
  afterEach(clearHostKeyPinStore);

  beforeEach(() => {
    vi.clearAllMocks();
    capacitorEventMocks.platform = "ios";
    capacitorEventMocks.native = true;
    capacitorEventMocks.rejectAppListeners = false;
    capacitorEventMocks.pauseListeners.length = 0;
    capacitorEventMocks.resumeListeners.length = 0;
    capacitorEventMocks.appStateListeners.length = 0;
    capacitorEventMocks.networkListeners.length = 0;
    capacitorEventMocks.networkStatus = {
      connected: true,
      connectionType: "wifi",
    };
    capacitorEventMocks.networkStatusQueue.length = 0;
    capacitorEventMocks.networkStatusFailQueue.length = 0;
    capacitorEventMocks.rejectNetworkListener = false;
    capacitorEventMocks.rejectAppListenerEvents.clear();
    capacitorEventMocks.holdAppListenerEvents.clear();
    capacitorEventMocks.heldAppRegistrations.clear();
    capacitorEventMocks.appHandleRemoveMode = "immediate";
    capacitorEventMocks.pendingAppHandleRemovals.length = 0;
    capacitorEventMocks.holdNetworkSeed = false;
    capacitorEventMocks.pendingSeedReleases.length = 0;
    nativeMocks.storage.clear();
    nativeMocks.httpRequests.length = 0;
    nativeMocks.httpAnswers.length = 0;
    nativeMocks.storageKeys.mockImplementation(async () => ({
      value: [...nativeMocks.storage.keys()],
    }));
    nativeMocks.storageGet.mockImplementation(
      async ({ key }: { readonly key: string }) => ({
        value: nativeMocks.storage.get(key) ?? "",
      }),
    );
    nativeMocks.storageSet.mockImplementation(
      async ({
        key,
        value,
      }: {
        readonly key: string;
        readonly value: string;
      }) => {
        nativeMocks.storage.set(key, value);
      },
    );
    nativeMocks.storageRemove.mockImplementation(
      async ({ key }: { readonly key: string }) => {
        nativeMocks.storage.delete(key);
      },
    );
    nativeMocks.browserOpen.mockResolvedValue(undefined);
  });

  it("writes computer passes to the secure store under its own key", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn<typeof fetch>(async (input) =>
        String(input).endsWith("/session-grant")
          ? Response.json({
              session_grant: "host-pass-1",
              session_grant_expires_in: 3600,
            })
          : Response.json({ hosts: [] }),
      ),
    );
    const host = runner(null);
    const access = unsignedJwt({ familyId: "mobile-family" });
    await host.tokenStore.signIn(
      { token: access, refreshToken: "refresh-token" },
      { id: "user-1", email: "user-1@example.com", name: "User 1" },
    );
    // The auth service binds the verified sign-in in the running app.
    host.hostTokens.bindSignIn(() => access);

    await expect(
      host.hostTokens.obtain("user-1", "host-1", false, {
        signal: null,
        owner: null,
      }),
    ).resolves.toMatchObject({ kind: "ok" });

    expect(nativeMocks.storageSet).toHaveBeenCalledWith(
      expect.objectContaining({ key: "traycer.host-tokens" }),
    );
  });

  it("sends phone account removal with an explicit JSON body and preserves refusal", async () => {
    const fetchMock = vi.fn(
      async () => new Response(JSON.stringify({}), { status: 404 }),
    );
    vi.stubGlobal("fetch", fetchMock);
    const host = runner(null);

    await expect(
      host.deregisterHostFromAccount("fake-bearer", "host-1"),
    ).resolves.toEqual({ kind: "not-found" });
    expect(fetchMock).toHaveBeenCalledWith(
      "http://localhost:32350/api/v3/hosts/host-1/deregister",
      expect.objectContaining({
        method: "POST",
        body: "{}",
        redirect: "manual",
        headers: expect.objectContaining({
          Authorization: "Bearer fake-bearer",
          "Content-Type": "application/json",
        }),
      }),
    );
  });

  it("sends environment and sandbox requests through the phone consumer", async () => {
    const host = runner(null);
    const sandboxFetch = vi.fn(
      async (_input: RequestInfo | URL, init: RequestInit | undefined) => {
        const path = String(_input);
        if (path.endsWith("/hosts?include=binding")) {
          return new Response(JSON.stringify({ hosts: [] }), { status: 200 });
        }
        if (path.endsWith("/api/sandboxes") && init?.method === "GET") {
          return new Response(JSON.stringify({ sandboxes: [] }), {
            status: 200,
          });
        }
        if (path.endsWith("/api/sandboxes")) {
          return new Response(
            JSON.stringify({
              code: "shape_not_offered",
              reason: "cpus-out-of-range",
            }),
            { status: 400 },
          );
        }
        return new Response(
          JSON.stringify({
            code: "sandbox_transition_conflict",
            reason: "transition-in-progress",
            message: "This sandbox is already changing.",
          }),
          { status: 409 },
        );
      },
    );
    vi.stubGlobal("fetch", sandboxFetch);

    nativeMocks.httpAnswers.push(
      { status: 200, data: { items: [] } },
      { status: 200, data: { deleted: true } },
    );
    const environmentOutcome = await deleteConfigurationMcpServer(
      {
        authnBaseUrl: "http://localhost:32350",
        bearer: { kind: "cloud", getBearerToken: () => "fake-bearer" },
        transport: host.environmentTransport,
        onOriginSignIn: () => true,
      },
      {
        environmentId: "env-1",
        serverId: "mcp-test-server",
      },
      null,
    );
    expect(environmentOutcome).toEqual({ outcome: "saved", reason: null });

    await host.listTeamComputers("fake-bearer", "env-1");
    const create = await host.createSandbox("fake-bearer", {
      os: "linux",
      cpus: 2,
      memoryMb: 4096,
      diskMb: null,
      region: null,
      displayName: "phone-test",
      idleMinutes: null,
      burst: true,
      createdByHostId: null,
      createdByAgentId: null,
      environmentId: null,
      destroyAfterRestingMinutes: null,
      createdByTaskId: null,
      clientRequestId: null,
    });
    expect(create.kind).toBe("refused");
    expect(create).toMatchObject({
      kind: "refused",
      status: 400,
      code: "shape_not_offered",
      reason: "cpus-out-of-range",
    });
    for (const verb of ["start", "stop", "resume"] as const) {
      await expect(
        host.runSandboxVerb("fake-bearer", "sbx_test", verb, null, 5_000),
      ).resolves.toMatchObject({
        kind: "refused",
        status: 409,
        code: "sandbox_transition_conflict",
        reason: "transition-in-progress",
        message: "This sandbox is already changing.",
      });
    }
    expect(nativeMocks.httpRequests[1]).toMatchObject({
      url: "http://localhost:32350/api/v3/environments/env-1/mcp-servers/mcp-test-server",
      method: "DELETE",
      data: {},
      headers: {
        Authorization: "Bearer fake-bearer",
        "Content-Type": "application/json",
      },
    });
    expect(
      sandboxFetch.mock.calls.map(([input, init]) => ({
        url: String(input),
        method: init?.method,
        body: init?.body,
      })),
    ).toEqual([
      {
        url: "http://localhost:32350/api/v3/environments/env-1/hosts?include=binding",
        method: "GET",
        body: undefined,
      },
      {
        url: "http://localhost:5010/api/sandboxes",
        method: "POST",
        body: expect.any(String),
      },
      ...(["start", "stop", "resume"] as const).map((verb) => ({
        url: `http://localhost:5010/api/sandboxes/sbx_test/${verb}`,
        method: "POST",
        body: "{}",
      })),
    ]);
    for (const [, init] of sandboxFetch.mock.calls.slice(1)) {
      expect(init?.headers).toMatchObject({
        Authorization: "Bearer fake-bearer",
        "Content-Type": "application/json",
      });
    }
    expect(JSON.parse(String(sandboxFetch.mock.calls[1]?.[1]?.body))).toEqual({
      os: "linux",
      cpus: 2,
      memoryMb: 4096,
      diskMb: null,
      region: null,
      displayName: "phone-test",
      idleMinutes: null,
      burst: true,
      createdByHostId: null,
      createdByAgentId: null,
      environmentId: null,
      destroyAfterRestingMinutes: null,
      createdByTaskId: null,
      clientRequestId: null,
    });
  });

  it("supports capacity waits and cancels a wake through the phone transport", async () => {
    const host = runner(null);
    const operationId = "550e8400-e29b-41d4-a716-446655440000";
    const sandboxFetch = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(new Response(null, { status: 202 }))
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ outcome: "cancelled" })),
      );
    vi.stubGlobal("fetch", sandboxFetch);

    expect(host.supportsCapacityWait()).toBe(true);
    await expect(
      host.runSandboxVerb(
        "fake-bearer",
        "sbx_test",
        "start",
        "send",
        5_000,
        true,
      ),
    ).resolves.toMatchObject({ kind: "ok", settled: false });
    await expect(
      host.cancelSandboxWake("fake-bearer", "sbx_test", operationId),
    ).resolves.toEqual({ kind: "ok" });

    expect(
      sandboxFetch.mock.calls.map(([input, init]) => ({
        url: String(input),
        method: init?.method,
        body: init?.body,
      })),
    ).toEqual([
      {
        url: "http://localhost:5010/api/sandboxes/sbx_test/start",
        method: "POST",
        body: JSON.stringify({ gesture: "send", waitForCapacity: true }),
      },
      {
        url: "http://localhost:5010/api/sandboxes/sbx_test/cancel-wake",
        method: "POST",
        body: JSON.stringify({ operationId }),
      },
    ]);
  });

  it.each(ENVIRONMENT_SECRETS_ANSWERS)(
    "counts an environment's providers from $server",
    async ({ secrets }) => {
      const fetchMock = vi.fn<typeof fetch>(environmentProvidersFetch(secrets));
      vi.stubGlobal("fetch", fetchMock);

      await expect(
        runner(null).getEnvironmentProviders("fake-bearer", "env-1"),
      ).resolves.toEqual(ENVIRONMENT_PROVIDERS_RESULT);
      expect(fetchMock.mock.calls.map(([input]) => input)).toEqual([
        "http://localhost:32350/api/v3/environments/env-1/secrets?omit=holders,removed",
        "http://localhost:32350/api/v3/environments/env-1/secrets/harness-connections",
      ]);
    },
  );

  it("sends force only for a manual suspend through the phone transport", async () => {
    const host = runner(null);
    const sandboxFetch = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(new Response(null, { status: 202 }))
      .mockResolvedValueOnce(new Response(null, { status: 202 }));
    vi.stubGlobal("fetch", sandboxFetch);

    await host.runSandboxVerb(
      "fake-bearer",
      "sbx_test",
      "suspend",
      null,
      5_000,
      false,
      true,
      true,
    );
    await host.runSandboxVerb(
      "fake-bearer",
      "sbx_test",
      "resume",
      null,
      5_000,
      false,
      true,
      true,
    );

    expect(
      sandboxFetch.mock.calls.map(([, init]) => JSON.parse(String(init?.body))),
    ).toEqual([
      { answerOnceRecorded: true, force: true },
      { answerOnceRecorded: true },
    ]);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("signs out from phone storage without a desktop acknowledgment", async () => {
    const host = runner(null);
    const service = new AuthService({ runnerHost: host });
    const user = createAuthenticatedUserFixture(undefined);
    const { id, email, name } = user.user;
    if (email === null || name === null) {
      throw new Error("The sign-out fixture requires a name and email.");
    }
    try {
      await host.tokenStore.signIn(
        { token: "mobile-a-token", refreshToken: "mobile-a-refresh" },
        { id, email, name },
      );
      vi.stubGlobal(
        "fetch",
        vi.fn<typeof fetch>(() =>
          Promise.resolve(
            new Response(JSON.stringify(user), {
              status: 200,
              headers: {
                "x-traycer-user-record-version": "2.0",
              },
            }),
          ),
        ),
      );
      await service.start();

      expect(service.getCurrentSessionSnapshot().token).toBe("mobile-a-token");
      await expect(service.signOut()).resolves.toBe(true);
      expect(service.getCurrentSessionSnapshot()).toMatchObject({
        status: "signed-out",
        token: null,
      });
      expect(await host.tokenStore.get()).toBeNull();
      expect(nativeMocks.storage.has("traycer.credentials")).toBe(false);
      expect(nativeMocks.storageRemove).toHaveBeenCalledWith({
        key: "traycer.credentials",
      });
    } finally {
      service.dispose();
    }
  });

  it("sends all sandbox setup build calls through the native request bridge", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(() => {
        throw new Error("sandbox setup must use native HTTP");
      }),
    );
    nativeMocks.httpAnswers.push(
      { status: 200, data: { builds: [] } },
      { status: 200, data: { text: "build log", before: null, detail: null } },
      { status: 200, data: { buildId: "build-new" } },
      { status: 200, data: { buildIds: ["build-new"] } },
      {
        status: 200,
        data: {
          os: "linux",
          turnOnCount: 7,
          approvalNumber: 3,
          versionId: "version-4",
        },
      },
      { status: 404, data: { code: "ROUTE_NOT_FOUND" } },
    );
    const host = runner("traycer");
    const approval = {
      os: "linux" as const,
      turnOnCount: 7,
      approvalNumber: 3,
    };

    await expect(
      host.listSandboxSetupBuilds("bearer", "env-1"),
    ).resolves.toEqual({
      kind: "ok",
      value: { builds: [] },
    });
    await expect(
      host.readSandboxSetupBuildLog(
        "bearer",
        "env-1",
        "build-1",
        "page/first+second",
      ),
    ).resolves.toEqual({
      kind: "ok",
      value: { text: "build log", before: null, detail: null },
    });
    await expect(
      host.rebuildSandboxSetup("bearer", "env-1", approval),
    ).resolves.toEqual({ kind: "ok", value: { buildId: "build-new" } });
    await expect(
      host.cancelSandboxSetupBuild("bearer", "env-1", approval),
    ).resolves.toEqual({ kind: "ok", value: { buildIds: ["build-new"] } });
    await expect(
      host.useSandboxSetupBuild("bearer", "env-1", "build-1", 7),
    ).resolves.toEqual({
      kind: "ok",
      value: { ...approval, versionId: "version-4" },
    });
    await expect(
      host.listSandboxSetupBuilds("bearer", "env-old"),
    ).resolves.toEqual({
      kind: "route-missing",
    });

    expect(
      nativeMocks.httpRequests.map(({ url, method, data }) => ({
        url,
        method,
        data,
      })),
    ).toEqual([
      {
        url: "http://localhost:5010/api/sandboxes/setup/environments/env-1/builds",
        method: "GET",
        data: undefined,
      },
      {
        url: "http://localhost:5010/api/sandboxes/setup/environments/env-1/builds/build-1/log?before=page%2Ffirst%2Bsecond",
        method: "GET",
        data: undefined,
      },
      {
        url: "http://localhost:5010/api/sandboxes/setup/environments/env-1/rebuild",
        method: "POST",
        data: approval,
      },
      {
        url: "http://localhost:5010/api/sandboxes/setup/environments/env-1/cancel",
        method: "POST",
        data: approval,
      },
      {
        url: "http://localhost:5010/api/sandboxes/setup/environments/env-1/builds/build-1/use",
        method: "POST",
        data: { turnOnCount: 7 },
      },
      {
        url: "http://localhost:5010/api/sandboxes/setup/environments/env-old/builds",
        method: "GET",
        data: undefined,
      },
    ]);
  });

  it("treats an absent secure-storage key as a signed-out session", async () => {
    const host = runner(null);

    await expect(host.tokenStore.get()).resolves.toBeNull();
    expect(nativeMocks.storageGet).not.toHaveBeenCalled();
  });

  it("persists and rotates the full credential record", async () => {
    const host = runner(null);
    const changes: unknown[] = [];
    host.tokenStore.subscribe((change) => changes.push(change));

    await host.tokenStore.signIn(
      { token: "access-token", refreshToken: "refresh-token" },
      { id: "user-1", email: "user@example.com", name: "User" },
    );

    await expect(host.tokenStore.get()).resolves.toMatchObject({
      token: "access-token",
      refreshToken: "refresh-token",
      savedAt: expect.any(String),
      user: { id: "user-1", email: "user@example.com", name: "User" },
    });

    vi.stubGlobal(
      "fetch",
      vi.fn<typeof fetch>().mockResolvedValue(
        Response.json({
          token: "rotated-access-token",
          refreshToken: "rotated-refresh-token",
        }),
      ),
    );

    await expect(
      host.tokenStore.rotate({
        userId: "user-1",
        token: "access-token",
      }),
    ).resolves.toMatchObject({
      outcome: "applied",
      pair: {
        token: "rotated-access-token",
        refreshToken: "rotated-refresh-token",
      },
    });
    expect(changes).toEqual([
      { present: true, userId: "user-1", revision: 1 },
      { present: true, userId: "user-1", revision: 2 },
    ]);
  });

  it("closes the host page when the token store signs out", async () => {
    let closed = 0;
    const support: HostPageViewSupport = { localhostSubdomains: true };
    const hostPageView: HostPageViewBridge = {
      support: async () => support,
      open: async () => "ended",
      close: async () => {
        closed += 1;
      },
    };
    const host = runnerWithPage(null, hostPageView);

    const signedIn = notifyWhen(host, true);
    await host.tokenStore.signIn(
      { token: "access-fixture", refreshToken: "refresh-fixture" },
      { id: "user-1", email: "user@example.com", name: "User" },
    );
    await signedIn;
    expect(closed).toBe(0);

    const signedOut = notifyWhen(host, false);
    await host.tokenStore.delete(undefined);
    await signedOut;
    expect(closed).toBe(1);
  });

  it("keeps the host page open for the same user and closes it when the user changes", async () => {
    let closed = 0;
    const hostPageView: HostPageViewBridge = {
      support: async () => ({ localhostSubdomains: true }),
      open: async () => "ended",
      close: async () => {
        closed += 1;
      },
    };
    const host = runnerWithPage(null, hostPageView);

    await host.tokenStore.signIn(
      { token: "access-user-1", refreshToken: "refresh-user-1" },
      { id: "user-1", email: "user-1@example.com", name: "User 1" },
    );
    await host.tokenStore.signIn(
      {
        token: "rotated-access-user-1",
        refreshToken: "rotated-refresh-user-1",
      },
      { id: "user-1", email: "user-1@example.com", name: "User 1" },
    );
    expect(closed).toBe(0);

    await host.tokenStore.signIn(
      { token: "access-user-2", refreshToken: "refresh-user-2" },
      { id: "user-2", email: "user-2@example.com", name: "User 2" },
    );
    expect(closed).toBe(1);
  });

  it("keeps the injected host page open when credential rotation succeeds", async () => {
    let closed = 0;
    const hostPageView: HostPageViewBridge = {
      support: async () => ({ localhostSubdomains: true }),
      open: async () => "ended",
      close: async () => {
        closed += 1;
      },
    };
    const host = runnerWithPage(null, hostPageView);

    await host.tokenStore.signIn(
      {
        token: "access-before-rotation",
        refreshToken: "refresh-before-rotation",
      },
      { id: "user-1", email: "user-1@example.com", name: "User 1" },
    );
    const fetchMock = vi.fn<typeof fetch>(async (input) =>
      String(input).includes("/api/v3/auth/refresh")
        ? Response.json({
            token: "access-after-rotation",
            refreshToken: "refresh-after-rotation",
          })
        : Response.json({ hosts: [] }),
    );
    vi.stubGlobal("fetch", fetchMock);

    await expect(
      host.tokenStore.rotate({
        userId: "user-1",
        token: "access-before-rotation",
      }),
    ).resolves.toMatchObject({
      outcome: "applied",
      pair: {
        token: "access-after-rotation",
        refreshToken: "refresh-after-rotation",
      },
    });
    await expect(host.tokenStore.get()).resolves.toMatchObject({
      token: "access-after-rotation",
      refreshToken: "refresh-after-rotation",
      user: { id: "user-1" },
    });
    expect(closed).toBe(0);
  });

  it("closes the host page when a write replaces the restored account", async () => {
    nativeMocks.storage.set(
      CREDENTIALS_KEY,
      JSON.stringify(credentialsRecord("restored-user")),
    );
    let closed = 0;
    const hostPageView: HostPageViewBridge = {
      support: async () => ({ localhostSubdomains: true }),
      open: async () => "ended",
      close: async () => {
        closed += 1;
      },
    };
    const host = runnerWithPage(null, hostPageView);

    await host.tokenStore.signIn(
      { token: "access-new-user", refreshToken: "refresh-new-user" },
      { id: "new-user", email: "new-user@example.com", name: "New User" },
    );

    expect(closed).toBe(1);
  });

  it("keeps the sign-in's user when the sign-in waits on a first stored read that resolves signed out", async () => {
    const gate = gateFirstCredentialsRead("{}", "hold");
    const host = runnerWithFleet(() => Promise.resolve([]));
    await vi.waitFor(() => {
      expect(credentialsReads()).toBe(1);
    });

    const signedIn = host.tokenStore.signIn(
      { token: "bearer-user-x", refreshToken: "refresh-user-x" },
      { id: "user-x", email: "user-x@example.com", name: "user-x" },
    );
    gate.releaseSignedOut();
    await signedIn;

    await vi.waitFor(() => {
      expect(host.selectionIdentity.current().identityKey).toBe("user-x");
    });
    expect(credentialsReads()).toBe(1);
  });

  it("leaves the selection identity unknown when the first stored read fails until resume reads it", async () => {
    const userId = "user-stored";
    gateFirstCredentialsRead(
      JSON.stringify(credentialsRecord(userId)),
      "reject",
    );
    const host = runnerWithFleet(() => Promise.resolve([]));

    await expect(host.tokenStore.get()).rejects.toThrow(
      "credentials unreadable",
    );
    await expect(host.tokenStore.get()).resolves.toMatchObject({
      user: { id: userId },
    });
    expect(credentialsReads()).toBe(2);
    expect(host.selectionIdentity.current().identityKey).toBeNull();

    fireAppPause();
    fireAppResume();
    await vi.waitFor(() => {
      expect(host.selectionIdentity.current().identityKey).toBe(userId);
    });
  });

  describe("reading the stored credentials", () => {
    const opened: AuthService[] = [];
    const fixture = createAuthenticatedUserFixture(undefined);

    beforeEach(() => {
      useAuthStore.getState().setSignedOutUnclassified();
    });

    afterEach(() => {
      for (const auth of opened.splice(0)) auth.dispose();
      useAuthStore.getState().setSignedOut();
    });

    function storedFixtureUser(): StoredCredentials {
      const { id, email, name } = fixture.user;
      if (email === null || name === null) {
        throw new Error("The fixture requires a name and email.");
      }
      return {
        token: "bearer-stored",
        refreshToken: "refresh-stored",
        savedAt: "2026-08-05T00:00:00.000Z",
        user: { id, email, name },
      };
    }

    function userRecord(): Response {
      return new Response(JSON.stringify(fixture), {
        status: 200,
        headers: { "x-traycer-user-record-version": "2.0" },
      });
    }

    function authService(host: MobileRunnerHost): AuthService {
      const auth = new AuthService({ runnerHost: host });
      opened.push(auth);
      return auth;
    }

    async function phoneLists() {
      const stored = storedFixtureUser();
      nativeMocks.storage.set(CREDENTIALS_KEY, JSON.stringify(stored));
      vi.stubGlobal(
        "fetch",
        vi.fn<typeof fetch>(async (input) =>
          String(input).includes("/api/v3/hosts")
            ? Response.json({ hosts: [] })
            : userRecord(),
        ),
      );
      const host = runner(null);
      const auth = authService(host);
      await auth.start();
      await host.refreshHostFleet();
      vi.stubGlobal("fetch", manualRedirectFetch(fetch, nativeRequest));
      let order = 0;
      const sandboxes = async () => {
        const session = auth.beginSandboxListQuery(stored.user.id);
        if (!session) throw new Error("Missing account query");
        const result = await readCheckedSandboxList(
          session,
          "chat-dock:timer",
          session.current,
          ++order,
        );
        if (!result || !session.current()) {
          result?.discard();
          return null;
        }
        result.commit();
        return result.response;
      };
      const hosts = async () => {
        const listing = await host.listRegisteredHosts(stored.token);
        if (listing.kind !== "ok") throw new Error("Missing directory");
        expect(host.fleetHoldsListing(listing.response)).toBe(true);
        return listing.response;
      };
      return { host, stored, hosts, sandboxes };
    }

    const listRows = {
      hosts: [
        registryRow("one", "offline", null),
        registryRow("two", "connectable", null),
      ].map((row) => ({
        ...row,
        owner: { kind: "user" as const, id: fixture.user.id },
      })),
      sandboxes: [
        sandboxSummaryFixture({ id: "first" }),
        sandboxSummaryFixture({ id: "second" }),
      ],
    };

    it.each(["hosts", "sandboxes"] as const)(
      "matches whole %s reads through the native bridge, including rollback",
      async (operation) => {
        const phone = await phoneLists();
        const query = operation === "hosts" ? HOSTS_QUERY : {};
        const hint = { [LIST_CHECK_HEADER]: operation + "/1" };
        const rows = listRows[operation];
        const original = { [operation]: rows };
        const changed = { ...rows[0], displayName: "Changed" };
        const edited = { [operation]: [rows[1], changed] };
        const digest = (data: object) =>
          listAnswerDigest(operation, query, data);
        const base = digest(original);
        const next = digest(edited);
        const observations = [
          { data: original, check: null },
          {
            data: original,
            check: { rev: 1, kind: "unchanged", base, digest: base },
          },
          {
            data: edited,
            check: {
              rev: 1,
              kind: "patch",
              base,
              digest: next,
              order: [1, changed],
            },
          },
          {
            data: original,
            check: {
              rev: 1,
              kind: "whole",
              base: next,
              digest: base,
              data: original,
            },
          },
          {
            data: edited,
            check: { rev: 1, kind: "patch", base, digest: next, order: [1, 0] },
            fallback: true,
          },
          { data: original, check: { status: 404 }, fallback: true, old: true },
          { data: original, check: null, old: true },
          { data: original, check: null },
          {
            data: original,
            check: { rev: 1, kind: "unchanged", base, digest: base },
          },
        ];
        let previous: object | null = null;
        await assertListReadEquivalence(
          observations,
          async ({ data }) => {
            nativeMocks.httpAnswers.push({ status: 200, data, headers: hint });
            const result =
              operation === "hosts"
                ? await fetchRegisteredHostsViaHttp(
                    runnerOptions.authnBaseUrl,
                    phone.stored.token,
                  )
                : await phone.host.listSandboxes(
                    phone.stored.token,
                    "phone-directory:focus",
                  );
            if (result.kind !== "ok") throw new Error("Ordinary read failed");
            expect(nativeMocks.httpRequests.at(-1)?.method).toBe("GET");
            return result.response;
          },
          async ({ data, check, fallback, old }) => {
            const start = nativeMocks.httpRequests.length;
            if (check)
              nativeMocks.httpAnswers.push({
                status: check.status ?? 200,
                data: check,
              });
            if (!check || fallback)
              nativeMocks.httpAnswers.push({
                status: 200,
                data,
                headers: old ? {} : hint,
              });
            const answer = await phone[operation]();
            expect(answer).not.toBe(previous);
            previous = answer;
            const sent = nativeMocks.httpRequests.slice(start);
            expect(sent.map((request) => request.method)).toEqual(
              fallback ? ["POST", "GET"] : [check ? "POST" : "GET"],
            );
            if (check) {
              expect(sent[0].disableRedirects).toBe(true);
              expect(new URL(sent[0].url).pathname).toBe(
                LIST_CHECK_ROUTES[operation],
              );
              const input =
                check.base === next || check.status === 404
                  ? [rows[1], changed]
                  : rows;
              const proof = canonicalJsonStringify({
                ...query,
                check: {
                  rev: 1,
                  base: digest({ [operation]: input }),
                  map: input
                    .map((row) => listRowTag(operation, query, row))
                    .join(""),
                },
              });
              expect(sent[0].data === proof).toBe(true);
              expect(
                new TextEncoder().encode(proof).length,
              ).toBeLessThanOrEqual(CHECK_BODY_BYTES);
            }
            return answer;
          },
        );
      },
    );

    it.each(["older first", "newer first"])(
      "keeps the newer directory and its hint during rollback (%s)",
      async (order) => {
        const phone = await phoneLists();
        const original = { hosts: listRows.hosts };
        nativeMocks.httpAnswers.push({
          status: 200,
          data: original,
          headers: { [LIST_CHECK_HEADER]: "hosts/1" },
        });
        await phone.hosts();
        const query = HOSTS_QUERY;
        const base = listAnswerDigest("hosts", query, original);
        const latest = { hosts: [listRows.hosts[1]] };
        const digest = listAnswerDigest("hosts", query, latest);
        const started = Promise.withResolvers<void>();
        const older = Promise.withResolvers<Response>();
        const newer = Promise.withResolvers<Response>();
        const second = Promise.withResolvers<void>();
        const transport = answersByReader({
          fleet: [
            () => {
              started.resolve();
              return older.promise;
            },
            () => Response.json({ hosts: [] }),
          ],
          directory: [
            () => {
              second.resolve();
              return newer.promise;
            },
          ],
          settling: () => Response.json(latest),
        });
        vi.stubGlobal("fetch", transport);
        const refresh = phone.host.refreshHostFleet();
        await started.promise;
        const listing = phone.host
          .listRegisteredHosts(phone.stored.token)
          .then((answer) => (answer.kind === "ok" ? answer.response : answer));
        await second.promise;
        const complete = () =>
          newer.resolve(
            Response.json({ rev: 1, kind: "patch", base, digest, order: [1] }),
          );
        if (order === "older first") {
          older.resolve(new Response(null, { status: 404 }));
          expect((await refresh).kind).toBe("published");
          expect(phone.host.selectionFleet.snapshot().registryComplete).toBe(
            false,
          );
          complete();
          expect(await listing).toEqual(latest);
        } else {
          complete();
          expect(await listing).toEqual(latest);
          older.resolve(new Response(null, { status: 404 }));
          expect((await refresh).kind).toBe("published");
        }
        await vi.waitFor(() =>
          expect(phone.host.selectionFleet.snapshot().registryHostIds).toEqual([
            "two",
          ]),
        );
        vi.stubGlobal("fetch", manualRedirectFetch(fetch, nativeRequest));
        nativeMocks.httpAnswers.push({ status: 200, data: latest });
        expect(await phone.hosts()).toEqual(latest);
      },
    );

    it.each([
      [404, 200],
      [404, 401],
      [404, 500],
      [200, 200], // Malformed check answer
      [401, null],
      [403, null],
      [500, null],
    ] as const)(
      "delivers a late directory %i (recovery %s) without replacing the newer fleet base",
      async (status, recovery) => {
        const phone = await phoneLists();
        const seed = { hosts: listRows.hosts };
        nativeMocks.httpAnswers.push({
          status: 200,
          data: seed,
          headers: { [LIST_CHECK_HEADER]: "hosts/1" },
        });
        await phone.hosts();
        const query = HOSTS_QUERY;
        const base = listAnswerDigest("hosts", query, seed);
        const latest = { hosts: [seed.hosts[1]] };
        const digest = listAnswerDigest("hosts", query, latest);
        const sent = Promise.withResolvers<void>();
        const reply = Promise.withResolvers<Response>();
        const transport = answersByReader({
          directory: [
            () => {
              sent.resolve();
              return reply.promise;
            },
            () => Response.json(seed, { status: recovery ?? 200 }),
          ],
          fleet: [
            () =>
              Response.json({
                rev: 1,
                kind: "patch",
                base,
                digest,
                order: [1],
              }),
          ],
          settling: () => Response.json(latest),
        });
        vi.stubGlobal("fetch", transport);
        const listing = phone.host.listRegisteredHosts(phone.stored.token);
        await sent.promise;
        expect(await phone.host.refreshHostFleet()).toEqual({
          kind: "published",
        });
        reply.resolve(new Response(null, { status }));
        const outcome = recovery ?? status;
        expect(await listing).toStrictEqual(
          outcome === 200
            ? { kind: "ok", response: latest }
            : outcome === 500
              ? { kind: "network-error" }
              : { kind: "unauthorized", status: outcome },
        );
        // The two reads disagree, so one further read settles the list.
        await vi.waitFor(() =>
          expect(phone.host.selectionFleet.snapshot().registryHostIds).toEqual([
            "two",
          ]),
        );
        expect(transport.mock.calls.map(([, init]) => init?.method)).toEqual(
          recovery ? ["POST", "POST", "GET", "GET"] : ["POST", "POST", "GET"],
        );
        vi.stubGlobal("fetch", manualRedirectFetch(fetch, nativeRequest));
        nativeMocks.httpAnswers.push(
          recovery === null
            ? {
                status: 200,
                data: { rev: 1, kind: "patch", base, digest, order: [1] },
              }
            : { status: 200, data: latest },
        );
        expect(await phone.hosts()).toStrictEqual(latest);
      },
    );

    it("does not repeat an in-flight directory recovery when a newer fleet publishes", async () => {
      const phone = await phoneLists();
      nativeMocks.httpAnswers.push({
        status: 200,
        data: { hosts: [] },
        headers: { [LIST_CHECK_HEADER]: "hosts/1" },
      });
      await phone.hosts();
      const sent = Promise.withResolvers<void>();
      const recovery = Promise.withResolvers<Response>();
      const transport = vi
        .fn<typeof fetch>()
        .mockResolvedValueOnce(new Response(null, { status: 404 }))
        .mockImplementationOnce(() => {
          sent.resolve();
          return recovery.promise;
        })
        .mockResolvedValueOnce(Response.json({ hosts: listRows.hosts }));
      vi.stubGlobal("fetch", transport);
      const listing = phone.host.listRegisteredHosts(phone.stored.token);
      await sent.promise;
      expect(await phone.host.refreshHostFleet()).toEqual({
        kind: "published",
      });
      recovery.resolve(new Response(null, { status: 403 }));
      expect(await listing).toEqual({ kind: "unauthorized", status: 403 });
      expect(transport.mock.calls.map(([, init]) => init?.method)).toEqual([
        "POST",
        "GET",
        "GET",
      ]);
    });

    it("keeps absent, null and pinned keys through a lastSeenAt-only patch", async () => {
      clearHostKeyPinStore();
      try {
        const phone = await phoneLists();
        const pinned = {
          ...listRows.hosts[1],
          hostId: "keyed",
          publicKey: staticKeyHex("phone-patch"),
          pqPublicKey: pqKeyWire("phone-patch"),
        };
        const seed = {
          hosts: [
            listRows.hosts[0],
            { ...listRows.hosts[1], pqPublicKey: null },
            pinned,
          ],
        };
        const changed = {
          ...pinned,
          status: { ...pinned.status, lastSeenAt: "2026-12-29T00:00:00.000Z" },
        };
        const latest = { hosts: [seed.hosts[0], seed.hosts[1], changed] };
        const query = HOSTS_QUERY;
        const base = listAnswerDigest("hosts", query, seed);
        const digest = listAnswerDigest("hosts", query, latest);
        nativeMocks.httpAnswers.push(
          {
            status: 200,
            data: seed,
            headers: { [LIST_CHECK_HEADER]: "hosts/1" },
          },
          {
            status: 200,
            data: {
              rev: 1,
              kind: "patch",
              base,
              digest,
              order: [0, 1, changed],
            },
          },
          {
            status: 200,
            data: { rev: 1, kind: "unchanged", base: digest, digest },
          },
        );
        await phone.hosts();
        expect(await phone.hosts()).toStrictEqual(latest);
        expect(await phone.hosts()).toStrictEqual(latest);
        expect(settledKey(pinned.hostId) === pinned.pqPublicKey).toBe(true);
        expect(
          nativeMocks.httpRequests.map((request) => request.method),
        ).toEqual(["GET", "POST", "POST"]);
      } finally {
        clearHostKeyPinStore();
      }
    });

    it("drops a fleet refresh before dispatch when an unhinted directory wins during credential lookup", async () => {
      const phone = await phoneLists();
      const lookup = Promise.withResolvers<StoredCredentials | null>();
      const get = vi
        .spyOn(phone.host.tokenStore, "get")
        .mockReturnValueOnce(lookup.promise);
      try {
        const refresh = phone.host.refreshHostFleet();
        nativeMocks.httpAnswers.push({
          status: 200,
          data: { hosts: listRows.hosts },
        });
        await phone.hosts();
        lookup.resolve(phone.stored);
        expect(await refresh).toEqual({ kind: "published" });
        expect(
          nativeMocks.httpRequests.map((request) => request.method),
        ).toEqual(["GET"]);
        expect(phone.host.selectionFleet.snapshot().registryHostIds).toEqual([
          "one",
          "two",
        ]);
      } finally {
        get.mockRestore();
      }
    });

    it.each(["ordinary", "hinted", "recovery", "patch"])(
      "never publishes a late %s fleet answer, and turns away a computer whose second key it carries",
      async (mode) => {
        clearHostKeyPinStore();
        try {
          const phone = await phoneLists();
          const row = {
            ...listRows.hosts[1],
            hostId: "late",
            publicKey: staticKeyHex("late"),
          };
          const pqPublicKey = pqKeyWire("late");
          const older = { hosts: [{ ...row, pqPublicKey }] };
          const newer = { hosts: [row, listRows.hosts[1]] };
          const digest = (data: object) =>
            listAnswerDigest("hosts", HOSTS_QUERY, data);
          const hint = { [LIST_CHECK_HEADER]: "hosts/1" };
          const sent = Promise.withResolvers<void>();
          const pending = Promise.withResolvers<Response>();
          const answer = (data: { hosts: HostListItem[] }) =>
            mode === "patch"
              ? Response.json({
                  rev: 1,
                  kind: "patch",
                  base: digest({ hosts: [] }),
                  digest: digest(data),
                  order: data.hosts,
                })
              : Response.json(data, {
                  headers: mode === "ordinary" ? {} : hint,
                });
          if (mode === "patch" || mode === "recovery") {
            nativeMocks.httpAnswers.push({
              status: 200,
              data: { hosts: [] },
              headers: hint,
            });
            await phone.hosts();
          }
          const transport = answersByReader({
            fleet: [
              ...(mode === "recovery"
                ? [() => new Response(null, { status: 404 })]
                : []),
              () => {
                sent.resolve();
                return pending.promise;
              },
            ],
            directory: [() => answer(newer)],
            settling: () => Response.json(newer),
          });
          vi.stubGlobal("fetch", transport);
          const refresh = phone.host.refreshHostFleet();
          await sent.promise;
          expect(
            await phone.host.listRegisteredHosts(phone.stored.token),
          ).toStrictEqual({ kind: "ok", response: newer });
          const published = phone.host.selectionFleet.snapshot();
          pending.resolve(answer(older));
          expect(await refresh).toEqual({ kind: "published" });
          expect(phone.host.selectionFleet.snapshot()).toEqual(published);
          expect(settledKey(row.hostId)).toBe(pqPublicKey);
          const after = await phone.host.listRegisteredHosts(
            phone.stored.token,
          );
          expect(after).toStrictEqual({
            kind: "ok",
            response: { hosts: [listRows.hosts[1]] },
          });
        } finally {
          clearHostKeyPinStore();
        }
      },
    );

    it.each([
      ["cold", '{"hosts":[]}', "published"],
      ["cold", "<html>proxy</html>", "unavailable"],
      ["cold", '{"hosts":null}', "unavailable"],
      ["cold", "500", "unavailable"],
      ["cold", "timeout", "unavailable"],
      ["recovery", '{"hosts":[]}', "published"],
      ["recovery", "500", "unavailable"],
      ["recovery", "timeout", "unavailable"],
      ["recovery", "<html>proxy</html>", "unavailable"],
      ["recovery", '{"hosts":null}', "unavailable"],
    ])(
      "reports the outcome of a superseded %s fleet GET returning %s",
      async (start, body, expected) => {
        const phone = await phoneLists();
        const pending = Promise.withResolvers<Response>();
        const sent = Promise.withResolvers<void>();
        const transport = vi.fn<typeof fetch>();
        if (start === "recovery") {
          nativeMocks.httpAnswers.push({
            status: 200,
            data: { hosts: [] },
            headers: { [LIST_CHECK_HEADER]: "hosts/1" },
          });
          await phone.hosts();
          transport.mockResolvedValueOnce(new Response(null, { status: 404 }));
        }
        transport
          .mockImplementationOnce(() => {
            sent.resolve();
            return pending.promise;
          })
          .mockResolvedValueOnce(Response.json({ hosts: listRows.hosts }));
        vi.stubGlobal("fetch", transport);
        const refresh = phone.host.refreshHostFleet();
        await sent.promise;
        await phone.hosts();
        const published = phone.host.selectionFleet.snapshot();
        if (body === "timeout")
          pending.reject(new DOMException("Timed out", "TimeoutError"));
        else
          pending.resolve(
            new Response(body, { status: body === "500" ? 500 : 200 }),
          );
        expect(await refresh).toEqual({ kind: expected });
        expect(phone.host.selectionFleet.snapshot()).toEqual(published);
        expect(transport.mock.calls.map(([, init]) => init?.method)).toEqual(
          start === "recovery" ? ["POST", "GET", "GET"] : ["GET", "GET"],
        );
      },
    );

    it.each(["rotate", "sign out"])(
      "retires both pending checks before late recovery on %s",
      async (change) => {
        const phone = await phoneLists();
        for (const operation of ["hosts", "sandboxes"] as const) {
          nativeMocks.httpAnswers.push({
            status: 200,
            data: { [operation]: [] },
            headers: { [LIST_CHECK_HEADER]: operation + "/1" },
          });
          await phone[operation]();
        }
        const started = Promise.withResolvers<void>();
        const answer = Promise.withResolvers<Response>();
        const sends: string[] = [];
        vi.stubGlobal(
          "fetch",
          vi.fn<typeof fetch>(async (url, init) => {
            if (
              !String(url).includes("/api/v3/hosts") &&
              !String(url).includes("/api/sandboxes")
            )
              return userRecord();
            sends.push(init?.method ?? "GET");
            if (sends.length === 2) started.resolve();
            if (init?.method === "POST") return answer.promise;
            return Response.json({ hosts: [] });
          }),
        );
        const fleet = phone.host.refreshHostFleet();
        const sandboxes = phone.sandboxes();
        await started.promise;
        if (change === "sign out")
          await phone.host.tokenStore.delete(phone.stored.token);
        else
          await phone.host.tokenStore.signIn(
            { token: "rotated", refreshToken: "rotated-refresh" },
            phone.stored.user,
          );
        answer.resolve(new Response(null, { status: 404 }));
        expect(await fleet).toEqual({ kind: "superseded" });
        expect(await sandboxes).toBeNull();
        expect(sends).toEqual(["POST", "POST"]);
        if (change === "rotate") {
          const listing = await phone.host.listRegisteredHosts("rotated");
          expect(listing.kind).toBe("ok");
          expect(sends.at(-1)).toBe("GET");
        }
      },
    );

    it("stays on ordinary reads when an older bridge returns no headers", async () => {
      const phone = await phoneLists();
      for (const operation of ["hosts", "sandboxes"] as const) {
        const data = { [operation]: [] };
        for (let i = 0; i < 2; i++) {
          nativeMocks.httpAnswers.push({ status: 200, data });
          expect(await phone[operation]()).toEqual(data);
        }
      }
      expect(nativeMocks.httpRequests.map((request) => request.method)).toEqual(
        ["GET", "GET", "GET", "GET"],
      );
    });

    it("evicts the older list when their combined wire bytes exceed the phone budget", async () => {
      const phone = await phoneLists();
      const padding = "x".repeat(PHONE_BASE_TOTAL_BYTES / 2);
      nativeMocks.httpAnswers.push(
        {
          status: 200,
          data: { hosts: [{ ...listRows.hosts[0], displayName: padding }] },
          headers: { [LIST_CHECK_HEADER]: "hosts/1" },
        },
        {
          status: 200,
          data: { sandboxes: [{ ...listRows.sandboxes[0], future: padding }] },
          headers: { [LIST_CHECK_HEADER]: "sandboxes/1" },
        },
        { status: 200, data: { hosts: [] } },
      );
      await phone.hosts();
      expect((await phone.sandboxes())?.sandboxes).toHaveLength(1);
      await phone.hosts();
      expect(nativeMocks.httpRequests.at(-1)?.method).toBe("GET");
    });

    it.each([401, 403, 307, 308])(
      "does not retry or redirect native checks after %i",
      async (status) => {
        const phone = await phoneLists();
        for (const operation of ["hosts", "sandboxes"] as const) {
          nativeMocks.httpAnswers.push(
            {
              status: 200,
              data: { [operation]: [] },
              headers: { [LIST_CHECK_HEADER]: operation + "/1" },
            },
            {
              status,
              data: {},
              headers: { location: "https://elsewhere.invalid" },
            },
          );
          await phone[operation]();
          if (operation === "hosts") {
            const listing = await phone.host.listRegisteredHosts(
              phone.stored.token,
            );
            expect(listing.kind).toBe(
              status < 400 ? "network-error" : "unauthorized",
            );
          } else {
            await expect(phone.sandboxes()).rejects.toThrow();
          }
        }
        expect(
          nativeMocks.httpRequests.map((request) => [
            request.method,
            request.disableRedirects,
          ]),
        ).toEqual([
          ["GET", true],
          ["POST", true],
          ["GET", true],
          ["POST", true],
        ]);
      },
    );

    function pushBinding(): PushBindingPluginSlice {
      return {
        boot: vi.fn(async () => ({
          bootId: "boot-1",
          mode: "native" as const,
        })),
        addListener: vi.fn(async () => ({ remove: async () => {} })),
        stageCleanup: vi.fn(async () => {}),
        transition: vi.fn(async () => ({ applied: true, incarnation: 1 })),
        providerToken: vi.fn(async () => ({ generation: 1 })),
        mutedSet: vi.fn(async () => ({ set: [] })),
        importMutedSet: vi.fn(async () => {}),
        edit: vi.fn(async () => {}),
        register: vi.fn(async () => ({
          request: null,
          result: null,
          confirmed: false,
          reopen: false,
          incarnation: null,
        })),
      };
    }

    it("reads the credentials item once across identity, auth, fleet and push registration on a signed-in cold start", async () => {
      const stored = storedFixtureUser();
      nativeMocks.storage.set(CREDENTIALS_KEY, JSON.stringify(stored));
      vi.stubGlobal(
        "fetch",
        vi.fn<typeof fetch>(async (input) =>
          String(input).includes("/api/v3/hosts")
            ? Response.json({
                hosts: [registryRow("a-host", "connectable", null)],
              })
            : userRecord(),
        ),
      );
      const plugin = new FakePushPlugin();
      const binding = pushBinding();
      const registration = new MobilePushRegistration({
        plugin,
        authnBaseUrl: "http://localhost:32350",
        platform: "ios",
        environment: "sandbox",
        registerToken: async () => ({ kind: "ok" }),
        removeToken: async () => ({ kind: "ok" }),
        binding,
      });
      const host = runnerAround(registration, null);
      const auth = authService(host);

      registration.start(host.tokenStore, {
        onSystemResumed: () => ({ dispose: () => {} }),
      });
      await auth.start();
      await expect(host.refreshHostFleet()).resolves.toEqual({
        kind: "published",
      });
      await vi.waitFor(() => {
        expect(host.selectionIdentity.current().identityKey).toBe(
          stored.user.id,
        );
        expect(useAuthStore.getState().status).toBe("signed-in");
        expect(binding.transition).toHaveBeenCalled();
        expect(plugin.checkPermissions).toHaveBeenCalled();
      });

      expect(credentialsReads()).toBe(1);
    });

    it.each([
      {
        name: "a missing item",
        seed: (): void => {},
      },
      {
        name: "an Android item evicted on read by secure storage 0.15",
        seed: (): void => {
          nativeMocks.storage.set(CREDENTIALS_KEY, "ciphertext");
          nativeMocks.storageGet.mockImplementation(
            async ({ key }: { key: string }) => {
              nativeMocks.storage.delete(key);
              throw new Error("Item with given key does not exist");
            },
          );
        },
      },
      {
        name: "an undecodable iOS keychain item",
        seed: (): void => {
          nativeMocks.storage.set(CREDENTIALS_KEY, "invalid UTF-8");
          nativeMocks.storageGet.mockRejectedValue(
            Object.assign(new Error("Keychain error -26275: Decode error"), {
              code: "-26275",
            }),
          );
        },
      },
      {
        name: "a malformed Android preference",
        seed: (): void => {
          nativeMocks.storage.set(CREDENTIALS_KEY, "malformed");
          nativeMocks.storageGet.mockRejectedValue(new Error("bad base-64"));
        },
      },
      {
        name: "an empty object",
        seed: (): void => {
          nativeMocks.storage.set(CREDENTIALS_KEY, "{}");
        },
      },
      {
        name: "a value that is not JSON",
        seed: (): void => {
          nativeMocks.storage.set(CREDENTIALS_KEY, "not json");
        },
      },
    ])("reads $name as signed out", async ({ seed }) => {
      seed();
      const host = runnerWithFleet(() => Promise.resolve([]));
      const auth = authService(host);

      await auth.start();

      await expect(host.tokenStore.get()).resolves.toBeNull();
      expect(useAuthStore.getState()).toMatchObject({
        status: "signed-out",
        signedOutCause: "no-credentials",
      });
      expect(auth.getLastError()).toBeNull();
      expect(credentialsReads()).toBeLessThanOrEqual(1);
      expect(nativeMocks.storageRemove).not.toHaveBeenCalledWith({
        key: CREDENTIALS_KEY,
      });
    });

    it("keeps credentials while the iOS keychain is locked before first unlock", async () => {
      const stored = storedFixtureUser();
      nativeMocks.storage.set(CREDENTIALS_KEY, JSON.stringify(stored));
      const locked = Object.assign(
        new Error("Keychain error -25308: Interaction not allowed"),
        { code: "-25308" },
      );
      const host = runnerWithFleet(() => Promise.resolve([]));
      nativeMocks.storageKeys.mockRejectedValueOnce(locked);
      await expect(host.secureStorage.get(CREDENTIALS_KEY)).rejects.toBe(
        locked,
      );
      await expect(host.tokenStore.get()).resolves.toEqual(stored);
      expect(nativeMocks.storageRemove).not.toHaveBeenCalled();
    });

    it("reports the store unavailable when the credentials read throws, and reads storage again on the next get", async () => {
      const stored = storedFixtureUser();
      nativeMocks.storage.set(CREDENTIALS_KEY, JSON.stringify(stored));
      let healthy = false;
      nativeMocks.storageGet.mockImplementation(
        async ({ key }: { readonly key: string }) => {
          if (key === CREDENTIALS_KEY && !healthy) {
            throw new Error("native store unavailable");
          }
          return { value: nativeMocks.storage.get(key) ?? "" };
        },
      );
      const host = runnerWithFleet(() => Promise.resolve([]));
      const auth = authService(host);

      await auth.start();

      expect(auth.getLastError()).toBe(AUTH_ERROR_STORE_UNAVAILABLE);
      const readsBefore = credentialsReads();
      healthy = true;
      await expect(host.tokenStore.get()).resolves.toMatchObject({
        user: { id: stored.user.id },
      });
      expect(credentialsReads()).toBe(readsBefore + 1);
    });

    it("keeps the session when sign-out cannot delete the item, and reads storage again on the next get", async () => {
      const stored = storedFixtureUser();
      nativeMocks.storage.set(CREDENTIALS_KEY, JSON.stringify(stored));
      vi.stubGlobal(
        "fetch",
        vi.fn<typeof fetch>(async () => userRecord()),
      );
      const host = runnerWithFleet(() => Promise.resolve([]));
      const auth = authService(host);
      await auth.start();
      await vi.waitFor(() => {
        expect(useAuthStore.getState().status).toBe("signed-in");
      });
      nativeMocks.storageRemove.mockRejectedValueOnce(
        new Error("native store unavailable"),
      );

      await expect(auth.signOut()).resolves.toBe(false);

      expect(useAuthStore.getState().status).toBe("signed-in");
      expect(nativeMocks.storageRemove).toHaveBeenCalledWith({
        key: CREDENTIALS_KEY,
      });
      await expect(host.tokenStore.get()).resolves.toMatchObject({
        user: { id: stored.user.id },
      });
      expect(credentialsReads()).toBe(2);
    });

    it("rotates an expired session through the auth service without reading the credentials item again", async () => {
      const stored = storedFixtureUser();
      nativeMocks.storage.set(CREDENTIALS_KEY, JSON.stringify(stored));
      const refreshed = {
        token: "bearer-rotated",
        refreshToken: "refresh-rotated",
      };
      let expired = false;
      let rotated = false;
      vi.stubGlobal(
        "fetch",
        vi.fn<typeof fetch>(async (input) => {
          const url = String(input);
          if (url.includes("/api/v3/auth/refresh")) {
            rotated = true;
            return Response.json(refreshed);
          }
          if (url.includes("/api/v3/hosts")) {
            return Response.json({ hosts: [] });
          }
          return expired && !rotated
            ? new Response(null, { status: 401 })
            : userRecord();
        }),
      );
      const host = runnerWithFleet(() => Promise.resolve([]));
      const auth = authService(host);
      await auth.start();
      await vi.waitFor(() => {
        expect(useAuthStore.getState().status).toBe("signed-in");
      });

      expired = true;
      await expect(auth.fetchAuthenticatedUser()).resolves.not.toBeNull();

      expect(rotated).toBe(true);
      await expect(host.tokenStore.get()).resolves.toMatchObject({
        token: refreshed.token,
        refreshToken: refreshed.refreshToken,
      });
      expect(credentialsReads()).toBe(1);
    });
  });

  it("refreshHostFleet publishes the fleet it read and reports published", async () => {
    const host = runnerWithFleet(() =>
      Promise.resolve([
        {
          hostId: "fleet-host",
          sandbox: false,
          teamOwned: true,
          route: "relay",
        },
      ]),
    );

    await expect(host.refreshHostFleet()).resolves.toEqual({
      kind: "published",
    });

    expect(host.selectionFleet.snapshot().hosts).toEqual([
      {
        hostId: "fleet-host",
        kind: "remote",
        teamOwned: true,
        route: "relay",
      },
    ]);
  });

  /** One registry row as `GET /api/v3/hosts` lists it. */
  function registryRow(
    hostId: string,
    connectivity: HostConnectivity,
    lastSeenAt: string | null,
  ): HostListItem {
    return {
      hostId,
      displayName: null,
      platform: null,
      kind: "personal",
      publicKey: staticKeyHex(hostId),
      pqPublicKey: null,
      owner: { kind: "user", id: "user-1" },
      createdAt: "2026-01-01T00:00:00.000Z",
      status: {
        connectivity,
        viewerReachability: "ok",
        clientCloud: "ok",
        updateState: "current",
        appVersion: null,
        lastSeenAt,
      },
      updatePolicy: "manual",
    };
  }

  async function signInAndRefresh(host: MobileRunnerHost) {
    await host.tokenStore.signIn(
      { token: "access-token", refreshToken: "refresh-token" },
      { id: "user-1", email: "user@example.com", name: "User" },
    );
    await vi.waitFor(() => {
      expect(host.selectionIdentity.current().identityKey).toBe("user-1");
    });
    await expect(host.refreshHostFleet()).resolves.toEqual({
      kind: "published",
    });
  }

  /**
   * A host signed in as `user-1` (bearer `access-token`) whose registry
   * answers with `rows`, its fleet already read once. After `hold()` every
   * read parks until the test answers it through `held[n]`, in call order.
   */
  async function signedInOverRegistry(rows: readonly HostListItem[]) {
    const registry = { rows, holding: false };
    const held: ((answer: readonly HostListItem[]) => void)[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn<typeof fetch>(() => {
        if (!registry.holding) {
          return Promise.resolve(Response.json({ hosts: registry.rows }));
        }
        return new Promise<Response>((resolve) => {
          held.push((answer) => {
            resolve(Response.json({ hosts: answer }));
          });
        });
      }),
    );
    const host = runner(null);
    await signInAndRefresh(host);
    return {
      host,
      held,
      setRegistry: (next: readonly HostListItem[]) => {
        registry.rows = next;
      },
      hold: () => {
        registry.holding = true;
      },
    };
  }

  const fleetRoutes = (host: MobileRunnerHost) =>
    host.selectionFleet
      .snapshot()
      .hosts.map((entry) => [entry.hostId, entry.route]);

  it("refreshHostFleet routes a registry row by its relay-lease word and how recently it was seen", async () => {
    const seenJustNow = new Date(Date.now() - 60_000).toISOString();
    const seenLongAgo = new Date(Date.now() - 5 * 60 * 60 * 1000).toISOString();

    const { host } = await signedInOverRegistry([
      registryRow("a-connectable", "connectable", null),
      registryRow("b-unknown", "unknown", null),
      registryRow("c-recent-offline", "offline", seenJustNow),
      registryRow("d-old-offline", "offline", seenLongAgo),
      registryRow("e-never-seen-offline", "offline", null),
    ]);

    expect(fleetRoutes(host)).toEqual([
      ["a-connectable", "relay"],
      ["b-unknown", "relay-unconfirmed"],
      ["c-recent-offline", "relay-recovery"],
      ["d-old-offline", "relay-refused"],
      ["e-never-seen-offline", "relay-refused"],
    ]);
  });

  it("listRegisteredHosts publishes the fleet its own response describes", async () => {
    const { host, setRegistry } = await signedInOverRegistry([
      registryRow("a-host", "offline", null),
    ]);
    expect(fleetRoutes(host)).toEqual([["a-host", "relay-refused"]]);

    setRegistry([
      registryRow("a-host", "connectable", null),
      registryRow("b-host", "unknown", null),
    ]);
    await host.listRegisteredHosts("access-token", "phone-fleet:ring");

    const [, init] = vi.mocked(fetch).mock.calls.at(-1) ?? [];
    expect(new Headers(init?.headers).get("x-traycer-list-read")).toBe(
      "phone-fleet:ring",
    );

    expect(fleetRoutes(host)).toEqual([
      ["a-host", "relay"],
      ["b-host", "relay-unconfirmed"],
    ]);
  });

  it("labels a Send arrival on the phone directory request", async () => {
    const { host } = await signedInOverRegistry([]);
    const joined = vi.fn();
    await host.listRegisteredHosts("access-token", { joined });
    const [, init] = vi.mocked(fetch).mock.calls.at(-1) ?? [];
    expect(new Headers(init?.headers).get("x-traycer-list-read")).toBe(
      "registry-directory:ring",
    );
    expect(joined).not.toHaveBeenCalled();
  });

  it("sends the list-read header for sandbox directory reads", async () => {
    const { host } = await signedInOverRegistry([]);
    await host.listSandboxes("access-token", "phone-directory:focus");
    const [, init] = vi.mocked(fetch).mock.calls.at(-1) ?? [];
    expect(new Headers(init?.headers).get("x-traycer-list-read")).toBe(
      "phone-directory:focus",
    );
  });

  it("listRegisteredHosts asks for host keys and refuses a later missing key", async () => {
    const key = pqKeyWire("mobile-held");
    const { host, setRegistry } = await signedInOverRegistry([
      { ...registryRow("a-host", "connectable", null), pqPublicKey: key },
    ]);
    const requested = vi
      .mocked(fetch)
      .mock.calls.map(([input]) => String(input));
    expect(requested.length).toBeGreaterThan(0);
    for (const url of requested) {
      expect(new URL(url).searchParams.get("include")?.split(",")).toContain(
        "pqKey",
      );
    }

    const first = await host.listRegisteredHosts("access-token");
    if (first.kind !== "ok") throw new Error("expected a listing");
    expect(first.response.hosts.map((row) => row.pqPublicKey)).toEqual([key]);

    setRegistry([registryRow("a-host", "connectable", null)]);
    const later = await host.listRegisteredHosts("access-token");
    if (later.kind !== "ok") throw new Error("expected a listing");
    expect(later.response.hosts).toEqual([]);
    clearHostKeyPinStore();
  });

  it("listRegisteredHosts begun for one account and answered after another signed in holds no K, pins nothing and returns no rows", async () => {
    const hostS = staticKeyHex("mobile-account-switch");
    const key = pqKeyWire("mobile-account-switch");
    const { host, held, hold } = await signedInOverRegistry([]);
    hold();

    const late = host.listRegisteredHosts("access-token");
    await vi.waitFor(() => {
      expect(held).toHaveLength(1);
    });
    await host.tokenStore.signIn(
      { token: "access-token-b", refreshToken: "refresh-token-b" },
      { id: "user-2", email: "b@example.com", name: "B" },
    );
    await vi.waitFor(() => {
      expect(host.selectionIdentity.current().identityKey).toBe("user-2");
    });
    held[0]?.([
      {
        ...registryRow("a-host", "connectable", null),
        publicKey: hostS,
        pqPublicKey: key,
      },
    ]);

    expect((await late).kind).toBe("network-error");
    expect(fleetRoutes(host)).toEqual([]);
  });

  it("listRegisteredHosts answered for the current account preserves the K it carries", async () => {
    const hostS = staticKeyHex("mobile-current");
    const key = pqKeyWire("mobile-current");
    const { host } = await signedInOverRegistry([
      {
        ...registryRow("a-host", "connectable", null),
        publicKey: hostS,
        pqPublicKey: key,
      },
    ]);

    const listing = await host.listRegisteredHosts("access-token");

    expect(listing.kind).toBe("ok");
    if (listing.kind !== "ok") throw new Error("expected a listing");
    expect(listing.response.hosts.map((row) => row.pqPublicKey)).toEqual([key]);
    clearHostKeyPinStore();
  });

  it("the registry-backed refreshHostFleet answers superseded, and publishes nothing, when the account changed while it read", async () => {
    const { host, held, hold } = await signedInOverRegistry([
      registryRow("a-host", "connectable", null),
    ]);
    hold();

    const read = host.refreshHostFleet();
    await vi.waitFor(() => {
      expect(held).toHaveLength(1);
    });
    await host.tokenStore.signIn(
      { token: "access-token-b", refreshToken: "refresh-token-b" },
      { id: "user-2", email: "b@example.com", name: "B" },
    );
    await vi.waitFor(() => {
      expect(host.selectionIdentity.current().identityKey).toBe("user-2");
    });
    const revisionAfterSwitch = host.selectionFleet.snapshot().revision;
    held[0]?.([registryRow("b-only-host", "connectable", null)]);

    await expect(read).resolves.toEqual({ kind: "superseded" });
    expect(host.selectionFleet.snapshot().revision).toBe(revisionAfterSwitch);
    expect(fleetRoutes(host).map(([hostId]) => hostId)).not.toContain(
      "b-only-host",
    );
  });

  it("retries a failed fleet read on resume and network change until a directory listing succeeds", async () => {
    const { host, setRegistry } = await signedInOverRegistry([]);
    const refreshes = vi.spyOn(host, "refreshHostFleet");
    const unavailable = new Error("the host list is unreachable");
    vi.mocked(fetch)
      .mockRejectedValueOnce(unavailable)
      .mockRejectedValueOnce(unavailable)
      .mockRejectedValueOnce(unavailable);
    await expect(host.refreshHostFleet()).resolves.toEqual({
      kind: "unavailable",
    });

    fireAppPause();
    fireAppResume();
    expect(await refreshes.mock.results[1]?.value).toEqual({
      kind: "unavailable",
    });

    const changed = Promise.withResolvers<void>();
    const subscription = host.onNetworkPathChanged(changed.resolve);
    fireNetworkStatus({ connected: true, connectionType: "cellular" });
    await changed.promise;
    subscription.dispose();
    expect(await refreshes.mock.results[2]?.value).toEqual({
      kind: "unavailable",
    });

    setRegistry([registryRow("a-host", "connectable", null)]);
    await host.listRegisteredHosts("access-token");
    expect(fleetRoutes(host)).toEqual([["a-host", "relay"]]);
    fireAppPause();
    fireAppResume();
    expect(refreshes).toHaveBeenCalledTimes(3);
  });

  it("listRegisteredHosts publishes nothing for a bearer that is not the stored one", async () => {
    const { host, setRegistry } = await signedInOverRegistry([
      registryRow("a-host", "offline", null),
    ]);
    setRegistry([registryRow("a-host", "connectable", null)]);
    const published = vi.spyOn(host.selectionFleet, "publish");

    await host.listRegisteredHosts("another-accounts-token");

    expect(published).not.toHaveBeenCalled();
    expect(fleetRoutes(host)).toEqual([["a-host", "relay-refused"]]);
  });

  it("listRegisteredHosts publishes nothing while the stored user is not the authority's identity", async () => {
    const { host, setRegistry } = await signedInOverRegistry([
      registryRow("a-host", "offline", null),
    ]);
    host.selectionIdentity.set("user-2");
    setRegistry([registryRow("a-host", "connectable", null)]);
    const published = vi.spyOn(host.selectionFleet, "publish");

    await host.listRegisteredHosts("access-token");

    expect(published).not.toHaveBeenCalled();
  });

  it("listRegisteredHosts resolves network-error, and publishes nothing, when the stored credential cannot be read", async () => {
    const { host, setRegistry } = await signedInOverRegistry([
      registryRow("a-host", "offline", null),
    ]);
    setRegistry([registryRow("a-host", "connectable", null)]);
    const revision = host.selectionFleet.snapshot().revision;
    vi.spyOn(host.tokenStore, "get").mockRejectedValue(new Error("keychain"));

    const listing = await host.listRegisteredHosts("access-token");

    expect(listing.kind).toBe("network-error");
    expect(host.selectionFleet.snapshot().revision).toBe(revision);
    expect(fleetRoutes(host)).toEqual([["a-host", "relay-refused"]]);
  });

  it("listRegisteredHosts publishes nothing when the identity changes while it reads", async () => {
    const { host, held, hold } = await signedInOverRegistry([
      registryRow("a-host", "offline", null),
    ]);
    const published = vi.spyOn(host.selectionFleet, "publish");
    hold();

    const listing = host.listRegisteredHosts("access-token");
    await vi.waitFor(() => {
      expect(held).toHaveLength(1);
    });
    host.selectionIdentity.set("user-2");
    held[0]?.([registryRow("a-host", "connectable", null)]);
    await listing;

    expect(published).not.toHaveBeenCalled();
  });

  it("fleetHoldsListing acknowledges the listing listRegisteredHosts adopted, and no copy of it", async () => {
    const { host, setRegistry } = await signedInOverRegistry([
      registryRow("a-host", "offline", null),
    ]);
    setRegistry([registryRow("a-host", "connectable", null)]);

    const listing = await host.listRegisteredHosts("access-token");
    if (listing.kind !== "ok") throw new Error("listing failed");

    expect(host.fleetHoldsListing(listing.response)).toBe(true);
    expect(host.fleetHoldsListing(structuredClone(listing.response))).toBe(
      false,
    );
  });

  it("a listing read with a bearer that is not the stored one is refused, so there is no listing for the fleet to acknowledge", async () => {
    const { host } = await signedInOverRegistry([
      registryRow("a-host", "offline", null),
    ]);

    const listing = await host.listRegisteredHosts("another-accounts-token");

    expect(listing.kind).toBe("network-error");
  });

  it("fleetHoldsListing stops acknowledging an adopted listing once the identity moves", async () => {
    const { host } = await signedInOverRegistry([
      registryRow("a-host", "offline", null),
    ]);
    const listing = await host.listRegisteredHosts("access-token");
    if (listing.kind !== "ok") throw new Error("listing failed");

    host.selectionIdentity.set("user-2");

    expect(host.fleetHoldsListing(listing.response)).toBe(false);
  });

  it("an older refreshHostFleet finishing after a newer listing does not overwrite it", async () => {
    const { host, held, hold } = await signedInOverRegistry([
      registryRow("a-host", "offline", null),
    ]);
    hold();

    const older = host.refreshHostFleet();
    await vi.waitFor(() => {
      expect(held).toHaveLength(1);
    });
    const newer = host.listRegisteredHosts("access-token");
    await vi.waitFor(() => {
      expect(held).toHaveLength(2);
    });
    held[1]?.([registryRow("a-host", "connectable", null)]);
    await newer;
    held[0]?.([registryRow("a-host", "offline", null)]);
    await expect(older).resolves.toEqual({ kind: "published" });

    expect(fleetRoutes(host)).toEqual([["a-host", "relay"]]);
  });

  describe("an older registry read overtaken by a newer listing", () => {
    it("keeps a host registered while a newer listing containing it awaits adoption", async () => {
      const heldRow = registryRow("held-host", "connectable", null);
      const otherRow = registryRow("a-host", "connectable", null);
      const { host, held, hold } = await signedInOverRegistry([
        heldRow,
        otherRow,
      ]);
      const completeAbsences: string[][] = [];
      const watching = host.selectionFleet.onChanged((snapshot) => {
        if (
          snapshot.registryComplete === true &&
          snapshot.registryHostIds?.includes("held-host") !== true
        )
          completeAbsences.push([...(snapshot.registryHostIds ?? [])]);
      });
      hold();
      // The older read starts first and omits the held host.
      const older = host.refreshHostFleet();
      await vi.waitFor(() => {
        expect(held).toHaveLength(1);
      });
      // A newer listing sees it, then parks before adoption, on its credential
      // re-read.
      const reread = Promise.withResolvers<void>();
      const rereadReached = Promise.withResolvers<void>();
      const readStored = host.tokenStore.get.bind(host.tokenStore);
      let rereads = 0;
      vi.spyOn(host.tokenStore, "get").mockImplementation(async () => {
        rereads += 1;
        if (rereads === 1) {
          rereadReached.resolve();
          await reread.promise;
        }
        return readStored();
      });
      const newer = host.listRegisteredHosts("access-token");
      await vi.waitFor(() => {
        expect(held).toHaveLength(2);
      });
      const answerLater = (rows: readonly HostListItem[]) =>
        void vi.waitFor(() => {
          expect(held.length).toBeGreaterThan(2);
          held.at(-1)?.(rows);
        });
      held[1]?.([heldRow, otherRow]);
      await rereadReached.promise;

      held[0]?.([otherRow]);
      await older;

      // The older read may have published routes, never that the host is gone.
      expect(completeAbsences).toEqual([]);

      reread.resolve();
      await newer;

      // Two reads at once cannot say the list is whole. The next one can.
      answerLater([heldRow, otherRow]);
      await host.refreshHostFleet();
      const settled = host.selectionFleet.snapshot();
      expect(settled.registryComplete).toBe(true);
      expect(settled.registryHostIds).toContain("held-host");
      expect(completeAbsences).toEqual([]);
      watching.dispose();
    });
  });

  describe("an older registry read that completes while a newer one is pending", () => {
    /** A signed-in host whose registry reads each wait for the test's answer. */
    async function withReadsHeld(rows: readonly HostListItem[]) {
      const { host } = await signedInOverRegistry(rows);
      const answers: Array<(response: Response) => void> = [];
      vi.stubGlobal(
        "fetch",
        vi.fn<typeof fetch>(
          () =>
            new Promise<Response>((resolve) => {
              answers.push(resolve);
            }),
        ),
      );
      const answerWith = (index: number, hosts: readonly HostListItem[]) => {
        answers[index]?.(Response.json({ hosts }));
      };
      const fail = (index: number) => {
        answers[index]?.(new Response("unavailable", { status: 500 }));
      };
      return { host, answers, answerWith, fail };
    }

    const heldRow = registryRow("held-host", "connectable", null);
    const otherRow = registryRow("a-host", "connectable", null);

    it("changes nothing when its answer is the one already published and the newer read then fails", async () => {
      const { host, answers, answerWith, fail } = await withReadsHeld([
        heldRow,
        otherRow,
      ]);
      const before = host.selectionFleet.snapshot();
      expect(before.registryComplete).toBe(true);

      const older = host.refreshHostFleet();
      const newer = host.refreshHostFleet();
      await vi.waitFor(() => {
        expect(answers).toHaveLength(2);
      });
      answerWith(0, [heldRow, otherRow]);
      await older;
      fail(1);
      await newer;

      const after = host.selectionFleet.snapshot();
      expect(after.revision).toBe(before.revision);
      expect(after.registryComplete).toBe(true);
      expect(after.registryHostIds).toEqual(before.registryHostIds);
    });

    it("publishes a changed membership as incomplete even when every admitted route is the same", async () => {
      // Two hosts the registry lists but this process turns away for their K.
      const withheld = (hostId: string): HostListItem =>
        registryRow(hostId, "connectable", null);
      for (const hostId of ["withheld-1", "withheld-2"])
        anotherReadSettles({
          ...withheld(hostId),
          pqPublicKey: pqKeyWire(hostId),
        });
      try {
        const { host, answers, answerWith } = await withReadsHeld([
          heldRow,
          otherRow,
          withheld("withheld-1"),
        ]);
        const before = host.selectionFleet.snapshot();
        expect(before.registryComplete).toBe(false);
        expect(before.hosts.map((entry) => entry.hostId)).not.toContain(
          "withheld-1",
        );

        const older = host.refreshHostFleet();
        const newer = host.refreshHostFleet();
        await vi.waitFor(() => {
          expect(answers).toHaveLength(2);
        });
        answerWith(0, [heldRow, otherRow, withheld("withheld-2")]);
        await older;

        const after = host.selectionFleet.snapshot();
        expect(after.hosts).toEqual(before.hosts);
        expect(after.registryComplete).not.toBe(true);
        answerWith(1, [heldRow, otherRow, withheld("withheld-2")]);
        await newer;
      } finally {
        clearHostKeyPinStore();
      }
    });

    it("publishes its changed routes as incomplete while the newer read is pending", async () => {
      const { host, answers, answerWith } = await withReadsHeld([
        heldRow,
        otherRow,
      ]);
      const before = host.selectionFleet.snapshot();

      const older = host.refreshHostFleet();
      await vi.waitFor(() => {
        expect(answers).toHaveLength(1);
      });
      const newer = host.listRegisteredHosts("access-token");
      await vi.waitFor(() => {
        expect(answers).toHaveLength(2);
      });
      answerWith(0, [
        heldRow,
        otherRow,
        registryRow("added-host", "connectable", null),
      ]);
      await older;

      const after = host.selectionFleet.snapshot();
      expect(after.revision).toBeGreaterThan(before.revision);
      expect(after.hosts.map((entry) => entry.hostId)).toContain("added-host");
      expect(after.registryComplete).not.toBe(true);
      answerWith(1, [heldRow, otherRow]);
      await newer;
    });
  });

  describe("a host turned away for its K", () => {
    afterEach(() => {
      clearHostKeyPinStore();
    });

    /*
     * A same-user credential commit does not move the identity generation, so
     * only the credential can tell a listing read with the old bearer from one
     * read with the new. The write is started a counted number of turns after
     * the refresh begins and is judged from the turn its commit lands, which
     * the token store announces; a publication made before it is the old
     * bearer's own valid answer, so counts that land the commit before the
     * listing's token check or after its publication prove nothing either way
     * and are left in on purpose.
     */
    it.each(Array.from({ length: 15 }, (_, turns) => turns))(
      "refreshHostFleet does not complete the registry for a bearer replaced by a commit landing after %i turns",
      async (turns) => {
        const { host, setRegistry } = await signedInOverRegistry([
          registryRow("listed-host", "connectable", null),
          registryRow("a-host", "connectable", null),
        ]);
        // The old bearer's complete listing omits listed-host.
        setRegistry([
          registryRow("a-host", "connectable", null),
          registryRow("b-host", "connectable", null),
        ]);
        let committed = false;
        const subscribe: unknown = Reflect.get(
          host.tokenStore,
          "subscribeCommits",
        );
        if (typeof subscribe !== "function")
          throw new Error("commit subscription is missing");
        Reflect.apply(subscribe, host.tokenStore, [
          (commit: { readonly credentials: StoredCredentials | null }) => {
            if (commit.credentials?.token === "access-token-2")
              committed = true;
          },
        ]);
        const completedAfterCommit: string[][] = [];
        const published = host.selectionFleet.onChanged((snapshot) => {
          if (committed && snapshot.registryComplete === true)
            completedAfterCommit.push([...(snapshot.registryHostIds ?? [])]);
        });
        const write = (remaining: number): Promise<void> => {
          if (remaining > 0)
            return Promise.resolve().then(() => write(remaining - 1));
          return host.tokenStore
            .signIn(
              { token: "access-token-2", refreshToken: "refresh-token-2" },
              { id: "user-1", email: "user@example.com", name: "User" },
            )
            .then(() => undefined);
        };
        try {
          const refreshing = host.refreshHostFleet();
          const writing = write(turns);
          await Promise.all([refreshing, writing]);

          // Complete, with the old bearer's answer: it must not be published.
          expect(
            completedAfterCommit.filter(
              (ids) => ids.includes("b-host") && !ids.includes("listed-host"),
            ),
          ).toEqual([]);
        } finally {
          published.dispose();
        }
      },
    );

    /*
     * `listRegisteredHosts` re-reads the stored credential after it admitted
     * its listing (adoption), and a K can be learned in that gap. What it then
     * returns is judged again, row by row, as it leaves.
     */
    describe("the listing it returns after the credential is re-read", () => {
      async function listingWithCredentialReread(learnK: boolean) {
        const turnedAway = staticKeyHex("mobile-returned-away");
        const { host, setRegistry } = await signedInOverRegistry([
          registryRow("a-host", "offline", null),
        ]);
        setRegistry([
          registryRow("a-host", "connectable", null),
          { ...registryRow("b-host", "unknown", null), publicKey: turnedAway },
        ]);
        const stored = await host.tokenStore.get();
        const reread = Promise.withResolvers<StoredCredentials | null>();
        const get = vi
          .spyOn(host.tokenStore, "get")
          .mockReturnValueOnce(reread.promise);
        const listing = host.listRegisteredHosts("access-token");
        await vi.waitFor(() => {
          expect(get).toHaveBeenCalledTimes(1);
        });
        if (learnK)
          anotherReadSettles({
            ...registryRow("b-host", "unknown", null),
            publicKey: turnedAway,
            pqPublicKey: pqKeyWire("mobile-returned-away"),
          });
        reread.resolve(stored);
        const result = await listing;
        if (result.kind !== "ok") throw new Error("expected a listing");
        return { host, response: result.response };
      }

      it("is handed back whole, and acknowledged, while every row is still admitted", async () => {
        const { host, response } = await listingWithCredentialReread(false);

        expect(response.hosts.map((row) => row.hostId)).toEqual([
          "a-host",
          "b-host",
        ]);
        expect(host.fleetHoldsListing(response)).toBe(true);
      });

      it("drops a row turned away meanwhile, and no longer says the list is whole", async () => {
        const { host, response } = await listingWithCredentialReread(true);

        expect(response.hosts.map((row) => row.hostId)).toEqual(["a-host"]);
        expect(fleetRoutes(host)).toEqual([["a-host", "relay"]]);
        expect(host.selectionFleet.snapshot().registryComplete).toBe(false);
      });
    });

    it("keeps a withheld host registered until the listing omits it", async () => {
      const withheld: HostListItem = {
        ...registryRow("withheld-host", "connectable", null),
        publicKey: staticKeyHex("mobile-withheld"),
        pqPublicKey: pqKeyWire("mobile-withheld"),
      };
      const other = registryRow("a-host", "connectable", null);
      const { host, setRegistry } = await signedInOverRegistry([
        withheld,
        other,
      ]);
      const kernel = new SelectionEvidenceKernel({
        client: host.selectionAuthority,
        now: Date.now,
        log: silentAuthorityLog,
      });
      try {
        await kernel.start();
        expect(fleetRoutes(host)).toContainEqual(["withheld-host", "relay"]);

        setRegistry([{ ...withheld, pqPublicKey: null }, other]);
        await host.refreshHostFleet();
        expect(fleetRoutes(host)).toEqual([["a-host", "relay"]]);
        expect(
          fleetConfirmsHostAbsent(
            kernel.snapshot().fleetMembership,
            "withheld-host",
          ),
        ).toBe(false);

        setRegistry([other]);
        await host.refreshHostFleet();
        expect(
          fleetConfirmsHostAbsent(
            kernel.snapshot().fleetMembership,
            "withheld-host",
          ),
        ).toBe(true);
      } finally {
        kernel.dispose();
      }
    });

    it.each(["conflict", "held"] as const)(
      "listRegisteredHosts does not publish a host that a %s signal turns away while the stored credential is re-read",
      async (kind) => {
        const turnedAway = staticKeyHex("mobile-turned-away");
        const row = (connectivity: HostConnectivity): HostListItem => ({
          ...registryRow("b-host", connectivity, null),
          publicKey: turnedAway,
          // A held K turns a keyless row away; a conflict, a keyed one too.
          pqPublicKey: kind === "held" ? null : pqKeyWire("mobile-turned-away"),
        });
        const { host, setRegistry } = await signedInOverRegistry([
          registryRow("a-host", "offline", null),
        ]);
        setRegistry([
          registryRow("a-host", "connectable", null),
          row("unknown"),
        ]);
        const stored = await host.tokenStore.get();
        const reread = Promise.withResolvers<StoredCredentials | null>();
        const get = vi
          .spyOn(host.tokenStore, "get")
          .mockReturnValueOnce(reread.promise);

        const listing = host.listRegisteredHosts("access-token");
        // The listing is admitted; its adoption waits on the credential.
        await vi.waitFor(() => {
          expect(get).toHaveBeenCalledTimes(1);
        });
        anotherReadSettles({
          ...row("unknown"),
          pqPublicKey: pqKeyWire("mobile-turned-away"),
          ...(kind === "conflict" ? { registrationRevision: "9" } : {}),
        });
        reread.resolve(stored);
        await listing;

        expect(fleetRoutes(host)).toEqual([["a-host", "relay"]]);
      },
    );

    /*
     * The refresh path has no seam between its admitted listing and its publish,
     * only microtask turns. The fence is landed a counted number of turns after
     * admission, for every count across that gap, and judged by what is published
     * once it has landed. A count past the publish proves nothing either way.
     */
    it.each([0, 1, 2, 3, 4, 5, 6, 7, 8])(
      "refreshHostFleet publishes no host fenced %i turns after its listing was admitted",
      async (turns) => {
        const fencedKey = staticKeyHex("mobile-fenced");
        const { host, setRegistry } = await signedInOverRegistry([
          registryRow("a-host", "offline", null),
        ]);
        setRegistry([
          registryRow("a-host", "connectable", null),
          { ...registryRow("b-host", "unknown", null), publicKey: fencedKey },
          // Admitted last: the first sight of its K marks the end of admission.
          {
            ...registryRow("c-host", "unknown", null),
            publicKey: staticKeyHex("mobile-last"),
            pqPublicKey: pqKeyWire("mobile-last"),
          },
        ]);
        let fenced = false;
        const landed = Promise.withResolvers<void>();
        const publishedFenced: string[] = [];
        const published = host.selectionFleet.onChanged((snapshot) => {
          if (!fenced) return;
          publishedFenced.push(...snapshot.hosts.map((entry) => entry.hostId));
        });
        const fence = (remaining: number): void => {
          if (remaining > 0) {
            queueMicrotask(() => fence(remaining - 1));
            return;
          }
          fenced = true;
          anotherReadSettles({
            ...registryRow("b-host", "unknown", null),
            publicKey: fencedKey,
            pqPublicKey: pqKeyWire("mobile-fenced"),
            registrationRevision: "9",
          });
          landed.resolve();
        };
        const store = directoryRegistrationStore();
        if (store === undefined) throw new Error("expected a store");
        const settle = store.settle.bind(store);
        const settling = vi
          .spyOn(store, "settle")
          .mockImplementationOnce((...args) => {
            const receipts = settle(...args);
            fence(turns);
            return receipts;
          });

        try {
          await host.refreshHostFleet();
          // A long count lands after the refresh has already resolved.
          await landed.promise;

          expect(publishedFenced).not.toContain("b-host");
        } finally {
          settling.mockRestore();
          published.dispose();
        }
      },
    );
  });

  describe("the dev entry's discovery feeding the fleet", () => {
    afterEach(() => {
      clearHostKeyPinStore();
    });

    const devEntry: HostDirectoryEntry = {
      hostId: "dev-host",
      label: "Local dev host",
      kind: "local",
      websocketUrl: "ws://127.0.0.1:41234/ws",
      version: "dev",
      transportDialability: "dialable",
    };
    const remoteS = staticKeyHex("mobile-dev-remote");

    /**
     * A signed-in host whose dev fleet is its discovery's rows, as the dev
     * entry wires it. Each refresh from here on takes the next answer.
     */
    async function devFleet(
      answers: Array<() => Promise<Response>>,
    ): Promise<MobileRunnerHost> {
      const memory = createDevHostRegistryMemory();
      vi.stubGlobal(
        "fetch",
        vi.fn<typeof fetch>(async () => Response.json({ hosts: [] })),
      );
      const host: MobileRunnerHost = runnerWithFleet(async (stored) =>
        fleetRowsOf(
          await readDevHostDiscovery(
            async () => ({ kind: "hosts", entries: [devEntry] }),
            {
              signIn: async () =>
                stored && {
                  bearerToken: stored.token,
                  accountId: stored.user.id,
                },
              listRegisteredHosts: (token) => host.listRegisteredHosts(token),
              relayBaseUrl: "ws://localhost:8787/attach",
              admits: (hostId, key) => host.admitsListedHost(hostId, key),
              memory,
            },
          ),
        ),
      );
      await signInAndRefresh(host);
      vi.stubGlobal(
        "fetch",
        vi.fn<typeof fetch>(() => {
          const next = answers.shift();
          if (next === undefined) throw new Error("no registry answer queued");
          return next();
        }),
      );
      return host;
    }

    const remote = (pqPublicKey: string | null): HostListItem => ({
      ...registryRow("remote-host", "connectable", null),
      publicKey: remoteS,
      pqPublicKey,
    });
    const teamComputer: HostListItem = {
      ...registryRow("team-computer", "connectable", null),
      kind: "machine",
      owner: { kind: "team", id: "team-1", name: "Team" },
    };
    const listing = (row: HostListItem): Promise<Response> =>
      Promise.resolve(Response.json({ hosts: [row] }));
    const unreachable = (): Promise<Response> =>
      Promise.resolve(new Response(null, { status: 503 }));
    const fleetHostIds = (host: MobileRunnerHost): string[] =>
      host.selectionFleet
        .snapshot()
        .hosts.map((entry) => entry.hostId)
        .sort();

    it.each(["installed app", "dev page"])(
      "keeps a team computer out of selection when the personal computer goes offline in the %s",
      async (entry) => {
        const host =
          entry === "dev page"
            ? await devFleet([() => listing(teamComputer)])
            : (
                await signedInOverRegistry([
                  registryRow(devEntry.hostId, "connectable", null),
                  teamComputer,
                ])
              ).host;
        if (entry === "dev page") await host.refreshHostFleet();

        const authority = mountTestSelectionAuthority({
          hosts: host.selectionFleet.snapshot().hosts,
          readyComputers: [devEntry.hostId, teamComputer.hostId],
          authenticatedSessions: true,
        });
        expect(authority.snapshot().servingPeer).toEqual({
          kind: "computer",
          hostId: devEntry.hostId,
        });

        authority.goCold(devEntry.hostId);
        authority.finishReturnDamping();

        expect(authority.hasLiveTransport(teamComputer.hostId)).toBe(true);
        expect(authority.snapshot().servingPeer).toEqual({ kind: "pool" });
      },
    );

    it("does not serve a retained keyless remote once its K is held", async () => {
      const host = await devFleet([() => listing(remote(null)), unreachable]);
      await host.refreshHostFleet();
      expect(fleetHostIds(host)).toEqual(["dev-host", "remote-host"]);

      anotherReadSettles(remote(pqKeyWire("mobile-dev-remote")));
      // Discovery falls back to the rows it retained, which are keyless.
      await host.refreshHostFleet();

      expect(fleetHostIds(host)).toEqual(["dev-host"]);
    });

    it("does not serve a retained keyed remote once its host is fenced", async () => {
      const host = await devFleet([
        () => listing(remote(pqKeyWire("mobile-dev-remote"))),
        unreachable,
      ]);
      await host.refreshHostFleet();
      expect(fleetHostIds(host)).toEqual(["dev-host", "remote-host"]);

      anotherReadSettles({
        ...remote(pqKeyWire("mobile-dev-remote")),
        registrationRevision: "9",
      });
      await host.refreshHostFleet();

      expect(fleetHostIds(host)).toEqual(["dev-host"]);
    });

    it("replays the current complete registry beside loopback after overlapping dev reads", async () => {
      const memory = createDevHostRegistryMemory();
      const host = runnerWithFleet(async () => []);
      await signInAndRefresh(host);
      const source: DevHostRegistrySource = {
        signIn: async () => ({
          bearerToken: "access-token",
          accountId: "user-1",
        }),
        listRegisteredHosts: (token) => host.listRegisteredHosts(token),
        relayBaseUrl: "ws://localhost:8787/attach",
        admits: (hostId, key) => host.admitsListedHost(hostId, key),
        memory,
      };
      const read = () =>
        readDevHostDiscovery(
          async () => ({ kind: "hosts", entries: [devEntry] }),
          source,
        );
      const held = Promise.withResolvers<Response>();
      const transport = vi
        .fn<typeof fetch>()
        .mockReturnValueOnce(held.promise)
        .mockResolvedValueOnce(
          Response.json({ hosts: [teamComputer, remote(null)] }),
        )
        .mockResolvedValueOnce(new Response(null, { status: 503 }));
      vi.stubGlobal("fetch", transport);
      const first = read();
      await vi.waitFor(() => expect(transport).toHaveBeenCalledTimes(1));
      await read();
      held.resolve(
        Response.json({
          hosts: [
            {
              ...remote(null),
              status: registryRow("remote-host", "offline", null).status,
            },
          ],
        }),
      );
      await first;
      expect(
        fleetRowsOf(await read())?.map((row) => [row.hostId, row.route]),
      ).toEqual([
        ["dev-host", "direct"],
        ["team-computer", "relay"],
        ["remote-host", "relay"],
      ]);
    });

    it("does not serve a keyless listing whose K was learned while it was being read", async () => {
      const read = Promise.withResolvers<Response>();
      const readStarted = Promise.withResolvers<void>();
      let keyAtReadStart: string | null | undefined;
      const host = await devFleet([
        () => {
          keyAtReadStart = settledKey("remote-host");
          readStarted.resolve();
          return read.promise;
        },
      ]);

      const refreshing = host.refreshHostFleet();
      // The signal must land while the read is pending, never before it began.
      await readStarted.promise;
      // Another listing taught this process the K while the read was pending.
      anotherReadSettles(remote(pqKeyWire("mobile-dev-remote")));
      read.resolve(Response.json({ hosts: [remote(null)] }));
      await refreshing;
      expect(keyAtReadStart).toBeNull();

      expect(fleetHostIds(host)).toEqual(["dev-host"]);
    });
  });

  it("listRegisteredHosts publishes nothing for a listing that matches the fleet", async () => {
    const { host } = await signedInOverRegistry([
      registryRow("a-host", "connectable", null),
    ]);
    const revision = host.selectionFleet.snapshot().revision;

    await host.listRegisteredHosts("access-token");

    expect(host.selectionFleet.snapshot().revision).toBe(revision);
  });

  it("refreshHostFleet keeps the newer read's fleet when an older overlapping read finishes last", async () => {
    // The host's own start-up read settles first, so the next two reads are
    // the only ones in flight.
    const reads: ((rows: readonly FleetHostRow[]) => void)[] = [];
    const host = runnerWithFleet(
      () =>
        new Promise<readonly FleetHostRow[]>((resolve) => {
          reads.push(resolve);
        }),
    );
    const row = (hostId: string): FleetHostRow => ({
      hostId,
      sandbox: false,
      teamOwned: false,
      route: "relay",
    });
    await vi.waitFor(() => {
      expect(reads).toHaveLength(1);
    });
    reads[0]?.([]);

    const older = host.refreshHostFleet();
    const newer = host.refreshHostFleet();
    await vi.waitFor(() => {
      expect(reads).toHaveLength(3);
    });
    reads[2]?.([row("newer-host")]);
    await expect(newer).resolves.toEqual({ kind: "published" });
    reads[1]?.([row("older-host")]);

    await expect(older).resolves.toEqual({ kind: "published" });
    expect(
      host.selectionFleet.snapshot().hosts.map((entry) => entry.hostId),
    ).toEqual(["newer-host"]);
  });

  it("refreshHostFleet reports unavailable, and publishes nothing, when the fleet read fails", async () => {
    const host = runnerWithFleet(() => Promise.resolve(null));
    const published = vi.spyOn(host.selectionFleet, "publish");

    await expect(host.refreshHostFleet()).resolves.toEqual({
      kind: "unavailable",
    });

    expect(published).not.toHaveBeenCalled();
  });

  it("refreshHostFleet reports unavailable instead of rejecting when the fleet read throws", async () => {
    const host = runnerWithFleet(() => Promise.reject(new Error("offline")));

    await expect(host.refreshHostFleet()).resolves.toEqual({
      kind: "unavailable",
    });
  });

  it("refreshHostFleet reports superseded, and publishes nothing, when the identity changes during the read", async () => {
    // The host's own start-up read (signed out) is held alongside this one.
    const reads: ((rows: readonly FleetHostRow[]) => void)[] = [];
    const host = runnerWithFleet(
      () =>
        new Promise<readonly FleetHostRow[]>((resolve) => {
          reads.push(resolve);
        }),
    );
    const published = vi.spyOn(host.selectionFleet, "publish");

    const refreshed = host.refreshHostFleet();
    await vi.waitFor(() => {
      expect(reads).toHaveLength(2);
    });
    host.selectionIdentity.set("user-2");
    for (const finishRead of reads) {
      finishRead([
        {
          hostId: "fleet-host",
          sandbox: false,
          teamOwned: false,
          route: "relay",
        },
      ]);
    }

    await expect(refreshed).resolves.toEqual({ kind: "superseded" });
    expect(published).not.toHaveBeenCalled();
  });

  it("publishes a null local-host snapshot synchronously", () => {
    const snapshots: unknown[] = [];

    runner(null).onLocalHostChange((snapshot) => snapshots.push(snapshot));

    expect(snapshots).toEqual([null]);
  });

  it("completes poll-only device authorization and appends return_scheme to the complete URL only", async () => {
    const fetchMock = vi.fn<typeof fetch>();
    fetchMock
      .mockResolvedValueOnce(
        Response.json({
          device_code: "device-code",
          user_code: "ABCDE-FGHIJ",
          verification_uri: "https://app.traycer.test/device",
          verification_uri_complete:
            "https://app.traycer.test/device?user_code=ABCDE-FGHIJ",
          expires_in: 600,
          interval: 1,
        }),
      )
      .mockResolvedValueOnce(new Response(null, { status: 428 }))
      .mockResolvedValueOnce(
        Response.json({ token: "access-token", refreshToken: "refresh-token" }),
      );
    vi.stubGlobal("fetch", fetchMock);

    const session = await runner("traycer").deviceFlow.start();
    expect(session).not.toBeNull();
    if (session === null) return;

    // Desktop parity: only the pre-filled URL the shell opens carries the
    // return scheme - the short display URI stays clean for manual entry.
    expect(session.authorization.verificationUriComplete).toBe(
      "https://app.traycer.test/device?user_code=ABCDE-FGHIJ&return_scheme=traycer",
    );
    expect(session.authorization.verificationUri).toBe(
      "https://app.traycer.test/device",
    );

    const result = new Promise<DeviceFlowResult>((resolve) => {
      session.onResult(resolve);
    });
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
    session.pollNow();

    await expect(result).resolves.toEqual({
      kind: "authorized",
      token: "access-token",
      refreshToken: "refresh-token",
    });
  });

  it("leaves both verification URLs verbatim when no return scheme is registered", async () => {
    const fetchMock = vi.fn<typeof fetch>();
    fetchMock
      .mockResolvedValueOnce(
        Response.json({
          device_code: "device-code",
          user_code: "ABCDE-FGHIJ",
          verification_uri: "https://app.traycer.test/device",
          verification_uri_complete:
            "https://app.traycer.test/device?user_code=ABCDE-FGHIJ",
          expires_in: 600,
          interval: 1,
        }),
      )
      // The session polls immediately on start; keep it parked on a
      // non-terminal response so nothing else fires before we cancel it.
      .mockResolvedValueOnce(new Response(null, { status: 428 }));
    vi.stubGlobal("fetch", fetchMock);

    const session = await runner(null).deviceFlow.start();
    expect(session).not.toBeNull();
    if (session === null) return;

    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));

    expect(session.authorization.verificationUriComplete).toBe(
      "https://app.traycer.test/device?user_code=ABCDE-FGHIJ",
    );
    expect(session.authorization.verificationUri).toBe(
      "https://app.traycer.test/device",
    );

    session.cancel();
  });

  describe("onSystemResumed", () => {
    // `document.visibilityState` is a getter on jsdom's `Document.prototype`;
    // shadowing it per test (and removing the shadow afterwards) is how a
    // hidden <-> visible edge is driven without a real WebView.
    let state: DocumentVisibilityState = "visible";

    beforeEach(() => {
      state = "visible";
      Object.defineProperty(document, "visibilityState", {
        configurable: true,
        get: () => state,
      });
    });

    afterEach(() => {
      Reflect.deleteProperty(document, "visibilityState");
    });

    function setVisibility(next: DocumentVisibilityState): void {
      state = next;
      document.dispatchEvent(new Event("visibilitychange"));
    }

    it("does not fire on subscribe - a cold app start is not a resume", () => {
      const host = runner(null);
      const resumes: number[] = [];
      const subscription = host.onSystemResumed(() => resumes.push(1));

      expect(resumes).toEqual([]);
      subscription.dispose();
    });

    it("iOS: one pause/resume pair emits exactly one resume with a numeric dwell", () => {
      vi.useFakeTimers();
      try {
        vi.setSystemTime(100_000);
        const host = runner(null);
        const dwells: Array<number | null> = [];
        const subscription = host.onSystemResumed((event) =>
          dwells.push(event.backgroundedForMs),
        );
        expect(capacitorEventMocks.pauseListeners).toHaveLength(1);
        expect(capacitorEventMocks.resumeListeners).toHaveLength(1);
        // iOS selects the native lifecycle pair exclusively - the
        // appStateChange inactivity event must not be registered at all, or
        // Face ID / Control Center dwell would count as background.
        expect(capacitorEventMocks.appStateListeners).toHaveLength(0);

        fireAppPause();
        vi.setSystemTime(100_000 + 7_500);
        fireAppResume();

        expect(dwells).toEqual([7_500]);
        subscription.dispose();
      } finally {
        vi.useRealTimers();
      }
    });

    it("iOS: DOM visibility events are not participants - noise in every order is inert", () => {
      const host = runner(null);
      const resumes: number[] = [];
      const subscription = host.onSystemResumed(() => resumes.push(1));

      // DOM edges alone: no episode. (On iOS the WebView's visibility says
      // nothing the OS lifecycle does not say better, and fusing the two is
      // what allowed phantom/duplicate episodes.)
      setVisibility("hidden");
      setVisibility("visible");
      expect(resumes).toEqual([]);

      // DOM noise interleaved with the real pair changes nothing.
      fireAppPause();
      setVisibility("hidden");
      setVisibility("visible");
      fireAppResume();
      expect(resumes).toEqual([1]);

      // A delayed DOM `hidden` after the completed episode opens nothing:
      // the network gate stays foreground and no phantom resume can follow.
      setVisibility("hidden");
      expect(resumes).toEqual([1]);
      fireAppPause();
      fireAppResume();
      expect(resumes).toEqual([1, 1]);

      subscription.dispose();
    });

    it("iOS: a missed DOM foreground cannot strand the tracker - only the selected pair owns state", async () => {
      const host = runner(null);
      const changes: number[] = [];
      const resumes: number[] = [];
      const resumeSubscription = host.onSystemResumed(() => resumes.push(1));
      const networkSubscription = host.onNetworkPathChanged(() =>
        changes.push(1),
      );
      await vi.waitFor(() =>
        expect(capacitorEventMocks.networkListeners).toHaveLength(1),
      );
      await new Promise((resolve) => setTimeout(resolve, 0));

      // DOM goes hidden and NEVER reports visible again (the dropped-edge
      // WebView). The selected pair completes regardless, and the network
      // suppression gate follows the selected pair - not the dead DOM state.
      setVisibility("hidden");
      fireAppPause();
      fireAppResume();
      expect(resumes).toEqual([1]);
      // A beat for the post-resume quarantine to settle before the change.
      await new Promise((resolve) => setTimeout(resolve, 0));
      fireNetworkStatus({ connected: true, connectionType: "cellular" });
      await vi.waitFor(() => expect(changes).toEqual([1]));

      resumeSubscription.dispose();
      networkSubscription.dispose();
    });

    it("iOS: duplicate pause and duplicate/cold resume reports are level-filtered", () => {
      const host = runner(null);
      const resumes: number[] = [];
      const subscription = host.onSystemResumed(() => resumes.push(1));

      fireAppResume();
      expect(resumes).toEqual([]);

      fireAppPause();
      fireAppPause();
      fireAppResume();
      fireAppResume();
      expect(resumes).toEqual([1]);

      subscription.dispose();
    });

    it("iOS: failed native registration falls back to the DOM pair exclusively", async () => {
      capacitorEventMocks.rejectAppListeners = true;
      const host = runner(null);
      const dwells: Array<number | null> = [];
      const subscription = host.onSystemResumed((event) =>
        dwells.push(event.backgroundedForMs),
      );
      // The rejected registrations resolve asynchronously; the DOM fallback
      // installs after the catch runs.
      await new Promise((resolve) => setTimeout(resolve, 0));

      setVisibility("hidden");
      setVisibility("visible");
      // Degraded to DOM means degraded to UNKNOWN dwell - never a number.
      expect(dwells).toEqual([null]);

      subscription.dispose();
    });

    it("iOS: a HALF-registered pair is retired the instant failure is known - before removals settle", async () => {
      // Reject resume after pause writes background state. Invalidate the
      // callback and reset that state before removal settles. DOM takes over
      // only after cleanup and emits one episode with unknown dwell.
      capacitorEventMocks.appHandleRemoveMode = "held";
      capacitorEventMocks.holdAppListenerEvents.add("resume");
      const host = runner(null);
      const dwells: Array<number | null> = [];
      const subscription = host.onSystemResumed((event) =>
        dwells.push(event.backgroundedForMs),
      );
      await vi.waitFor(() =>
        expect(capacitorEventMocks.pauseListeners).toHaveLength(1),
      );
      const retiredPause = capacitorEventMocks.pauseListeners[0];

      // Write a real pause stamp so fallback must clear it.
      retiredPause();

      // The peer registration now fails. Ownership must flip synchronously
      // with the failure being known - removals are still HELD.
      capacitorEventMocks.releaseHeldAppRegistrationWithError("resume");
      await new Promise((resolve) => setTimeout(resolve, 0));

      // The token must silence this callback while removal is pending.
      retiredPause();

      // DOM owns nothing yet: cleanup has not settled, so a visibility
      // cycle produces no episode.
      setVisibility("hidden");
      setVisibility("visible");
      expect(dwells).toEqual([]);

      // Cleanup settles; the DOM pair installs and owns episodes.
      capacitorEventMocks.releaseAppHandleRemovals();
      await new Promise((resolve) => setTimeout(resolve, 0));
      setVisibility("hidden");
      setVisibility("visible");
      // Exactly one episode, and its dwell is null - the pre-failure native
      // stamp was reset, the retired callbacks wrote nothing after.
      expect(dwells).toEqual([null]);

      subscription.dispose();
    });

    it("iOS: a rejected handle removal still completes the fallback to a working DOM pair", async () => {
      capacitorEventMocks.appHandleRemoveMode = "reject";
      capacitorEventMocks.rejectAppListenerEvents.add("resume");
      const host = runner(null);
      const dwells: Array<number | null> = [];
      const subscription = host.onSystemResumed((event) =>
        dwells.push(event.backgroundedForMs),
      );
      await vi.waitFor(() =>
        expect(capacitorEventMocks.pauseListeners).toHaveLength(1),
      );
      const retiredPause = capacitorEventMocks.pauseListeners[0];
      await new Promise((resolve) => setTimeout(resolve, 0));

      retiredPause();
      setVisibility("hidden");
      setVisibility("visible");
      // The failed removal is cleanup, not the safety boundary: DOM owns the
      // (single, null-dwell) episode and the retired callback wrote nothing.
      expect(dwells).toEqual([null]);

      subscription.dispose();
    });

    it("Android: pause under a dialog neither backgrounds nor stamps - appStateChange owns the pair with numeric dwell", () => {
      capacitorEventMocks.platform = "android";
      vi.useFakeTimers();
      try {
        vi.setSystemTime(100_000);
        const host = runner(null);
        const dwells: Array<number | null> = [];
        const subscription = host.onSystemResumed((event) =>
          dwells.push(event.backgroundedForMs),
        );
        // Android must not register the pause/resume pair at all: Activity
        // onPause fires while the app can be fully visible (multi-window, a
        // dialog), so its dwell is not background evidence.
        expect(capacitorEventMocks.pauseListeners).toHaveLength(0);
        expect(capacitorEventMocks.resumeListeners).toHaveLength(0);
        expect(capacitorEventMocks.appStateListeners).toHaveLength(1);

        // A long dialog: pause-shaped events would have faked a >=10s dwell
        // and force-dropped a healthy mux. Nothing happens.
        vi.setSystemTime(100_000 + 60_000);
        expect(dwells).toEqual([]);

        // The real pair: onStop -> onResume, numeric.
        fireAppState(false);
        vi.setSystemTime(100_000 + 72_000);
        fireAppState(true);
        expect(dwells).toEqual([12_000]);

        subscription.dispose();
      } finally {
        vi.useRealTimers();
      }
    });

    it("Web: DOM owns the pair with unknown dwell, and no native listeners are registered", () => {
      capacitorEventMocks.platform = "web";
      const host = runner(null);
      const dwells: Array<number | null> = [];
      const subscription = host.onSystemResumed((event) =>
        dwells.push(event.backgroundedForMs),
      );
      // The Web App plugin emits pause/resume FROM the same DOM visibility
      // event - registering it would double every episode.
      expect(capacitorEventMocks.pauseListeners).toHaveLength(0);
      expect(capacitorEventMocks.resumeListeners).toHaveLength(0);
      expect(capacitorEventMocks.appStateListeners).toHaveLength(0);

      setVisibility("hidden");
      setVisibility("visible");
      expect(dwells).toEqual([null]);

      subscription.dispose();
    });

    it("Web: boot-hidden reports a null dwell on the first visible", () => {
      capacitorEventMocks.platform = "web";
      state = "hidden";
      const host = runner(null);
      const dwells: Array<number | null> = [];
      const subscription = host.onSystemResumed((event) =>
        dwells.push(event.backgroundedForMs),
      );

      setVisibility("visible");

      expect(dwells).toEqual([null]);
      subscription.dispose();
    });

    it("delivers the same resume to every subscriber and drops only the disposed one", () => {
      const host = runner(null);
      const firstResumes: number[] = [];
      const secondResumes: number[] = [];
      const first = host.onSystemResumed(() => firstResumes.push(1));
      const second = host.onSystemResumed(() => secondResumes.push(1));

      fireAppPause();
      fireAppResume();
      expect(firstResumes).toEqual([1]);
      expect(secondResumes).toEqual([1]);

      first.dispose();
      fireAppPause();
      fireAppResume();
      expect(firstResumes).toEqual([1]);
      expect(secondResumes).toEqual([1, 1]);

      second.dispose();
    });

    it("keeps notifying the other subscribers when one throws", () => {
      const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
      const host = runner(null);
      const liveResumes: number[] = [];
      const throwing = host.onSystemResumed(() => {
        throw new Error("subscriber failure");
      });
      const live = host.onSystemResumed(() => liveResumes.push(1));

      fireAppPause();
      fireAppResume();

      expect(liveResumes).toEqual([1]);
      expect(errorSpy).toHaveBeenCalledTimes(1);

      throwing.dispose();
      live.dispose();
      errorSpy.mockRestore();
    });
  });

  describe("voice session", () => {
    let visibility: DocumentVisibilityState = "visible";

    function suspendCauses(host: MobileRunnerHost): {
      readonly causes: SystemSuspendCause[];
      readonly dispose: () => void;
    } {
      const causes: SystemSuspendCause[] = [];
      const subscription = host.onSystemSuspended((cause) => {
        causes.push(cause);
      });
      return { causes, dispose: () => subscription.dispose() };
    }

    function hostWithVoiceAudio(
      permission: MicrophonePermissionState,
      promptAnswer: MicrophonePermissionState,
    ): {
      readonly host: MobileRunnerHost;
      readonly plugin: FakeVoiceAudioPlugin;
      readonly openSettings: Mock<() => Promise<void>>;
    } {
      const plugin = fakeVoiceAudioPlugin(permission, promptAnswer);
      const openSettings = vi.fn<() => Promise<void>>(() => Promise.resolve());
      const host = runnerWithVoiceAudio(
        new MobileVoiceAudio(plugin, openSettings),
      );
      return { host, plugin, openSettings };
    }

    beforeEach(() => {
      visibility = "visible";
      Object.defineProperty(document, "visibilityState", {
        configurable: true,
        get: () => visibility,
      });
    });

    afterEach(() => {
      Reflect.deleteProperty(document, "visibilityState");
    });

    it("grants without prompting when the OS already granted the microphone", async () => {
      const { host, plugin } = hostWithVoiceAudio("granted", "denied");

      await expect(host.requestMicrophoneAccess()).resolves.toBe("granted");
      expect(plugin.requestMicrophone).not.toHaveBeenCalled();
    });

    it("prompts when the OS has not been asked and returns the person's answer", async () => {
      const allowed = hostWithVoiceAudio("prompt", "granted");
      await expect(allowed.host.requestMicrophoneAccess()).resolves.toBe(
        "granted",
      );
      expect(allowed.plugin.requestMicrophone).toHaveBeenCalledTimes(1);

      const refused = hostWithVoiceAudio("prompt", "denied");
      await expect(refused.host.requestMicrophoneAccess()).resolves.toBe(
        "denied",
      );
      expect(refused.plugin.requestMicrophone).toHaveBeenCalledTimes(1);
    });

    it("answers denied without prompting when the person already refused", async () => {
      const { host, plugin } = hostWithVoiceAudio("denied", "granted");

      await expect(host.requestMicrophoneAccess()).resolves.toBe("denied");
      expect(plugin.requestMicrophone).not.toHaveBeenCalled();
    });

    it("opens the app's settings page through the injected opener", async () => {
      const { host, openSettings } = hostWithVoiceAudio("denied", "denied");

      await host.openMicrophoneSettings();

      expect(openSettings).toHaveBeenCalledTimes(1);
    });

    it("tells the plugin when a session goes live and when it stops", async () => {
      const { host, plugin } = hostWithVoiceAudio("granted", "granted");

      await host.setVoiceSessionLive(true);
      await host.setVoiceSessionLive(false);

      expect(plugin.setLive.mock.calls).toEqual([
        [{ live: true }],
        [{ live: false }],
      ]);
    });

    it("without a voice plugin: access resolves granted and nothing throws", async () => {
      const host = runner(null);

      await expect(host.requestMicrophoneAccess()).resolves.toBe("granted");
      await expect(host.openMicrophoneSettings()).resolves.toBeUndefined();
      await expect(host.setVoiceSessionLive(true)).resolves.toBeUndefined();
    });

    it("iOS: raises background once per episode on pause, not on a duplicate pause", () => {
      const { host } = hostWithVoiceAudio("granted", "granted");
      const { causes, dispose } = suspendCauses(host);

      fireAppPause();
      fireAppPause();
      expect(causes).toEqual(["background"]);

      // A completed episode re-arms the edge.
      fireAppResume();
      fireAppPause();
      expect(causes).toEqual(["background", "background"]);

      dispose();
    });

    it("Android: raises background once when appStateChange reports inactive", () => {
      capacitorEventMocks.platform = "android";
      const { host } = hostWithVoiceAudio("granted", "granted");
      const { causes, dispose } = suspendCauses(host);

      // Activity pause under a dialog is not an edge on Android.
      fireAppPause();
      expect(causes).toEqual([]);

      fireAppState(false);
      fireAppState(false);
      expect(causes).toEqual(["background"]);

      dispose();
    });

    it("web: raises background once when the document goes hidden", () => {
      capacitorEventMocks.platform = "web";
      const { host } = hostWithVoiceAudio("granted", "granted");
      const { causes, dispose } = suspendCauses(host);

      visibility = "hidden";
      document.dispatchEvent(new Event("visibilitychange"));
      document.dispatchEvent(new Event("visibilitychange"));

      expect(causes).toEqual(["background"]);
      dispose();
    });

    it("raises interrupted from the plugin's listener", async () => {
      const { host, plugin } = hostWithVoiceAudio("granted", "granted");
      const { causes, dispose } = suspendCauses(host);
      await plugin.interruptionRegistered();

      plugin.fireInterrupted();

      expect(causes).toEqual(["interrupted"]);
      dispose();
    });

    it("raises nothing after dispose and releases the plugin listener", async () => {
      const { host, plugin } = hostWithVoiceAudio("granted", "granted");
      const { causes, dispose } = suspendCauses(host);
      await plugin.interruptionRegistered();

      dispose();
      fireAppPause();
      plugin.fireInterrupted();

      expect(causes).toEqual([]);
      expect(plugin.removeInterruptionListener).toHaveBeenCalledTimes(1);
    });
  });

  describe("onNetworkPathChanged", () => {
    let state: DocumentVisibilityState = "visible";

    beforeEach(() => {
      state = "visible";
      Object.defineProperty(document, "visibilityState", {
        configurable: true,
        get: () => state,
      });
    });

    afterEach(() => {
      Reflect.deleteProperty(document, "visibilityState");
    });

    /** Subscribes and lets the read-listen-read bootstrap settle. */
    async function subscribeNetwork(host: MobileRunnerHost): Promise<{
      readonly changes: number[];
      readonly dispose: () => void;
    }> {
      const changes: number[] = [];
      const subscription = host.onNetworkPathChanged(() => changes.push(1));
      await vi.waitFor(() =>
        expect(capacitorEventMocks.networkListeners).toHaveLength(1),
      );
      // A macrotask beat for the two snapshots + reconcile to land.
      await new Promise((resolve) => setTimeout(resolve, 0));
      return { changes, dispose: () => subscription.dispose() };
    }

    it("fires when the connection type changes while staying connected", async () => {
      const host = runner(null);
      const { changes, dispose } = await subscribeNetwork(host);

      // The Wi-Fi -> cellular handoff: never offline, path moved anyway.
      fireNetworkStatus({ connected: true, connectionType: "cellular" });
      await vi.waitFor(() => expect(changes).toEqual([1]));

      dispose();
    });

    it("fires when connectivity is regained, not when it is lost", async () => {
      const host = runner(null);
      const { changes, dispose } = await subscribeNetwork(host);

      fireNetworkStatus({ connected: false, connectionType: "none" });
      await new Promise((resolve) => setTimeout(resolve, 0));
      expect(changes).toEqual([]);
      fireNetworkStatus({ connected: true, connectionType: "wifi" });
      await vi.waitFor(() => expect(changes).toEqual([1]));

      dispose();
    });

    it("does not fire for a repeat of the same status", async () => {
      const host = runner(null);
      const { changes, dispose } = await subscribeNetwork(host);

      fireNetworkStatus({ connected: true, connectionType: "wifi" });
      await new Promise((resolve) => setTimeout(resolve, 0));
      expect(changes).toEqual([]);

      dispose();
    });

    it("a transition INSIDE the registration gap - visible only as A != B - still signals once", async () => {
      // Snapshot A sees the boot network; the transition lands before the JS
      // listener exists (no callback anywhere); snapshot B sees the result.
      capacitorEventMocks.networkStatusQueue.push(
        { connected: true, connectionType: "wifi" },
        { connected: true, connectionType: "cellular" },
      );
      const host = runner(null);
      const { changes, dispose } = await subscribeNetwork(host);

      expect(changes).toEqual([1]);
      // ...and the baseline adopted B, so a callback re-announcing it is not
      // a second edge.
      fireNetworkStatus({ connected: true, connectionType: "cellular" });
      await new Promise((resolve) => setTimeout(resolve, 0));
      expect(changes).toEqual([1]);

      dispose();
    });

    it("a buffered callback and snapshot B describing the same transition signal once", async () => {
      capacitorEventMocks.holdNetworkSeed = true;
      // Snapshot A (queued answer) sees the offline boot; snapshot B falls
      // back to the live status, which by then reports the regain.
      capacitorEventMocks.networkStatusQueue.push({
        connected: false,
        connectionType: "none",
      });
      const host = runner(null);
      const changes: number[] = [];
      const subscription = host.onNetworkPathChanged(() => changes.push(1));
      await vi.waitFor(() =>
        expect(capacitorEventMocks.networkListeners).toHaveLength(1),
      );

      // The regain arrives as a live callback while the snapshots are held,
      // and B (resolved after release) reports the same post-transition
      // state.
      fireNetworkStatus({ connected: true, connectionType: "wifi" });
      expect(changes).toEqual([]);
      capacitorEventMocks.releaseNetworkSeed();
      await vi.waitFor(() => expect(changes).toEqual([1]));

      subscription.dispose();
    });

    it("a transient flap observed in the buffer still signals once - the socket it killed stays dead", async () => {
      capacitorEventMocks.holdNetworkSeed = true;
      const host = runner(null);
      const changes: number[] = [];
      const subscription = host.onNetworkPathChanged(() => changes.push(1));
      await vi.waitFor(() =>
        expect(capacitorEventMocks.networkListeners).toHaveLength(1),
      );

      // wifi -> cellular -> wifi while bootstrap is held: A and B agree, but
      // the path provably moved twice in between.
      fireNetworkStatus({ connected: true, connectionType: "cellular" });
      fireNetworkStatus({ connected: true, connectionType: "wifi" });
      capacitorEventMocks.releaseNetworkSeed();
      await vi.waitFor(() => expect(changes).toEqual([1]));
      // Exactly once, not once per hop.
      await new Promise((resolve) => setTimeout(resolve, 0));
      expect(changes).toEqual([1]);

      subscription.dispose();
    });

    it("a quiet bootstrap - snapshots and callbacks all agreeing - signals nothing", async () => {
      capacitorEventMocks.holdNetworkSeed = true;
      const host = runner(null);
      const changes: number[] = [];
      const subscription = host.onNetworkPathChanged(() => changes.push(1));
      await vi.waitFor(() =>
        expect(capacitorEventMocks.networkListeners).toHaveLength(1),
      );

      fireNetworkStatus({ connected: true, connectionType: "wifi" });
      capacitorEventMocks.releaseNetworkSeed();
      await new Promise((resolve) => setTimeout(resolve, 0));
      expect(changes).toEqual([]);

      subscription.dispose();
    });

    it("snapshot A failing does not skip B or leak an unhandled rejection - B alone catches the gap", async () => {
      const unhandled: unknown[] = [];
      const onUnhandled = (reason: unknown): void => {
        unhandled.push(reason);
      };
      process.on("unhandledRejection", onUnhandled);
      try {
        // A rejects; the transition that fell before listener registration is
        // visible only as B's differing snapshot.
        capacitorEventMocks.networkStatusFailQueue.push(true);
        capacitorEventMocks.networkStatus = {
          connected: true,
          connectionType: "cellular",
        };
        const host = runner(null);
        const { changes, dispose } = await subscribeNetwork(host);

        // Chain is [B] alone - one observation, no edge, but a live baseline.
        expect(changes).toEqual([]);
        fireNetworkStatus({ connected: true, connectionType: "wifi" });
        await vi.waitFor(() => expect(changes).toEqual([1]));
        await new Promise((resolve) => setTimeout(resolve, 0));
        expect(unhandled).toEqual([]);

        dispose();
      } finally {
        process.off("unhandledRejection", onUnhandled);
      }
    });

    it("snapshot B failing degrades to A as baseline without losing later live edges", async () => {
      const unhandled: unknown[] = [];
      const onUnhandled = (reason: unknown): void => {
        unhandled.push(reason);
      };
      process.on("unhandledRejection", onUnhandled);
      try {
        // A succeeds (wifi); B's read fails.
        capacitorEventMocks.networkStatusFailQueue.push(false, true);
        const host = runner(null);
        const { changes, dispose } = await subscribeNetwork(host);

        expect(changes).toEqual([]);
        fireNetworkStatus({ connected: true, connectionType: "cellular" });
        await vi.waitFor(() => expect(changes).toEqual([1]));
        await new Promise((resolve) => setTimeout(resolve, 0));
        expect(unhandled).toEqual([]);

        dispose();
      } finally {
        process.off("unhandledRejection", onUnhandled);
      }
    });

    it("listener registration failing degrades silently - A settles, nothing crashes", async () => {
      const unhandled: unknown[] = [];
      const onUnhandled = (reason: unknown): void => {
        unhandled.push(reason);
      };
      process.on("unhandledRejection", onUnhandled);
      try {
        capacitorEventMocks.rejectNetworkListener = true;
        const host = runner(null);
        const changes: number[] = [];
        const subscription = host.onNetworkPathChanged(() => changes.push(1));
        await new Promise((resolve) => setTimeout(resolve, 10));
        expect(changes).toEqual([]);
        expect(unhandled).toEqual([]);
        subscription.dispose();
      } finally {
        process.off("unhandledRejection", onUnhandled);
      }
    });

    it("A and the listener BOTH failing degrades silently with no unhandled rejection", async () => {
      const unhandled: unknown[] = [];
      const onUnhandled = (reason: unknown): void => {
        unhandled.push(reason);
      };
      process.on("unhandledRejection", onUnhandled);
      try {
        capacitorEventMocks.networkStatusFailQueue.push(true);
        capacitorEventMocks.rejectNetworkListener = true;
        const host = runner(null);
        const changes: number[] = [];
        const subscription = host.onNetworkPathChanged(() => changes.push(1));
        await new Promise((resolve) => setTimeout(resolve, 10));
        expect(changes).toEqual([]);
        expect(unhandled).toEqual([]);
        subscription.dispose();
      } finally {
        process.off("unhandledRejection", onUnhandled);
      }
    });

    it("a snapshot captured before a newer callback but resolved after it is DISCARDED - the retry adopts the truth", async () => {
      capacitorEventMocks.holdNetworkSeed = true;
      const host = runner(null);
      const changes: number[] = [];
      const subscription = host.onNetworkPathChanged(() => changes.push(1));
      await vi.waitFor(() =>
        expect(capacitorEventMocks.networkListeners).toHaveLength(1),
      );

      // A resolves (wifi, captured at its call).
      capacitorEventMocks.releaseNextSeed();
      await new Promise((resolve) => setTimeout(resolve, 0));
      // B has now been CALLED and captured wifi. The path then drops and the
      // callback beats B's resolution - B's value is stale the moment it
      // resolves.
      capacitorEventMocks.networkStatus = {
        connected: false,
        connectionType: "none",
      };
      fireNetworkCallbackOnly({ connected: false, connectionType: "none" });
      capacitorEventMocks.releaseNextSeed();
      await new Promise((resolve) => setTimeout(resolve, 0));
      // The retry read captures the offline truth; release it.
      capacitorEventMocks.releaseNetworkSeed();
      await new Promise((resolve) => setTimeout(resolve, 0));

      // wifi -> offline is a LOSS: no signal. The discriminating half: had
      // stale B (wifi) been adopted as baseline, the regain below would read
      // wifi -> wifi and be swallowed.
      expect(changes).toEqual([]);
      fireNetworkStatus({ connected: true, connectionType: "wifi" });
      await vi.waitFor(() => expect(changes).toEqual([1]));

      subscription.dispose();
    });

    it("held bootstrap: a background-era observation is retired by the resume - the resume wake is the only owner", async () => {
      capacitorEventMocks.holdNetworkSeed = true;
      const host = runner(null);
      const resumes: number[] = [];
      const resumeSubscription = host.onSystemResumed(() => resumes.push(1));
      const changes: number[] = [];
      const subscription = host.onNetworkPathChanged(() => changes.push(1));
      await vi.waitFor(() =>
        expect(capacitorEventMocks.networkListeners).toHaveLength(1),
      );

      // background -> network change (buffered, tagged background-era) ->
      // foreground -> bootstrap settles.
      fireAppPause();
      fireNetworkStatus({ connected: true, connectionType: "cellular" });
      fireAppResume();
      expect(resumes).toEqual([1]);
      capacitorEventMocks.releaseNetworkSeed();
      await new Promise((resolve) => setTimeout(resolve, 0));

      // Reconciliation rebaselines from the background-era observation but
      // never re-announces it: the resume wake already owns that recovery.
      expect(changes).toEqual([]);
      // The baseline DID advance: re-announcing cellular is not an edge, a
      // real later move is.
      fireNetworkStatus({ connected: true, connectionType: "wifi" });
      await vi.waitFor(() => expect(changes).toEqual([1]));

      resumeSubscription.dispose();
      subscription.dispose();
    });

    it("live path: a change queued in background but delivered after the resume folds into the quarantine", async () => {
      const host = runner(null);
      const resumes: Array<number | null> = [];
      const resumeSubscription = host.onSystemResumed((event) =>
        resumes.push(event.backgroundedForMs),
      );
      const { changes, dispose } = await subscribeNetwork(host);

      fireAppPause();
      // The path moves while backgrounded; iOS delivers the callback only
      // after the app resumes. Model exactly that: truth changes now, the
      // callback arrives after the foreground flip below.
      capacitorEventMocks.networkStatus = {
        connected: true,
        connectionType: "cellular",
      };
      const resumeHandlers = [...capacitorEventMocks.resumeListeners];
      for (const handler of resumeHandlers) {
        handler();
      }
      // Delivered AFTER the foreground flip - inside the quarantine the
      // epoch boundary opened BEFORE the resume wake was issued.
      fireNetworkCallbackOnly({ connected: true, connectionType: "cellular" });
      await new Promise((resolve) => setTimeout(resolve, 0));

      // Exactly one recovery owner: the resume fired, the network edge did
      // not double it.
      expect(resumes).toHaveLength(1);
      expect(changes).toEqual([]);

      // After the quarantine settles, genuine edges flow again.
      await new Promise((resolve) => setTimeout(resolve, 0));
      fireNetworkStatus({ connected: true, connectionType: "wifi" });
      await vi.waitFor(() => expect(changes).toEqual([1]));

      resumeSubscription.dispose();
      dispose();
    });

    it("post-baseline: a stale offline/online pair collapses against the confirmed current status", async () => {
      const host = runner(null);
      const { changes, dispose } = await subscribeNetwork(host);

      // The truth never leaves wifi; the pair exists only in the delivery
      // queue. Each callback is confirmed against the current read, so the
      // stale offline is discarded and the late online has no edge to ride.
      fireNetworkCallbackOnly({ connected: false, connectionType: "none" });
      await new Promise((resolve) => setTimeout(resolve, 0));
      fireNetworkCallbackOnly({ connected: true, connectionType: "wifi" });
      await new Promise((resolve) => setTimeout(resolve, 0));
      expect(changes).toEqual([]);

      // A genuine move still fires.
      fireNetworkStatus({ connected: true, connectionType: "cellular" });
      await vi.waitFor(() => expect(changes).toEqual([1]));

      dispose();
    });

    it("a snapshot HELD across a resume can never become trusted - the late background-era callback seeds, not fires", async () => {
      capacitorEventMocks.holdNetworkSeed = true;
      const host = runner(null);
      const resumes: number[] = [];
      const resumeSubscription = host.onSystemResumed(() => resumes.push(1));
      const changes: number[] = [];
      const subscription = host.onNetworkPathChanged(() => changes.push(1));
      await vi.waitFor(() =>
        expect(capacitorEventMocks.networkListeners).toHaveLength(1),
      );
      // A resolves (Wi-Fi, captured at call); B is now called and parks,
      // its Wi-Fi value captured on THIS side of the suspend.
      capacitorEventMocks.releaseNextSeed();
      await new Promise((resolve) => setTimeout(resolve, 0));
      // The app suspends; the path moves to cellular while suspended; the
      // callback for it is still queued. The resume owns this recovery.
      fireAppPause();
      capacitorEventMocks.networkStatus = {
        connected: true,
        connectionType: "cellular",
      };
      fireAppResume();
      expect(resumes).toEqual([1]);
      // Old B resolves AFTER the resume - cross-epoch. Reconciliation may
      // place it as the baseline but must NOT trust it; the post-resume
      // rebaseline (which reads the cellular truth) establishes trust.
      capacitorEventMocks.releaseNetworkSeed();
      await new Promise((resolve) => setTimeout(resolve, 0));
      await new Promise((resolve) => setTimeout(resolve, 0));

      // The background-era cellular callback lands arbitrarily late. With
      // cross-epoch B trusted this would confirm cellular against trusted
      // Wi-Fi and duplicate the resume-owned recovery.
      fireNetworkCallbackOnly({ connected: true, connectionType: "cellular" });
      await new Promise((resolve) => setTimeout(resolve, 0));
      expect(changes).toEqual([]);

      // Genuine edges flow from the rebaselined truth.
      fireNetworkStatus({ connected: true, connectionType: "wifi" });
      await vi.waitFor(() => expect(changes).toEqual([1]));

      resumeSubscription.dispose();
      subscription.dispose();
    });

    it("B failing with an empty buffer cannot leave pre-resume A trusted across the epoch", async () => {
      capacitorEventMocks.holdNetworkSeed = true;
      const host = runner(null);
      const resumes: number[] = [];
      const resumeSubscription = host.onSystemResumed(() => resumes.push(1));
      const changes: number[] = [];
      const subscription = host.onNetworkPathChanged(() => changes.push(1));
      await vi.waitFor(() =>
        expect(capacitorEventMocks.networkListeners).toHaveLength(1),
      );

      // The suspend crosses bootstrap while A is still parked; B will FAIL,
      // leaving the chain as pre-resume A alone - the tail the trust branch
      // would otherwise bless via its empty-buffer arm.
      fireAppPause();
      capacitorEventMocks.networkStatus = {
        connected: true,
        connectionType: "cellular",
      };
      fireAppResume();
      expect(resumes).toEqual([1]);
      capacitorEventMocks.networkStatusFailQueue.push(true);
      capacitorEventMocks.releaseNetworkSeed();
      await new Promise((resolve) => setTimeout(resolve, 0));
      await new Promise((resolve) => setTimeout(resolve, 0));

      // The late background-era cellular callback: against a trusted
      // pre-resume Wi-Fi baseline this would duplicate the resume-owned
      // recovery.
      fireNetworkCallbackOnly({ connected: true, connectionType: "cellular" });
      await new Promise((resolve) => setTimeout(resolve, 0));
      expect(changes).toEqual([]);

      fireNetworkStatus({ connected: true, connectionType: "wifi" });
      await vi.waitFor(() => expect(changes).toEqual([1]));

      resumeSubscription.dispose();
      subscription.dispose();
    });

    it("held bootstrap: a callback delivered AFTER the resume is still owned by it - no reconcile emit", async () => {
      capacitorEventMocks.holdNetworkSeed = true;
      const host = runner(null);
      const resumes: number[] = [];
      const resumeSubscription = host.onSystemResumed(() => resumes.push(1));
      const changes: number[] = [];
      const subscription = host.onNetworkPathChanged(() => changes.push(1));
      await vi.waitFor(() =>
        expect(capacitorEventMocks.networkListeners).toHaveLength(1),
      );

      // The reorder of the held-bootstrap arm: background -> resume FIRST,
      // the buffered observation arrives after the foreground flip.
      fireAppPause();
      fireAppResume();
      expect(resumes).toEqual([1]);
      fireNetworkStatus({ connected: true, connectionType: "cellular" });
      capacitorEventMocks.releaseNetworkSeed();
      await new Promise((resolve) => setTimeout(resolve, 0));
      await new Promise((resolve) => setTimeout(resolve, 0));

      // The resume owns the episode's recovery whichever side of it the
      // delivery landed on.
      expect(changes).toEqual([]);
      fireNetworkStatus({ connected: true, connectionType: "wifi" });
      await vi.waitFor(() => expect(changes).toEqual([1]));

      resumeSubscription.dispose();
      subscription.dispose();
    });

    it("two callbacks racing before either confirmation resolves commit exactly once - FIFO completion", async () => {
      const host = runner(null);
      const { changes, dispose } = await subscribeNetwork(host);
      // Establish a trusted offline baseline (a loss fires nothing).
      fireNetworkStatus({ connected: false, connectionType: "none" });
      await new Promise((resolve) => setTimeout(resolve, 0));
      expect(changes).toEqual([]);

      // Both regain callbacks arrive back-to-back, synchronously - no
      // macrotask serialization - with every confirmation read HELD.
      capacitorEventMocks.holdNetworkSeed = true;
      capacitorEventMocks.networkStatus = {
        connected: true,
        connectionType: "wifi",
      };
      fireNetworkCallbackOnly({ connected: true, connectionType: "wifi" });
      fireNetworkCallbackOnly({ connected: true, connectionType: "wifi" });
      // FIFO completion: the FIRST callback's read resolves first. Without a
      // single commit owner, both confirmations would compare the same
      // offline baseline against the online truth and force twice.
      capacitorEventMocks.releaseNetworkSeed();
      await vi.waitFor(() => expect(changes).toEqual([1]));
      await new Promise((resolve) => setTimeout(resolve, 0));
      expect(changes).toEqual([1]);
      // Baseline is the newest truth: a re-announce is not an edge.
      fireNetworkStatus({ connected: true, connectionType: "wifi" });
      await new Promise((resolve) => setTimeout(resolve, 0));
      expect(changes).toEqual([1]);

      dispose();
    });

    it("two callbacks racing commit exactly once - OUT-OF-ORDER completion", async () => {
      const host = runner(null);
      const { changes, dispose } = await subscribeNetwork(host);
      fireNetworkStatus({ connected: false, connectionType: "none" });
      await new Promise((resolve) => setTimeout(resolve, 0));
      expect(changes).toEqual([]);

      capacitorEventMocks.holdNetworkSeed = true;
      capacitorEventMocks.networkStatus = {
        connected: true,
        connectionType: "wifi",
      };
      fireNetworkCallbackOnly({ connected: true, connectionType: "wifi" });
      fireNetworkCallbackOnly({ connected: true, connectionType: "wifi" });
      // The SECOND callback's read resolves first: pop the first parked read
      // out of order by resolving from the tail.
      const parked = capacitorEventMocks.pendingSeedReleases.splice(0);
      expect(parked.length).toBeGreaterThanOrEqual(2);
      const lastParked = parked[parked.length - 1];
      lastParked();
      for (const release of parked.slice(0, -1)) {
        release();
      }
      capacitorEventMocks.releaseNetworkSeed();
      await vi.waitFor(() => expect(changes).toEqual([1]));
      await new Promise((resolve) => setTimeout(resolve, 0));
      expect(changes).toEqual([1]);

      dispose();
    });

    it("a failed confirmation marks the baseline untrusted - the next confirmed status seeds without a false edge", async () => {
      const host = runner(null);
      const { changes, dispose } = await subscribeNetwork(host);

      // A stale offline callback whose confirmation READ fails: the raw
      // observation may move the baseline, but only as untrusted.
      capacitorEventMocks.networkStatusFailQueue.push(true);
      fireNetworkCallbackOnly({ connected: false, connectionType: "none" });
      await new Promise((resolve) => setTimeout(resolve, 0));
      expect(changes).toEqual([]);

      // The next CONFIRMED status re-seeds silently. Promoting the
      // unconfirmed offline into a trusted predecessor would fire a false
      // offline -> online regain right here.
      fireNetworkCallbackOnly({ connected: true, connectionType: "wifi" });
      await new Promise((resolve) => setTimeout(resolve, 0));
      expect(changes).toEqual([]);

      // Genuine edges flow again from the re-seeded baseline.
      fireNetworkStatus({ connected: true, connectionType: "cellular" });
      await vi.waitFor(() => expect(changes).toEqual([1]));

      dispose();
    });

    it("a confirmation held across background/resume cannot fire a second wake after the resume's own", async () => {
      const host = runner(null);
      const resumes: number[] = [];
      const resumeSubscription = host.onSystemResumed(() => resumes.push(1));
      const { changes, dispose } = await subscribeNetwork(host);

      // The path moves and its confirmation read parks...
      capacitorEventMocks.holdNetworkSeed = true;
      capacitorEventMocks.networkStatus = {
        connected: true,
        connectionType: "cellular",
      };
      fireNetworkCallbackOnly({ connected: true, connectionType: "cellular" });
      // ...then the app suspends and resumes while the read is in flight.
      // The resume bumps the commit sequence in the pre-handler seam, so the
      // stale confirmation resolving in the foreground cannot compare the
      // pre-resume baseline and double the resume's wake.
      fireAppPause();
      fireAppResume();
      expect(resumes).toEqual([1]);
      capacitorEventMocks.releaseNetworkSeed();
      await new Promise((resolve) => setTimeout(resolve, 0));
      await new Promise((resolve) => setTimeout(resolve, 0));
      expect(changes).toEqual([]);

      // The rebaseline adopted the new truth: re-announce is silent, a real
      // later move fires.
      fireNetworkStatus({ connected: true, connectionType: "cellular" });
      await new Promise((resolve) => setTimeout(resolve, 0));
      expect(changes).toEqual([]);
      fireNetworkStatus({ connected: true, connectionType: "wifi" });
      await vi.waitFor(() => expect(changes).toEqual([1]));

      resumeSubscription.dispose();
      dispose();
    });

    it("a FAILED resume rebaseline retires the pre-background baseline - a late background-era callback seeds, never forces", async () => {
      const host = runner(null);
      const resumes: number[] = [];
      const resumeSubscription = host.onSystemResumed(() => resumes.push(1));
      const { changes, dispose } = await subscribeNetwork(host);

      fireAppPause();
      // The path moves while suspended; the callback is still queued.
      capacitorEventMocks.networkStatus = {
        connected: true,
        connectionType: "cellular",
      };
      // The post-resume rebaseline read FAILS - nothing confirmed describes
      // the new network, and the pre-background baseline must not survive as
      // a trusted predecessor.
      capacitorEventMocks.networkStatusFailQueue.push(true);
      fireAppResume();
      expect(resumes).toEqual([1]);
      await new Promise((resolve) => setTimeout(resolve, 0));

      // The background-era callback lands arbitrarily late, in foreground,
      // and confirms against the CURRENT truth. With the stale wifi baseline
      // still trusted this would be a wifi -> cellular forced wake - the
      // exact double-recovery the resume already owns.
      fireNetworkCallbackOnly({ connected: true, connectionType: "cellular" });
      await new Promise((resolve) => setTimeout(resolve, 0));
      expect(changes).toEqual([]);

      fireNetworkStatus({ connected: true, connectionType: "wifi" });
      await vi.waitFor(() => expect(changes).toEqual([1]));

      resumeSubscription.dispose();
      dispose();
    });

    it("a second resume supersedes the first rebaseline owner - the stale read neither seeds nor closes the window", async () => {
      const host = runner(null);
      const resumes: number[] = [];
      const resumeSubscription = host.onSystemResumed(() => resumes.push(1));
      const { changes, dispose } = await subscribeNetwork(host);

      capacitorEventMocks.holdNetworkSeed = true;
      // First suspend/resume: its rebaseline read parks, capturing cellular.
      capacitorEventMocks.networkStatus = {
        connected: true,
        connectionType: "cellular",
      };
      fireAppPause();
      fireAppResume();
      // Second suspend/resume while the first read is in flight: the newer
      // generation owns the window. Its read captures wifi.
      capacitorEventMocks.networkStatus = {
        connected: true,
        connectionType: "wifi",
      };
      fireAppPause();
      fireAppResume();
      expect(resumes).toEqual([1, 1]);
      // Resolve the STALE first read...
      capacitorEventMocks.releaseNextSeed();
      await new Promise((resolve) => setTimeout(resolve, 0));
      // ...and deliver a callback BEFORE the owning read resolves. The stale
      // read must not have closed the quarantine: this observation folds
      // silently. A second parked read would mean quarantine ended early.
      fireNetworkCallbackOnly({ connected: true, connectionType: "cellular" });
      await new Promise((resolve) => setTimeout(resolve, 0));
      expect(capacitorEventMocks.pendingSeedReleases).toHaveLength(1);
      expect(changes).toEqual([]);
      capacitorEventMocks.releaseNetworkSeed();
      await new Promise((resolve) => setTimeout(resolve, 0));
      expect(changes).toEqual([]);

      // The baseline is the SECOND read's wifi: a cellular move is a real
      // edge. Had the stale first read seeded cellular, this would be a
      // silent re-announce and the edge would vanish.
      fireNetworkStatus({ connected: true, connectionType: "cellular" });
      await vi.waitFor(() => expect(changes).toEqual([1]));

      resumeSubscription.dispose();
      dispose();
    });

    it("suppresses changes while backgrounded and does not replay them on resume", async () => {
      const host = runner(null);
      const { changes, dispose } = await subscribeNetwork(host);

      // iOS: the selected background evidence is the native pause.
      fireAppPause();
      // A backgrounded phone hopping networks must not reopen a splice
      // nobody is looking at.
      fireNetworkStatus({ connected: true, connectionType: "cellular" });
      await new Promise((resolve) => setTimeout(resolve, 0));
      expect(changes).toEqual([]);

      // The tracked status still advanced, so the return itself replays
      // nothing - recovery on resume belongs to the resume edge.
      fireAppResume();
      await new Promise((resolve) => setTimeout(resolve, 0));
      expect(changes).toEqual([]);

      // ...but the NEXT foreground change (after the post-resume quarantine
      // settles) fires against the updated baseline.
      fireNetworkStatus({ connected: true, connectionType: "wifi" });
      await vi.waitFor(() => expect(changes).toEqual([1]));

      dispose();
    });
  });

  it("exposes the registered connector scheme and delegates return events", async () => {
    expect(runner(null).connectorReturnScheme).toBeNull();
    const connectorReturns = new MobileConnectorReturns(
      CONNECTOR_RETURN_CONFIG,
    );
    const host = new MobileRunnerHost({ ...runnerOptions, connectorReturns });
    const receive = vi.fn();
    const subscription = host.onConnectorReturn(receive);

    expect(host.connectorReturnScheme).toBeNull();
    await connectorReturns.checkRegistration({
      hasReturnScheme: async () => ({ registered: true }),
    });
    expect(host.connectorReturnScheme).toBe(CONNECTOR_RETURN_SCHEME);

    connectorReturns.offer(connectorReturnUrl(0x35));
    expect(receive).toHaveBeenCalledWith(connectorReturnDelivery(0x35));
    subscription.dispose();

    connectorReturns.offer(connectorReturnUrl(0x36));
    const nextReceive = vi.fn();
    const nextSubscription = host.onConnectorReturn(nextReceive);

    expect(receive).toHaveBeenCalledTimes(1);
    expect(nextReceive).toHaveBeenCalledWith(connectorReturnDelivery(0x36));
    nextSubscription.dispose();
  });

  it("asks the phone about Telegram only when its scheme is asked for", async () => {
    nativeMocks.canOpenUrl.mockReset();
    const host = runner(null);

    expect(await host.getRegisteredUrlSchemes(["traycer", "slack"])).toEqual(
      [],
    );
    expect(nativeMocks.canOpenUrl).not.toHaveBeenCalled();

    nativeMocks.canOpenUrl.mockResolvedValueOnce({ value: true });
    expect(await host.getRegisteredUrlSchemes(["slack", "tg"])).toEqual(["tg"]);
    expect(nativeMocks.canOpenUrl).toHaveBeenCalledWith({
      url: "tg://resolve",
    });

    nativeMocks.canOpenUrl.mockResolvedValueOnce({ value: false });
    expect(await host.getRegisteredUrlSchemes(["tg"])).toEqual([]);
  });

  describe("onAuthCallback", () => {
    // Same resume source as `onSystemResumed` (see mobile-runner-host.ts):
    // the deep link that fires this carries no payload, so the app-foreground
    // edge IS the callback signal. Mirrors the fixture above exactly.
    let state: DocumentVisibilityState = "visible";

    beforeEach(() => {
      state = "visible";
      Object.defineProperty(document, "visibilityState", {
        configurable: true,
        get: () => state,
      });
    });

    afterEach(() => {
      Reflect.deleteProperty(document, "visibilityState");
    });

    function setVisibility(next: DocumentVisibilityState): void {
      state = next;
      document.dispatchEvent(new Event("visibilitychange"));
    }

    it("does not fire on subscribe - a cold app start is not a callback", () => {
      const host = runner(null);
      const callbacks: number[] = [];
      const subscription = host.onAuthCallback(() => callbacks.push(1));

      expect(callbacks).toEqual([]);
      subscription.dispose();
    });

    it("fires exactly once on the background -> foreground edge", () => {
      const host = runner(null);
      const callbacks: number[] = [];
      const subscription = host.onAuthCallback(() => callbacks.push(1));

      fireAppPause();
      expect(callbacks).toEqual([]);
      fireAppResume();
      expect(callbacks).toEqual([1]);

      subscription.dispose();
    });

    it("stops delivering once disposed", () => {
      const host = runner(null);
      const callbacks: number[] = [];
      const subscription = host.onAuthCallback(() => callbacks.push(1));

      fireAppPause();
      fireAppResume();
      expect(callbacks).toEqual([1]);

      subscription.dispose();

      fireAppPause();
      fireAppResume();
      expect(callbacks).toEqual([1]);
    });

    it("shares the same resume source as onSystemResumed - both fire on one edge", () => {
      const host = runner(null);
      const authCallbacks: number[] = [];
      const systemResumes: number[] = [];
      const authSubscription = host.onAuthCallback(() => authCallbacks.push(1));
      const resumeSubscription = host.onSystemResumed(() =>
        systemResumes.push(1),
      );

      fireAppPause();
      fireAppResume();

      expect(authCallbacks).toEqual([1]);
      expect(systemResumes).toEqual([1]);

      authSubscription.dispose();
      resumeSubscription.dispose();
    });
  });

  describe("pushPermission", () => {
    // Same visibility fixture as the resume tests above: `onChange`'s first
    // source IS the foreground-resume edge.
    let state: DocumentVisibilityState = "visible";

    beforeEach(() => {
      state = "visible";
      Object.defineProperty(document, "visibilityState", {
        configurable: true,
        get: () => state,
      });
    });

    afterEach(() => {
      Reflect.deleteProperty(document, "visibilityState");
      vi.useRealTimers();
      window.localStorage.clear();
    });

    function setVisibility(next: DocumentVisibilityState): void {
      state = next;
      document.dispatchEvent(new Event("visibilitychange"));
    }

    /** For the cases where the OS-settings jump is not what is under test. */
    const OPEN_SETTINGS = async (): Promise<void> => {};

    it("is null where push itself is absent", () => {
      expect(runner(null).pushPermission).toBeNull();
    });

    it("is null when no OS settings page was injected - never a dead button", () => {
      // Both halves or none: a row that can read the permission but cannot
      // open the page to repair it would offer a button that resolves
      // successfully and does nothing.
      expect(
        phoneRunner({
          plugin: new FakePushPlugin(),
          openPushSettings: null,
        }).pushPermission,
      ).toBeNull();
    });

    it("reads the OS answer through the registration object", async () => {
      const plugin = new FakePushPlugin();
      plugin.permission = "prompt-with-rationale";
      const pushPermission = phoneRunner({
        plugin,
        openPushSettings: OPEN_SETTINGS,
      }).pushPermission;
      expect(pushPermission).not.toBeNull();
      if (pushPermission === null) return;

      // Mapped to the shared vocabulary, and never a prompt.
      await expect(pushPermission.get()).resolves.toBe("prompt");
      expect(plugin.requestPermissions).not.toHaveBeenCalled();
    });

    it("fires onChange on the resume edge - the person may have just changed it in OS Settings", () => {
      const pushPermission = phoneRunner({
        plugin: new FakePushPlugin(),
        openPushSettings: OPEN_SETTINGS,
      }).pushPermission;
      expect(pushPermission).not.toBeNull();
      if (pushPermission === null) return;
      const changes: number[] = [];
      const subscription = pushPermission.onChange(() => changes.push(1));

      fireAppPause();
      expect(changes).toEqual([]);
      fireAppResume();
      expect(changes).toEqual([1]);

      subscription.dispose();
      fireAppPause();
      fireAppResume();
      expect(changes).toEqual([1]);
    });

    it("fires onChange after a request settles", async () => {
      const plugin = new FakePushPlugin();
      plugin.permission = "prompt";
      plugin.afterRequest = "granted";
      const pushPermission = phoneRunner({
        plugin,
        openPushSettings: OPEN_SETTINGS,
      }).pushPermission;
      expect(pushPermission).not.toBeNull();
      if (pushPermission === null) return;
      const changes: number[] = [];
      const subscription = pushPermission.onChange(() => changes.push(1));

      await expect(pushPermission.request()).resolves.toBe("granted");
      expect(plugin.requestPermissions).toHaveBeenCalledTimes(1);
      expect(changes).toEqual([1]);

      subscription.dispose();
      await pushPermission.request();
      expect(changes).toEqual([1]);
    });

    it("stores a muted set through the runner and tells subscribers to re-read", async () => {
      vi.useFakeTimers();
      const registration = new MobilePushRegistration({
        plugin: new FakePushPlugin(),
        authnBaseUrl: "http://localhost:32350",
        platform: "ios",
        environment: "sandbox",
        registerToken: async () => ({ kind: "ok" }),
        removeToken: async () => ({ kind: "ok" }),
      });
      registration.start(
        {
          get: async () => ({
            token: "bearer-1",
            refreshToken: "refresh-1",
            savedAt: "2026-08-05T00:00:00.000Z",
            user: { id: "user-1", email: "dev@traycer.ai", name: "Dev" },
          }),
          subscribe: () => ({ dispose: () => {} }),
        },
        { onSystemResumed: () => ({ dispose: () => {} }) },
      );
      const pushPermission = runnerAround(
        registration,
        OPEN_SETTINGS,
      ).pushPermission;
      expect(pushPermission).not.toBeNull();
      if (pushPermission === null) return;
      const changes: number[] = [];
      pushPermission.onChange(() => changes.push(1));

      await pushPermission.setMutedSeverities("user-1", ["info"]);

      expect(changes).toEqual([1]);
      await expect(
        pushPermission.getMutedSeverities("user-1"),
      ).resolves.toEqual(["info"]);
    });

    it("fires onChange when the login session changes - the muted set is per account", async () => {
      const host = runnerAround(
        new MobilePushRegistration({
          plugin: new FakePushPlugin(),
          authnBaseUrl: "http://localhost:32350",
          platform: "ios",
          environment: "sandbox",
          registerToken: async () => ({ kind: "ok" }),
          removeToken: async () => ({ kind: "ok" }),
        }),
        OPEN_SETTINGS,
      );
      const pushPermission = host.pushPermission;
      expect(pushPermission).not.toBeNull();
      if (pushPermission === null) return;
      const changes: number[] = [];
      const subscription = pushPermission.onChange(() => changes.push(1));

      await host.tokenStore.signIn(
        { token: "access-token", refreshToken: "refresh-token" },
        { id: "user-1", email: "user@example.com", name: "User" },
      );
      await vi.waitFor(() => {
        expect(changes).toEqual([1]);
      });

      subscription.dispose();
      // Self-writes notify asynchronously; wait on the store's own signal.
      const second = new Promise<void>((resolve) => {
        host.tokenStore.subscribe(() => resolve());
      });
      await host.tokenStore.signIn(
        { token: "access-token-2", refreshToken: "refresh-token-2" },
        { id: "user-2", email: "user2@example.com", name: "User2" },
      );
      await second;
      expect(changes).toEqual([1]);
    });

    it("reports pending registration until start, and registered once the token is accepted", async () => {
      const plugin = new FakePushPlugin();
      const unstarted = phoneRunner({
        plugin,
        openPushSettings: OPEN_SETTINGS,
      }).pushPermission;
      expect(unstarted).not.toBeNull();
      if (unstarted === null) return;
      expect(unstarted.getRegistrationState()).toBe("pending");
      await expect(unstarted.retryRegistration()).resolves.toBeUndefined();
      expect(plugin.register).not.toHaveBeenCalled();

      const startedPlugin = new FakePushPlugin();
      startedPlugin.permission = "granted";
      const uploaded: string[] = [];
      const registration = new MobilePushRegistration({
        plugin: startedPlugin,
        authnBaseUrl: "http://localhost:32350",
        platform: "ios",
        environment: "sandbox",
        registerToken: async (_authnBaseUrl, _bearer, body) => {
          uploaded.push(body.token);
          return { kind: "ok" };
        },
        removeToken: async () => ({ kind: "ok" }),
      });
      const pushPermission = runnerAround(
        registration,
        OPEN_SETTINGS,
      ).pushPermission;
      expect(pushPermission).not.toBeNull();
      if (pushPermission === null) return;
      const changes: number[] = [];
      const subscription = pushPermission.onChange(() => changes.push(1));
      expect(pushPermission.getRegistrationState()).toBe("pending");

      registration.start(
        {
          get: async () => ({
            token: "bearer-1",
            refreshToken: "refresh-1",
            savedAt: "2026-08-05T00:00:00.000Z",
            user: { id: "user-1", email: "dev@traycer.ai", name: "Dev" },
          }),
          subscribe: () => ({ dispose: () => {} }),
        },
        { onSystemResumed: () => ({ dispose: () => {} }) },
      );
      await vi.waitFor(() => {
        expect(startedPlugin.register).toHaveBeenCalledTimes(1);
      });
      startedPlugin.emitRegistration("apns-token-1");
      await vi.waitFor(() => {
        expect(pushPermission.getRegistrationState()).toBe("registered");
      });
      expect(uploaded).toEqual(["apns-token-1"]);
      expect(changes).toEqual([1]);
      expect(startedPlugin.requestPermissions).not.toHaveBeenCalled();

      subscription.dispose();
      startedPlugin.emitRegistration("apns-token-2");
      await vi.waitFor(() => {
        expect(uploaded).toEqual(["apns-token-1", "apns-token-2"]);
      });
      expect(changes).toEqual([1]);
    });

    it("opens the OS page through the injected fn", async () => {
      const opened: number[] = [];
      const pushPermission = phoneRunner({
        plugin: new FakePushPlugin(),
        openPushSettings: async () => {
          opened.push(1);
        },
      }).pushPermission;
      expect(pushPermission).not.toBeNull();
      if (pushPermission === null) return;

      await pushPermission.openSettings();

      expect(opened).toEqual([1]);
    });

    it("lets an openSettings failure reach the caller's error surface", async () => {
      const pushPermission = phoneRunner({
        plugin: new FakePushPlugin(),
        openPushSettings: async () => {
          throw new Error("the OS refused");
        },
      }).pushPermission;
      expect(pushPermission).not.toBeNull();
      if (pushPermission === null) return;

      await expect(pushPermission.openSettings()).rejects.toThrow(
        "the OS refused",
      );
    });
  });

  describe("in-app auth sheet", () => {
    it("goes to AppLauncher.openUrl when authSheet is null - existing behavior", async () => {
      const host = runnerWithAuthSheet(null);

      await host.openExternalLink("https://example.com/whatever");

      expect(nativeMocks.browserOpen).toHaveBeenCalledWith({
        url: "https://example.com/whatever",
      });
    });

    it("goes to AppLauncher.openUrl and never opens the sheet when there is no live device attempt", async () => {
      const plugin = new FakeAuthSessionPlugin();
      const app = new FakeAppUrlOpenSlice();
      const sheet = new MobileAuthSheet(plugin, app, "traycer");
      const host = runnerWithAuthSheet(sheet);

      await host.openExternalLink(
        "https://app.traycer.test/device?user_code=ABCDE-FGHIJ",
      );

      expect(plugin.open).not.toHaveBeenCalled();
      expect(nativeMocks.browserOpen).toHaveBeenCalledWith({
        url: "https://app.traycer.test/device?user_code=ABCDE-FGHIJ",
      });
    });

    it("opens the sheet with the live verification URL and callbackScheme once a device attempt is in flight, and leaves other URLs to the browser", async () => {
      const fetchMock = vi.fn<typeof fetch>();
      fetchMock
        .mockResolvedValueOnce(Response.json(DEVICE_AUTHORIZE_RESPONSE))
        // Kept pending for the rest of the test so the attempt stays live.
        .mockResolvedValue(new Response(null, { status: 428 }));
      vi.stubGlobal("fetch", fetchMock);

      const plugin = new FakeAuthSessionPlugin();
      const app = new FakeAppUrlOpenSlice();
      const sheet = new MobileAuthSheet(plugin, app, "traycer");
      const host = runnerWithAuthSheet(sheet);

      const session = await host.deviceFlow.start();
      expect(session).not.toBeNull();
      if (session === null) return;
      await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));

      await host.openExternalLink(
        session.authorization.verificationUriComplete,
      );

      expect(plugin.open).toHaveBeenCalledTimes(1);
      expect(plugin.open).toHaveBeenCalledWith({
        url: session.authorization.verificationUriComplete,
        callbackScheme: "traycer",
      });
      expect(nativeMocks.browserOpen).not.toHaveBeenCalled();

      nativeMocks.browserOpen.mockClear();
      await host.openExternalLink("https://example.com/something-else");
      expect(plugin.open).toHaveBeenCalledTimes(1);
      expect(nativeMocks.browserOpen).toHaveBeenCalledWith({
        url: "https://example.com/something-else",
      });

      session.cancel();
    });

    it("falls back to AppLauncher.openUrl with the same url when the sheet's open rejects", async () => {
      const fetchMock = vi.fn<typeof fetch>();
      fetchMock
        .mockResolvedValueOnce(Response.json(DEVICE_AUTHORIZE_RESPONSE))
        .mockResolvedValue(new Response(null, { status: 428 }));
      vi.stubGlobal("fetch", fetchMock);

      const plugin = new FakeAuthSessionPlugin();
      plugin.open.mockRejectedValue(new Error("OS refused to present"));
      const app = new FakeAppUrlOpenSlice();
      const sheet = new MobileAuthSheet(plugin, app, "traycer");
      const host = runnerWithAuthSheet(sheet);

      const session = await host.deviceFlow.start();
      expect(session).not.toBeNull();
      if (session === null) return;
      await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));

      await host.openExternalLink(
        session.authorization.verificationUriComplete,
      );

      expect(nativeMocks.browserOpen).toHaveBeenCalledWith({
        url: session.authorization.verificationUriComplete,
      });

      session.cancel();
    });

    it("onAuthCallback fires when the sheet's own completion resolves callback", async () => {
      const plugin = new FakeAuthSessionPlugin();
      plugin.open.mockResolvedValue({ outcome: "callback" });
      const app = new FakeAppUrlOpenSlice();
      const sheet = new MobileAuthSheet(plugin, app, "traycer");
      const host = runnerWithAuthSheet(sheet);
      const callbacks: number[] = [];
      const subscription = host.onAuthCallback(() => callbacks.push(1));

      await expect(sheet.open("https://app.traycer.test/device")).resolves.toBe(
        true,
      );

      expect(callbacks).toEqual([1]);
      subscription.dispose();
    });

    it("onAuthCallback fires when the fake app slice emits appUrlOpen for the return link", async () => {
      const plugin = new FakeAuthSessionPlugin();
      const app = new FakeAppUrlOpenSlice();
      const sheet = new MobileAuthSheet(plugin, app, "traycer");
      const host = runnerWithAuthSheet(sheet);
      const callbacks: number[] = [];
      const subscription = host.onAuthCallback(() => callbacks.push(1));
      await flushMicrotasks();

      app.fire("traycer://auth/callback");

      expect(callbacks).toEqual([1]);
      subscription.dispose();
    });

    it("stops firing after dispose - neither the sheet completion nor appUrlOpen reaches it", async () => {
      const plugin = new FakeAuthSessionPlugin();
      plugin.open.mockResolvedValue({ outcome: "callback" });
      const app = new FakeAppUrlOpenSlice();
      const sheet = new MobileAuthSheet(plugin, app, "traycer");
      const host = runnerWithAuthSheet(sheet);
      const callbacks: number[] = [];
      const subscription = host.onAuthCallback(() => callbacks.push(1));
      await flushMicrotasks();

      subscription.dispose();

      await sheet.open("https://app.traycer.test/device");
      app.fire("traycer://auth/callback");

      expect(callbacks).toEqual([]);
    });

    it("closes the sheet when the device poll settles authorized", async () => {
      const fetchMock = vi.fn<typeof fetch>();
      fetchMock
        .mockResolvedValueOnce(Response.json(DEVICE_AUTHORIZE_RESPONSE))
        // Kept pending until the sheet is opened, then the authorized poll.
        .mockResolvedValueOnce(new Response(null, { status: 428 }))
        .mockResolvedValueOnce(
          Response.json({
            token: "access-token",
            refreshToken: "refresh-token",
          }),
        );
      vi.stubGlobal("fetch", fetchMock);

      const plugin = new FakeAuthSessionPlugin();
      const app = new FakeAppUrlOpenSlice();
      const sheet = new MobileAuthSheet(plugin, app, "traycer");
      const host = runnerWithAuthSheet(sheet);

      const session = await host.deviceFlow.start();
      expect(session).not.toBeNull();
      if (session === null) return;
      await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));

      // Drive the sheet open first, so `presented` is true when the poll
      // settles - close() is now a no-op unless a sheet this object opened
      // may still be up.
      await host.openExternalLink(
        session.authorization.verificationUriComplete,
      );
      expect(plugin.open).toHaveBeenCalledTimes(1);

      const result = new Promise<DeviceFlowResult>((resolve) => {
        session.onResult(resolve);
      });
      session.pollNow();

      await expect(result).resolves.toEqual({
        kind: "authorized",
        token: "access-token",
        refreshToken: "refresh-token",
      });
      expect(plugin.close).toHaveBeenCalledTimes(1);
    });

    it("closes the sheet when the device poll settles expired", async () => {
      const fetchMock = vi.fn<typeof fetch>();
      fetchMock
        .mockResolvedValueOnce(Response.json(DEVICE_AUTHORIZE_RESPONSE))
        .mockResolvedValueOnce(new Response(null, { status: 428 }))
        .mockResolvedValueOnce(
          Response.json({ error: "expired" }, { status: 400 }),
        );
      vi.stubGlobal("fetch", fetchMock);

      const plugin = new FakeAuthSessionPlugin();
      const app = new FakeAppUrlOpenSlice();
      const sheet = new MobileAuthSheet(plugin, app, "traycer");
      const host = runnerWithAuthSheet(sheet);

      const session = await host.deviceFlow.start();
      expect(session).not.toBeNull();
      if (session === null) return;
      await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));

      await host.openExternalLink(
        session.authorization.verificationUriComplete,
      );
      expect(plugin.open).toHaveBeenCalledTimes(1);

      const result = new Promise<DeviceFlowResult>((resolve) => {
        session.onResult(resolve);
      });
      session.pollNow();

      await expect(result).resolves.toEqual({ kind: "expired" });
      expect(plugin.close).toHaveBeenCalledTimes(1);
    });

    it("closes the sheet when the session is cancelled after opening", async () => {
      const fetchMock = vi.fn<typeof fetch>();
      fetchMock
        .mockResolvedValueOnce(Response.json(DEVICE_AUTHORIZE_RESPONSE))
        // Kept pending for the rest of the test so the attempt stays live.
        .mockResolvedValue(new Response(null, { status: 428 }));
      vi.stubGlobal("fetch", fetchMock);

      const plugin = new FakeAuthSessionPlugin();
      const app = new FakeAppUrlOpenSlice();
      const sheet = new MobileAuthSheet(plugin, app, "traycer");
      const host = runnerWithAuthSheet(sheet);

      const session = await host.deviceFlow.start();
      expect(session).not.toBeNull();
      if (session === null) return;
      await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));

      await host.openExternalLink(
        session.authorization.verificationUriComplete,
      );
      expect(plugin.open).toHaveBeenCalledTimes(1);

      session.cancel();

      expect(plugin.close).toHaveBeenCalledTimes(1);
    });

    it("does not close the sheet when the device poll settles denied", async () => {
      const fetchMock = vi.fn<typeof fetch>();
      fetchMock
        .mockResolvedValueOnce(Response.json(DEVICE_AUTHORIZE_RESPONSE))
        // Kept pending until the sheet is opened, then the denied poll.
        .mockResolvedValueOnce(new Response(null, { status: 428 }))
        .mockResolvedValueOnce(
          Response.json({ error: "access_denied" }, { status: 400 }),
        );
      vi.stubGlobal("fetch", fetchMock);

      const plugin = new FakeAuthSessionPlugin();
      const app = new FakeAppUrlOpenSlice();
      const sheet = new MobileAuthSheet(plugin, app, "traycer");
      const host = runnerWithAuthSheet(sheet);

      const session = await host.deviceFlow.start();
      expect(session).not.toBeNull();
      if (session === null) return;
      await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));

      // Drive the sheet open first, so `presented` is true when the poll
      // settles - close() is now a no-op unless a sheet this object opened
      // may still be up.
      await host.openExternalLink(
        session.authorization.verificationUriComplete,
      );
      expect(plugin.open).toHaveBeenCalledTimes(1);

      const result = new Promise<DeviceFlowResult>((resolve) => {
        session.onResult(resolve);
      });
      session.pollNow();

      await expect(result).resolves.toEqual({ kind: "denied" });
      expect(plugin.close).not.toHaveBeenCalled();
    });

    it("goes to AppLauncher.openUrl and does not reopen the sheet once the poll has settled authorized", async () => {
      const fetchMock = vi.fn<typeof fetch>();
      fetchMock
        .mockResolvedValueOnce(Response.json(DEVICE_AUTHORIZE_RESPONSE))
        .mockResolvedValueOnce(new Response(null, { status: 428 }))
        .mockResolvedValueOnce(
          Response.json({
            token: "access-token",
            refreshToken: "refresh-token",
          }),
        );
      vi.stubGlobal("fetch", fetchMock);

      const plugin = new FakeAuthSessionPlugin();
      const app = new FakeAppUrlOpenSlice();
      const sheet = new MobileAuthSheet(plugin, app, "traycer");
      const host = runnerWithAuthSheet(sheet);

      const session = await host.deviceFlow.start();
      expect(session).not.toBeNull();
      if (session === null) return;
      await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));

      const result = new Promise<DeviceFlowResult>((resolve) => {
        session.onResult(resolve);
      });
      session.pollNow();
      await expect(result).resolves.toEqual({
        kind: "authorized",
        token: "access-token",
        refreshToken: "refresh-token",
      });

      // The session settled - isLive is now false, so this URL is no longer
      // the live verification URL and must fall through to the browser.
      await host.openExternalLink(
        session.authorization.verificationUriComplete,
      );

      expect(plugin.open).not.toHaveBeenCalled();
      expect(nativeMocks.browserOpen).toHaveBeenCalledWith({
        url: session.authorization.verificationUriComplete,
      });
    });

    it("goes to AppLauncher.openUrl and does not open the sheet once the session was cancelled", async () => {
      const fetchMock = vi.fn<typeof fetch>();
      fetchMock
        .mockResolvedValueOnce(Response.json(DEVICE_AUTHORIZE_RESPONSE))
        // Kept pending for the rest of the test so the attempt would stay
        // live if not for the cancel below.
        .mockResolvedValue(new Response(null, { status: 428 }));
      vi.stubGlobal("fetch", fetchMock);

      const plugin = new FakeAuthSessionPlugin();
      const app = new FakeAppUrlOpenSlice();
      const sheet = new MobileAuthSheet(plugin, app, "traycer");
      const host = runnerWithAuthSheet(sheet);

      const session = await host.deviceFlow.start();
      expect(session).not.toBeNull();
      if (session === null) return;
      await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));

      session.cancel();

      // The session is cancelled - isLive is now false, so this URL is no
      // longer the live verification URL and must fall through to the browser.
      await host.openExternalLink(
        session.authorization.verificationUriComplete,
      );

      expect(plugin.open).not.toHaveBeenCalled();
      expect(nativeMocks.browserOpen).toHaveBeenCalledWith({
        url: session.authorization.verificationUriComplete,
      });
    });
  });

  describe("sandboxArtifacts", () => {
    it("wires the native artifact bridge on iOS, under iOS's own policy source", () => {
      capacitorEventMocks.native = true;
      capacitorEventMocks.platform = "ios";
      const host = runner(null);

      expect(host.sandboxArtifacts).toBeInstanceOf(MobileSandboxArtifacts);
      expect(host.sandboxArtifacts?.policySource).toBe("traycer-artifact:");
    });

    it("wires the native artifact bridge on Android, which needs no extra CSP policy source", () => {
      capacitorEventMocks.native = true;
      capacitorEventMocks.platform = "android";
      const host = runner(null);

      expect(host.sandboxArtifacts).toBeInstanceOf(MobileSandboxArtifacts);
      expect(host.sandboxArtifacts?.policySource).toBeNull();
    });

    it("serves no artifact bridge at all in the browser-tab build", () => {
      capacitorEventMocks.native = false;
      const host = runner(null);

      expect(host.sandboxArtifacts).toBeNull();
    });
  });

  /**
   * The phone's real composition - this runner host under the real
   * `AuthService` and the directory the app builds on it - against a registry
   * whose answers the test scripts, one per `GET /api/v3/hosts` in call order.
   * Asserts what the "Couldn't load your hosts" card reads:
   * `hasFailedDiscovery()`.
   */
  describe("the hosts card reflects the listing the person can see", () => {
    const opened: Array<{
      readonly auth: AuthService;
      readonly directory: HostDirectoryService;
    }> = [];

    afterEach(() => {
      for (const { auth, directory } of opened.splice(0)) {
        directory.dispose();
        auth.dispose();
      }
      useAuthStore.getState().setSignedOut();
    });

    function userRecordResponse(userId: string): Response {
      return Response.json(
        {
          user: {
            id: userId,
            name: "User",
            providerId: `gh-${userId}`,
            providerHandle: userId,
            providerType: "GITHUB",
            email: "user@example.com",
            avatarUrl: null,
            activatedAt: null,
            createdAt: "2026-01-01T00:00:00.000Z",
            updatedAt: "2026-01-01T00:00:00.000Z",
            lastSeenAt: null,
            privacyMode: false,
            isLearningEnabled: true,
          },
          userSubscription: {
            id: `sub-${userId}`,
            userID: userId,
            orgID: null,
            teamID: null,
            customerId: `cus-${userId}`,
            createdAt: "2026-01-01T00:00:00.000Z",
            updatedAt: "2026-01-01T00:00:00.000Z",
            subscriptionExpiry: null,
            trialEndsAt: null,
            subscriptionStatus: "FREE",
            hasPaymentMethod: false,
            isInTrial: false,
            rechargeRateSeconds: 0,
          },
          teamSubscriptions: [],
          payAsYouGoUsage: { allowPayAsYouGo: false },
        },
        { headers: { "x-traycer-user-record-version": "2.0" } },
      );
    }

    /**
     * Signs `user-1` in on a phone whose registry lists `a-host` while
     * `registry.answers` is empty, and otherwise answers each read with the
     * next scripted answer. The directory is built but not started.
     */
    async function signedInPhone(initial: "ok" | "fail") {
      const registry = {
        answers: [initial],
        reads: 0,
      };
      vi.stubGlobal(
        "fetch",
        vi.fn<typeof fetch>((input) => {
          const url = String(input);
          if (url.includes("/api/v3/user/negotiated")) {
            return Promise.resolve(userRecordResponse("user-1"));
          }
          if (!url.includes("/api/v3/hosts")) {
            return Promise.resolve(new Response(null, { status: 404 }));
          }
          registry.reads += 1;
          const answer = registry.answers.shift() ?? "ok";
          return Promise.resolve(
            answer === "ok"
              ? Response.json({
                  hosts: [registryRow("a-host", "connectable", null)],
                })
              : new Response(null, { status: 503 }),
          );
        }),
      );
      const host = isMobileApp()
        ? new MobileRunnerHost({
            ...runnerOptions,
            savedHosts: installSavedHosts(runnerOptions.authnBaseUrl),
          })
        : runner(null);
      const refreshes = vi.spyOn(host, "refreshHostFleet");
      await host.tokenStore.signIn(
        { token: "access-token", refreshToken: "refresh-token" },
        { id: "user-1", email: "user@example.com", name: "User" },
      );
      await vi.waitFor(() => {
        expect(host.selectionIdentity.current().identityKey).toBe("user-1");
      });
      await refreshes.mock.results.at(-1)?.value;
      const auth = new AuthService({ runnerHost: host });
      await auth.start();
      await vi.waitFor(() => {
        expect(useAuthStore.getState().status).toBe("signed-in");
      });
      const directory = createAuthBoundHostDirectory({
        auth,
        runnerHost: host,
        remoteFetcher: null,
        localHostIdSeeder: () => Promise.resolve(null),
        onRegistryPollTick: null,
      });
      opened.push({ auth, directory });
      return { host, auth, directory, registry, refreshes };
    }

    /**
     * Scripts the host-list reads alone. An identity check can still be
     * retrying from an earlier sign-in, and must not take a scripted list.
     */
    function stubHostReads(reads: typeof fetch): void {
      vi.stubGlobal(
        "fetch",
        (input: RequestInfo | URL, init: RequestInit | undefined) =>
          String(input).includes("/api/v3/hosts")
            ? reads(input, init)
            : Promise.resolve(userRecordResponse("user-1")),
      );
    }

    async function listedHostIds(
      directory: HostDirectoryService,
    ): Promise<string[]> {
      return (await directory.list()).map((entry) => entry.hostId);
    }

    describe("directory replies overtaken by a phone fleet read", () => {
      beforeEach(() => {
        clearHostKeyPinStore();
        setMobileApp(true);
      });

      afterEach(() => {
        setMobileApp(false);
        clearHostKeyPinStore();
        window.localStorage.clear();
      });

      const x = {
        ...registryRow("x", "connectable", null),
        publicKey: staticKeyHex("x-current"),
        pqPublicKey: pqKeyWire("x-current"),
        registrationRevision: "7",
      };
      /** The saved list as a released version of the app reads it. */
      const released = (rows: readonly HostListItem[]) =>
        rows.map(({ registrationRevision: _revision, ...row }) => row);
      const y = {
        ...registryRow("y", "connectable", null),
        publicKey: staticKeyHex("y"),
        pqPublicKey: null,
      };
      function offline(row: HostListItem): HostListItem {
        return { ...row, status: { ...row.status, connectivity: "offline" } };
      }
      async function overlap(rows: HostListItem[]) {
        const { host, auth, directory } = await signedInPhone("ok");
        const sent = Promise.withResolvers<void>();
        const late = Promise.withResolvers<Response>();
        const second = Promise.withResolvers<void>();
        const pending = Promise.withResolvers<Response>();
        let settled: readonly HostListItem[] | null = null;
        stubHostReads(
          vi
            .fn<typeof fetch>()
            .mockResolvedValueOnce(Response.json({ hosts: rows }))
            .mockImplementationOnce(() => {
              sent.resolve();
              return late.promise;
            })
            .mockImplementationOnce(() => {
              second.resolve();
              return pending.promise;
            })
            .mockImplementation(async () =>
              settled === null
                ? new Response(null, { status: 503 })
                : Response.json({ hosts: settled }),
            ),
        );
        await directory.start();
        const saved = readRememberedHosts("user-1");
        expect(saved).toEqual(released(rows));
        const refresh = directory.refresh();
        await sent.promise;
        const fleet = host.refreshHostFleet();
        await second.promise;
        async function deliver(hosts: HostListItem[]) {
          late.resolve(Response.json({ hosts }));
          await refresh;
        }
        return {
          host,
          directory,
          auth,
          late,
          refresh,
          saved,
          fleet,
          pending,
          deliver,
          /** What the one read that settles two disagreeing ones answers. */
          settleOn(rows: readonly HostListItem[]) {
            settled = rows;
          },
          async joinedListing(current: HostListItem[], older: HostListItem[]) {
            settled = current;
            pending.resolve(Response.json({ hosts: current }));
            await fleet;
            const query = auth.fetchRegisteredHosts(
              auth.currentAuthEra(),
              "registry-query:user-action",
            );
            await deliver(older);
            return query;
          },
        };
      }

      const unkeyed = { ...x, pqPublicKey: null };
      const priorStatic = {
        ...unkeyed,
        publicKey: staticKeyHex("x-old"),
        registrationRevision: "3",
      };
      it.each([
        {
          name: "different pair",
          current: x,
          prior: priorStatic,
        },
        {
          name: "different static key only",
          current: unkeyed,
          prior: offline(priorStatic),
        },
        {
          name: "equivalent encoding",
          current: x,
          prior: {
            ...offline(x),
            publicKey: Buffer.from(x.publicKey, "hex").toString("base64"),
          },
        },
      ])(
        "keeps the published target and saved row for a late reply ($name)",
        async ({ current, prior }) => {
          const { directory, saved, fleet, pending, deliver } = await overlap([
            current,
          ]);
          pending.resolve(Response.json({ hosts: [current] }));
          expect(await fleet).toEqual({ kind: "published" });
          await deliver([prior]);
          expect.soft(readRememberedHosts("user-1")).toEqual(saved);
          expect(directory.findById("x")).toMatchObject({
            publicKey: current.publicKey,
            pqPublicKey: current.pqPublicKey,
            remoteStatus: { connectivity: "connectable" },
          });
        },
      );

      it("starts a new sign-in of the same account from its own listing, and keeps the saved one", async () => {
        const { host, directory, saved, fleet, pending, deliver } =
          await overlap([y]);
        await host.tokenStore.signIn(
          { token: "access-token-2", refreshToken: "refresh-token-2" },
          { id: "user-1", email: "user@example.com", name: "User" },
        );
        pending.resolve(new Response(null, { status: 503 }));
        await fleet;
        await deliver([offline(y)]);
        expect(directory.findById("y")).toBeNull();
        expect(readRememberedHosts("user-1")).toEqual(saved);
      });

      it.each(["fleet first", "directory first"])(
        "keeps Settings at delivery and publishes the newest admitted list (%s)",
        async (order) => {
          const { directory, auth, fleet, pending, deliver } = await overlap([
            priorStatic,
            y,
          ]);
          const current = {
            ...unkeyed,
            displayName: "Current",
            platform: "linux",
          } satisfies HostListItem;
          const publish = async () => {
            pending.resolve(Response.json({ hosts: [current, y] }));
            await fleet;
          };
          const first = order === "fleet first";
          if (first) await publish();
          const query = auth.fetchRegisteredHosts(
            auth.currentAuthEra(),
            "registry-query:user-action",
          );
          await deliver([x, offline(y)]);
          const listing = await query;
          if (!listing) throw new Error("Missing Settings listing");
          const settings = async () =>
            buildHostScopeOptions({
              directory: await directory.list(),
              registry: listing.hosts,
              localHostId: null,
              activeHostId: null,
              localService: undefined,
              localPlatform: null,
              hasLiveSession: () => false,
              leases: [],
              authorityAttached: true,
              localHostSettingUp: false,
              localHostTerminalRunNote: null,
              sandboxes: null,
              sandboxListFailed: false,
              nowMs: Date.now(),
            }).find((row) => row.hostId === "x");
          // Whichever list names x's second key, the one without it is refused.
          if (!first) {
            expect(await settings()).toMatchObject({
              registered: true,
              updateState: "current",
            });
            await publish();
          }
          expect(listing.hosts).toEqual(first ? [y] : [x, offline(y)]);
          expect(settledKey("x")).toBe(x.pqPublicKey);
          expect(directory.findById("x")).toBeNull();
          expect(directory.findById("y")).toMatchObject({
            remoteStatus: { connectivity: "connectable" },
          });
          // Saved before the key was known. The next start checks each row.
          expect(readRememberedHosts("user-1")).toEqual(
            released(first ? [current, y] : [y]),
          );
        },
      );

      it.each(["stale", "failure", "omitted"])(
        "replaces a saved target before the directory returns and through relaunch (%s)",
        async (state) => {
          const old = { ...priorStatic, pqPublicKey: pqKeyWire("x-old") };
          const { directory, auth, late, refresh, pending, fleet } =
            await overlap([old]);
          pending.resolve(Response.json({ hosts: [x] }));
          await fleet;
          const check = () => {
            expect(directory.findById("x")).toMatchObject({
              publicKey: x.publicKey,
              pqPublicKey: x.pqPublicKey,
            });
            expect(readRememberedHosts("user-1")).toEqual(released([x]));
            expect(directory.hasFailedDiscovery()).toBe(false);
          };
          check();
          const joined = auth.fetchRegisteredHosts(
            auth.currentAuthEra(),
            "registry-query:user-action",
          );
          late.resolve(
            state === "failure"
              ? new Response(null, { status: 503 })
              : Response.json({ hosts: state === "omitted" ? [] : [old] }),
          );
          if (state === "failure")
            await expect(joined).rejects.toThrow("Couldn't reach Traycer");
          else expect(await joined).toEqual({ hosts: [x] });
          await refresh;
          check();
          directory.dispose();
          auth.dispose();
          opened.pop();
          useAuthStore.getState().setSignedOut();
          clearHostKeyPinStore();
          const next = await signedInPhone("fail");
          const held = Promise.withResolvers<Response>();
          vi.stubGlobal("fetch", () => held.promise);
          await next.directory.startSeeded();
          await vi.waitFor(() =>
            expect(next.directory.findById("x")).toMatchObject({
              publicKey: x.publicKey,
              pqPublicKey: x.pqPublicKey,
            }),
          );
          expect(next.directory.awaitsFirstListing()).toBe(true);
          const settled = next.directory.refresh();
          held.resolve(Response.json({ hosts: [x] }));
          await settled;
        },
      );

      it("keeps a current empty fleet empty when the older read returns a computer", async () => {
        const { host, directory, joinedListing } = await overlap([unkeyed]);
        expect(await joinedListing([], [x])).toEqual({ hosts: [] });
        expect(await listedHostIds(directory)).toEqual([]);
        expect(readRememberedHosts("user-1")).toEqual([]);
        expect(host.selectionFleet.snapshot().hosts).toEqual([]);
        expect(settledKey("x")).toBeNull();
      });

      it("retains an omitted computer and ignores a late addition", async () => {
        const { joinedListing } = await overlap([x, y]);
        const listing = await joinedListing(
          [y, x],
          [registryRow("late", "connectable", null), offline(y)],
        );
        expect(listing).toEqual({ hosts: [y, x] });
      });

      it.each<{ name: string; owner: HostListItem["owner"] }>([
        { name: "kind", owner: { kind: "user", id: "user-1" } },
        { name: "id", owner: { kind: "team", id: "other", name: "Other" } },
      ])(
        "ignores late status after an owner $name change with identical keys",
        async ({ owner }) => {
          const current: HostListItem = {
            ...x,
            kind: "machine",
            owner: { kind: "team", id: "shared", name: "Current" },
          };
          const { joinedListing } = await overlap([{ ...current, owner }]);
          const listing = await joinedListing(
            [current],
            [{ ...offline(current), owner }],
          );
          expect(listing).toEqual({ hosts: [current] });
          expect(readRememberedHosts("user-1")).toEqual(released([current]));
        },
      );

      it.each(["pending", "failed"])(
        "accepts the first key and saves the listing while the newer fleet is %s",
        async (state) => {
          const { directory, fleet, pending, deliver } = await overlap([
            unkeyed,
            y,
          ]);
          const fail = () =>
            pending.resolve(new Response(null, { status: 503 }));
          if (state === "failed") {
            fail();
            expect(await fleet).toEqual({ kind: "unavailable" });
          }
          await deliver([x, offline(y)]);
          if (state === "pending") {
            fail();
            await fleet;
          }
          expect(readRememberedHosts("user-1")).toEqual(released([x]));
          expect(settledKey("x")).toBe(x.pqPublicKey);
          expect(directory.findById("x")).toMatchObject({
            pqPublicKey: x.pqPublicKey,
          });
          expect(directory.findById("y")).toMatchObject({
            remoteStatus: { connectivity: "offline" },
          });
        },
      );

      it("keeps a fleet success when the directory joins an older Settings failure", async () => {
        const { host, auth, directory } = await signedInPhone("ok");
        await directory.start();
        const older = Promise.withResolvers<Response>();
        const transport = vi
          .fn<typeof fetch>()
          .mockReturnValueOnce(older.promise)
          .mockImplementation(async () => Response.json({ hosts: [x] }));
        vi.stubGlobal("fetch", transport);
        const query = auth.fetchRegisteredHosts(
          auth.currentAuthEra(),
          "registry-query:user-action",
        );
        await vi.waitFor(() => expect(transport).toHaveBeenCalledTimes(1));
        await host.refreshHostFleet();
        const joined = directory.refresh();
        older.resolve(new Response(null, { status: 503 }));
        await expect(query).rejects.toThrow("Couldn't reach Traycer");
        await joined;
        expect(directory.hasFailedDiscovery()).toBe(false);
        expect(await listedHostIds(directory)).toEqual(["x"]);
      });

      it.each(["empty", "X", "retry empty", "retry X", "retry disagrees"])(
        "concludes first discovery from the winning read (%s)",
        async (state) => {
          const { directory, registry, refreshes } =
            await signedInPhone("fail");
          expect(registry.reads).toBe(1);
          const d = Promise.withResolvers<Response>();
          const f = Promise.withResolvers<Response>();
          const rows = state.endsWith("empty") ? [] : [unkeyed];
          const retry = state.startsWith("retry");
          const transport = vi
            .fn<typeof fetch>()
            .mockReturnValueOnce(d.promise)
            .mockReturnValueOnce(f.promise)
            .mockImplementation(async () => Response.json({ hosts: rows }));
          vi.stubGlobal("fetch", transport);
          const started = directory.start();
          await vi.waitFor(() => expect(transport).toHaveBeenCalledTimes(1));
          const check = async () => {
            expect(directory.hasConcludedDiscovery()).toBe(true);
            expect(directory.hasFailedDiscovery()).toBe(false);
            expect(await listedHostIds(directory)).toEqual(
              rows.map((row) => row.hostId),
            );
            if (rows.length)
              expect(
                dialableHostEndpoint(directory.findById("x")),
              ).not.toBeNull();
            expect(readRememberedHosts("user-1")).toEqual(released(rows));
            expect(transport).toHaveBeenCalledTimes(retry ? 2 : 1);
          };
          if (retry) {
            fireNetworkStatus({ connected: true, connectionType: "cellular" });
            await vi.waitFor(() => expect(transport).toHaveBeenCalledTimes(2));
            f.resolve(Response.json({ hosts: rows }));
            await refreshes.mock.results.at(-1)?.value;
            await check();
            expect(directory.isRefreshing()).toBe(true);
          }
          d.resolve(
            Response.json({ hosts: state === "retry disagrees" ? [y] : rows }),
          );
          await started;
          await check();
        },
      );

      it.each(["missing K", "empty"])(
        "applies the saved minimum before replaying a pre-attached fleet (%s)",
        async (state) => {
          rememberHosts("user-1", released([x]));
          const { directory, host } = await signedInPhone("fail");
          const held = Promise.withResolvers<Response>();
          const transport = vi
            .fn<typeof fetch>()
            .mockResolvedValueOnce(
              Response.json({ hosts: state === "empty" ? [] : [unkeyed] }),
            )
            .mockReturnValueOnce(held.promise);
          vi.stubGlobal("fetch", transport);
          await host.refreshHostFleet();
          const targets = new Set<string | null | undefined>();
          const listener = directory.onChange(() => {
            const row = directory.findById("x");
            if (row && isRemoteHostDirectoryEntry(row))
              targets.add(row.pqPublicKey);
          });
          await directory.startSeeded();
          await vi.waitFor(() => expect(transport).toHaveBeenCalledTimes(2));
          expect(directory.hasConcludedDiscovery()).toBe(true);
          expect(directory.findById("x")).toBeNull();
          expect(host.selectionFleet.snapshot().hosts).toEqual([]);
          expect([...targets].every((k) => k === x.pqPublicKey)).toBe(true);
          expect(readRememberedHosts("user-1")).toEqual([]);
          listener.dispose();
          const settled = directory.refresh();
          held.resolve(Response.json({ hosts: [x] }));
          await settled;
        },
      );

      it.each(["pending", "failed", "pending with a saved target"])(
        "concludes on the first listing without another read when the fleet retry is %s",
        async (state) => {
          const { host, auth, directory, registry, refreshes } =
            await signedInPhone("fail");
          expect(registry.reads).toBe(1);
          const kernel = new SelectionEvidenceKernel({
            client: host.selectionAuthority,
            now: Date.now,
            log: silentAuthorityLog,
          });
          const answer = Promise.withResolvers<Response>();
          const retry = Promise.withResolvers<Response>();
          const transport = vi
            .fn<typeof fetch>()
            .mockReturnValueOnce(answer.promise)
            .mockReturnValueOnce(retry.promise)
            .mockImplementation(
              async () => new Response(null, { status: 503 }),
            );
          vi.stubGlobal("fetch", transport);
          const fail = async () => {
            retry.resolve(new Response(null, { status: 503 }));
            await refreshes.mock.results.at(-1)?.value;
          };
          const checkDiscovery = () => {
            expect(transport).toHaveBeenCalledTimes(2);
            expect(directory.hasConcludedDiscovery()).toBe(true);
            expect(directory.hasFailedDiscovery()).toBe(false);
            expect(kernel.snapshot().effectiveHostId).toBe("x");
            expect(readRememberedHosts("user-1")).toEqual(released([x]));
          };
          try {
            await kernel.start();
            if (state === "pending with a saved target")
              rememberHosts("user-1", [y]);
            const started = directory.start();
            await vi.waitFor(() => expect(transport).toHaveBeenCalledTimes(1));
            if (state === "pending with a saved target") {
              expect(directory.awaitsFirstListing()).toBe(true);
              expect(
                dialableHostEndpoint(directory.findById("y")),
              ).not.toBeNull();
            }
            fireNetworkStatus({ connected: true, connectionType: "cellular" });
            await vi.waitFor(() => expect(transport).toHaveBeenCalledTimes(2));
            if (state === "failed") await fail();
            const query = auth.fetchRegisteredHosts(
              auth.currentAuthEra(),
              "registry-query:user-action",
            );
            answer.resolve(Response.json({ hosts: [x] }));
            await started;
            expect(await query).toEqual({ hosts: [x] });
            checkDiscovery();
            if (state !== "failed") {
              await fail();
              checkDiscovery();
            }
            expect(directory.findById("y")).toBeNull();
            transport.mockResolvedValueOnce(Response.json({ hosts: [y] }));
            await directory.refresh();
            expect(kernel.snapshot().effectiveHostId).toBe("y");
          } finally {
            kernel.dispose();
          }
        },
      );

      function resetOpenPhones(): void {
        for (const { auth, directory } of opened.splice(0)) {
          directory.dispose();
          auth.dispose();
        }
        useAuthStore.getState().setSignedOut();
        clearHostKeyPinStore();
        window.localStorage.clear();
      }

      it("clears the previous account's computer on sign-out while an older read is still held", async () => {
        const { auth, directory, fleet, pending, deliver } = await overlap([y]);
        pending.resolve(Response.json({ hosts: [x] }));
        await fleet;
        expect(directory.findById("x") !== null).toBe(true);
        expect(await auth.signOut()).toBe(true);
        expect(auth.currentAuthEra().identity).toBeNull();
        await directory.refreshForEra(auth.currentAuthEra(), undefined);
        expect.soft(directory.findById("x") !== null).toBe(false);
        expect.soft(directory.getCardinality()).toBe("unknown");
        await deliver([y]);
        expect.soft(directory.findById("x") !== null).toBe(false);
        expect.soft(directory.findById("y") !== null).toBe(false);

        resetOpenPhones();
        const settled = await overlap([y]);
        settled.pending.resolve(Response.json({ hosts: [x] }));
        await settled.fleet;
        await settled.deliver([y]);
        expect(await settled.auth.signOut()).toBe(true);
        await settled.directory.refreshForEra(
          settled.auth.currentAuthEra(),
          undefined,
        );
        expect(settled.directory.findById("x") !== null).toBe(false);
      });

      it("stages selection, directory, saved rows and discovery state before either side notifies", async () => {
        const { host, directory, fleet, pending, deliver } = await overlap([y]);
        const kernel = new SelectionEvidenceKernel({
          client: host.selectionAuthority,
          now: Date.now,
          log: silentAuthorityLog,
        });
        let firstKernel: {
          readonly inDirectory: boolean;
          readonly oldGone: boolean;
          readonly savedId: string | null;
          readonly concluded: boolean;
          readonly failed: boolean;
        } | null = null;
        let firstDirectory: {
          readonly effectiveHostId: string | null;
          readonly fleetIds: readonly string[];
          readonly savedId: string | null;
          readonly concluded: boolean;
          readonly failed: boolean;
        } | null = null;
        try {
          await kernel.start();
          const offKernel = kernel.onChange((snapshot) => {
            if (firstKernel === null && snapshot.effectiveHostId === "x") {
              firstKernel = {
                inDirectory: directory.findById("x") !== null,
                oldGone: directory.findById("y") === null,
                savedId: readRememberedHosts("user-1")?.[0]?.hostId ?? null,
                concluded: directory.hasConcludedDiscovery(),
                failed: directory.hasFailedDiscovery(),
              };
            }
          });
          const offDirectory = directory.onChange(() => {
            if (firstDirectory === null && directory.findById("x") !== null) {
              firstDirectory = {
                effectiveHostId: kernel.snapshot().effectiveHostId,
                fleetIds: host.selectionFleet
                  .snapshot()
                  .hosts.map((row) => row.hostId),
                savedId: readRememberedHosts("user-1")?.[0]?.hostId ?? null,
                concluded: directory.hasConcludedDiscovery(),
                failed: directory.hasFailedDiscovery(),
              };
            }
          });
          pending.resolve(Response.json({ hosts: [x] }));
          await fleet;
          await deliver([y]);
          offKernel.dispose();
          offDirectory.dispose();
        } finally {
          kernel.dispose();
        }
        expect.soft(firstKernel).toEqual({
          inDirectory: true,
          oldGone: true,
          savedId: "x",
          concluded: true,
          failed: false,
        });
        expect.soft(firstDirectory).toEqual({
          effectiveHostId: "x",
          fleetIds: ["x"],
          savedId: "x",
          concluded: true,
          failed: false,
        });

        resetOpenPhones();
        rememberHosts("user-1", released([x]));
        const cold = await signedInPhone("fail");
        const held = Promise.withResolvers<Response>();
        stubHostReads(
          vi
            .fn<typeof fetch>()
            .mockResolvedValueOnce(Response.json({ hosts: [unkeyed, y] }))
            .mockReturnValueOnce(held.promise)
            .mockImplementation(
              async () => new Response(null, { status: 503 }),
            ),
        );
        await cold.host.refreshHostFleet();
        const coldKernel = new SelectionEvidenceKernel({
          client: cold.host.selectionAuthority,
          now: Date.now,
          log: silentAuthorityLog,
        });
        let attachDirectory: {
          readonly effectiveHostId: string | null;
          readonly savedId: string | null;
        } | null = null;
        try {
          await coldKernel.start();
          // The saved key already turns away x's row without one.
          expect(coldKernel.snapshot().effectiveHostId).toBe("y");
          const offDirectory = cold.directory.onChange(() => {
            if (
              attachDirectory === null &&
              cold.directory.hasConcludedDiscovery()
            ) {
              attachDirectory = {
                effectiveHostId: coldKernel.snapshot().effectiveHostId,
                savedId: readRememberedHosts("user-1")?.[0]?.hostId ?? null,
              };
            }
          });
          await cold.directory.startSeeded();
          await vi.waitFor(() =>
            expect(cold.directory.hasConcludedDiscovery()).toBe(true),
          );
          const settled = cold.directory.refresh();
          held.resolve(Response.json({ hosts: [x, y] }));
          await settled;
          offDirectory.dispose();
        } finally {
          coldKernel.dispose();
        }
        expect.soft(attachDirectory).toEqual({
          effectiveHostId: "y",
          savedId: "y",
        });
      });

      it("completes an already-published native read without recommitting or refetching when a dial learns K", async () => {
        for (const phase of ["adopting", "published"] as const) {
          resetOpenPhones();
          const { host, auth, directory } = await signedInPhone("ok");
          await directory.start();
          const transport = vi
            .fn<typeof fetch>()
            .mockResolvedValueOnce(Response.json({ hosts: [unkeyed, y] }))
            .mockImplementation(
              async () => new Response(null, { status: 503 }),
            );
          stubHostReads(transport);
          const stored = await host.tokenStore.get();
          const reread = Promise.withResolvers<StoredCredentials | null>();
          const get = vi
            .spyOn(host.tokenStore, "get")
            .mockReturnValueOnce(reread.promise);
          const commits: string[] = [];
          const log = vi
            .spyOn(appLogger, "debug")
            .mockImplementation((message, meta) => {
              if (
                message === "[host-directory] refresh complete" &&
                meta &&
                "outcome" in meta
              ) {
                commits.push(String(meta.outcome));
              }
            });
          let accepted = false;
          let first: HostDirectoryEntry | null = null;
          const onChanged = directory.onChange(() => {
            if (first !== null || directory.findById("y") === null) return;
            first = directory.findById("y");
            if (phase === "published") {
              queueMicrotask(() => {
                anotherReadSettles(x);
                accepted = true;
              });
            }
          });
          const joined = auth.fetchRegisteredHosts(
            auth.currentAuthEra(),
            "registry-query:user-action",
          );
          const listing = directory.refresh();
          await vi.waitFor(() => expect(get).toHaveBeenCalledTimes(1));
          if (phase === "adopting") {
            anotherReadSettles(x);
            accepted = true;
          }
          reread.resolve(stored);
          const [, delivered] = await Promise.all([listing, joined]);
          log.mockRestore();
          get.mockRestore();
          onChanged.dispose();
          expect(accepted).toBe(true);
          expect(settledKey("x") === x.pqPublicKey).toBe(true);
          expect(delivered !== null && host.fleetHoldsListing(delivered)).toBe(
            phase === "adopting",
          );
          expect.soft(transport).toHaveBeenCalledTimes(1);
          expect.soft(commits).toEqual(["hosts-in-fleet"]);
          expect
            .soft(first !== null && first === directory.findById("y"))
            .toBe(true);
          // Its row still names no second key. The read that learned the key
          // lists the computer with it.
          expect.soft(directory.findById("x")).toBeNull();
          expect
            .soft(
              host.selectionFleet
                .snapshot()
                .hosts.some((row) => row.hostId === "x"),
            )
            .toBe(phase === "published");
        }

        resetOpenPhones();
        const unadopted = await signedInPhone("fail");
        const stored = await unadopted.host.tokenStore.get();
        const transport = vi
          .fn<typeof fetch>()
          .mockImplementation(async () => Response.json({ hosts: [x] }));
        stubHostReads(transport);
        const get = vi
          .spyOn(unadopted.host.tokenStore, "get")
          .mockResolvedValueOnce(stored)
          .mockRejectedValueOnce(new Error("storage busy"))
          .mockResolvedValue(stored);
        await unadopted.directory.start();
        get.mockRestore();
        expect(transport).toHaveBeenCalledTimes(1);
        expect(unadopted.directory.hasConcludedDiscovery()).toBe(true);
        expect(unadopted.directory.hasFailedDiscovery()).toBe(false);
        expect(unadopted.directory.findById("x") !== null).toBe(true);
        expect(
          unadopted.host.selectionFleet
            .snapshot()
            .hosts.some((row) => row.hostId === "x"),
        ).toBe(true);
      });
    });

    it("concludes on a listing the fleet adopted, though a second read of the registry would fail", async () => {
      const { directory, registry } = await signedInPhone("ok");
      const readsBefore = registry.reads;
      registry.answers.push("ok", "fail", "fail");

      await directory.start();

      expect(directory.hasConcludedDiscovery()).toBe(true);
      expect(await listedHostIds(directory)).toEqual(["a-host"]);
      expect(directory.hasFailedDiscovery()).toBe(false);
      expect(registry.reads - readsBefore).toBe(1);
    });

    it("shows the failure when a later listing fails, after an earlier one was adopted", async () => {
      const { directory, registry } = await signedInPhone("ok");
      registry.answers.push("ok");
      await directory.start();
      expect(directory.hasConcludedDiscovery()).toBe(true);
      expect(directory.hasFailedDiscovery()).toBe(false);

      registry.answers.push("fail", "fail");
      await directory.refresh();

      expect(directory.hasFailedDiscovery()).toBe(true);
      expect(await listedHostIds(directory)).toEqual(["a-host"]);
    });
  });

  describe("automatic host selection", () => {
    afterEach(() => {
      vi.restoreAllMocks();
      window.localStorage.clear();
    });

    it("reattaches to each account's fleet without touching stored host choices until Clear local app state", async () => {
      const scopedKey = scopedPersistKey("preferred-host", "user-1");
      const keys = [
        scopedKey,
        scopedPersistKey("preferred-host", "user-2"),
        `${retiredMobilePreferredHostKeyPrefix()}user-1`,
        `${retiredMobilePreferredHostKeyPrefix()}user-2`,
      ];
      for (const key of keys) window.localStorage.setItem(key, "remote-b");
      const reads = vi.spyOn(Storage.prototype, "getItem");
      const writes = vi.spyOn(Storage.prototype, "setItem");
      const removals = vi.spyOn(Storage.prototype, "removeItem");

      const rowsA = [
        registryRow("remote-b", "connectable", null),
        registryRow("remote-a", "connectable", null),
      ];
      const { host, setRegistry } = await signedInOverRegistry(rowsA);
      const kernel = new SelectionEvidenceKernel({
        client: host.selectionAuthority,
        now: Date.now,
        log: silentAuthorityLog,
      });
      const selectionA = {
        attached: true,
        targetHostId: null,
        effectiveHostId: "remote-a",
        servingPeer: { kind: "computer", hostId: "remote-a" },
        fleetMembership: {
          accountId: "user-1",
          complete: true,
          hostIds: ["remote-a", "remote-b"],
        },
      };
      const signOut = async (token: string) => {
        await host.tokenStore.delete(token);
        await vi.waitFor(() => {
          expect(kernel.snapshot()).toMatchObject({
            attached: true,
            effectiveHostId: null,
            servingPeer: null,
            leases: [],
            fleetMembership: { accountId: null, complete: false, hostIds: [] },
          });
        });
      };

      try {
        await kernel.start();
        expect(kernel.snapshot()).toMatchObject(selectionA);
        window.dispatchEvent(
          new StorageEvent("storage", {
            key: scopedKey,
            newValue: "remote-b",
          }),
        );
        window.dispatchEvent(new StorageEvent("storage", { key: null }));
        await signOut("access-token");

        setRegistry([
          {
            ...registryRow("other-computer", "connectable", null),
            owner: { kind: "user", id: "user-2" },
          },
        ]);
        await host.tokenStore.signIn(
          { token: "access-b", refreshToken: "refresh-b" },
          { id: "user-2", email: "b@example.com", name: "B" },
        );
        await vi.waitFor(() => {
          expect(kernel.snapshot()).toMatchObject({
            attached: true,
            effectiveHostId: "other-computer",
            servingPeer: { kind: "computer", hostId: "other-computer" },
            fleetMembership: {
              accountId: "user-2",
              complete: true,
              hostIds: ["other-computer"],
            },
            leases: [{ hostId: "other-computer", status: "connecting" }],
          });
        });
        kernel.sessionEstablished(
          "other-computer",
          "session-b",
          "remote-relay",
          null,
        );
        await vi.waitFor(() => {
          expect(kernel.snapshot().leases).toMatchObject([
            { hostId: "other-computer", status: "ready" },
          ]);
        });
        kernel.sessionLost("other-computer", "session-b", "remote-relay");
        await signOut("access-b");

        setRegistry(rowsA);
        await signInAndRefresh(host);
        await vi.waitFor(() =>
          expect(kernel.snapshot()).toMatchObject(selectionA),
        );
      } finally {
        kernel.dispose();
      }

      const touched = [
        ...reads.mock.calls,
        ...writes.mock.calls,
        ...removals.mock.calls,
      ].map(([key]) => key);
      for (const key of keys) {
        expect(touched).not.toContain(key);
        expect(window.localStorage.getItem(key)).toBe("remote-b");
      }
      await clearAllPersistedStores({ hostClear: null });
      for (const key of keys) {
        expect(window.localStorage.getItem(key)).toBeNull();
      }
    });

    it("lets an open pool serve when the first host-list read fails", async () => {
      vi.stubGlobal("fetch", () =>
        Promise.reject(new Error("the host list is unreachable")),
      );
      const host = new MobileRunnerHost({
        ...runnerOptions,
        poolBaseUrl: "wss://pool.example/v1/session",
      });
      const refreshes = vi.spyOn(host, "refreshHostFleet");
      await host.tokenStore.signIn(
        { token: "access-token", refreshToken: "refresh-token" },
        { id: "user-1", email: "user@example.com", name: "User" },
      );
      await expect(refreshes.mock.results.at(-1)?.value).resolves.toEqual({
        kind: "unavailable",
      });

      await expect(
        host.selectionAuthority.attach(SELECTION_AUTHORITY_CONTRACT_VERSION, [
          {
            hostId: POOL_HOST_ID,
            sessionId: "session-pool",
            transportKind: "remote-relay",
          },
        ]),
      ).resolves.toMatchObject({
        ok: true,
        snapshot: { servingPeer: { kind: "pool" } },
      });
    });

    it("uses an available pool when only a team computer and sandbox are online", async () => {
      const hosts: HostListItem[] = [
        {
          ...registryRow("team", "connectable", null),
          kind: "machine",
          owner: { kind: "team", id: "team-1", name: "Team" },
        },
        { ...registryRow("sandbox", "connectable", null), kind: "sandbox" },
      ];
      vi.stubGlobal("fetch", async () => Response.json({ hosts }));
      const host = new MobileRunnerHost({
        ...runnerOptions,
        poolBaseUrl: "wss://pool.example/v1/session",
      });
      await signInAndRefresh(host);
      await expect(
        host.selectionAuthority.attach(
          SELECTION_AUTHORITY_CONTRACT_VERSION,
          ["team", "sandbox", POOL_HOST_ID].map((hostId) => ({
            hostId,
            sessionId: `session-${hostId}`,
            transportKind: "remote-relay" as const,
          })),
        ),
      ).resolves.toMatchObject({
        ok: true,
        snapshot: {
          effectiveHostId: null,
          servingPeer: { kind: "pool" },
        },
      });
    });
  });
});
