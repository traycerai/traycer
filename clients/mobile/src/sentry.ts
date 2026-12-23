import { App } from "@capacitor/app";
import { Device } from "@capacitor/device";
import {
  setContext,
  setTag,
  type Breadcrumb,
  type BreadcrumbHint,
  type BrowserOptions,
} from "@sentry/browser";
import type { VisibleScreen } from "@traycer-clients/shared/platform/runner-host";
import { cutHostErrorTextInPlace } from "@traycer-clients/shared/platform/host-error-report";
import {
  scrubSentryBreadcrumbInPlace,
  scrubSentryEventInPlace,
  scrubSentrySpanInPlace,
  scrubSentryTransactionInPlace,
} from "@traycer-clients/shared/platform/sentry-scrub";
import {
  closedReportTransport,
  projectBreadcrumb,
  tapTargetOf,
  projectEvent,
  withNonErrorRejectionByType,
  type ApprovedReportDetails,
  type TransportFactory,
  type TrustedReportSource,
} from "./report-egress";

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

/**
 * Crash-reporting options for the mobile shell, or `null` when reporting is
 * OFF - every build with no DSN baked, which is every local build by default.
 * The caller passes the result straight to `@sentry/browser`'s `init`, and
 * `network` is the transport that sends to Sentry; the options wrap it in the
 * closed projection (`report-egress.ts`), which is the phone's only way out.
 * That projection and its hooks apply wherever this entry runs with a DSN:
 * the installed app, and the dev browser tab when a developer exports one -
 * the stricter choice. Only the worker reports below are the installed app's
 * alone.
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
 * Here `beforeSend` and `beforeBreadcrumb` first cut the report to the closed
 * set of fields the transport keeps (`report-egress.ts`), and only then run
 * the shared scrub, so it never scans more than the capped text. That
 * projection cuts every trail URL to its origin, beyond what the desktop
 * does: a path names the person, team, environment, organisation or session
 * it acts on, and no list of route words can tell a word from a value in a
 * parameter's place. It reads the URL as recorded, before the shared scrub,
 * whose own pass turns an opaque `blob:` URL into something that no longer
 * parses as one.
 *
 * The bar, as the product owner set it. Nothing leaves the phone that is an
 * email address, a credential or secret (what the shared scrub catches), a
 * raw object dumped into a report, or the path and query of a URL in the
 * trail. Everything that makes a report worth reading does: an error's own
 * wording as written - code names, file names, numbers, versions and the
 * opaque internal ids in it - the trail, the build and phone it came from,
 * and the tags the app's own code sets.
 *
 * The hooks clean early; the transport is the guarantee. Every envelope is
 * rebuilt there from named fields, so a structured field nobody listed - the
 * user, request headers, an extra object - never leaves, and its free text
 * passes `maskReportText`. It also covers what `beforeSend` never sees: the
 * SDK's report of its own processing failures, sessions and client reports.
 * One rule needs what only `beforeSend` sees: a page rejection whose reason
 * is not an Error leaves by its type alone (`withNonErrorRejectionByType`),
 * since the event says nothing reliable about the reason itself.
 *
 * Errors only: the `traycer-mobile` project was created with Tracing and Logs
 * unchecked, and there is no `browserTracingIntegration` here, so a
 * `tracesSampleRate` would be inert config. Errors sample at the SDK default
 * (100%), matching the desktop renderer.
 *
 * `release` is the baked `sentryRelease`, `traycer-mobile@<version>` from
 * `mobileSentryReleaseFromEnv` (`scripts/sentry-upload.ts`), upload or not.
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
 * catches a throw. The desktop and the dev browser tab add no such
 * integration and report none of them. gui-app builds those events from a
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
 *
 * No `setUser` and `sendDefaultPii: false`: the account is never attached to
 * an event. An internal id that appears in an error's own wording stays, by
 * decision: it is opaque, and it is often the detail that makes the report
 * useful.
 */
export function sentryInitOptions(
  config: SentryBakedConfig,
  network: TransportFactory,
  pageCountsAppRuns: boolean,
): BrowserOptions | null {
  if (config.sentryDsn.length === 0) {
    return null;
  }
  const source: TrustedReportSource = {
    release: config.sentryRelease.length > 0 ? config.sentryRelease : undefined,
    environment: config.environment,
    approvedDetails: approvedBuildAndPhoneDetails,
  };
  return {
    dsn: config.sentryDsn,
    release: source.release,
    environment: config.environment,
    attachStacktrace: true,
    sendDefaultPii: false,
    integrations: (defaults) =>
      pageCountsAppRuns
        ? defaults
        : defaults.filter(
            (integration) => integration.name !== "BrowserSession",
          ),
    transport: closedReportTransport(network, source),
    beforeSend: (event, hint) => {
      cutHostErrorTextInPlace(event, hint.originalException);
      const kept = withNonErrorRejectionByType(
        projectEvent(event, source),
        hint.originalException,
      );
      scrubSentryEventInPlace(kept);
      return kept;
    },
    beforeBreadcrumb: (breadcrumb, hint) => {
      const kept = projectBreadcrumb(withTapTarget(breadcrumb, hint));
      scrubSentryBreadcrumbInPlace(kept);
      return kept;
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
 * A tap or a keystroke named by `tapTargetOf`, from the element the SDK's hint
 * carries, in place of the SDK's own description of it.
 */
function withTapTarget(
  breadcrumb: Breadcrumb,
  hint: BreadcrumbHint | undefined,
): Breadcrumb {
  if (
    breadcrumb.category !== "ui.click" &&
    breadcrumb.category !== "ui.input"
  ) {
    return breadcrumb;
  }
  const event: unknown = hint?.["event"];
  const target = event instanceof Event ? event.target : event;
  return {
    ...breadcrumb,
    message: target instanceof Element ? tapTargetOf(target) : undefined,
  };
}

/** One of the contexts the shell approves: plain strings, numbers and flags. */
type ApprovedContext = Readonly<Record<string, string | number | boolean>>;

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
export function approvedBuildAndPhoneDetails(): ApprovedReportDetails {
  const contexts: Record<
    string,
    Record<string, string | number | boolean>
  > = {};
  for (const [name, context] of Object.entries(approved.contexts)) {
    contexts[name] = { ...context };
  }
  return { tags: { ...approved.tags }, contexts };
}

/**
 * The screen in front of the person, from gui-app through the runner host
 * (`reportVisibleScreen`): the `screen` tag, and for a canvas the
 * `screen_details` context with its counts, numbers, and whether it is drawn
 * in the canvas page, a flag. Leaving a screen
 * replaces both, so a report never carries a count from the screen before.
 * Set on the isolation scope, they also reach the native SDKs
 * (`native-crash-context.ts`), so a native crash, a freeze or a lost web view
 * process names the screen too. There each write is its own bridge call, and
 * the web view's process can end between two of them, so the counts go before
 * the screen changes and come back only after: a native report names the old
 * screen or the new one without counts, never a screen with another's counts.
 */
export function approveVisibleScreen(screen: VisibleScreen): void {
  delete approved.contexts["screen_details"];
  setContext("screen_details", null);
  approved.tags["screen"] = screen.kind;
  setTag("screen", screen.kind);
  const counts = screen.kind === "canvas" ? screen.counts : null;
  if (counts !== null) {
    approveContext("screen_details", {
      boards: counts.boards,
      live_boards: counts.liveBoards,
      canvas_page: counts.inCanvasPage,
    });
  }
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
