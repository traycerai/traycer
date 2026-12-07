/**
 * The phone-only worker report path, through the real SDK and a real
 * `MessageChannel`. Without `WebWorker` the page posts no opt-in and sends
 * nothing, so the worker only keeps its one listener. With it, the worker
 * posts debug ids and reduced rejections, and the page builds events from a
 * closed set of fields.
 */
import { flush, getClient, init, webWorkerIntegration } from "@sentry/browser";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  createFakeBridgePair,
  type FakeBridgePair,
} from "@traycer-clients/shared/replica-runtime/worker/test-support/fake-bridge-pair";
import { createFakeWorkerTarget } from "@traycer-clients/shared/replica-runtime/worker/test-support/fake-worker-target";
import { createRecordingAccountingPort } from "@/stores/epics/open-epic/test-support/accounting-port-fixture";
import { createRecordingStreamClient } from "@traycer-clients/shared/replica-runtime/worker/test-support/recording-stream-client";
import type { RuntimeProjectionHandlers } from "@traycer-clients/shared/replica-runtime/worker/runtime-projection-subscription";
import {
  spawnEpicRuntimeWorker,
  type RuntimeWorkerLike,
  type SpawnEpicRuntimeWorkerOptions,
} from "../spawn-epic-runtime-worker";
import {
  arrayOf,
  eventsFrom,
  fieldOf,
  resetSentry,
  startWebWorkerClient,
} from "../../../../../../../../mobile/__tests__/sentry-test-support";
import {
  enrollWorkerForErrorReports,
  listenForErrorReportOptIn,
  reportRuntimeWorkerFatal,
  type SentryWorkerScope,
  type WorkerMessageChannel,
} from "../worker-error-reports";

const DEBUG_ID = "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee";
const USER_ID = "user-9f3a";
const TEAM_ID = "team-acme";
const EMAIL = "ada@example.com";
const CAUSE_SECRET = "cause-secret-value";
const EXTRA_SECRET = "user-secret-on-the-error";
const STRING_REASON = "session-token-value";
const ARRAY_SECRET = "array-secret";

let debugIdKeyCount = 0;

function appFile(): string {
  return new URL("/assets/epic-runtime-worker.js", globalThis.location.href)
    .href;
}

function stackFor(filename: string, line: number): string {
  return `Error: boom\n    at tick (${filename}:${String(line)}:4)`;
}

/**
 * The debug-id snippet keys the map by an `Error().stack` string. The SDK
 * caches that parse by key count, so each map grows by one key.
 */
function debugIdMap(filename: string): Record<string, string> {
  debugIdKeyCount += 1;
  const map: Record<string, string> = {};
  for (let index = 0; index < debugIdKeyCount; index += 1) {
    map[stackFor(filename, index + 1)] = DEBUG_ID;
  }
  return map;
}

function openPorts(): { page: MessagePort; worker: MessagePort } {
  const channel = new MessageChannel();
  channel.port1.start();
  channel.port2.start();
  return { page: channel.port1, worker: channel.port2 };
}

function pageChannel(
  port: MessagePort,
  posted: unknown[],
): WorkerMessageChannel {
  return {
    addEventListener(type, listener) {
      port.addEventListener(type, listener);
    },
    postMessage(message) {
      posted.push(message);
      port.postMessage(message);
    },
  };
}

/**
 * Messages cross the real port. `unhandledrejection` is a worker-global event,
 * and a `MessagePort` from another realm refuses the jsdom `Event`, so that
 * listener sits on a same-realm target.
 */
function workerScope(
  port: MessagePort,
  debugIds: Record<string, string> | undefined,
  posted: unknown[],
): { scope: SentryWorkerScope; reject(reason: unknown): void } {
  const local = new EventTarget();
  const scope: SentryWorkerScope = {
    postMessage(message) {
      posted.push(message);
      port.postMessage(message);
    },
    addEventListener(type, listener) {
      if (type === "message") {
        port.addEventListener(type, listener);
        return;
      }
      local.addEventListener(type, listener);
    },
    removeEventListener(type, listener) {
      if (type === "message") {
        port.removeEventListener(type, listener);
        return;
      }
      local.removeEventListener(type, listener);
    },
    location: { href: appFile() },
    _sentryDebugIds: debugIds,
  };
  return {
    scope,
    reject(reason) {
      const event = new Event("unhandledrejection");
      Reflect.set(event, "reason", reason);
      local.dispatchEvent(event);
    },
  };
}

function optInEvent(): Event {
  const optIn = new Event("message");
  Reflect.set(optIn, "data", { __traycerWorkerErrorReports: true });
  return optIn;
}

function rejectionEvent(reason: unknown): Event {
  const rejection = new Event("unhandledrejection");
  Reflect.set(rejection, "reason", reason);
  return rejection;
}

/**
 * The next message delivered to `port`.
 *
 * For the worker's debug-id reply, register this before enrolment. The SDK
 * stops that message, so a listener added afterwards never sees it. The SDK
 * listener still runs in the same delivery, before this promise resumes, and
 * the debug-id map is merged by then.
 */
function nextMessage(port: MessagePort): Promise<unknown> {
  return new Promise((resolve) => {
    const onMessage = (event: MessageEvent): void => {
      port.removeEventListener("message", onMessage);
      resolve(event.data);
    };
    port.addEventListener("message", onMessage);
  });
}

/**
 * Resolves once `count` rejection messages have crossed to `port`.
 * The page stops a rejection, so this listener is added before enrolment
 * and does not stop the message: it runs first, and the page still handles it.
 */
function rejectionsDelivered(port: MessagePort, count: number): Promise<void> {
  return new Promise((resolve) => {
    let seen = 0;
    const onMessage = (event: MessageEvent): void => {
      if (fieldOf(event.data, "__traycerWorkerRejection") === undefined) return;
      seen += 1;
      if (seen < count) return;
      port.removeEventListener("message", onMessage);
      resolve();
    };
    port.addEventListener("message", onMessage);
  });
}

/**
 * The page queues capture from the listener after the one that resolved
 * `delivery`. One more microtask lets that capture send, then `flush` is
 * the client's idle edge.
 */
async function whenCaptured(delivery: Promise<void>): Promise<void> {
  await delivery;
  await Promise.resolve();
  await flushed();
}

async function flushed(): Promise<void> {
  const done = await flush(2_000);
  if (!done) throw new Error("Sentry client did not flush");
}

function exceptionOf(event: unknown): unknown {
  const values = arrayOf(fieldOf(fieldOf(event, "exception"), "values"));
  expect(values).toHaveLength(1);
  return values[0];
}

function keysOf(value: unknown): string[] {
  if (typeof value !== "object" || value === null) {
    throw new Error("expected a stack frame");
  }
  return Object.keys(value).sort();
}

function framesOf(event: unknown): unknown[] {
  const stacktrace = fieldOf(exceptionOf(event), "stacktrace");
  if (stacktrace === undefined) return [];
  return arrayOf(fieldOf(stacktrace, "frames"));
}

describe("worker error reports without a WebWorker integration", () => {
  afterEach(async () => {
    Reflect.deleteProperty(globalThis, "_sentryDebugIds");
    await resetSentry();
  });

  it("posts no opt-in and a bridge fatal sends no envelope", async () => {
    await resetSentry();
    const sent = bareClient();
    const { page } = openPorts();
    const posted: unknown[] = [];
    enrollWorkerForErrorReports(pageChannel(page, posted));
    expect(posted).toEqual([]);

    const fatal = createFixture();
    const handle = spawnEpicRuntimeWorker(
      spawnOptions({ createWorker: () => fatal.worker }),
    );
    handle.ready.catch(() => undefined);
    const scheduled: Array<() => void> = [];
    const original = globalThis.queueMicrotask.bind(globalThis);
    globalThis.queueMicrotask = (callback: () => void) => {
      scheduled.push(callback);
    };
    try {
      reportRuntimeWorkerFatal("runtime blew up", null);
      fatal.pair.worker.post(
        {
          frame: "event",
          event: { kind: "fatal", message: "runtime blew up", stack: null },
        },
        [],
      );
      expect(scheduled).toHaveLength(0);
    } finally {
      globalThis.queueMicrotask = original;
    }
    await Promise.resolve();
    await flushed();
    expect(eventsFrom(sent)).toEqual([]);
    handle.dispose();
  });
});

describe("worker error reports with webWorkerIntegration", () => {
  afterEach(async () => {
    Reflect.deleteProperty(globalThis, "_sentryDebugIds");
    await resetSentry();
  });

  it("opts the worker in once, and the worker stays quiet until then", async () => {
    await resetSentry();
    const sent = startWebWorkerClient(undefined);
    const file = appFile();
    const { page, worker } = openPorts();
    const postedByWorker: unknown[] = [];
    const side = workerScope(worker, debugIdMap(file), postedByWorker);
    listenForErrorReportOptIn(side.scope);

    side.reject("too soon");
    expect(postedByWorker).toEqual([]);

    const postedByPage: unknown[] = [];
    const optIn = nextMessage(worker);
    const reply = nextMessage(page);
    enrollWorkerForErrorReports(pageChannel(page, postedByPage));

    expect(postedByPage).toEqual([{ __traycerWorkerErrorReports: true }]);
    expect(await optIn).toEqual({ __traycerWorkerErrorReports: true });
    expect(await reply).toEqual({
      _sentryMessage: true,
      _sentryDebugIds: side.scope._sentryDebugIds,
      _sentryModuleMetadata: undefined,
    });
    expect(eventsFrom(sent)).toEqual([]);
  });

  it("reports a forwarded rejection only after the turn that received it", async () => {
    await resetSentry();
    const sent = startWebWorkerClient(undefined);
    const { page, worker } = openPorts();
    const received = rejectionsDelivered(page, 1);
    enrollWorkerForErrorReports(pageChannel(page, []));
    // The page stops the rejection message, so a listener added after
    // enrolment never sees it. The delivery promise was registered first.
    // Holding the queued task is what shows the gap: the message has been
    // handled, and nothing is captured until that task runs.
    const queued: Array<() => void> = [];
    const original = globalThis.queueMicrotask.bind(globalThis);
    globalThis.queueMicrotask = (callback: () => void) => {
      queued.push(callback);
    };
    try {
      worker.postMessage({
        __traycerWorkerRejection: {
          message: "queued rejection",
          stack: null,
        },
      });
      await received;
      await flushed();
      expect(eventsFrom(sent)).toEqual([]);
      expect(queued).toHaveLength(1);
      const report = queued[0];
      globalThis.queueMicrotask = original;
      report();
      expect(eventsFrom(sent)).toHaveLength(1);
      expect(fieldOf(exceptionOf(eventsFrom(sent)[0]), "value")).toBe(
        "queued rejection",
      );
    } finally {
      globalThis.queueMicrotask = original;
    }
  });

  it("sends a message-only fatal when the stack is null", async () => {
    await resetSentry();
    const sent = startWebWorkerClient(undefined);

    reportRuntimeWorkerFatal("the worker failed to load", null);
    expect(eventsFrom(sent)).toEqual([]);
    await Promise.resolve();
    expect(eventsFrom(sent)).toHaveLength(1);
    await flushed();

    const events = eventsFrom(sent);
    expect(events).toHaveLength(1);
    const exception = exceptionOf(events[0]);
    expect(fieldOf(exception, "type")).toBe("EpicRuntimeWorkerFatal");
    expect(fieldOf(exception, "value")).toBe("the worker failed to load");
    expect(fieldOf(exception, "stacktrace")).toBeUndefined();
    expect(fieldOf(exception, "mechanism")).toMatchObject({
      type: "epic_runtime_worker.fatal",
      handled: false,
    });
  });

  it("keeps only a served file, and redacts any other frame file", async () => {
    await resetSentry();
    const sent = startWebWorkerClient(undefined);
    const file = appFile();
    const queried = `${file}?account=${USER_ID}#${TEAM_ID}`;
    const stack = [
      "Error: boom",
      `    at tick (${queried}:12:4)`,
      "    at other (https://cdn.example/lib.js:3:2)",
      "    at local (/home/synthetic-user/worker.js:4:1)",
    ].join("\n");

    reportRuntimeWorkerFatal("boom", stack);
    await flushed();

    const frames = framesOf(eventsFrom(sent)[0]);
    // `debug_id` is the SDK's annotation on the way to `debug_meta`.
    // The function name is not one of the fields gui-app keeps.
    const allowed = ["colno", "debug_id", "filename", "in_app", "lineno"];
    const filenames = frames.map((frame) => {
      expect(keysOf(frame).every((key) => allowed.includes(key))).toBe(true);
      return fieldOf(frame, "filename");
    });
    expect(filenames).toContain(file);
    expect(filenames.filter((filename) => filename === "<redacted>")).toEqual([
      "<redacted>",
      "<redacted>",
    ]);
    expect(JSON.stringify(frames)).not.toContain("synthetic-user");
    expect(JSON.stringify(frames)).not.toContain("cdn.example");
    expect(JSON.stringify(frames)).not.toContain(USER_ID);
    expect(JSON.stringify(frames)).not.toContain(TEAM_ID);
    expect(JSON.stringify(frames)).not.toContain('"function"');
    expect(JSON.stringify(frames)).not.toContain("tick");
  });

  it("forwards an Error as its message and stack, and anything else as its type", async () => {
    await resetSentry();
    const sent = startWebWorkerClient(undefined);
    const file = appFile();
    const { page, worker } = openPorts();
    const side = workerScope(worker, debugIdMap(file), []);
    listenForErrorReportOptIn(side.scope);
    const reply = nextMessage(page);
    const delivered = rejectionsDelivered(page, 8);
    enrollWorkerForErrorReports(pageChannel(page, []));
    await reply;

    const error = new Error("disk failed");
    error.stack = stackFor(file, 8);
    error.cause = { token: CAUSE_SECRET };
    Reflect.set(error, "userId", EXTRA_SECRET);
    const thrown = new Error("hidden-message");
    Reflect.defineProperty(thrown, "message", {
      get() {
        throw new Error("getter");
      },
    });
    const { proxy, revoke } = Proxy.revocable({ userId: USER_ID }, {});
    revoke();
    const hostile = new Proxy(
      { email: EMAIL },
      {
        getPrototypeOf() {
          throw new Error("prototype");
        },
      },
    );
    const reasons: unknown[] = [
      error,
      { userId: USER_ID, teamId: TEAM_ID, email: EMAIL },
      STRING_REASON,
      [ARRAY_SECRET],
      null,
      thrown,
      proxy,
      hostile,
    ];
    expect(reasons).toHaveLength(8);
    for (const reason of reasons) {
      side.reject(reason);
    }
    await whenCaptured(delivered);

    const values = eventsFrom(sent).map((event) =>
      fieldOf(exceptionOf(event), "value"),
    );
    expect(values).toEqual([
      "disk failed",
      "Non-Error rejection: object",
      "Non-Error rejection: string",
      "Non-Error rejection: array",
      "Non-Error rejection: null",
      "Unreadable rejection",
      "Unreadable rejection",
      "Unreadable rejection",
    ]);
    const objectEvent = eventsFrom(sent)[1];
    expect(fieldOf(objectEvent, "extra")).toBeUndefined();
    const serialized = JSON.stringify(eventsFrom(sent));
    expect(serialized).not.toContain(USER_ID);
    expect(serialized).not.toContain(TEAM_ID);
    expect(serialized).not.toContain(EMAIL);
    expect(serialized).not.toContain("userId");
    expect(serialized).not.toContain("teamId");
    expect(serialized).not.toContain(CAUSE_SECRET);
    expect(serialized).not.toContain(EXTRA_SECRET);
    expect(serialized).not.toContain(STRING_REASON);
    expect(serialized).not.toContain(ARRAY_SECRET);
    expect(serialized).not.toContain("hidden-message");
    expect(serialized).not.toContain("__serialized__");
  });

  it("reads an Error's message once and posts that string", async () => {
    await resetSentry();
    const sent = startWebWorkerClient(undefined);
    const file = appFile();
    const { page, worker } = openPorts();
    const side = workerScope(worker, debugIdMap(file), []);
    listenForErrorReportOptIn(side.scope);
    const reply = nextMessage(page);
    const delivered = rejectionsDelivered(page, 1);
    enrollWorkerForErrorReports(pageChannel(page, []));
    await reply;

    let reads = 0;
    const error = new Error("unused");
    // A later read returns a function, which cannot cross threads. Reading
    // `stack` may format the message again; the value that was posted is the
    // first read, taken before that.
    Reflect.defineProperty(error, "message", {
      get() {
        reads += 1;
        return reads === 1 ? "posted once" : () => "uncloneable";
      },
    });
    expect(() => {
      side.reject(error);
    }).not.toThrow();
    await whenCaptured(delivered);
    expect(reads).toBeGreaterThan(0);
    expect(fieldOf(exceptionOf(eventsFrom(sent)[0]), "value")).toBe(
      "posted once",
    );
  });

  it("contains a scheduler that throws", () => {
    startWebWorkerClient(undefined);
    const original = globalThis.queueMicrotask.bind(globalThis);
    globalThis.queueMicrotask = () => {
      throw new Error("scheduler blew up");
    };
    try {
      expect(() => {
        reportRuntimeWorkerFatal("runtime blew up", null);
      }).not.toThrow();
    } finally {
      globalThis.queueMicrotask = original;
    }
  });

  it("still posts debug ids when the rejection listener cannot attach", () => {
    startWebWorkerClient(undefined);
    const posted: unknown[] = [];
    const local = new EventTarget();
    const scope: SentryWorkerScope = {
      postMessage(message) {
        posted.push(message);
      },
      addEventListener(type, listener) {
        if (type === "unhandledrejection") {
          throw new Error("could not attach");
        }
        local.addEventListener(type, listener);
      },
      removeEventListener(type, listener) {
        local.removeEventListener(type, listener);
      },
      location: { href: appFile() },
      _sentryDebugIds: debugIdMap(appFile()),
    };
    listenForErrorReportOptIn(scope);
    expect(() => {
      local.dispatchEvent(optInEvent());
    }).not.toThrow();
    expect(posted).toHaveLength(1);
    expect(fieldOf(posted[0], "_sentryMessage")).toBe(true);
  });

  it("sends on the client that passed the check, and nowhere after a swap", async () => {
    await resetSentry();
    const staying = startWebWorkerClient(undefined);
    reportRuntimeWorkerFatal("stays reported", null);
    await Promise.resolve();
    expect(eventsFrom(staying)).toHaveLength(1);

    await resetSentry();
    const first = startWebWorkerClient(undefined);
    const queued: Array<() => void> = [];
    const original = globalThis.queueMicrotask.bind(globalThis);
    globalThis.queueMicrotask = (callback: () => void) => {
      queued.push(callback);
    };
    const second: unknown[] = [];
    try {
      reportRuntimeWorkerFatal("runtime blew up", null);
      expect(queued).toHaveLength(1);
      init({
        dsn: "https://public@sentry.invalid/1",
        defaultIntegrations: false,
        integrations: [],
        transport: () => ({
          send: (envelope) => {
            second.push(envelope);
            return Promise.resolve({ statusCode: 200 });
          },
          flush: () => Promise.resolve(true),
        }),
      });
      const report = queued[0];
      report();
      expect(second).toEqual([]);
      expect(eventsFrom(first)).toEqual([]);
    } finally {
      globalThis.queueMicrotask = original;
    }
  });

  it("drops a rejection once the enrolling client is no longer current", async () => {
    await resetSentry();
    const sentA = startWebWorkerClient(undefined);
    const clientA = getClient();
    if (clientA === undefined) throw new Error("expected client A");
    const { page, worker } = openPorts();
    const side = workerScope(worker, undefined, []);
    listenForErrorReportOptIn(side.scope);
    const reply = nextMessage(page);
    const delivered = rejectionsDelivered(page, 1);
    enrollWorkerForErrorReports(pageChannel(page, []));
    await reply;

    const sentB: unknown[] = [];
    init({
      dsn: "https://public@sentry.invalid/1",
      defaultIntegrations: false,
      integrations: [webWorkerIntegration({ worker: [] })],
      transport: () => ({
        send: (envelope) => {
          sentB.push(envelope);
          return Promise.resolve({ statusCode: 200 });
        },
        flush: () => Promise.resolve(true),
      }),
    });
    side.reject(new Error("after the switch"));
    await delivered;
    await Promise.resolve();
    const clientB = getClient();
    if (clientB === undefined) throw new Error("expected client B");
    const flushedA = await clientA.flush(2_000);
    const flushedB = await clientB.flush(2_000);
    if (!flushedA || !flushedB) {
      throw new Error("Sentry client did not flush");
    }
    expect(eventsFrom(sentA)).toEqual([]);
    expect(eventsFrom(sentB)).toEqual([]);
  });

  it("reports a rejection on the enrolling client while it stays current", async () => {
    await resetSentry();
    const sentA = startWebWorkerClient(undefined);
    const { page, worker } = openPorts();
    const side = workerScope(worker, undefined, []);
    listenForErrorReportOptIn(side.scope);
    const reply = nextMessage(page);
    const delivered = rejectionsDelivered(page, 1);
    enrollWorkerForErrorReports(pageChannel(page, []));
    await reply;
    side.reject(new Error("kept on the enrolling client"));
    await whenCaptured(delivered);
    const events = eventsFrom(sentA);
    expect(events).toHaveLength(1);
    expect(fieldOf(exceptionOf(events[0]), "value")).toBe(
      "kept on the enrolling client",
    );
  });

  it("keeps the report on the opted-in client when the parser switches clients", async () => {
    await resetSentry();
    const second: unknown[] = [];
    const file = "http://localhost:3000/assets/epic-runtime-worker.js";
    const optedInSent = startWebWorkerClient((stack: string) => {
      init({
        dsn: "https://public@sentry.invalid/1",
        defaultIntegrations: false,
        integrations: [],
        transport: () => ({
          send: (envelope) => {
            second.push(envelope);
            return Promise.resolve({ statusCode: 200 });
          },
          flush: () => Promise.resolve(true),
        }),
      });
      const line = stack.split("\n")[1] ?? "";
      const matched = /\(([^)]+):(\d+):(\d+)\)/u.exec(line);
      const lineno = matched?.[2];
      const colno = matched?.[3];
      return [
        {
          filename: matched?.[1] ?? file,
          function: "tick",
          lineno: lineno === undefined ? 4 : Number(lineno),
          colno: colno === undefined ? 1 : Number(colno),
          in_app: true,
        },
      ];
    });
    const optedIn = getClient();
    if (optedIn === undefined) throw new Error("expected the opted-in client");
    const message = `lost ${EMAIL}`;
    reportRuntimeWorkerFatal(
      message,
      `Error: ${message}\n    at tick (${file}:4:1)`,
    );
    await Promise.resolve();
    const switched = getClient();
    await optedIn.flush(2_000);
    if (switched !== undefined && switched !== optedIn) {
      await switched.flush(2_000);
    }

    expect(second).toEqual([]);
    const events = eventsFrom(optedInSent);
    expect(events).toHaveLength(1);
    const exception = exceptionOf(events[0]);
    expect(fieldOf(exception, "type")).toBe("EpicRuntimeWorkerFatal");
    expect(fieldOf(exception, "value")).toBe(message);
    const frames = framesOf(events[0]);
    expect(frames).toHaveLength(1);
    expect(fieldOf(frames[0], "filename")).toBe(file);
    expect(fieldOf(frames[0], "function")).toBeUndefined();
    expect(JSON.stringify(second)).not.toContain(EMAIL);
  });

  it("still forwards a rejection when the debug-id post throws", () => {
    startWebWorkerClient(undefined);
    const forwarded: unknown[] = [];
    const local = new EventTarget();
    const scope: SentryWorkerScope = {
      postMessage(message) {
        if (fieldOf(message, "_sentryMessage") === true) {
          throw new Error("debug id post failed");
        }
        forwarded.push(message);
      },
      addEventListener(type, listener) {
        local.addEventListener(type, listener);
      },
      removeEventListener(type, listener) {
        local.removeEventListener(type, listener);
      },
      location: { href: appFile() },
      _sentryDebugIds: debugIdMap(appFile()),
    };
    listenForErrorReportOptIn(scope);
    expect(() => {
      local.dispatchEvent(optInEvent());
    }).not.toThrow();
    local.dispatchEvent(rejectionEvent(new Error("still forwarded")));
    expect(forwarded).toHaveLength(1);
    expect(
      fieldOf(fieldOf(forwarded[0], "__traycerWorkerRejection"), "message"),
    ).toBe("still forwarded");
  });

  it("still posts debug ids when a rejection post throws", () => {
    startWebWorkerClient(undefined);
    const posted: unknown[] = [];
    let rejectionPosts = 0;
    const local = new EventTarget();
    const scope: SentryWorkerScope = {
      postMessage(message) {
        if (fieldOf(message, "__traycerWorkerRejection") !== undefined) {
          rejectionPosts += 1;
          throw new Error("rejection post failed");
        }
        posted.push(message);
      },
      addEventListener(type, listener) {
        local.addEventListener(type, listener);
      },
      removeEventListener(type, listener) {
        local.removeEventListener(type, listener);
      },
      location: { href: appFile() },
      _sentryDebugIds: debugIdMap(appFile()),
    };
    listenForErrorReportOptIn(scope);
    expect(() => {
      local.dispatchEvent(optInEvent());
    }).not.toThrow();
    expect(posted).toHaveLength(1);
    expect(fieldOf(posted[0], "_sentryMessage")).toBe(true);
    expect(() => {
      local.dispatchEvent(rejectionEvent(new Error("first")));
    }).not.toThrow();
    expect(() => {
      local.dispatchEvent(rejectionEvent(new Error("second")));
    }).not.toThrow();
    expect(rejectionPosts).toBe(2);
    expect(posted).toHaveLength(1);
  });

  it("contains a rejection post that cannot be cloned", () => {
    startWebWorkerClient(undefined);
    const local = new EventTarget();
    const scope: SentryWorkerScope = {
      postMessage(message) {
        if (fieldOf(message, "__traycerWorkerRejection") !== undefined) {
          throw new DOMException("could not clone", "DataCloneError");
        }
      },
      addEventListener(type, listener) {
        local.addEventListener(type, listener);
      },
      removeEventListener(type, listener) {
        local.removeEventListener(type, listener);
      },
      location: { href: appFile() },
    };
    listenForErrorReportOptIn(scope);
    const optIn = new Event("message");
    Reflect.set(optIn, "data", { __traycerWorkerErrorReports: true });
    local.dispatchEvent(optIn);
    const rejection = new Event("unhandledrejection");
    Reflect.set(rejection, "reason", new Error("secret-reason"));
    expect(() => {
      local.dispatchEvent(rejection);
    }).not.toThrow();
  });

  it("maps a stack-keyed debug id onto a fatal and a rejection", async () => {
    await resetSentry();
    const sent = startWebWorkerClient(undefined);
    const file = appFile();
    const { page, worker } = openPorts();
    const side = workerScope(worker, debugIdMap(file), []);
    listenForErrorReportOptIn(side.scope);
    const reply = nextMessage(page);
    const delivered = rejectionsDelivered(page, 1);
    enrollWorkerForErrorReports(pageChannel(page, []));
    await reply;

    reportRuntimeWorkerFatal("the runtime threw", stackFor(file, 12));
    const error = new Error("rejected");
    error.stack = stackFor(file, 9);
    side.reject(error);
    await whenCaptured(delivered);

    const events = eventsFrom(sent);
    expect(events).toHaveLength(2);
    for (const event of events) {
      const images = arrayOf(fieldOf(fieldOf(event, "debug_meta"), "images"));
      expect(images).toEqual([
        { type: "sourcemap", code_file: file, debug_id: DEBUG_ID },
      ]);
      const frames = framesOf(event);
      expect(JSON.stringify(frames)).not.toContain('"function"');
      const filenames = frames.map((frame) => fieldOf(frame, "filename"));
      expect(filenames).toContain(file);
    }
  });
});

const SILENT_PROJECTION: RuntimeProjectionHandlers<never> = {
  accept: () => null,
  apply: () => undefined,
  reject: () => undefined,
};

/** A live client with no WebWorker integration, the desktop's shape. */
function bareClient(): unknown[] {
  const sent: unknown[] = [];
  init({
    dsn: "https://public@sentry.invalid/1",
    defaultIntegrations: false,
    integrations: [],
    transport: () => ({
      send: (envelope) => {
        sent.push(envelope);
        return Promise.resolve({ statusCode: 200 });
      },
      flush: () => Promise.resolve(true),
    }),
  });
  return sent;
}

function spawnOptions(
  required: Pick<SpawnEpicRuntimeWorkerOptions<never>, "createWorker">,
): SpawnEpicRuntimeWorkerOptions<never> {
  return {
    createWorker: required.createWorker,
    projection: SILENT_PROJECTION,
    relay: { log: () => undefined, fatal: () => undefined },
    accounting: createRecordingAccountingPort().port,
    epicId: "epic-fixture",
    streams: createRecordingStreamClient().client,
    writeCommand: () =>
      Promise.resolve({
        ok: false,
        failure: {
          kind: "queued",
          reason: "no write transport in this fixture",
          boundedRetry: false,
          retryAfterMs: null,
        },
      }),
    laneUnary: () =>
      Promise.resolve({
        ok: false,
        reason: "no lane unary transport in this fixture",
      }),
    methodSupport: {
      getMethodSupport: () => "unknown",
      subscribeMethodSupport: () => () => undefined,
    },
    hostId: "host-1",
    windowLabel: "window-1",
    body: { applyDocUpdate: () => undefined, applyAwareness: () => undefined },
  };
}

function createFixture(): {
  pair: FakeBridgePair;
  worker: RuntimeWorkerLike;
} {
  const pair = createFakeBridgePair("sync");
  const worker: RuntimeWorkerLike = {
    ...createFakeWorkerTarget(pair),
    terminate: vi.fn(),
    onWorkerFault: () => undefined,
  };
  return { pair, worker };
}
