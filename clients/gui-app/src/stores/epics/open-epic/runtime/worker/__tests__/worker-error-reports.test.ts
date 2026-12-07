/**
 * The page/worker switch in `worker-error-reports.ts`, through the real
 * `@sentry/browser` web-worker integration. A client without that integration
 * is the desktop, and a shell with no client at all: handing a worker over
 * must not listen, and a runtime `fatal` must not send. The phone installs
 * `webWorkerIntegration({ worker: [] })` and then does both.
 */
import {
  flush,
  getClient,
  init,
  webWorkerIntegration,
  type BrowserOptions,
} from "@sentry/browser";
import { afterEach, describe, expect, it } from "vitest";
import { sentryInitOptions } from "../../../../../../../../mobile/src/sentry";
import {
  arrayOf,
  fieldOf,
  resetSentry,
  startClient,
} from "../../../../../../../../mobile/__tests__/sentry-test-support";
import {
  enrollWorkerForErrorReports,
  registerWorkerWithSentry,
  reportRuntimeWorkerFatal,
  type SentryWorkerScope,
} from "../worker-error-reports";

const DSN = "https://public@sentry.invalid/1";
const WORKER_URL = "https://localhost/assets/epic-runtime-worker.js";
const DEBUG_ID = "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee";
const FATAL_MESSAGE = "the runtime threw";
const FATAL_STACK = [
  "EpicRuntimeWorkerFatal: the runtime threw",
  `    at tick (${WORKER_URL}:12:4)`,
  `    at ${WORKER_URL}:40:2`,
].join("\n");
const CREDENTIAL = "Authorization: Bearer abc.def.ghi";
const HOME_FILE = "/home/synthetic-user/.traycer/assets/epic-runtime-worker.js";
const SCRUBBED_CREDENTIAL = "Authorization: Bearer <redacted>";
const SCRUBBED_FILE = "/home/<redacted>/.traycer/assets/epic-runtime-worker.js";

function handoff(): {
  target: EventTarget;
  worker: Worker;
  messageListeners: { count: number };
} {
  const target = new EventTarget();
  const messageListeners = { count: 0 };
  const worker = {
    addEventListener(
      type: string,
      listener: EventListenerOrEventListenerObject | null,
      options: boolean | AddEventListenerOptions | undefined,
    ): void {
      if (type === "message" && listener !== null) {
        messageListeners.count += 1;
      }
      target.addEventListener(type, listener, options);
    },
    removeEventListener(
      type: string,
      listener: EventListenerOrEventListenerObject | null,
      options: boolean | EventListenerOptions | undefined,
    ): void {
      target.removeEventListener(type, listener, options);
    },
    dispatchEvent(event: Event): boolean {
      return target.dispatchEvent(event);
    },
  };
  // The integration only calls `addEventListener`. The DOM `Worker` type is
  // what the hand-off takes; the target is that listener surface.
  return { target, worker: worker as Worker, messageListeners };
}

function deliver(target: EventTarget, data: unknown): void {
  target.dispatchEvent(new MessageEvent("message", { data }));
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

function installWebWorker(sent: unknown[]): void {
  init({
    dsn: DSN,
    defaultIntegrations: false,
    integrations: [webWorkerIntegration({ worker: [] })],
    transport: memoryTransport(sent),
  });
}

async function flushed(): Promise<void> {
  const done = await flush(2_000);
  if (!done) {
    throw new Error("Sentry client did not flush");
  }
}

function eventsFrom(envelopes: readonly unknown[]): unknown[] {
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

function exceptionOf(event: unknown): unknown {
  const values = arrayOf(fieldOf(fieldOf(event, "exception"), "values"));
  expect(values).toHaveLength(1);
  return values[0];
}

function frameFilenames(event: unknown): string[] {
  const names: string[] = [];
  const stacktrace = fieldOf(exceptionOf(event), "stacktrace");
  for (const frame of arrayOf(fieldOf(stacktrace, "frames"))) {
    const filename = fieldOf(frame, "filename");
    if (typeof filename === "string") names.push(filename);
  }
  return names;
}

describe("worker error reports without a WebWorker integration", () => {
  afterEach(async () => {
    Reflect.deleteProperty(globalThis, "_sentryDebugIds");
    await resetSentry();
  });

  it("attaches nothing and sends nothing when there is no client", async () => {
    await resetSentry();
    const { target, worker, messageListeners } = handoff();
    const seen: unknown[] = [];

    enrollWorkerForErrorReports(worker);
    expect(messageListeners.count).toBe(0);
    target.addEventListener("message", (event: Event) => {
      seen.push(Reflect.get(event, "data"));
    });
    deliver(target, {
      _sentryMessage: true,
      _sentryDebugIds: { [WORKER_URL]: DEBUG_ID },
    });

    reportRuntimeWorkerFatal(FATAL_MESSAGE, FATAL_STACK);
    expect(getClient()).toBeUndefined();
    expect(seen).toEqual([
      { _sentryMessage: true, _sentryDebugIds: { [WORKER_URL]: DEBUG_ID } },
    ]);
    expect(Reflect.get(globalThis, "_sentryDebugIds")).toBeUndefined();
  });

  it("attaches nothing and sends nothing for a desktop client", async () => {
    await resetSentry();
    const sent = startClient("production");
    const { worker, messageListeners } = handoff();

    enrollWorkerForErrorReports(worker);
    expect(messageListeners.count).toBe(0);
    expect(getClient()?.getIntegrationByName("WebWorker")).toBeUndefined();

    reportRuntimeWorkerFatal(FATAL_MESSAGE, FATAL_STACK);
    await flushed();
    expect(eventsFrom(sent)).toEqual([]);
  });
});

describe("worker error reports with webWorkerIntegration", () => {
  afterEach(async () => {
    Reflect.deleteProperty(globalThis, "_sentryDebugIds");
    await resetSentry();
  });

  it("claims a worker's Sentry messages before the bridge sees them", async () => {
    await resetSentry();
    const sent: unknown[] = [];
    installWebWorker(sent);
    const { target, worker, messageListeners } = handoff();
    const seen: unknown[] = [];

    enrollWorkerForErrorReports(worker);
    expect(messageListeners.count).toBe(1);
    target.addEventListener("message", (event: Event) => {
      seen.push(Reflect.get(event, "data"));
    });

    deliver(target, {
      _sentryMessage: true,
      _sentryDebugIds: { [WORKER_URL]: DEBUG_ID },
    });
    const bridge = { frame: "event", event: { kind: "log" } };
    deliver(target, bridge);

    expect(seen).toEqual([bridge]);
    expect(Reflect.get(globalThis, "_sentryDebugIds")).toEqual({
      [WORKER_URL]: DEBUG_ID,
    });
    expect(eventsFrom(sent)).toEqual([]);
  });

  it("sends one unhandled exception whose frames come from the fatal stack", async () => {
    await resetSentry();
    const sent: unknown[] = [];
    installWebWorker(sent);

    reportRuntimeWorkerFatal(FATAL_MESSAGE, FATAL_STACK);
    await flushed();

    const events = eventsFrom(sent);
    expect(events).toHaveLength(1);
    const event = events[0];
    const exception = exceptionOf(event);
    expect(fieldOf(exception, "type")).toBe("EpicRuntimeWorkerFatal");
    expect(fieldOf(exception, "value")).toBe(FATAL_MESSAGE);
    expect(fieldOf(exception, "mechanism")).toMatchObject({
      type: "epic_runtime_worker.fatal",
      handled: false,
    });
    const filenames = frameFilenames(event);
    expect(filenames.length).toBeGreaterThan(0);
    expect(filenames.every((filename) => filename === WORKER_URL)).toBe(true);
  });

  it("sends nothing for a fatal whose stack is null", async () => {
    await resetSentry();
    const sent: unknown[] = [];
    installWebWorker(sent);

    reportRuntimeWorkerFatal("the worker failed to load", null);
    await flushed();
    expect(eventsFrom(sent)).toEqual([]);
  });
});

describe("registerWorkerWithSentry", () => {
  it("posts the worker's debug ids and forwards an unhandled rejection", () => {
    const posted: unknown[] = [];
    const listeners: Array<(event: unknown) => void> = [];
    const scope: SentryWorkerScope = {
      postMessage(message) {
        posted.push(message);
      },
      addEventListener(type, listener) {
        if (type === "unhandledrejection") listeners.push(listener);
      },
      location: { href: WORKER_URL },
      _sentryDebugIds: { [WORKER_URL]: DEBUG_ID },
    };

    registerWorkerWithSentry(scope);

    expect(posted).toEqual([
      {
        _sentryMessage: true,
        _sentryDebugIds: { [WORKER_URL]: DEBUG_ID },
        _sentryModuleMetadata: undefined,
      },
    ]);
    expect(listeners).toHaveLength(1);
    listeners[0]({ reason: "worker blew up" });
    expect(posted[1]).toEqual({
      _sentryMessage: true,
      _sentryWorkerError: {
        reason: "worker blew up",
        filename: WORKER_URL,
      },
    });
  });

  it("drops an uncloneable rejection instead of escaping the listener", () => {
    const posted: unknown[] = [];
    const listeners: Array<(event: unknown) => void> = [];
    const scope: SentryWorkerScope = {
      postMessage(message) {
        structuredClone(message);
        posted.push(message);
      },
      addEventListener(type, listener) {
        if (type === "unhandledrejection") listeners.push(listener);
      },
      location: { href: WORKER_URL },
      _sentryDebugIds: { [WORKER_URL]: DEBUG_ID },
    };

    expect(() => {
      registerWorkerWithSentry(scope);
    }).not.toThrow();
    expect(listeners).toHaveLength(1);
    const reason = { report(): void {} };
    expect(() => {
      listeners[0]({ reason });
    }).not.toThrow();
    expect(posted).toHaveLength(1);
  });
});

describe("a runtime fatal through the phone's beforeSend", () => {
  afterEach(async () => {
    await resetSentry();
  });

  it("scrubs a credential in the message and a home folder in the stack", async () => {
    await resetSentry();
    const options = sentryInitOptions({
      sentryDsn: DSN,
      environment: "production",
    });
    expect(options).not.toBeNull();
    if (options === null) return;
    const sent: unknown[] = [];
    init({
      ...options,
      transport: memoryTransport(sent),
    });
    expect(getClient()?.getIntegrationByName("WebWorker")).toBeDefined();

    const stack = [
      "EpicRuntimeWorkerFatal: boom",
      `    at run (${HOME_FILE}:12:4)`,
    ].join("\n");
    reportRuntimeWorkerFatal(CREDENTIAL, stack);
    await flushed();

    const events = eventsFrom(sent);
    expect(events).toHaveLength(1);
    const event = events[0];
    const exception = exceptionOf(event);
    expect(fieldOf(exception, "value")).toBe(SCRUBBED_CREDENTIAL);
    expect(frameFilenames(event)).toEqual([SCRUBBED_FILE]);
    const serialized = JSON.stringify(event);
    expect(serialized).not.toContain("abc.def.ghi");
    expect(serialized).not.toContain("synthetic-user");
  });
});
