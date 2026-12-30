import { App } from "@capacitor/app";
import { Device } from "@capacitor/device";
import type { BrowserOptions } from "@sentry/browser";
import {
  approveContext,
  approveTag,
  pageSentryInitOptions,
  type SentryBakedConfig,
} from "@traycer-clients/shared/crash-reports/page-crash-reports";
import type {
  ShellReportRules,
  TransportFactory,
} from "@traycer-clients/shared/crash-reports/report-egress";
import type { PushRegistrationFailure } from "./push-registration";

/**
 * Push registration's failure classification (`push-registration.ts`), the
 * one tag the phone's own code sets. Listed as a record so the type holds this
 * list to the classification both ways - a value added there fails to compile
 * here until it is added.
 */
const PUSH_REGISTRATION_FAILURES: Readonly<
  Record<PushRegistrationFailure, true>
> = {
  "provider-error": true,
  "provider-timeout": true,
  "listener-error": true,
  "registration-error": true,
  "upload-error": true,
  unauthorized: true,
  rejected: true,
  "network-error": true,
};

const PHONE_REPORT_RULES: ShellReportRules = {
  bundleFolder: "/assets/",
  ownTags: { "push.failure": Object.keys(PUSH_REGISTRATION_FAILURES) },
};

/**
 * The shared page options under the phone's own rules, or `null` when no DSN
 * is baked.
 *
 * The shell and gui-app share the catalog's browser SDK so both report to
 * the same client. Capacitor pins its own browser version. Native crashes,
 * freezes and a web view’s content process ending go to Sentry’s native
 * SDKs. The native projects start them before the bridge from
 * the `TraycerCrashReporting` block `capacitor.config.ts` writes (same DSN,
 * release, environment and commit as here). They rebuild each event from
 * their own allow-list (`CrashReporting.swift`, `CrashReportProjection.java`)
 * and meet the same bar differently: native wording and thread names leave
 * as written with only emails masked, so the native code keeps credentials,
 * object dumps and URL paths out of its own messages.
 *
 * App runs are counted once per platform, as `@sentry/capacitor` does it: on
 * Android by the native SDK, so the page there keeps no sessions
 * (`pageCountsAppRuns` false); on iOS by this SDK, a session per page load,
 * because every sentry-cocoa session carries its installation id, stable for
 * the life of the install.
 *
 * `release` is the baked `sentryRelease`, `traycer-mobile@<version>` from
 * `sentryReleaseFromEnv` (`scripts/sentry-upload.ts`), upload or not.
 * The upload plugin files the sourcemaps under the same name, so events and
 * their sourcemaps agree, and `capacitor.config.ts` hands the same helper's
 * name to the native SDKs at `cap sync`, so the page and the native layer
 * report under one release even in a build that uploads nothing. A build
 * with no version names no release. Many staging builds share one version,
 * so which code and which native build sent an event is the `commit` tag and
 * the `app` context `attachBuildAndPhoneDetails` adds after `init`.
 *
 * The installed app also adds `webWorkerIntegration` after `init`
 * (`main.tsx`), which is what asks gui-app to report the epic runtime
 * worker's failures (`worker-error-reports.ts`): the worker's debug ids, so
 * its frames resolve against the maps the upload sends for worker chunks too;
 * its unhandled rejections, reduced; and the bridge `fatal` it sends when it
 * catches a throw. The desktop adds no such integration and reports none of
 * them. gui-app builds those events from a
 * closed set of fields, and they leave through the same projection as any
 * other.
 *
 * Every report also says which screen was open: gui-app tells the runner host
 * each time the screen changes (`reportVisibleScreen`), and
 * `approveVisibleScreen` turns that into the `screen` tag and, for a canvas,
 * a `screen_details` context of board counts, both approved like the build
 * and phone details. In the installed app the page's isolation and global
 * scopes also forward each tag, context and trail entry to the native SDKs
 * from `init` on (`native-crash-context.ts`), so a native crash, a freeze or
 * a lost web view process carries the same screen and trail as a page error.
 */
export function sentryInitOptions(
  config: SentryBakedConfig,
  network: TransportFactory,
  pageCountsAppRuns: boolean,
): BrowserOptions | null {
  return pageSentryInitOptions(
    config,
    network,
    pageCountsAppRuns,
    PHONE_REPORT_RULES,
  );
}

/**
 * Which build and which phone a report came from, attached right after `init`
 * inside the native shells: the `commit` tag of the checkout the bundle was
 * built from, then Sentry's standard `device`, `os`, `browser` and `app`
 * contexts - the shapes its own screens read and the native iOS and Android
 * SDKs send. The scrub drops request headers, the User-Agent with them, so
 * Sentry has nothing else to derive the phone from.
 *
 * Each goes on the isolation scope for ordinary reports, and into the shell's
 * own approved copy for push registration's closed report.
 *
 * The two native reads are not awaited and each is applied as soon as it
 * answers: startup never waits on a native call, and a read the bridge never
 * answers cannot hold back the other. A report sent before a read answers, or
 * after it failed, goes out without that read's contexts; a failed read is not
 * worth a report of its own.
 *
 * Left out on purpose: the device's name (people name phones after
 * themselves), any device identifier, and `memUsed`, which is the app
 * process's memory read once at launch while the page runs in a separate
 * WebView process - on a report it would pass for memory at the time of the
 * error.
 */
export function attachBuildAndPhoneDetails(buildCommit: string): void {
  if (buildCommit.length > 0) {
    approveTag("commit", buildCommit);
  }
  void Device.getInfo().then(
    (info) => {
      approveContext("device", {
        model: info.model,
        manufacturer: info.manufacturer,
        simulator: info.isVirtual,
      });
      // Sentry's spelling, which its screens and the native SDKs use.
      approveContext("os", {
        name: info.operatingSystem === "ios" ? "iOS" : "Android",
        version: info.osVersion,
      });
      // The app is a web page, so the engine drawing it matters as much as the
      // OS. iOS's WebView ships with the OS, so there it is the OS version.
      approveContext("browser", {
        name: "WebView",
        version: info.webViewVersion,
      });
    },
    () => undefined,
  );
  void App.getInfo().then(
    (info) => {
      approveContext("app", {
        app_identifier: info.id,
        app_version: info.version,
        app_build: info.build,
      });
    },
    () => undefined,
  );
}
