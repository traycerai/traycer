import { afterEach, describe, expect, it, vi } from "vitest";

const boot = vi.hoisted(() => ({
  native: false,
  platform: "web",
  request: vi.fn(),
  onRender: null as (() => void) | null,
  hostOptions: [] as unknown[],
  setSharingEnvironment: vi.fn(),
  setStagingBuild: vi.fn(),
}));
const sentrySdk = vi.hoisted(() => {
  const workerIntegration = { name: "WebWorker" };
  return {
    workerIntegration,
    init: vi.fn(),
    addIntegration: vi.fn(),
    makeFetchTransport: vi.fn(),
    webWorkerIntegration: vi.fn(() => workerIntegration),
  };
});
const shellSentry = vi.hoisted(() => ({
  sentryInitOptions: vi.fn(() => ({ dsn: "https://public@sentry.invalid/1" })),
}));
const WINDOW_LINEAGE_KEY = "traycer-gui-app:window-lineage";

vi.mock("react-dom/client", () => ({
  createRoot: () => ({ render: () => boot.onRender?.() }),
}));

vi.mock("@capacitor/app", () => ({ App: {} }));
vi.mock("@capacitor/core", () => ({
  registerPlugin: () => ({}),
  Capacitor: {
    isNativePlatform: () => boot.native,
    getPlatform: () => boot.platform,
    isPluginAvailable: () => false,
  },
  CapacitorHttp: { request: boot.request },
  SystemBars: { setStyle: vi.fn() },
  SystemBarsStyle: { Dark: "DARK", Light: "LIGHT" },
}));
vi.mock("@capacitor/keyboard", () => ({ Keyboard: {} }));
vi.mock("@capacitor/push-notifications", () => ({ PushNotifications: {} }));
vi.mock("@sentry/browser", async (importOriginal) => {
  // The native entry forwards these two scopes to the crash-context plugin,
  // which wraps their methods, so they are real scopes.
  const { Scope } = await importOriginal<typeof import("@sentry/browser")>();
  const isolationScope = new Scope();
  const globalScope = new Scope();
  return {
    init: sentrySdk.init,
    addIntegration: sentrySdk.addIntegration,
    makeFetchTransport: sentrySdk.makeFetchTransport,
    webWorkerIntegration: sentrySdk.webWorkerIntegration,
    getIsolationScope: () => isolationScope,
    getGlobalScope: () => globalScope,
  };
});
vi.mock("capacitor-native-settings", () => ({
  AndroidSettings: {
    AppNotification: "notifications",
    ApplicationDetails: "app",
  },
  IOSSettings: { AppNotification: "notifications", App: "app" },
  NativeSettings: { openAndroid: vi.fn(), openIOS: vi.fn() },
}));
async function mockGuiAppWithRealWindowLineage(): Promise<{
  readonly getWindowLineageId: () => string;
}> {
  const lineage = await vi.importActual<
    typeof import("@/lib/host/window-lineage")
  >("@/lib/host/window-lineage");
  vi.doMock("@traycer-clients/gui-app", () => ({
    APP_FONT_WAIT_LIMIT_MS: 0,
    waitForAppFonts: () => Promise.resolve(),
    DESKTOP_RETENTION_PROFILE: {},
    MOBILE_RETENTION_PROFILE: {},
    TraycerApp: () => null,
    hostRpcRegistry: {},
    initializeWindowLineage: lineage.initializeWindowLineage,
    setArtifactSharingDogfoodEnvironment: boot.setSharingEnvironment,
    setCanvasPageOpener: vi.fn(),
    setMobileApp: vi.fn(),
    setMobileAppPlatform: vi.fn(),
    setNativeCompositionEnd: vi.fn(),
    setPhoneLayoutOnly: vi.fn(),
    setPhoneStagingBuild: boot.setStagingBuild,
    setRetentionProfile: vi.fn(),
  }));
  return lineage;
}

vi.mock("@traycer-clients/gui-app", () => ({
  APP_FONT_WAIT_LIMIT_MS: 0,
  waitForAppFonts: () => Promise.resolve(),
  DESKTOP_RETENTION_PROFILE: {},
  MOBILE_RETENTION_PROFILE: {},
  TraycerApp: () => null,
  hostRpcRegistry: {},
  setArtifactSharingDogfoodEnvironment: vi.fn(),
  setCanvasPageOpener: vi.fn(),
  setMobileApp: vi.fn(),
  setMobileAppPlatform: vi.fn(),
  setNativeCompositionEnd: vi.fn(),
  setPhoneLayoutOnly: vi.fn(),
  setPhoneStagingBuild: vi.fn(),
  setRetentionProfile: vi.fn(),
}));
vi.mock("@traycer-clients/shared/host-client/remote-fetcher", () => ({
  fetchRegisteredHostsViaHttp: vi.fn(),
  hostRegistryUrl: (service: string) => `${service}/api/v3/hosts`,
}));
vi.mock("@traycer-clients/shared/auth/push-token-fetcher", () => ({
  registerDevicePushTokenViaHttp: vi.fn(),
  removeDevicePushTokenViaHttp: vi.fn(),
}));
vi.mock("../src/web/native-keyboard-bridge", () => ({
  startNativeKeyboardBridge: vi.fn(),
}));
vi.mock("../src/web/dev-host-discovery", () => ({
  buildDevHostDiscovery: vi.fn(),
  buildDevHostFetcher: vi.fn(),
  createDevHostRegistryMemory: () => ({}),
  fleetRowsOf: vi.fn(),
  readDevHostDiscovery: vi.fn(),
}));
vi.mock("../src/web/native-http-token", () => ({
  installNativeHttpToken: () => true,
}));
vi.mock("../src/auth-sheet", () => ({
  AuthSession: {},
  MobileAuthSheet: class {},
}));
vi.mock("../src/mobile-runner-host", () => ({
  MobileRunnerHost: class {
    constructor(options: unknown) {
      boot.hostOptions.push(options);
    }
    readonly tokenStore = { get: async () => null };
    readonly relayBaseUrl = "relay";
    readonly listRegisteredHosts = vi.fn();
  },
}));
vi.mock("../src/sentry", () => ({
  sentryInitOptions: shellSentry.sentryInitOptions,
  attachBuildAndPhoneDetails: vi.fn(),
}));
vi.mock("../src/device-describer", () => ({ MobileDeviceDescriber: class {} }));
vi.mock("../src/file-save", () => ({
  MobileFileSave: class {},
  supportsDirectDownload: async () => false,
}));
vi.mock("../src/link-code-scanner", () => ({
  MobileLinkCodeScanner: class {},
}));
vi.mock("../src/link-login-deep-links", () => ({
  MobileLinkLoginDeepLinks: class {
    start(): void {}
  },
}));
vi.mock("../src/covered-areas", () => ({
  CoveredAreasNative: {},
  startCoveredAreas: vi.fn(),
}));
vi.mock("../src/status-bar-tap", () => ({ MobileStatusBarTap: class {} }));
vi.mock("../src/system-back", () => ({ MobileSystemBack: class {} }));
vi.mock("../src/system-gesture-insets", () => ({
  startSystemGestureInsets: vi.fn(),
}));
vi.mock("../src/device-dictation", () => ({
  DeviceDictation: {},
  MobileDeviceDictation: class {},
}));
vi.mock("../src/voice-audio", () => ({
  MobileVoiceAudio: class {},
  VoiceAudio: {},
}));
vi.mock("../src/window-background", () => ({
  WindowBackground: {},
  cssLayersToHex: vi.fn(),
  startWindowBackgroundSync: vi.fn(),
}));
vi.mock("../src/push-registration", () => ({
  MobilePushRegistration: class {},
  pushRegistrationTarget: () => null,
}));
vi.mock("../src/web/index.css", () => ({}));
vi.mock("../src/web/index.native.css", () => ({}));

afterEach(() => {
  vi.resetModules();
  vi.unstubAllGlobals();
  vi.useRealTimers();
  boot.native = false;
  boot.platform = "web";
  boot.onRender = null;
  boot.request.mockReset();
  boot.hostOptions = [];
  boot.setSharingEnvironment.mockReset();
  boot.setStagingBuild.mockReset();
  window.sessionStorage.removeItem(WINDOW_LINEAGE_KEY);
  window.name = "";
  document.head.replaceChildren();
  document.body.replaceChildren();
});

function renderSignal(): { readonly rendered: Promise<void> } {
  let markRendered: (() => void) | undefined;
  const rendered = new Promise<void>((resolve) => {
    markRendered = resolve;
  });
  boot.onRender = () => markRendered?.();
  return { rendered };
}

describe("mobile entry fetch installation", () => {
  it("wraps fetch during native bootstrap and leaves the web entry untouched", async () => {
    const originalFetch = globalThis.fetch;
    const root = document.createElement("div");
    root.id = "root";
    document.body.append(root);

    try {
      boot.native = true;
      boot.platform = "ios";
      boot.request.mockResolvedValue({
        status: 307,
        headers: { location: "https://elsewhere.example.invalid/" },
        data: "redirect body",
      });
      const nativePlatformFetch = vi.fn<typeof fetch>(
        async () => new Response("platform"),
      );
      globalThis.fetch = nativePlatformFetch;
      window.fetch = nativePlatformFetch;
      const nativeRender = renderSignal();

      const firstLineage = await mockGuiAppWithRealWindowLineage();
      await import("../src/web/main");
      // The SDK's own network transport is what the closed projection wraps,
      // and on iOS the page counts app runs: the native SDK there cannot.
      expect(shellSentry.sentryInitOptions).toHaveBeenCalledWith(
        expect.anything(),
        sentrySdk.makeFetchTransport,
        true,
      );
      expect(sentrySdk.webWorkerIntegration).toHaveBeenCalledWith({
        worker: [],
      });
      expect(sentrySdk.addIntegration).toHaveBeenCalledTimes(1);
      expect(sentrySdk.addIntegration).toHaveBeenCalledWith(
        sentrySdk.workerIntegration,
      );
      const { listVolume } =
        await import("@traycer/protocol/common/list-volume");
      const visibility = vi.spyOn(document, "visibilityState", "get");
      try {
        visibility.mockReturnValue("visible");
        expect(listVolume.header("phone-fleet:timer", true)).toContain(
          ";active;",
        );
        visibility.mockReturnValue("hidden");
        expect(listVolume.header("phone-fleet:timer", true)).toContain(
          ";idle;",
        );
      } finally {
        visibility.mockRestore();
      }
      const installedFetch = window.fetch;
      expect(installedFetch).not.toBe(nativePlatformFetch);
      const response = await installedFetch("https://authn.example.invalid/", {
        method: "POST",
        headers: { authorization: "fake-credential" },
        body: "code=fake-code",
        redirect: "manual",
      });
      expect(response.status).toBe(307);
      expect(nativePlatformFetch).not.toHaveBeenCalled();
      expect(boot.request).toHaveBeenCalledWith(
        expect.objectContaining({
          url: "https://authn.example.invalid/",
          method: "POST",
          headers: { authorization: "fake-credential" },
          data: "code=fake-code",
          disableRedirects: true,
          responseType: "text",
        }),
      );
      await nativeRender.rendered;

      const firstOpenLineageId = firstLineage.getWindowLineageId();
      expect(firstOpenLineageId).toMatch(
        /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}\.1$/,
      );
      expect(window.sessionStorage.getItem(WINDOW_LINEAGE_KEY)).toBe(
        firstOpenLineageId,
      );

      vi.resetModules();
      const secondLineage = await mockGuiAppWithRealWindowLineage();
      const secondNativePlatformFetch = vi.fn<typeof fetch>(
        async () => new Response("platform"),
      );
      globalThis.fetch = secondNativePlatformFetch;
      window.fetch = secondNativePlatformFetch;
      const secondNativeRender = renderSignal();
      await import("../src/web/main");

      const secondOpenLineageId = secondLineage.getWindowLineageId();
      expect(secondOpenLineageId).toBe(`${firstOpenLineageId.slice(0, 36)}.2`);
      expect(window.sessionStorage.getItem(WINDOW_LINEAGE_KEY)).toBe(
        secondOpenLineageId,
      );
      await secondNativeRender.rendered;

      vi.resetModules();
      boot.native = false;
      boot.platform = "web";
      const webPlatformFetch = vi.fn<typeof fetch>(
        async () => new Response("web"),
      );
      globalThis.fetch = webPlatformFetch;
      window.fetch = webPlatformFetch;
      const webRender = renderSignal();

      await mockGuiAppWithRealWindowLineage();
      const integrationCalls = sentrySdk.addIntegration.mock.calls.length;
      await import("../src/web/main");
      expect(sentrySdk.addIntegration.mock.calls.length).toBe(integrationCalls);
      expect(window.fetch).toBe(webPlatformFetch);
      await webRender.rendered;
      expect(boot.setStagingBuild.mock.calls).toEqual([
        [false],
        [false],
        [false],
      ]);
    } finally {
      globalThis.fetch = originalFetch;
      window.fetch = originalFetch;
    }
  });
});

describe("a staging entry's runner host", () => {
  it("is built with the baked IAP audience and the packaged key reader, and no sandbox gate", async () => {
    const stagingConfig = {
      ...__TRAYCER_MOBILE_CONFIG__,
      environment: "staging",
      serverBaseUrl: "https://server.staging.example.invalid",
      iapAudience: "fixture-audience.apps.example.invalid",
    };
    vi.stubGlobal("__TRAYCER_MOBILE_CONFIG__", stagingConfig);
    const keyFetch = vi.fn<typeof fetch>(
      async () => new Response("fixture-key-json"),
    );
    vi.stubGlobal("fetch", keyFetch);
    const root = document.createElement("div");
    root.id = "root";
    document.body.append(root);
    const rendered = renderSignal();

    await mockGuiAppWithRealWindowLineage();
    await import("../src/web/main");
    await rendered.rendered;

    expect(boot.setSharingEnvironment).toHaveBeenCalledExactlyOnceWith(
      "staging",
    );
    expect(boot.setStagingBuild).toHaveBeenCalledExactlyOnceWith(true);
    expect(boot.hostOptions).toHaveLength(1);
    const options = boot.hostOptions[0];
    if (typeof options !== "object" || options === null) {
      throw new Error("the host was not built with options");
    }
    expect(options).toMatchObject({
      iapAudience: "fixture-audience.apps.example.invalid",
    });
    if (!("iapKey" in options) || typeof options.iapKey !== "function") {
      throw new Error("the host was not given an IAP key reader");
    }
    expect(await options.iapKey()).toBe("fixture-key-json");
    expect(keyFetch).toHaveBeenCalledWith("/keys/iap-service-account.json");
  });
});
