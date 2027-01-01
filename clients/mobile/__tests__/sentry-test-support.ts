import {
  breadcrumbsIntegration,
  captureException,
  flush,
  init,
  webWorkerIntegration,
  type BrowserOptions,
} from "@sentry/browser";
import {
  eventFrom,
  memoryTransport,
} from "@traycer-clients/shared/crash-reports/__tests__/report-test-support";
import type { SentryBakedConfig } from "@traycer-clients/shared/crash-reports/page-crash-reports";
import { sentryInitOptions } from "../src/sentry";

const DSN = "https://public@sentry.invalid/1";

export {
  arrayOf,
  eventFrom,
  eventsFrom,
  fieldOf,
  resetSentry,
  clearSentryScopes,
  wireOf,
} from "@traycer-clients/shared/crash-reports/__tests__/report-test-support";

/**
 * The bare browser SDK with the `WebWorker` integration the phone adds and
 * none of the shell's hooks, so what a gui-app worker report leaves with is
 * decided by gui-app alone and not by the phone's projection. `stackParser`
 * replaces the SDK's parser when a test needs the report itself to throw.
 */
export function startWebWorkerClient(
  stackParser: BrowserOptions["stackParser"] | undefined,
): unknown[] {
  const sent: unknown[] = [];
  init({
    dsn: DSN,
    defaultIntegrations: false,
    integrations: [webWorkerIntegration({ worker: [] })],
    transport: memoryTransport(sent),
    ...(stackParser === undefined ? {} : { stackParser }),
  });
  return sent;
}

/**
 * The shell's options through the real browser SDK. The memory transport is
 * the `network` argument, not a `transport` override, so every envelope is
 * rebuilt before it is recorded. `defaultIntegrations: false` keeps the SDK's
 * own integrations off unless `integrations` names one. `integrations: []`
 * alone still installs the defaults, so callers pass that explicitly.
 */
function openClient(
  environment: SentryBakedConfig["environment"],
  integrations: BrowserOptions["integrations"],
  sentryRelease: string,
  tunnel: string | undefined,
): unknown[] {
  const sent: unknown[] = [];
  const options = sentryInitOptions(
    { sentryDsn: DSN, sentryRelease, environment },
    memoryTransport(sent),
    true,
  );
  if (options === null) {
    throw new Error("sentryInitOptions returned null for a configured DSN");
  }
  init({
    ...options,
    defaultIntegrations: false,
    integrations,
    ...(tunnel === undefined ? {} : { tunnel }),
  });
  return sent;
}

export function startClient(
  environment: SentryBakedConfig["environment"],
): unknown[] {
  return openClient(environment, [], "", undefined);
}

/** The shell's options, plus exactly the integrations named. */
export function startClientWith(
  integrations: BrowserOptions["integrations"],
): unknown[] {
  return openClient("production", integrations, "", undefined);
}

/** The shell's options, with a release so the SDK will send a session. */
export function startReleasedClient(
  environment: SentryBakedConfig["environment"],
  release: string,
): unknown[] {
  return openClient(environment, [], release, undefined);
}

/**
 * The shell's options, with a tunnel so the SDK puts the DSN on the envelope
 * header. The projection has to take it back off.
 */
export function startTunneledClient(
  environment: SentryBakedConfig["environment"],
): unknown[] {
  return openClient(environment, [], "", "https://tunnel.example/ingest");
}

/** The shell's options, plus the SDK's own fetch breadcrumb and nothing else. */
export function startClientWithFetchBreadcrumbs(
  environment: SentryBakedConfig["environment"],
): unknown[] {
  return openClient(
    environment,
    [
      breadcrumbsIntegration({
        dom: false,
        fetch: true,
        history: false,
        sentry: false,
        xhr: false,
      }),
    ],
    "",
    undefined,
  );
}

export async function capturedEvent(
  sent: readonly unknown[],
): Promise<unknown> {
  captureException(new Error("synthetic mobile crash"));
  const flushed = await flush(2_000);
  if (!flushed) {
    throw new Error("Sentry client did not flush");
  }
  const event = eventFrom(sent);
  if (event === undefined) {
    throw new Error("Sentry transport sent no event");
  }
  return event;
}
