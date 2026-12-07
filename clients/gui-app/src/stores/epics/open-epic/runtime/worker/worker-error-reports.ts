/**
 * Reporting the epic runtime worker's failures to Sentry, for a shell that
 * asks.
 *
 * A shell asks by installing the SDK's `webWorkerIntegration` - the phone's
 * installed app does; the desktop and the dev browser tab do not - and its
 * presence on the current client is the whole switch. Without it nothing here
 * runs: no worker is opted in, so a worker adds no listener, posts nothing
 * extra and copies no rejection.
 *
 * With it, the page opts each runtime worker in as it starts. The worker then
 * posts its chunks' debug ids through the SDK, so a frame from worker code
 * resolves against its uploaded sourcemap, and forwards each unhandled
 * rejection reduced to an Error's message and stack, or to the type of any
 * other reason. The page reports those, and the runtime's bridge `fatal`, as
 * events it builds from a closed set of fields: a fixed type, the message,
 * and stack frames cut to file, line, column and function. No raw reason,
 * cause or serialized object reaches Sentry, and the shell's `beforeSend`
 * masks the message like any other report's.
 */
import {
  captureEvent,
  getClient,
  registerWebWorker,
  type StackFrame,
} from "@sentry/browser";

const OPT_IN_KEY = "__traycerWorkerErrorReports";
const REJECTION_KEY = "__traycerWorkerRejection";
/** A frame's file that the app did not serve itself could be any text. */
const UNKNOWN_FILE = "<redacted>";

/** What the page needs of a worker, or of anything standing in for one. */
export interface WorkerMessageChannel {
  addEventListener(
    type: "message",
    listener: (event: MessageEvent) => void,
  ): void;
  postMessage(message: unknown): void;
}

/** The SDK's `WebWorker` integration, as far as this module uses it. */
interface WebWorkerIntegration {
  readonly name: string;
  addWorker(worker: WorkerMessageChannel): void;
}

function installedWebWorkerIntegration(): WebWorkerIntegration | undefined {
  return getClient()?.getIntegrationByName<WebWorkerIntegration>("WebWorker");
}

/** The part of a dedicated worker's global scope this module uses. */
export interface SentryWorkerScope {
  postMessage(message: unknown): void;
  addEventListener(type: string, listener: (event: unknown) => void): void;
  removeEventListener(type: string, listener: (event: unknown) => void): void;
  readonly location: { readonly href: string };
  /** Written by the debug-id snippet the upload plugin puts in each chunk. */
  readonly _sentryDebugIds?: Record<string, string>;
}

/** A failure as it crosses to the page: text only, so it always clones. */
interface WorkerFailure {
  readonly message: string;
  readonly stack: string | null;
}

/**
 * Worker side, first thing in the worker: waits for the page's opt-in, then
 * posts the debug ids and forwards unhandled rejections. A worker the page
 * never opts in does nothing more than keep this one listener.
 */
export function listenForErrorReportOptIn(scope: SentryWorkerScope): void {
  const onMessage = (event: unknown): void => {
    if (!isMessageCarrying(event, OPT_IN_KEY)) return;
    scope.removeEventListener("message", onMessage);
    registerWebWorker({
      self: {
        _sentryDebugIds: scope._sentryDebugIds,
        location: scope.location,
        postMessage: (message) => {
          scope.postMessage(message);
        },
        // The SDK's own rejection forwarding posts the raw reason, so it is
        // never attached; rejections take the reduced route below.
        addEventListener: () => undefined,
      },
    });
    scope.addEventListener("unhandledrejection", (rejection) => {
      scope.postMessage({ [REJECTION_KEY]: describeRejection(rejection) });
    });
  };
  scope.addEventListener("message", onMessage);
}

/**
 * An Error's message and stack, or for any other reason only its type: never
 * its fields, which may hold anything, and never the object itself, whose
 * copy across threads could run its getters or fail outright.
 */
function describeRejection(rejection: unknown): WorkerFailure {
  const reason = fieldOf(rejection, "reason");
  if (reason instanceof Error) {
    try {
      return {
        message: typeof reason.message === "string" ? reason.message : "",
        stack: typeof reason.stack === "string" ? reason.stack : null,
      };
    } catch {
      // A throwing getter: fall back to the type alone.
    }
  }
  return {
    message: `Non-Error rejection: ${typeOfReason(reason)}`,
    stack: null,
  };
}

function typeOfReason(reason: unknown): string {
  if (reason === null) return "null";
  if (Array.isArray(reason)) return "array";
  if (reason instanceof Error) return "error";
  return typeof reason;
}

/**
 * Page side: opts a just-constructed worker in, and listens for its reduced
 * rejections ahead of the bridge, which never sees them.
 */
export function enrollWorkerForErrorReports(
  worker: WorkerMessageChannel,
): void {
  const integration = installedWebWorkerIntegration();
  if (integration === undefined) return;
  integration.addWorker(worker);
  worker.addEventListener("message", (event) => {
    const rejection = fieldOf(event.data, REJECTION_KEY);
    if (!isWorkerFailure(rejection)) return;
    event.stopImmediatePropagation();
    reportWorkerFailure("rejection", rejection);
  });
  worker.postMessage({ [OPT_IN_KEY]: true });
}

/**
 * Page side: reports the runtime's bridge `fatal` - a throw the worker caught
 * - with its stack when it had one and its message alone when it did not.
 *
 * Only the bridge's own `fatal` comes here: a worker that failed to load or
 * let a throw escape fires the Worker's `error` event instead, which already
 * reaches the page's `onerror` and so Sentry.
 */
export function reportRuntimeWorkerFatal(
  message: string,
  stack: string | null,
): void {
  if (installedWebWorkerIntegration() === undefined) return;
  reportWorkerFailure("fatal", { message, stack });
}

function reportWorkerFailure(
  kind: "fatal" | "rejection",
  failure: WorkerFailure,
): void {
  const client = getClient();
  if (client === undefined) return;
  const frames =
    failure.stack === null
      ? []
      : client.getOptions().stackParser(failure.stack).map(projectFrame);
  captureEvent({
    level: "error",
    exception: {
      values: [
        {
          // Fixed: the bridge carries no error name, and iOS stacks omit it.
          type:
            kind === "fatal"
              ? "EpicRuntimeWorkerFatal"
              : "EpicRuntimeWorkerRejection",
          value: failure.message,
          ...(frames.length === 0 ? {} : { stacktrace: { frames } }),
          mechanism: { type: `epic_runtime_worker.${kind}`, handled: false },
        },
      ],
    },
  });
}

/**
 * A frame cut to file, line, column and function. The file is kept only when
 * the app served it itself - that is what its debug id resolves - and is
 * otherwise replaced, since a frame's file can be any text.
 */
function projectFrame(frame: StackFrame): StackFrame {
  return {
    filename: servedByTheApp(frame.filename) ? frame.filename : UNKNOWN_FILE,
    function: frame.function,
    lineno: frame.lineno,
    colno: frame.colno,
    in_app: frame.in_app,
  };
}

function servedByTheApp(filename: string | undefined): boolean {
  if (filename === undefined) return false;
  let file: URL;
  try {
    file = new URL(filename);
  } catch {
    return false;
  }
  const page = new URL(globalThis.location.href);
  return file.protocol === page.protocol && file.host === page.host;
}

function isMessageCarrying(event: unknown, key: string): boolean {
  return fieldOf(fieldOf(event, "data"), key) !== undefined;
}

function isWorkerFailure(value: unknown): value is WorkerFailure {
  const message = fieldOf(value, "message");
  const stack = fieldOf(value, "stack");
  return (
    typeof message === "string" && (typeof stack === "string" || stack === null)
  );
}

function fieldOf(value: unknown, key: string): unknown {
  if (typeof value !== "object" || value === null) return undefined;
  return Reflect.get(value, key);
}
