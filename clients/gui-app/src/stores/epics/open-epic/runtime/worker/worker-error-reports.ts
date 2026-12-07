/**
 * Reporting the runtime worker's errors to Sentry, for a shell that asks.
 *
 * The page's Sentry cannot see inside the worker. The SDK's web-worker
 * integration bridges that: the worker posts its chunks' debug ids, so a frame
 * from worker code can be matched to its uploaded sourcemap, and forwards its
 * unhandled rejections. A shell asks by installing `webWorkerIntegration` in
 * its own Sentry init - the phone does, the desktop does not - and the
 * integration's presence on the current client is the whole switch: without
 * it the page side here does nothing, and what the worker posts is dropped by
 * the bridge, which ignores any frame that is not its own.
 */
import {
  captureException,
  getClient,
  registerWebWorker,
} from "@sentry/browser";

/** The SDK's `WebWorker` integration, as far as this module uses it. */
interface WebWorkerIntegration {
  readonly name: string;
  addWorker(worker: Worker): void;
}

function installedWebWorkerIntegration(): WebWorkerIntegration | undefined {
  return getClient()?.getIntegrationByName<WebWorkerIntegration>("WebWorker");
}

/** The part of a dedicated worker's global scope the SDK registration uses. */
export interface SentryWorkerScope {
  postMessage(message: unknown): void;
  addEventListener(type: string, listener: (event: unknown) => void): void;
  readonly location: { readonly href: string };
  /** Written by the debug-id snippet the upload plugin puts in each chunk. */
  readonly _sentryDebugIds?: Record<string, string>;
}

/**
 * Worker side, first thing in the worker: posts this worker's debug ids to the
 * page and forwards its unhandled rejections there.
 *
 * Every post is guarded. The SDK posts a rejection's reason as it is, and a
 * reason the structured clone cannot copy throws from inside the worker's own
 * `unhandledrejection` listener - which surfaces as the worker's `error` event
 * and ends the runtime (`RuntimeWorkerLike.onWorkerFault`). A report is never
 * worth that, so such a reason goes unreported instead.
 */
export function registerWorkerWithSentry(scope: SentryWorkerScope): void {
  registerWebWorker({
    self: {
      _sentryDebugIds: scope._sentryDebugIds,
      location: scope.location,
      addEventListener: (type, listener) => {
        scope.addEventListener(type, listener);
      },
      postMessage: (message) => {
        try {
          scope.postMessage(message);
        } catch {
          // An uncloneable rejection reason, dropped: see above.
        }
      },
    },
  });
}

/**
 * Page side: hands a just-constructed worker to the integration, which must
 * hear the worker's messages before the bridge does so it can claim its own.
 */
export function enrollWorkerForErrorReports(worker: Worker): void {
  installedWebWorkerIntegration()?.addWorker(worker);
}

/**
 * Page side: reports the runtime's bridge `fatal` - a throw the worker caught
 * and sent here with its stack - as an exception carrying that stack, so its
 * frames resolve through the worker's debug ids.
 *
 * Only a fatal with a stack. One without is a worker that failed to load,
 * which already reaches the page's `onerror` and so Sentry, or a bridge
 * protocol mismatch, which one build cannot produce: page and worker ship
 * together.
 *
 * The name is fixed because the bridge carries a message and a stack but not
 * the error's own name, and on iOS the stack does not repeat it.
 */
export function reportRuntimeWorkerFatal(
  message: string,
  stack: string | null,
): void {
  if (stack === null || installedWebWorkerIntegration() === undefined) return;
  const error = new Error(message);
  error.name = "EpicRuntimeWorkerFatal";
  error.stack = stack;
  captureException(error, {
    mechanism: { type: "epic_runtime_worker.fatal", handled: false },
  });
}
