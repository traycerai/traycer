import { installSavedHosts } from "@/lib/host/remembered-hosts";
import { listVolume } from "@traycer/protocol/common/list-volume";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "@capacitor/app";
import { Capacitor, SystemBars, SystemBarsStyle } from "@capacitor/core";
import { Keyboard } from "@capacitor/keyboard";
import { PushNotifications } from "@capacitor/push-notifications";
import {
  addIntegration as addSentryIntegration,
  getGlobalScope,
  getIsolationScope,
  init as initSentry,
  makeFetchTransport,
  webWorkerIntegration,
} from "@sentry/browser";
import {
  AndroidSettings,
  IOSSettings,
  NativeSettings,
} from "capacitor-native-settings";
import {
  APP_FONT_WAIT_LIMIT_MS,
  MOBILE_RETENTION_PROFILE,
  TraycerApp,
  hostRpcRegistry,
  initializeWindowLineage,
  setArtifactSharingDogfoodEnvironment,
  setCanvasPageOpener,
  setMobileApp,
  setMobileAppPlatform,
  setPhoneLayoutOnly,
  setPhoneStagingBuild,
  setRetentionProfile,
  waitForAppFonts,
} from "@traycer-clients/gui-app";
import {
  type RemoteHostFetcher,
  type RemoteHostFetchOutcome,
} from "@traycer-clients/shared/host-client/remote-fetcher";
import type { StoredCredentials } from "@traycer-clients/shared/platform/runner-host";
import {
  registerDevicePushTokenViaHttp,
  removeDevicePushTokenViaHttp,
} from "@traycer-clients/shared/auth/push-token-fetcher";
import { startNativeKeyboardBridge } from "./native-keyboard-bridge";
import {
  buildDevHostDiscovery,
  buildDevHostFetcher,
  createDevHostRegistryMemory,
  fleetRowsOf,
  readDevHostDiscovery,
  type DevHostSignIn,
} from "@traycer-clients/shared/host-client/dev-host-discovery";
import { installNativeHttpToken } from "./native-http-token";
import { installManualRedirectFetch } from "../manual-redirect-fetch";
import { AuthSession, MobileAuthSheet } from "../auth-sheet";
import { MobileAppLinks } from "../app-links";
import { MobileConnectorLinks } from "../connector-links";
import { MobileConnectorReturns } from "../connector-returns";
import { readPackagedIapKey } from "../iap-key";
import { MobileRunnerHost } from "../mobile-runner-host";
import { forwardScopeToNative } from "../native-crash-context";
import { attachBuildAndPhoneDetails, sentryInitOptions } from "../sentry";
import { MobileDeviceDescriber } from "../device-describer";
import { MobileFileSave, supportsDirectDownload } from "../file-save";
import { MobileLinkCodeScanner } from "../link-code-scanner";
import { MobileLinkLoginDeepLinks } from "../link-login-deep-links";
import { MobileWebhookLinks } from "../webhook-links";
import { MobileHaptics, TouchFeedback } from "../haptics";
import { CoveredAreasNative, startCoveredAreas } from "../covered-areas";
import { MobileStatusBarTap } from "../status-bar-tap";
import { MobileSystemBack } from "../system-back";
import { startSystemGestureInsets } from "../system-gesture-insets";
import { DeviceDictation, MobileDeviceDictation } from "../device-dictation";
import { createHostPageViewBridge, HostPageView } from "../host-page-view";
import { openCanvasPage } from "../canvas-page";
import { AppBadge } from "../app-badge";
import {
  ClipboardText,
  installNativeClipboardTextRead,
} from "../clipboard-text";
import {
  installNativeCompositionEnd,
  TextComposition,
} from "../text-composition";
import { MobileVoiceAudio, VoiceAudio } from "../voice-audio";
import {
  WindowBackground,
  cssLayersToHex,
  startWindowBackgroundSync,
} from "../window-background";
import {
  MobilePushRegistration,
  pushRegistrationTarget,
} from "../push-registration";
import { PushBinding } from "../push-binding";

/** Which shell this is. The entry runs nowhere but in the two native apps. */
const platform: "ios" | "android" =
  Capacitor.getPlatform() === "android" ? "android" : "ios";

function buildPushRegistration(
  authnBaseUrl: string,
  isDevSignedBuild: boolean,
): MobilePushRegistration {
  const target = pushRegistrationTarget(platform, isDevSignedBuild);
  return new MobilePushRegistration({
    plugin: PushNotifications,
    authnBaseUrl,
    platform: target.platform,
    environment: target.environment,
    registerToken: registerDevicePushTokenViaHttp,
    removeToken: removeDevicePushTokenViaHttp,
    binding: PushBinding,
  });
}

/**
 * How the Settings row's "Open Settings" button leaves the app.
 *
 * Both platforms land on the app's NOTIFICATION screen, one tap from the
 * switch: `AppNotification` resolves iOS 15.4+'s notification-settings URL and
 * falls back to the app page (`UIApplication.openSettingsURLString`, the one
 * screen Apple supports opening) below that, where Notifications is one row
 * down anyway.
 */
async function openPushSettings(): Promise<void> {
  if (platform === "android") {
    await NativeSettings.openAndroid({
      option: AndroidSettings.AppNotification,
    });
    return;
  }
  await NativeSettings.openIOS({ option: IOSSettings.AppNotification });
}

/**
 * This app's own page in the OS Settings app, where its Microphone switch
 * lives on both platforms: the one place a remembered refusal is repaired.
 */
async function openAppSettings(): Promise<void> {
  if (platform === "android") {
    await NativeSettings.openAndroid({
      option: AndroidSettings.ApplicationDetails,
    });
    return;
  }
  await NativeSettings.openIOS({ option: IOSSettings.App });
}

const config = __TRAYCER_MOBILE_CONFIG__;

// `null` (a shipped build) hands discovery to gui-app's default fetcher — the
// registry list (`GET /api/v3/hosts` through
// `MobileRunnerHost.listRegisteredHosts`) projected into relay-backed `remote`
// entries. The same production path the desktop shell is on. The dev entry
// adds its loopback host to that same list (`buildDevHostDiscovery`).
const devHostFetch: (() => Promise<RemoteHostFetchOutcome>) | null =
  config.devHost === null ? null : buildDevHostFetcher(config.devHost);
// One memory for the directory's and the fleet's registry reads, so a failed
// read answers the same last good rows to both.
const devHostRegistryMemory = createDevHostRegistryMemory();

function devHostSignIn(stored: StoredCredentials | null): DevHostSignIn | null {
  return stored === null
    ? null
    : { bearerToken: stored.token, accountId: stored.user.id };
}

/**
 * Narrows the app-origin part of the static frame policy to the one
 * document the app frames, the sandbox loader, so a sandboxed page cannot
 * navigate its own frame to another app route or to a `/_capacitor_*` native
 * route. Added at runtime because the origin differs per shell -
 * `capacitor://localhost` on iOS, `http://localhost` on Android, the dev
 * server under live reload - and a meta policy only narrows: the two
 * intersect. Spelled from protocol and host because `location.origin` can be
 * "null" for a custom scheme. Artifact documents use their separate native
 * scheme. Before the first render, so before any frame.
 */
function restrictFramesToSandboxLoader(): void {
  const meta = document.createElement("meta");
  meta.httpEquiv = "Content-Security-Policy";
  meta.content = `frame-src ${location.protocol}//${location.host}/sandbox/index.html traycer-artifact: https://*.traycer-artifact.invalid`;
  document.head.append(meta);
}

function bootstrap(): void {
  // Crash reporting comes up before anything that can fail, so a bootstrap
  // error below is the first thing it sees rather than the one it misses.
  // Neither this nor the device and app info read handles deep links.
  // A `null` here (no DSN baked - every local build) leaves reporting
  // off and gui-app's own `isInitialized()` gate false, exactly as before.
  // Android's native SDK counts app runs (`NativeCrashReporting.java`); iOS's
  // cannot without its installation id, so there the page counts them.
  const sentryOptions = sentryInitOptions(
    config,
    makeFetchTransport,
    platform !== "android",
  );
  if (sentryOptions !== null) {
    initSentry(sentryOptions);
    // First, so what the page sets from here on - the WebView version, the
    // screen, the trail - also reaches the native crash reports. Startup never
    // waits on the native calls behind it.
    forwardScopeToNative(getIsolationScope());
    forwardScopeToNative(getGlobalScope());
    attachBuildAndPhoneDetails(config.buildCommit);
    // Asks gui-app to report its runtime worker's failures
    // (`worker-error-reports.ts`), before any worker starts.
    addSentryIntegration(webWorkerIntegration({ worker: [] }));
  }
  initializeWindowLineage(true);
  // Before the app's first request: Capacitor's native HTTP proxy refuses a
  // request without the per-launch token (`native-http-token.ts`).
  if (!installNativeHttpToken(window)) {
    console.error(
      "[mobile] native HTTP token or server URL missing: native HTTP requests will fail",
    );
  }
  // Before the app's first request: a request that carries a credential
  // says `redirect: "manual"`, which Capacitor's patched `fetch` drops.
  installManualRedirectFetch(window);
  document.documentElement.classList.add("traycer-mobile-client");
  restrictFramesToSandboxLoader();
  // LAYOUT policy: the app runs the phone layout at every width, an iPad's
  // included. The stylesheet has to say the same (`index.native.css`, which
  // `mount` loads): JS mounting the phone shell while `md:` utilities still
  // turn on would paint desktop controls over it.
  setPhoneLayoutOnly(true);
  // iOS draws a canvas in a page of its own under the app's, so that WebKit
  // can paint it at the size it is shown (`src/canvas-page.ts`). Chromium
  // already does, so Android keeps the canvas in the app's page.
  if (platform === "ios") setCanvasPageOpener(openCanvasPage);
  document.documentElement.classList.add("traycer-phone-layout-only");
  // PRODUCT flag, not layout: unlocks mobile-app-only UX policy such as the
  // single-composer draft model and the link-code sign-in entry. See gui-app's
  // `src/lib/mobile-app.ts` for how this differs from the viewport signal.
  setMobileApp(true);
  setArtifactSharingDogfoodEnvironment(config.environment);
  setPhoneStagingBuild(config.environment === "staging");
  // MEMORY, not product: the app runs under iOS's 2 GB WebContent ceiling, so
  // it keeps fewer hidden tabs mounted and fewer epic / chat / terminal
  // sessions warm than the desktop does. Read lazily by every registry, so
  // ordering against their module evaluation does not matter.
  setRetentionProfile(MOBILE_RETENTION_PROFILE);
  // The shell's platform, for copy that must name the right update channel
  // (TestFlight / the App Store vs Google Play).
  setMobileAppPlatform(platform);
  // Started before render so the first keyboard event after mount is never
  // missed. Only iOS overlays the keyboard (`resize: none`), so only there does
  // the bridge own `--keyboard-inset`; Android resizes its own webview and
  // `100dvh` already tracks it.
  startNativeKeyboardBridge({
    plugin: Keyboard,
    drivesInset: platform === "ios",
  });
  installNativeCompositionEnd(platform, TextComposition);
  if (platform === "ios") startCoveredAreas(CoveredAreasNative);
  installNativeClipboardTextRead(
    Capacitor.isPluginAvailable("ClipboardText") ? ClipboardText : null,
  );
  if (platform === "android") {
    startSystemGestureInsets();
    startWindowBackgroundSync({
      document,
      setBackground: (bands) => {
        void WindowBackground.set(bands);
      },
      setBarStyle: (style) => {
        void SystemBars.setStyle({
          style:
            style === "DARK" ? SystemBarsStyle.Dark : SystemBarsStyle.Light,
        });
      },
      toHex: (layers) => cssLayersToHex(layers, document),
    });
  }
  // APNs addressing follows code signing, not the backend set: staging and
  // production both ship distribution-signed (TestFlight / App Store rewrite
  // `aps-environment` to "production" at export), so only `dev` - the one
  // debug-signed path - registers against the sandbox gateway. A staging
  // bundle built locally in Xcode is debug-signed and mismatches; use the
  // dev loop for local work.
  const pushRegistration = buildPushRegistration(
    config.authnBaseUrl,
    config.environment === "dev",
  );
  // Share one native launch read and listener. Start both before any await
  // so links arriving during mounting are buffered for the right subscriber.
  const linkLoginDeepLinks = new MobileLinkLoginDeepLinks(App);
  const connectorReturns = new MobileConnectorReturns(config);
  const webhookLinks = new MobileWebhookLinks(config.returnScheme);
  const appLinks = new MobileAppLinks(config.returnScheme, (link) =>
    pushRegistration.emitClick(link),
  );
  const connectorLinks = new MobileConnectorLinks(config.returnScheme);
  // A place with a listener of its own is asked before any connector's page.
  linkLoginDeepLinks.start([
    webhookLinks,
    appLinks,
    connectorReturns,
    connectorLinks,
  ]);
  // The probe gates connector returns only. Sign-in and mounting the GUI
  // must still work if the native bridge never answers.
  void connectorReturns.checkRegistration(AuthSession);
  void mount({
    pushRegistration,
    linkLoginDeepLinks,
    connectorReturns,
    webhookLinks,
    appLinks,
    connectorLinks,
  });
}

/**
 * The rest of bootstrap, after the one thing the OS must be asked.
 *
 * Await supportsDirectDownload before building the host. Only Android
 * needs a bounded device probe. Start push registration after constructing
 * the host and before the first render so cold-start taps are captured
 * before the GUI mounts.
 */
async function mount(input: {
  readonly pushRegistration: MobilePushRegistration;
  readonly linkLoginDeepLinks: MobileLinkLoginDeepLinks;
  readonly webhookLinks: MobileWebhookLinks;
  readonly connectorReturns: MobileConnectorReturns;
  readonly appLinks: MobileAppLinks;
  readonly connectorLinks: MobileConnectorLinks;
}): Promise<void> {
  const { pushRegistration, linkLoginDeepLinks } = input;
  // The stylesheet that matches `setPhoneLayoutOnly` above. Started here so it
  // loads alongside the probe below, and awaited before the first render so
  // nothing is ever painted in the other layout.
  const stylesheet = import("./index.native.css");
  // Asked once, before the host exists, because `IFileSaveHost.downloadFile`
  // is read synchronously at render time - a capability that resolved later
  // would leave a Download control on screen that the shell cannot honour.
  const directDownloads = await supportsDirectDownload();
  if (Capacitor.isNativePlatform()) {
    listVolume.start(
      "phone",
      config.sentryRelease.replace(/^traycer-mobile@/u, ""),
      () => document.visibilityState === "visible",
      (interval) => console.info("[list volume]", JSON.stringify(interval)),
    );
  }
  const host: MobileRunnerHost = new MobileRunnerHost({
    signInUrl: config.signInUrl,
    webAppBaseUrl: config.webAppBaseUrl,
    authnBaseUrl: config.authnBaseUrl,
    serverBaseUrl: config.serverBaseUrl,
    // Staging's server is fronted by IAP: a staging release build packages
    // the key its calls' proxy token is minted from, and bakes the audience.
    iapKey: readPackagedIapKey,
    iapAudience: config.iapAudience,
    hostLabel: config.hostLabel,
    relayBaseUrl: config.relayBaseUrl,
    poolBaseUrl: config.poolBaseUrl,
    // Before the first registry read, which the saved keys must bound.
    savedHosts: Capacitor.isNativePlatform()
      ? installSavedHosts(config.authnBaseUrl)
      : null,
    pushRegistration,
    openPushSettings,
    // The scheme registration ships with the NATIVE shell (Info.plist /
    // AndroidManifest; the iOS staging release lane re-stamps its own), and
    // the baked config names that same scheme. The sign-in sheet intercepts
    // its return link.
    returnScheme: config.returnScheme,
    authSheet: new MobileAuthSheet(AuthSession, App, config.returnScheme),
    // Discovery includes the loopback dev host in both the directory and
    // the selection fleet. Installed builds use the registry alone.
    fleetHostIds:
      devHostFetch === null
        ? null
        : async () =>
            fleetRowsOf(
              await readDevHostDiscovery(devHostFetch, {
                signIn: async () => devHostSignIn(await host.tokenStore.get()),
                listRegisteredHosts: (token) => host.listRegisteredHosts(token),
                relayBaseUrl: config.relayBaseUrl,
                admits: (hostId, key) => host.admitsListedHost(hostId, key),
                memory: devHostRegistryMemory,
              }),
            ),
    linkCodeScanner: new MobileLinkCodeScanner(),
    deviceDescriber: new MobileDeviceDescriber(),
    linkLoginDeepLinks,
    webhookLinks: input.webhookLinks,
    connectorReturns: input.connectorReturns,
    connectorAppLinks: input.appLinks,
    connectorLinks: input.connectorLinks,
    fileSave: new MobileFileSave(directDownloads),
    voiceAudio: new MobileVoiceAudio(VoiceAudio, openAppSettings),
    // Present where the app project carries the native recognizer.
    deviceDictation: Capacitor.isPluginAvailable("DeviceDictation")
      ? new MobileDeviceDictation(DeviceDictation)
      : null,
    hostPageView: createHostPageViewBridge(HostPageView),
    // The icon count is written where the app project carries the badge
    // writer (iOS); Android's launcher shows what it shows for the
    // notifications in the list.
    appBadge: {
      plugin: Capacitor.isPluginAvailable("AppBadge") ? AppBadge : null,
    },
    deliveredNotifications: { plugin: PushNotifications, platform },
    // The one place this difference is allowed to be named. WKWebView honours
    // an image clipboard write; Android's WebView RESOLVES it having written
    // nothing, because Chromium reaches the Android clipboard for an image
    // through an embedder-supplied image file provider and that embedder
    // installs none. Nothing rejects, so gui-app cannot learn this by trying -
    // it reads the capability instead, and simply does not offer a Copy that
    // would report a success the clipboard never received.
    canCopyImages: platform !== "android",
    // The other place a platform is named. Android is the one shell whose OS
    // raises a back request - the hardware key and the system back gesture,
    // which the OS takes before the WebView sees a touch, so the GUI's own
    // edge swipe never fires there. iOS has neither, and its edge swipe IS
    // that recognizer.
    systemBack: platform === "android" ? new MobileSystemBack(App) : null,
    // iOS's half of the same rule: tapping the status bar is that platform's
    // "scroll to top", and no other shell has a status bar to tap.
    statusBarTap: platform === "ios" ? new MobileStatusBarTap(window) : null,
    haptics: new MobileHaptics(TouchFeedback),
  });
  // After the host exists: registration follows the token store (sign-in,
  // app start while signed in, sign-out) and the host's resume edge (a
  // permission granted later in the OS Settings app), and the plugin
  // listeners attach now so a cold-start tap is captured before the GUI
  // mounts.
  pushRegistration.start(host.tokenStore, host);
  const remoteFetcher: RemoteHostFetcher | null =
    devHostFetch === null
      ? null
      : buildDevHostDiscovery(devHostFetch, {
          signIn: async () => devHostSignIn(await host.tokenStore.get()),
          listRegisteredHosts: (token) => host.listRegisteredHosts(token),
          relayBaseUrl: host.relayBaseUrl,
          admits: (hostId, key) => host.admitsListedHost(hostId, key),
          memory: devHostRegistryMemory,
        });
  await stylesheet;
  // After the stylesheet: it is what declares the font's faces.
  await waitForAppFonts(document.fonts, APP_FONT_WAIT_LIMIT_MS);
  const container = document.getElementById("root");
  if (container === null) {
    throw new Error("#root element not found in index.html");
  }
  createRoot(container).render(
    <StrictMode>
      <TraycerApp
        runnerHost={host}
        registry={hostRpcRegistry}
        remoteFetcher={remoteFetcher}
      />
    </StrictMode>,
  );
}

bootstrap();
