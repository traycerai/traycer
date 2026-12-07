import { App } from "@capacitor/app";
import { Device } from "@capacitor/device";
import {
  setContext,
  setTag,
  type Breadcrumb,
  type BrowserOptions,
  type ErrorEvent,
} from "@sentry/browser";
import {
  deepScrubSentryRecord,
  deepScrubSentryValue,
} from "@traycer/protocol/utils/text/sentry-scrub";
import {
  URL_BEARING_KEYS,
  scrubSentryBreadcrumbInPlace,
  scrubSentryEventInPlace,
  scrubSentrySpanInPlace,
  scrubSentryTransactionInPlace,
} from "@traycer-clients/shared/platform/sentry-scrub";
import { NO_ORIGIN, maskIdentifyingText, originOf } from "./report-text-mask";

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
  readonly environment: "dev" | "staging" | "production";
}

/**
 * Cuts every URL a trail entry carries (the keys the shared scrub reduces) to
 * its origin, so an entry still says which server the app was talking to and
 * nothing of what it asked for. A relative URL, a value that is not a URL, and
 * a value under one of those keys that is not a string at all keep nothing of
 * themselves.
 */
function reduceBreadcrumbUrlsToOriginInPlace(breadcrumb: Breadcrumb): void {
  const data = breadcrumb.data;
  if (data === undefined) return;
  for (const key of URL_BEARING_KEYS) {
    const value: unknown = data[key];
    if (value === undefined) continue;
    data[key] = typeof value === "string" ? originOf(value) : NO_ORIGIN;
  }
}

/**
 * A report's free text masked (`report-text-mask.ts`): its message, each
 * exception's value, and the text of its trail.
 */
function maskEventTextInPlace(event: ErrorEvent): void {
  if (event.message !== undefined) {
    event.message = maskIdentifyingText(event.message);
  }
  if (event.logentry?.message !== undefined) {
    event.logentry.message = maskIdentifyingText(event.logentry.message);
  }
  if (event.logentry?.params !== undefined) {
    const params = deepScrubSentryValue(
      event.logentry.params,
      maskIdentifyingText,
    );
    event.logentry.params = Array.isArray(params) ? params : [];
  }
  for (const exception of event.exception?.values ?? []) {
    if (exception.value !== undefined) {
      exception.value = maskIdentifyingText(exception.value);
    }
  }
  for (const breadcrumb of event.breadcrumbs ?? []) {
    maskBreadcrumbTextInPlace(breadcrumb);
  }
}

/** A trail entry's free text masked: its message and every string it carries. */
function maskBreadcrumbTextInPlace(breadcrumb: Breadcrumb): void {
  if (breadcrumb.message !== undefined) {
    breadcrumb.message = maskIdentifyingText(breadcrumb.message);
  }
  if (breadcrumb.data !== undefined) {
    breadcrumb.data = deepScrubSentryRecord(
      breadcrumb.data,
      maskIdentifyingText,
    );
  }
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
 * because the scope outlives the event. Here it also cuts every trail URL to
 * its origin, beyond what the desktop does: a path names the person, team,
 * environment, organisation or session it acts on, the account stays off
 * events, and no list of route words can tell a word from a value in a
 * parameter's place. That cut reads the URL as recorded, before the shared
 * scrub, whose own pass turns an opaque `blob:` URL into something that no
 * longer parses as one. Both `beforeSend` and `beforeBreadcrumb` then mask
 * the free text of a report and its trail - messages, exception values,
 * console lines - by shape (`report-text-mask.ts`): emails, UUIDs, prefixed
 * and mixed tokens, long numbers, and URLs cut to their origin. The shared
 * scrub only knows credential patterns and home-folder names, and an error's
 * text can name an account. The transaction/span hooks are inert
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
 * which code and which native build sent an event is the `commit` tag and the
 * `app` context `attachBuildAndPhoneDetails` adds after `init`.
 *
 * The installed app also adds `webWorkerIntegration` after `init`
 * (`main.tsx`), which is what asks gui-app to report the epic runtime
 * worker's failures (`worker-error-reports.ts`): the worker's debug ids, so
 * its frames resolve against the maps the upload sends for worker chunks too;
 * its unhandled rejections, reduced; and the bridge `fatal` it sends when it
 * catches a throw. The desktop and the dev browser tab add no such
 * integration and report none of them. gui-app builds those events from a
 * closed set of fields, and `beforeSend` scrubs and masks them like any
 * other.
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
    attachStacktrace: true,
    sendDefaultPii: false,
    beforeSend: (event) => {
      scrubSentryEventInPlace(event);
      maskEventTextInPlace(event);
      return event;
    },
    beforeBreadcrumb: (breadcrumb) => {
      reduceBreadcrumbUrlsToOriginInPlace(breadcrumb);
      scrubSentryBreadcrumbInPlace(breadcrumb);
      maskBreadcrumbTextInPlace(breadcrumb);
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
