import {
  breadcrumbsIntegration,
  captureException,
  close,
  flush,
  getCurrentScope,
  getGlobalScope,
  getIsolationScope,
  init,
  webWorkerIntegration,
  type BrowserOptions,
} from "@sentry/browser";
import { sentryInitOptions, type SentryBakedConfig } from "../src/sentry";

const DSN = "https://public@sentry.invalid/1";

export function fieldOf(value: unknown, key: string): unknown {
  if (value === null || typeof value !== "object") {
    return undefined;
  }
  return Reflect.get(value, key);
}

export function arrayOf(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

export function eventsFrom(envelopes: readonly unknown[]): unknown[] {
  const events: unknown[] = [];
  for (const envelope of envelopes) {
    for (const item of arrayOf(arrayOf(envelope)[1])) {
      const pair = arrayOf(item);
      if (fieldOf(pair[0], "type") === "event") {
        events.push(pair[1]);
      }
    }
  }
  return events;
}

export function eventFrom(envelopes: readonly unknown[]): unknown {
  return eventsFrom(envelopes)[0];
}

function memoryTransport(sent: unknown[]): BrowserOptions["transport"] {
  return () => ({
    send: (envelope) => {
      sent.push(envelope);
      return Promise.resolve({ statusCode: 200 });
    },
    flush: () => Promise.resolve(true),
  });
}

/**
 * The bare browser SDK with the `WebWorker` integration the phone adds and
 * none of the shell's hooks, so what a gui-app worker report leaves with is
 * decided by gui-app alone and not by the phone's masking.
 */
export function startWebWorkerClient(): unknown[] {
  const sent: unknown[] = [];
  init({
    dsn: DSN,
    defaultIntegrations: false,
    integrations: [webWorkerIntegration({ worker: [] })],
    transport: memoryTransport(sent),
  });
  return sent;
}

/**
 * The shell's options through the real browser SDK, with an in-memory
 * transport. `defaultIntegrations: false` keeps the SDK's own integrations
 * off the envelope unless `integrations` names one. `integrations: []` alone
 * still installs the defaults, so callers pass that explicitly.
 */
function openClient(
  environment: SentryBakedConfig["environment"],
  integrations: BrowserOptions["integrations"],
): unknown[] {
  const options = sentryInitOptions({
    sentryDsn: DSN,
    environment,
  });
  if (options === null) {
    throw new Error("sentryInitOptions returned null for a configured DSN");
  }
  const sent: unknown[] = [];
  init({
    ...options,
    defaultIntegrations: false,
    integrations,
    transport: memoryTransport(sent),
  });
  return sent;
}

export function startClient(
  environment: SentryBakedConfig["environment"],
): unknown[] {
  return openClient(environment, []);
}

/** The shell's options, plus the SDK's own fetch breadcrumb and nothing else. */
export function startClientWithFetchBreadcrumbs(
  environment: SentryBakedConfig["environment"],
): unknown[] {
  return openClient(environment, [
    breadcrumbsIntegration({
      console: false,
      dom: false,
      fetch: true,
      history: false,
      sentry: false,
      xhr: false,
    }),
  ]);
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

/**
 * `close()` disables the client and leaves it installed, and `addBreadcrumb`
 * still records while one is installed. Detach it so the next test starts
 * with no client.
 */
export async function resetSentry(): Promise<void> {
  await close(2_000);
  for (const scope of [
    getGlobalScope(),
    getIsolationScope(),
    getCurrentScope(),
  ]) {
    scope.clear();
    scope.setClient(undefined);
  }
}
