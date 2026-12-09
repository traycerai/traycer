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
 * and stack frames cut to file, line and column. No raw reason, cause or
 * serialized object reaches Sentry, and the shell's own way out projects and
 * masks these like any other report.
 *
 * Reporting is best-effort and contained on both sides: in the worker, a
 * rejection that cannot be read or posted is never the worker's own failure;
 * on the page, a report runs after the code that handles the failure and
 * nothing in it can throw back out.
 */
import {
  getClient,
  getCurrentScope,
  type BrowserClient,
  registerWebWorker,
  type Event,
  type StackFrame,
} from "@sentry/browser";

const OPT_IN_KEY = "__traycerWorkerErrorReports";
const REJECTION_KEY = "__traycerWorkerRejection";
/** A frame's file from any other origin could be any text. */
const UNKNOWN_FILE = "<redacted>";
/** What a rejection is reported as when reading it throws. */
const UNREADABLE_REJECTION: WorkerFailure = {
  message: "Unreadable rejection",
  stack: null,
};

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

/** The current client, when it is one that asked for worker reports. */
function reportingClient():
  | { client: BrowserClient; integration: WebWorkerIntegration }
  | undefined {
  const client = getClient<BrowserClient>();
  const integration =
    client?.getIntegrationByName<WebWorkerIntegration>("WebWorker");
  return client === undefined || integration === undefined
    ? undefined
    : { client, integration };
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
    // Forwarding and the debug ids are independent: neither failing - to
    // attach, to register or to post - may stop the other, and neither may
    // become the worker's own failure.
    bestEffort(() => {
      scope.addEventListener("unhandledrejection", (rejection) => {
        bestEffort(() => {
          scope.postMessage({ [REJECTION_KEY]: describeRejection(rejection) });
        });
      });
    });
    bestEffort(() => {
      registerWebWorker({
        self: {
          _sentryDebugIds: scope._sentryDebugIds,
          location: scope.location,
          postMessage: (message) => {
            scope.postMessage(message);
          },
          // The SDK's own rejection forwarding posts the raw reason, so it is
          // never attached; rejections take the reduced route above.
          addEventListener: () => undefined,
        },
      });
    });
  };
  scope.addEventListener("message", onMessage);
}

/**
 * An Error's message and stack, or for any other reason only its type: never
 * its fields, which may hold anything, and never the object itself, whose
 * copy across threads could run its getters or fail outright.
 *
 * Each property is read once, into a local checked as text: a getter read
 * twice can answer a string and then something that cannot cross threads.
 * Any read can throw - a revoked proxy throws from `instanceof` itself - and
 * then the fallback says only that the reason could not be read, and never
 * touches it again.
 */
function describeRejection(rejection: unknown): WorkerFailure {
  try {
    const reason = fieldOf(rejection, "reason");
    if (!(reason instanceof Error)) {
      return {
        message: `Non-Error rejection: ${typeOfReason(reason)}`,
        stack: null,
      };
    }
    const message: unknown = reason.message;
    const stack: unknown = reason.stack;
    return {
      message: typeof message === "string" ? message : "",
      stack: typeof stack === "string" ? stack : null,
    };
  } catch {
    return UNREADABLE_REJECTION;
  }
}

function typeOfReason(reason: unknown): string {
  if (reason === null) return "null";
  if (Array.isArray(reason)) return "array";
  return typeof reason;
}

/**
 * Page side: opts a just-constructed worker in, and listens for its reduced
 * rejections ahead of the bridge, which never sees them. They are reported
 * through the client that enrolled the worker, never one put in its place.
 */
export function enrollWorkerForErrorReports(
  worker: WorkerMessageChannel,
): void {
  const reporting = reportingClient();
  if (reporting === undefined) return;
  reporting.integration.addWorker(worker);
  worker.addEventListener("message", (event) => {
    const rejection = fieldOf(event.data, REJECTION_KEY);
    if (!isWorkerFailure(rejection)) return;
    event.stopImmediatePropagation();
    reportWorkerRejection(reporting.client, rejection);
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
 *
 * Captured in place, unlike a rejection: the caller has already torn the
 * runtime down, so nothing waits on this report. That teardown has queued the
 * render that withdraws what the dead runtime had on screen, a canvas's board
 * counts among it; captured now, the report's `screen` and `screen_details`
 * come from the same moment, the one the runtime died in.
 */
export function reportRuntimeWorkerFatal(
  message: string,
  stack: string | null,
): void {
  bestEffort(() => {
    const reporting = reportingClient();
    if (reporting === undefined) return;
    const { client } = reporting;
    client.captureEvent(
      workerFailureEvent(
        "fatal",
        { message, stack },
        client.getOptions().stackParser,
      ),
    );
  });
}

/**
 * Queued, never run in place, and contained: a rejection arrives inside the
 * worker's message dispatch, and a report is best-effort, so nothing in it may
 * delay that dispatch or throw back out as a new page error.
 */
function reportWorkerRejection(
  client: BrowserClient,
  rejection: WorkerFailure,
): void {
  bestEffort(() => {
    queueMicrotask(() => {
      bestEffort(() => {
        // Through `client`, the one that asked for these reports, or not at
        // all: a client put in its place since then asked for nothing, and
        // need not project what it sends the way the shell's does. Captured
        // on that client object itself, so a switch while the event is being
        // built cannot redirect it.
        const scope = getCurrentScope();
        if (scope.getClient() !== client) return;
        client.captureEvent(
          workerFailureEvent(
            "rejection",
            rejection,
            client.getOptions().stackParser,
          ),
          undefined,
          scope,
        );
      });
    });
  });
}

/**
 * Runs `work` and drops its throw: reporting is best-effort, and a failure
 * in it must never become an error of its own, in the worker or on the page.
 */
function bestEffort(work: () => void): void {
  try {
    work();
  } catch {
    // Unreported.
  }
}

function workerFailureEvent(
  kind: "fatal" | "rejection",
  failure: WorkerFailure,
  parseStack: (stack: string) => StackFrame[],
): Event {
  const frames =
    failure.stack === null ? [] : parseStack(failure.stack).map(projectFrame);
  return {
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
  };
}

/**
 * A frame cut to file, line and column; the uploaded sourcemaps restore its
 * function from those. The file is kept only when it has the page's own
 * origin, and then without any query or fragment, since a frame's file can be
 * any text; the shell's transport narrows that further.
 */
function projectFrame(frame: StackFrame): StackFrame {
  return {
    filename: sameOriginPathOf(frame.filename) ?? UNKNOWN_FILE,
    lineno: frame.lineno,
    colno: frame.colno,
    in_app: frame.in_app,
  };
}

function sameOriginPathOf(filename: string | undefined): string | undefined {
  if (filename === undefined) return undefined;
  let file: URL;
  try {
    file = new URL(filename);
  } catch {
    return undefined;
  }
  const page = new URL(globalThis.location.href);
  return file.protocol === page.protocol && file.host === page.host
    ? `${file.protocol}//${file.host}${file.pathname}`
    : undefined;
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
