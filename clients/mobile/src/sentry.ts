import { App } from "@capacitor/app";
import { Device } from "@capacitor/device";
import {
  setContext,
  setTag,
  type Breadcrumb,
  type BrowserOptions,
} from "@sentry/browser";
import {
  URL_BEARING_KEYS,
  scrubSentryBreadcrumbInPlace,
  scrubSentryEventInPlace,
  scrubSentrySpanInPlace,
  scrubSentryTransactionInPlace,
} from "@traycer-clients/shared/platform/sentry-scrub";

/**
 * The slice of the baked config that decides crash reporting. Narrowed so the
 * helper (and its tests) never depend on the rest of the shape.
 *
 * Spelled out, not picked from the shell's ambient `TraycerMobileBakedConfig`:
 * gui-app's tests import `push-registration.ts`, which imports this module, and
 * gui-app's type-check does not load the shell's ambient declarations. The
 * shell passing its whole config to `sentryInitOptions` keeps the two in step.
 */
export interface SentryBakedConfig {
  readonly sentryDsn: string;
  readonly sentryRelease: string;
  readonly environment: "dev" | "staging" | "production";
}

/** What a trail URL becomes when it has no origin to keep. */
const NO_ORIGIN = "<redacted>";

/**
 * Cuts every URL a trail entry carries (the keys the shared scrub reduces) to
 * its origin, so an entry still says which server the app was talking to and
 * nothing of what it asked for. A relative URL, or a value that is not a URL,
 * keeps nothing of itself.
 */
function reduceBreadcrumbUrlsToOriginInPlace(breadcrumb: Breadcrumb): void {
  const data = breadcrumb.data;
  if (data === undefined) return;
  for (const key of URL_BEARING_KEYS) {
    const value: unknown = data[key];
    if (typeof value === "string") {
      data[key] = originOf(value);
    }
  }
}

function originOf(value: string): string {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return NO_ORIGIN;
  }
  if (url.host.length === 0) return NO_ORIGIN;
  // `origin` is "null" for a custom scheme such as iOS's `capacitor:`.
  return url.origin === "null" ? `${url.protocol}//${url.host}` : url.origin;
}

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
 * `@sentry/node` (the CLI's SDK) off its own pin. So the page keeps
 * `@sentry/browser`, and native (Swift / Kotlin) crashes, freezes and a web
 * view's content process ending are reported by Sentry's own native SDKs,
 * added directly to the native projects and started before the bridge from
 * the `TraycerCrashReporting` block `capacitor.config.ts` writes (same DSN,
 * release, environment and commit as here). The native SDKs keep no
 * sessions: this SDK's session per page load is the only count of app runs.
 *
 * The four hooks are the same egress filter the desktop renderer installs,
 * from the same shared module and the same detection leaf
 * (`@traycer/protocol/utils/text/redaction`). They are not optional here: the
 * browser SDK records the full URL of every fetch in a breadcrumb, and the
 * link-login flow carries its one-time sign-in code in a query string
 * (`clients/shared/auth/link-login.ts`), so an unfiltered event would upload
 * a credential. `beforeBreadcrumb` runs at RECORD time, not send time,
 * because the scope outlives the event. Here it also cuts every trail URL to
 * its origin, beyond what the desktop does: a path names the person, team,
 * environment, organisation or session it acts on, the account stays off
 * events, and no list of route words can tell a word from a value in a
 * parameter's place. The transaction/span hooks are inert
 * until a tracing integration exists and are registered anyway, so adding one
 * cannot reopen `url.full` - `beforeSend` never sees a transaction.
 *
 * Errors only: the `traycer-mobile` project was created with Tracing and Logs
 * unchecked, and there is no `browserTracingIntegration` here, so a
 * `tracesSampleRate` would be inert config. Errors sample at the SDK default
 * (100%), matching the desktop renderer.
 *
 * `release` is set explicitly from the baked `traycer-mobile@<version>`
 * (`scripts/sentry-upload.ts`), upload or not. The upload plugin files the
 * sourcemaps under the same name, so events and their sourcemaps agree, and
 * `cap sync` hands it to the native SDKs, so the page and the native layer
 * name the same release even in a build that uploads nothing (the plugin's
 * injected `SENTRY_RELEASE` exists only when it uploads). A build with no
 * version names no release. Many staging builds share one version, so
 * which code and which native build sent an event is the `commit` tag and the
 * `app` context `attachBuildAndPhoneDetails` adds after `init`.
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
    ...(config.sentryRelease.length > 0
      ? { release: config.sentryRelease }
      : {}),
    environment: config.environment,
    attachStacktrace: true,
    sendDefaultPii: false,
    beforeSend: (event) => {
      scrubSentryEventInPlace(event);
      return event;
    },
    beforeBreadcrumb: (breadcrumb) => {
      scrubSentryBreadcrumbInPlace(breadcrumb);
      reduceBreadcrumbUrlsToOriginInPlace(breadcrumb);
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

/** One of the contexts the shell approves: plain strings and flags only. */
type ApprovedContext = Readonly<Record<string, string | boolean>>;

/**
 * The build and phone details the shell approved, kept apart from Sentry's
 * scope. The scope gets its own copy of each, so an event processor that edits
 * an event's contexts cannot reach these; push registration's closed report
 * builds its event from here and takes nothing off the processed event.
 */
const approved: {
  tags: Record<string, string>;
  contexts: Record<string, ApprovedContext>;
} = { tags: {}, contexts: {} };

function approveContext(name: string, context: ApprovedContext): void {
  approved.contexts[name] = context;
  setContext(name, { ...context });
}

/**
 * The details `attachBuildAndPhoneDetails` has approved so far, as fresh
 * copies safe to put on an event: only what the shell itself built, never a
 * value another event processor added or changed.
 */
export function approvedBuildAndPhoneDetails(): {
  tags: Record<string, string>;
  contexts: Record<string, Record<string, string | boolean>>;
} {
  const contexts: Record<string, Record<string, string | boolean>> = {};
  for (const [name, context] of Object.entries(approved.contexts)) {
    contexts[name] = { ...context };
  }
  return { tags: { ...approved.tags }, contexts };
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
    approved.tags["commit"] = buildCommit;
    setTag("commit", buildCommit);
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
