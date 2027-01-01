import { withStaticSpan } from "@sentry/core";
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
  clientSentryPrivacy,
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
  type ShellReportRules,
  type TransportFactory,
  type TrustedReportSource,
} from "./report-egress";

/** The slice of a shell's baked config that decides crash reporting. */
export interface SentryBakedConfig {
  readonly sentryDsn: string;
  readonly sentryRelease: string;
  readonly environment: "dev" | "staging" | "production";
}

/**
 * Crash-reporting options for a shell that runs gui-app in a page of its own,
 * the phone or the website, or `null` when reporting is OFF - every build with
 * no DSN baked, which is every local build by default. The caller passes the
 * result to `@sentry/browser`'s `init`, and `network` is the transport that
 * sends to Sentry; the options wrap it in the closed projection
 * (`report-egress.ts`), which is the page's only way out. `rules` is what one
 * shell's reports may hold and another's may not.
 *
 * gui-app reports its error-boundary catches through `@sentry/browser` too
 * (`src/lib/report-issue-error-capture.ts`), gated on `isInitialized()`, and
 * Sentry keys its global carrier by the SDK's full version string. So a
 * shell's `init` reaches gui-app only if both resolve to the same
 * `@sentry/browser` build, which the catalog pin guarantees.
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
 * The bar, as the product owner set it. Nothing leaves the page that is an
 * email address, a credential or secret (what the shared scrub catches), a
 * raw object dumped into a report, or the path and query of a URL in the
 * trail. Everything that makes a report worth reading does: an error's own
 * wording as written - code names, file names, numbers, versions and the
 * opaque internal ids in it - the trail, the build and device it came from,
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
 * Errors only: the Sentry projects have Tracing and Logs off, and there is no
 * `browserTracingIntegration` here, so a `tracesSampleRate` would be inert
 * config. Errors sample at the SDK default (100%), matching the desktop
 * renderer.
 *
 * No `setUser` and `dataCollection.userInfo: false`: the account is never attached to
 * an event. An internal id that appears in an error's own wording stays, by
 * decision: it is opaque, and it is often the detail that makes the report
 * useful.
 */
export function pageSentryInitOptions(
  config: SentryBakedConfig,
  network: TransportFactory,
  pageCountsAppRuns: boolean,
  rules: ShellReportRules,
): BrowserOptions | null {
  if (config.sentryDsn.length === 0) {
    return null;
  }
  const source: TrustedReportSource = {
    release: config.sentryRelease.length > 0 ? config.sentryRelease : undefined,
    environment: config.environment,
    approvedDetails: approvedReportDetails,
    ...rules,
  };
  return {
    dsn: config.sentryDsn,
    release: source.release,
    environment: config.environment,
    attachStacktrace: true,
    ...clientSentryPrivacy,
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
    beforeSendSpan: withStaticSpan((span) => {
      scrubSentrySpanInPlace(span);
      return span;
    }),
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
 * The details the shell approved, kept apart from Sentry's scope. The scope
 * gets its own copy of each, so an event processor that edits an event's tags
 * or contexts cannot reach these.
 */
const approved: {
  tags: Record<string, string>;
  contexts: Record<string, ApprovedContext>;
} = { tags: {}, contexts: {} };

export function approveTag(name: string, value: string): void {
  approved.tags[name] = value;
  setTag(name, value);
}

export function approveContext(name: string, context: ApprovedContext): void {
  approved.contexts[name] = context;
  setContext(name, { ...context });
}

/**
 * The details approved so far, as fresh copies safe to put on an event: only
 * what the shell itself built, never a value another event processor added or
 * changed.
 */
export function approvedReportDetails(): ApprovedReportDetails {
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
 * Set on the isolation scope, on the phone they also reach the native SDKs
 * (`native-crash-context.ts`), so a native crash, a freeze or a lost web view
 * process names the screen too. There each write is its own bridge call, and
 * the web view's process can end between two of them, so the counts go before
 * the screen changes and come back only after: a native report names the old
 * screen or the new one without counts, never a screen with another's counts.
 */
export function approveVisibleScreen(screen: VisibleScreen): void {
  delete approved.contexts["screen_details"];
  setContext("screen_details", null);
  approveTag("screen", screen.kind);
  const counts = screen.kind === "canvas" ? screen.counts : null;
  if (counts !== null) {
    approveContext("screen_details", {
      boards: counts.boards,
      live_boards: counts.liveBoards,
      canvas_page: counts.inCanvasPage,
    });
  }
}
