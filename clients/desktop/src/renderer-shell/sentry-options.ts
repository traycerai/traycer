import { defaultStackParser, type BrowserOptions } from "@sentry/browser";
import { reduceConsoleBreadcrumbInPlace } from "@traycer-clients/shared/platform/console-breadcrumb";
import { cutHostErrorTextInPlace } from "@traycer-clients/shared/platform/host-error-report";
import {
  scrubSentryBreadcrumbInPlace,
  scrubSentryEventInPlace,
  scrubSentrySpanInPlace,
  scrubSentryTransactionInPlace,
} from "@traycer-clients/shared/platform/sentry-scrub";
import { isElectronWebviewDetachNoise } from "./sentry-capture-filter";

/** The app window's Sentry options, apart from where a report is sent. */
export function rendererSentryOptions(
  source: Required<Pick<BrowserOptions, "dsn" | "environment" | "transport">>,
): BrowserOptions {
  const isProd = source.environment === "production";
  const sampleRate = isProd ? 0.1 : 1.0;
  return {
    ...source,
    tracesSampleRate: sampleRate,
    profilesSampleRate: sampleRate,
    attachStacktrace: true,
    // Not the Electron SDK's own: that one looks for a frame in the stack's
    // first line too, which is the error's message, so any text after an "at "
    // there became a frame's file name.
    stackParser: defaultStackParser,
    // Stated, not inherited - see `electron-main/app/crash-reporter.ts`.
    sendDefaultPii: false,
    // The renderer's own egress filter, and not just a URL rewrite: an
    // unhandled error uploads its message verbatim in
    // `exception.values[].value`, which is routinely a credential a page or
    // an RPC error rendered into text, and for an error a computer sent is
    // that computer's own words. This is the same shaping the main process
    // applies, from the same detection leaf.
    beforeSend: (event, hint) => {
      if (isElectronWebviewDetachNoise(event)) return null;
      cutHostErrorTextInPlace(event, hint.originalException);
      scrubSentryEventInPlace(event);
      return event;
    },
    // The browser SDK records the full URL of every fetch/xhr/navigation.
    // Signed asset URLs carry their credential in the query string, so
    // breadcrumbs keep origin + pathname and nothing else. A console
    // line keeps no error's text either (`console-breadcrumb.ts`).
    // Recorded-time, not send-time: the scope outlives the event, and the
    // SDK copies it to the main process as it grows.
    beforeBreadcrumb: (breadcrumb) => {
      reduceConsoleBreadcrumbInPlace(breadcrumb);
      scrubSentryBreadcrumbInPlace(breadcrumb);
      return breadcrumb;
    },
    // Inert until a tracing integration is added - the browser SDK ships
    // none by default - and registered anyway so that adding one cannot
    // reopen `url.full`, which no `beforeSend` ever sees.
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
