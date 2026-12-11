import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "@capacitor/app";
import { Capacitor, SystemBars, SystemBarsStyle } from "@capacitor/core";
import { Keyboard } from "@capacitor/keyboard";
import { PushNotifications } from "@capacitor/push-notifications";
import {
  addIntegration as addSentryIntegration,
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
  DESKTOP_RETENTION_PROFILE,
  MOBILE_RETENTION_PROFILE,
  TraycerApp,
  hostRpcRegistry,
  initializeWindowLineage,
  setMobileApp,
  setMobileAppPlatform,
  setPhoneLayoutOnly,
  setRetentionProfile,
} from "@traycer-clients/gui-app";
import {
  fetchRegisteredHostsViaHttp,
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
} from "./dev-host-discovery";
import { installNativeHttpToken } from "./native-http-token";
import { installManualRedirectFetch } from "../manual-redirect-fetch";
import { AuthSession, MobileAuthSheet } from "../auth-sheet";
import { SANDBOXES_UNAVAILABLE_IN_STAGING } from "@traycer-clients/shared/host-client/sandbox-control";
import { MobileRunnerHost } from "../mobile-runner-host";
import { attachBuildAndPhoneDetails, sentryInitOptions } from "../sentry";
import { MobileDeviceDescriber } from "../device-describer";
import { MobileFileSave, supportsDirectDownload } from "../file-save";
import { MobileLinkCodeScanner } from "../link-code-scanner";
import { MobileLinkLoginDeepLinks } from "../link-login-deep-links";
import { MobileStatusBarTap } from "../status-bar-tap";
import { MobileSystemBack } from "../system-back";
import { startSystemGestureInsets } from "../system-gesture-insets";
import { DeviceDictation, MobileDeviceDictation } from "../device-dictation";
import { createHostPageViewBridge, HostPageView } from "../host-page-view";
import { AppBadge } from "../app-badge";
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
import {
  RestorablePreferences,
  parseAppearanceMode,
  startAppearanceModeSync,
  type RestorablePreferencesRead,
} from "../restorable-preferences";
import { useSettingsStore } from "@traycer-clients/gui-app/src/stores/settings/settings-store";

/**
 * OS push exists only inside the native shells - the dev web entry has no
 * push plugin, so `pushRegistrationTarget` returns `null` for it and the
 * runner host's click sink stays the familiar no-op. The per-platform
 * `(platform, environment)` rule, including why Android is always
 * `production`, lives with that function.
 */
function buildPushRegistration(
  authnBaseUrl: string,
  isDevSignedBuild: boolean,
): MobilePushRegistration | null {
  const target = pushRegistrationTarget(
    Capacitor.getPlatform(),
    isDevSignedBuild,
  );
  if (target === null) {
    return null;
  }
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
 * How the Settings row's "Open Settings" button leaves the app, or `null` on
 * the dev web entry, which has no OS page to open (and no push permission to
 * repair - `pushRegistration` is `null` there too, so the row never renders).
 *
 * Both platforms land on the app's NOTIFICATION screen, one tap from the
 * switch: `AppNotification` resolves iOS 15.4+'s notification-settings URL and
 * falls back to the app page (`UIApplication.openSettingsURLString`, the one
 * screen Apple supports opening) below that, where Notifications is one row
 * down anyway.
 */
function buildOpenPushSettings(): (() => Promise<void>) | null {
  const platform = Capacitor.getPlatform();
  if (platform === "ios") {
    return async (): Promise<void> => {
      await NativeSettings.openIOS({ option: IOSSettings.AppNotification });
    };
  }
  if (platform === "android") {
    return async (): Promise<void> => {
      await NativeSettings.openAndroid({
        option: AndroidSettings.AppNotification,
      });
    };
  }
  return null;
}

/**
 * This app's own page in the OS Settings app, where its Microphone switch
 * lives on both platforms: the one place a remembered refusal is repaired.
 */
async function openAppSettings(): Promise<void> {
  if (Capacitor.getPlatform() === "android") {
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
  // It sits safely above the once-only deep-link read further down - that
  // ordering rule is about nothing CONSUMING the launch URL first, and neither
  // `init` nor the device and app info read after it reads anything of the
  // kind. A `null` here (no DSN baked - every local build) leaves reporting
  // off and gui-app's own `isInitialized()` gate false, exactly as before.
  const sentryOptions = sentryInitOptions(config, makeFetchTransport);
  if (sentryOptions !== null) {
    initSentry(sentryOptions);
    // Startup never waits on the native calls behind it. The dev browser tab
    // has no phone to describe, and as a dev build no build commit either.
    if (Capacitor.isNativePlatform()) {
      attachBuildAndPhoneDetails(config.buildCommit);
      // Asks gui-app to report its runtime worker's failures
      // (`worker-error-reports.ts`), before any worker starts. The dev
      // browser tab does not ask.
      addSentryIntegration(webWorkerIntegration({ worker: [] }));
    }
  }
  initializeWindowLineage(Capacitor.isNativePlatform());
  // Before the app's first request: Capacitor's native HTTP proxy refuses a
  // request without the per-launch token (`native-http-token.ts`).
  if (!installNativeHttpToken(window) && Capacitor.isNativePlatform()) {
    console.error(
      "[mobile] native HTTP token or server URL missing: native HTTP requests will fail",
    );
  }
  // Before the app's first request: a request that carries a credential
  // says `redirect: "manual"`, which Capacitor's patched `fetch` drops.
  if (Capacitor.isNativePlatform()) installManualRedirectFetch(window);
  document.documentElement.classList.add("traycer-mobile-client");
  restrictFramesToSandboxLoader();
  // LAYOUT policy: the installed app runs the phone layout at every width, an
  // iPad's included, while the dev browser tab described below keeps deciding
  // by width like any other window. The stylesheet has to say the same, so
  // `mount` loads `index.native.css` or `index.css` off this same check: JS
  // mounting the phone shell while `md:` utilities still turn on would paint
  // desktop controls over it.
  setPhoneLayoutOnly(Capacitor.isNativePlatform());
  if (Capacitor.isNativePlatform()) {
    document.documentElement.classList.add("traycer-phone-layout-only");
  }
  // PRODUCT flag, not layout: unlocks mobile-app-only UX policy such as the
  // single-composer draft model and the link-code sign-in entry. See gui-app's
  // `src/lib/mobile-app.ts` for how this differs from the viewport signal.
  // Platform-derived, not unconditional: this same bundle is ALSO the dev
  // stack's browser surface (`make dev-gui-app` serves it as the "gui-app"
  // stream), and a browser tab is not the installed mobile app — it must not
  // inherit phone-only affordances like "Scan from desktop", which on the
  // desktop side of that loop is a nonsense offer.
  setMobileApp(Capacitor.isNativePlatform());
  // MEMORY, not product: the installed app runs under iOS's 2 GB WebContent
  // ceiling, so it keeps fewer hidden tabs mounted and fewer epic / chat /
  // terminal sessions warm than the desktop does. Gated on the same native
  // check: the dev browser tab has a desktop's memory and gets the desktop
  // numbers. Read lazily by every registry, so ordering against their
  // module evaluation does not matter.
  setRetentionProfile(
    Capacitor.isNativePlatform()
      ? MOBILE_RETENTION_PROFILE
      : DESKTOP_RETENTION_PROFILE,
  );
  // The shell's platform, for copy that must name the right update channel
  // (TestFlight / the App Store vs Google Play). Gated on the same native
  // check as the flag above: the dev browser tab reports platform "web" and
  // stays `null`, which gui-app answers with store-neutral copy.
  const nativePlatform = Capacitor.getPlatform();
  setMobileAppPlatform(
    nativePlatform === "ios" || nativePlatform === "android"
      ? nativePlatform
      : null,
  );
  // Native-only: the Keyboard plugin has no web implementation, and the dev
  // browser tab's overlay keyboard is already covered by gui-app's
  // visualViewport fallback. Started before render so the first keyboard
  // event after mount is never missed. Only iOS overlays the keyboard
  // (`resize: none`), so only there does the bridge own `--keyboard-inset`;
  // Android resizes its own webview and `100dvh` already tracks it.
  if (Capacitor.isNativePlatform()) {
    startNativeKeyboardBridge({
      plugin: Keyboard,
      drivesInset: nativePlatform === "ios",
    });
  }
  installNativeCompositionEnd(nativePlatform, TextComposition);
  if (nativePlatform === "android") {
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
  // Started FIRST, before anything else in bootstrap: a QR scanned by the
  // system camera launches this app, and that launch URL is readable exactly
  // once. Native-only for the same reason as the scheme registration below -
  // a browser tab is never opened by the OS with a `traycer://` or
  // universal-link URL, and has no plugin to read one from.
  const linkLoginDeepLinks = Capacitor.isNativePlatform()
    ? new MobileLinkLoginDeepLinks(App)
    : null;
  linkLoginDeepLinks?.start();
  // Everything above stays SYNCHRONOUS, and the deep-link read above stays
  // first: a QR scanned by the system camera makes the launch URL readable
  // exactly once, so nothing may await before it. Only the remainder - which
  // needs a capability the OS has to be asked for - moves behind an await.
  // `void`, because a bootstrap failure has nowhere to be reported to.
  void mount({ pushRegistration, linkLoginDeepLinks });
}

/** Keeps the first render behind the restored mode, with retry if native storage cannot be read. */
async function initializeAndroidAppearance(): Promise<void> {
  let firstRead: RestorablePreferencesRead;
  while (true) {
    try {
      firstRead = await Promise.race([
        RestorablePreferences.read(),
        new Promise<never>((_resolve, reject) => {
          window.setTimeout(
            () => reject(new Error("appearance read timed out")),
            5000,
          );
        }),
      ]);
      const mode = parseAppearanceMode(firstRead.appearanceMode);
      if (firstRead.appearanceMode !== null && mode === null) {
        throw new Error("invalid appearance mode");
      }
      // Retry projection too: the settings store's persistence can throw.
      if (mode !== null) useSettingsStore.getState().setTheme(mode);
      break;
    } catch {
      await new Promise<void>((resolve) => {
        const root = document.getElementById("root");
        if (root === null)
          throw new Error("#root element not found in index.html");
        const message = document.createElement("p");
        message.textContent = "Appearance settings could not be loaded.";
        const retry = document.createElement("button");
        retry.textContent = "Try again";
        retry.onclick = () => {
          root.replaceChildren();
          resolve();
        };
        root.replaceChildren(message, retry);
      });
    }
  }
  await startAppearanceModeSync({
    plugin: {
      read: () => Promise.resolve(firstRead),
      setAppearanceMode: (options) =>
        RestorablePreferences.setAppearanceMode(options),
    },
    current: () => useSettingsStore.getState().theme,
    apply: (mode) => useSettingsStore.getState().setTheme(mode),
    subscribe: (listener) => {
      useSettingsStore.subscribe((state, previous) => {
        if (state.theme !== previous.theme) listener(state.theme);
      });
    },
  });
}

/**
 * The rest of bootstrap, after the one thing the OS must be asked.
 *
 * `supportsDirectDownload()` is a plugin call, so the host cannot be built in
 * the same tick as the synchronous setup above. The ordering that matters is
 * unchanged: `pushRegistration.start` still runs after the host exists and
 * still before the first render, so a cold-start notification tap is captured
 * before the GUI mounts. What moved is that BOTH now happen one microtask
 * later than they used to, and on Android after a bounded device probe.
 */
async function mount(input: {
  readonly pushRegistration: MobilePushRegistration | null;
  readonly linkLoginDeepLinks: MobileLinkLoginDeepLinks | null;
}): Promise<void> {
  const { pushRegistration, linkLoginDeepLinks } = input;
  if (Capacitor.getPlatform() === "android") {
    await initializeAndroidAppearance();
  }
  // The stylesheet that matches `setPhoneLayoutOnly` above: the installed
  // app's disables every Tailwind breakpoint, the browser tab's keeps them.
  // Started here so it loads alongside the probe below, and awaited before
  // the first render so nothing is ever painted in the other layout.
  const stylesheet = Capacitor.isNativePlatform()
    ? import("./index.native.css")
    : import("./index.css");
  // Asked once, before the host exists, because `IFileSaveHost.downloadFile`
  // is read synchronously at render time - a capability that resolved later
  // would leave a Download control on screen that the shell cannot honour.
  const directDownloads = await supportsDirectDownload();
  // The scheme registration ships with the NATIVE shell (Info.plist /
  // AndroidManifest; the iOS staging release lane re-stamps its own), and
  // the baked config names that same scheme. Platform still decides whether
  // ANY scheme exists: the dev web entry registers nothing and must not
  // name a scheme some other installed app would answer.
  const returnScheme = Capacitor.isNativePlatform()
    ? config.returnScheme
    : null;
  const nativePlatform = Capacitor.getPlatform();
  const host = new MobileRunnerHost({
    signInUrl: config.signInUrl,
    authnBaseUrl: config.authnBaseUrl,
    serverBaseUrl: config.serverBaseUrl,
    // Staging's server is fronted by IAP, which refuses the app's bearer.
    sandboxControlUnavailableReason:
      config.environment === "staging"
        ? SANDBOXES_UNAVAILABLE_IN_STAGING
        : null,
    hostLabel: config.hostLabel,
    relayBaseUrl: config.relayBaseUrl,
    poolBaseUrl: config.poolBaseUrl,
    pushRegistration,
    openPushSettings: buildOpenPushSettings(),
    returnScheme,
    // The sign-in sheet intercepts that same scheme's return link, so it
    // exists exactly where a scheme does.
    authSheet:
      returnScheme === null
        ? null
        : new MobileAuthSheet(AuthSession, App, returnScheme),
    // The selection authority's fleet rides the same discovery the
    // directory's fetcher uses - the loopback dev host plus the account's
    // registry hosts - so Activate accepts every host the directory lists.
    // `null` = registry list.
    fleetHostIds:
      devHostFetch === null
        ? null
        : async (stored) =>
            fleetRowsOf(
              await readDevHostDiscovery(devHostFetch, {
                signIn: () => Promise.resolve(devHostSignIn(stored)),
                listRegisteredHosts: (token) =>
                  fetchRegisteredHostsViaHttp(config.authnBaseUrl, token),
                relayBaseUrl: config.relayBaseUrl,
                memory: devHostRegistryMemory,
              }),
            ),
    // `@capacitor/barcode-scanner` has no web implementation, so the camera
    // capability exists only on a native install; the browser entry keeps the
    // manual code-entry path alone.
    linkCodeScanner: Capacitor.isNativePlatform()
      ? new MobileLinkCodeScanner()
      : null,
    // Same native-only gate: the Device plugin has web fallbacks, but the
    // browser entry has nothing better than its own UA to report.
    deviceDescriber: Capacitor.isNativePlatform()
      ? new MobileDeviceDescriber()
      : null,
    linkLoginDeepLinks,
    // Native-only, like the two above: the share sheet is the OS surface a
    // phone user saves through, and neither plugin has a web implementation
    // worth preferring over the browser save APIs gui-app already falls back
    // to in a tab.
    fileSave: Capacitor.isNativePlatform()
      ? new MobileFileSave(directDownloads)
      : null,
    // Native-only: the browser entry has no OS permission to read and no
    // settings page to open, and `getUserMedia` raises the browser's prompt.
    voiceAudio: Capacitor.isNativePlatform()
      ? new MobileVoiceAudio(VoiceAudio, openAppSettings)
      : null,
    // Present where the app project carries the native recognizer.
    deviceDictation: Capacitor.isPluginAvailable("DeviceDictation")
      ? new MobileDeviceDictation(DeviceDictation)
      : null,
    // The icon count is written where the app project carries the badge
    // writer (iOS); Android's launcher shows what it shows for the
    // notifications in the list.
    hostPageView: Capacitor.isNativePlatform()
      ? createHostPageViewBridge(HostPageView)
      : null,
    appBadge: Capacitor.isNativePlatform()
      ? {
          plugin: Capacitor.isPluginAvailable("AppBadge") ? AppBadge : null,
        }
      : null,
    deliveredNotifications:
      nativePlatform === "ios" || nativePlatform === "android"
        ? { plugin: PushNotifications, platform: nativePlatform }
        : null,
    // The one place this difference is allowed to be named. WKWebView honours
    // an image clipboard write; Android's WebView RESOLVES it having written
    // nothing, because Chromium reaches the Android clipboard for an image
    // through an embedder-supplied image file provider and that embedder
    // installs none. Nothing rejects, so gui-app cannot learn this by trying -
    // it reads the capability instead, and simply does not offer a Copy that
    // would report a success the clipboard never received. The dev web entry
    // is a real browser tab, where the write works.
    canCopyImages: Capacitor.getPlatform() !== "android",
    // The other place a platform is named. Android is the one shell whose OS
    // raises a back request - the hardware key and the system back gesture,
    // which the OS takes before the WebView sees a touch, so the GUI's own
    // edge swipe never fires there. iOS has neither, and its edge swipe IS
    // that recognizer; the dev web entry has the browser's own back.
    systemBack:
      Capacitor.getPlatform() === "android" ? new MobileSystemBack(App) : null,
    // iOS's half of the same rule: tapping the status bar is that platform's
    // "scroll to top", and no other shell has a status bar to tap.
    statusBarTap:
      Capacitor.getPlatform() === "ios" ? new MobileStatusBarTap(window) : null,
  });
  // After the host exists: registration follows the token store (sign-in,
  // app start while signed in, sign-out) and the host's resume edge (a
  // permission granted later in the OS Settings app), and the plugin
  // listeners attach now so a cold-start tap is captured before the GUI
  // mounts.
  pushRegistration?.start(host.tokenStore, host);
  const remoteFetcher: RemoteHostFetcher | null =
    devHostFetch === null
      ? null
      : buildDevHostDiscovery(devHostFetch, {
          signIn: async () => devHostSignIn(await host.tokenStore.get()),
          listRegisteredHosts: (token) => host.listRegisteredHosts(token),
          relayBaseUrl: host.relayBaseUrl,
          memory: devHostRegistryMemory,
        });
  await stylesheet;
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
