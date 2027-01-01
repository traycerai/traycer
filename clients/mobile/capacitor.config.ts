import type { CapacitorConfig } from "@capacitor/cli";
import { KeyboardResize } from "@capacitor/keyboard";
import { checkoutCommit } from "./scripts/checkout-commit";
import { resolveMobileEnvironment } from "./scripts/mobile-environment";
import { sentryDsnFromEnv } from "./scripts/sentry-dsn";
import { sentryReleaseFromEnv } from "./scripts/sentry-upload";
import platformFloor from "./platform-floor.json";

/**
 * Capacitor configuration for the Traycer mobile runner.
 *
 * `webDir` points at `dist/web/` - the output folder produced by Vite when
 * building `src/web/index.html`. The mobile renderer consumes the `gui-app`
 * workspace library directly, so there is no separate staging step; `cap
 * sync` copies the built `dist/web/` into the native Android/iOS projects.
 *
 * This client-only milestone targets the iOS Simulator and the Android
 * emulator. The `http` scheme gives the packaged WebView an origin accepted by
 * the existing loopback WebSocket guard, while CapacitorHttp patches `fetch`
 * so auth calls are performed by the native layer rather than being decided by
 * WKWebView CORS.
 *
 * `androidScheme` matches `iosScheme` rather than keeping Capacitor's `https`
 * default, and PARITY IS THE WHOLE REASON: one packaged-build WebView origin,
 * `http://localhost`, on both platforms. Do not cite the loopback WebSocket
 * guard here - it accepts loopback `http:` and `https:` identically, so it is
 * neutral between them.
 *
 * Note how little this setting actually reaches. Under `--url`
 * Capacitor sets `server.url`, so the document origin is the dev server's
 * regardless of this value; `androidScheme` governs only the packaged build,
 * which nobody has run yet. It is nevertheless settled NOW rather than later,
 * because changing the scheme once an install exists wipes everything scoped
 * to the WebView origin - localStorage, IndexedDB, cookies. Cheap today, a
 * migration afterwards.
 *
 * Debug builds separately carry a loopback-scoped cleartext exemption
 * (`android/app/src/debug/`), which the dev loop needs either way.
 */

// A staging build lets a computer inspect the app's page, so a problem seen on
// a tester's own phone can be read where it happens: its errors, its storage,
// what is on screen. This opens nothing by itself. The phone's owner still has
// to turn on Web Inspector (iOS) or USB debugging (Android), and only a
// computer that phone already trusts can attach. Every other build leaves the
// setting out, so Capacitor's default holds: on in a debug build, off in a
// production release.
const pageInspection =
  process.env.TRAYCER_MOBILE_ENV === "staging"
    ? { webContentsDebuggingEnabled: true }
    : {};

/**
 * Crash reporting for the native layer, read by the iOS and Android shells at
 * launch from `capacitor.config.json`, before the bridge or the page exist.
 * `cap sync` evaluates this file in the same release-lane step, and with the
 * same environment, as the web build, so each value comes from the helper the
 * page's own value comes from and the two layers report alike. An empty `dsn`
 * leaves native reporting off, as an empty one does for the page.
 *
 * A DSN without a version fails, as the sourcemap upload does: a native build
 * that reports would otherwise file its crashes under no release.
 */
function nativeCrashReporting(env: NodeJS.ProcessEnv): {
  dsn: string;
  release: string;
  environment: string;
  commit: string;
} {
  const dsn = sentryDsnFromEnv(env, "TRAYCER_MOBILE_SENTRY_DSN");
  const environment = resolveMobileEnvironment(env.TRAYCER_MOBILE_ENV);
  const release = sentryReleaseFromEnv("traycer-mobile", env);
  if (dsn.length > 0 && release.length === 0) {
    throw new Error(
      "VITE_APP_VERSION is required with TRAYCER_MOBILE_SENTRY_DSN: it names the native Sentry release",
    );
  }
  return {
    dsn,
    release,
    environment,
    // Only a shipped bundle names its commit, as on the page (`vite.config.ts`).
    commit: environment === "dev" ? "" : checkoutCommit(__dirname),
  };
}

const config: CapacitorConfig = {
  appId: "com.traycer.app",
  appName: "Traycer",
  webDir: "dist/web",
  // Capacitor's default ("debug") writes every plugin call and its result to
  // the system log in a debug build, values read from secure storage
  // included. Nothing here reads that log, and page inspection above is how
  // a build is debugged, so no build writes it.
  loggingBehavior: "none",
  // What the native web view shows until the page first draws: the ground of
  // the launch screen before it and of the launch cover after it
  // (`vite.config.ts`). Left out, it is white on a phone in light mode.
  backgroundColor: "#09090b",
  ios: pageInspection,
  // Below this WebView the bundle cannot run (`platform-floor.json`), so
  // Capacitor opens `server.errorPath` instead of the app.
  android: {
    ...pageInspection,
    minWebViewVersion: platformFloor.androidWebView,
  },
  server: {
    iosScheme: "http",
    androidScheme: "http",
    // Also opened, on both platforms, when the app's page fails to load, so
    // the page names the WebView only when the WebView is below the floor.
    errorPath: "start-failure.html",
  },
  plugins: {
    // Keep v8 CSS insets for installed and live-reload pages on Android.
    SystemBars: { insetsHandling: "css" },
    CapacitorHttp: {
      enabled: true,
    },
    // Overlay mode, on purpose: iOS animates the keyboard over ~250ms, but a
    // resizing mode ("native"/"body") delivers the webview's new size as ONE
    // step, so the layout teleports while the keyboard glides - the abrupt
    // feel this replaced. With "none" the webview keeps its full height and
    // the native keyboard bridge (src/web/native-keyboard-bridge.ts) drives
    // gui-app's `--keyboard-inset` from `keyboardWillShow`, whose height
    // arrives BEFORE the animation starts; the shell's safe-height tokens
    // subtract it and animate in sync with the keyboard. No backdrop config:
    // an un-resized webview exposes no strip behind the keyboard.
    Keyboard: {
      resize: KeyboardResize.None,
    },
    TraycerCrashReporting: nativeCrashReporting(process.env),
  },
};

export default config;
