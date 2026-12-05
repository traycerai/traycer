import { App } from "@capacitor/app";
import { Device } from "@capacitor/device";
import { setContext, type BrowserOptions } from "@sentry/browser";
import {
  scrubSentryBreadcrumbInPlace,
  scrubSentryEventInPlace,
  scrubSentrySpanInPlace,
  scrubSentryTransactionInPlace,
} from "@traycer-clients/shared/platform/sentry-scrub";

/**
 * The slice of the baked config that decides crash reporting. Narrowed so the
 * helper (and its tests) never depend on the rest of the shape.
 */
export type SentryBakedConfig = Pick<
  TraycerMobileBakedConfig,
  "sentryDsn" | "environment" | "buildCommit"
>;

/**
 * Crash-reporting options for the mobile shell, or `null` when reporting is
 * OFF - every build with no DSN baked, which is every local build by default.
 * The caller passes the result straight to `@sentry/browser`'s `init`.
 *
 * `@sentry/browser`, on purpose, and NOT `@sentry/capacitor`. gui-app reports
 * its error-boundary catches through `@sentry/browser` too
 * (`src/lib/report-issue-error-capture.ts`), gated on `isInitialized()`, and
 * Sentry keys its global carrier by the SDK's FULL version string
 * (`__SENTRY__[SDK_VERSION]`). So the shell's `init` populates the carrier
 * gui-app reads only if both resolve to the SAME `@sentry/browser` build -
 * which the shared catalog pin guarantees. `@sentry/capacitor` hard-pins a
 * different `@sentry/browser` (4.3.0 → 10.69.0 against the catalog's 10.70.0),
 * and bun applies overrides globally - one that unified it would also drag
 * `@sentry/node` (the CLI's SDK) off its own pin. Until a Capacitor SDK
 * release pins the catalog's version, this shell reports the WebView layer
 * only; native (Swift / Kotlin) crashes stay with Apple's and Google's
 * consoles.
 *
 * The four hooks are the same egress filter the desktop renderer installs,
 * from the same shared module and the same detection leaf
 * (`@traycer/protocol/utils/text/redaction`). They are not optional here: the
 * browser SDK records the full URL of every fetch in a breadcrumb, and the
 * link-login flow carries its one-time sign-in code in a query string
 * (`clients/shared/auth/link-login.ts`), so an unfiltered event would upload
 * a credential. `beforeBreadcrumb` runs at RECORD time, not send time,
 * because the scope outlives the event. The transaction/span hooks are inert
 * until a tracing integration exists and are registered anyway, so adding one
 * cannot reopen `url.full` - `beforeSend` never sees a transaction.
 *
 * Errors only: the `traycer-mobile` project was created with Tracing and Logs
 * unchecked, and there is no `browserTracingIntegration` here, so a
 * `tracesSampleRate` would be inert config. Errors sample at the SDK default
 * (100%), matching the desktop renderer.
 *
 * `release` is left unset on purpose: `@sentry/browser` reads the
 * `SENTRY_RELEASE` global the upload plugin injects at build time,
 * `traycer-mobile@<version>` (`scripts/sentry-upload.ts`), so events and their
 * sourcemaps agree by construction. Many staging builds share one version, so
 * a lane build also tags every event with its `commit`; which native build
 * sent it is the `app` context `attachDeviceContexts` adds after `init`.
 *
 * No `setUser` and `sendDefaultPii: false`: the account is not attached to
 * events. Sentry is a third party, and the repo's log-hygiene rule keeps
 * account identifiers out of anything that leaves the process above DEBUG.
 */
export function sentryInitOptions(
  config: SentryBakedConfig,
): BrowserOptions | null {
  if (config.sentryDsn.length === 0) {
    return null;
  }
  return {
    dsn: config.sentryDsn,
    environment: config.environment,
    ...(config.buildCommit.length === 0
      ? {}
      : { initialScope: { tags: { commit: config.buildCommit } } }),
    attachStacktrace: true,
    sendDefaultPii: false,
    beforeSend: (event) => {
      scrubSentryEventInPlace(event);
      return event;
    },
    beforeBreadcrumb: (breadcrumb) => {
      scrubSentryBreadcrumbInPlace(breadcrumb);
      return breadcrumb;
    },
    beforeSendTransaction: (event) => {
      scrubSentryTransactionInPlace(event);
      return event;
    },
    beforeSendSpan: (span) => {
      scrubSentrySpanInPlace(span);
      return span;
    },
  };
}

/**
 * Describes the phone to Sentry in the context shapes its own screens read
 * (`device`, `os`, `app`, `browser`), the shapes the native iOS and Android
 * SDKs send too. The scrub drops request headers, the User-Agent with them,
 * so Sentry has nothing else to derive these from.
 *
 * Called after `init`, inside the native shells only, and never awaited:
 * startup does not wait on a native call. An event captured before both calls
 * answer goes out without these details, and a call that fails leaves its
 * contexts off. Resolves in every case, so a failure here never becomes an
 * error report of its own.
 *
 * Left out on purpose: the device's name (people name phones after
 * themselves), any device identifier, and `memUsed`, which is the app
 * process's memory read once at launch while the page runs in a separate
 * WebView process - on a report it would pass for memory at the time of the
 * error.
 */
export async function attachDeviceContexts(): Promise<void> {
  const [device, app] = await Promise.allSettled([
    Device.getInfo(),
    App.getInfo(),
  ]);
  if (device.status === "fulfilled") {
    const info = device.value;
    setContext("device", {
      model: info.model,
      manufacturer: info.manufacturer,
      simulator: info.isVirtual,
    });
    // Sentry's spelling, which its screens and the native SDKs use.
    setContext("os", {
      name: info.operatingSystem === "ios" ? "iOS" : "Android",
      version: info.osVersion,
    });
    // The app is a web page, so the engine drawing it matters as much as the
    // OS. iOS's WebView ships with the OS, so there it is the OS version.
    setContext("browser", { name: "WebView", version: info.webViewVersion });
  }
  if (app.status === "fulfilled") {
    setContext("app", {
      app_identifier: app.value.id,
      app_version: app.value.version,
      app_build: app.value.build,
    });
  }
}
