import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AppInfo } from "@capacitor/app";
import type { DeviceInfo } from "@capacitor/device";
import {
  addBreadcrumb,
  addEventProcessor,
  addIntegration,
  captureEvent,
  captureException,
  captureFeedback,
  captureMessage,
  captureSession,
  flush,
  getCurrentScope,
  setContext,
  setExtra,
  setTag,
  setUser,
  startSession,
  webWorkerIntegration,
  type Breadcrumb,
  type BrowserOptions,
  type ErrorEvent,
} from "@sentry/browser";
import { scrubSentryEventInPlace } from "@traycer-clients/shared/platform/sentry-scrub";
import { reportRuntimeWorkerFatal } from "@/stores/epics/open-epic/runtime/worker/worker-error-reports";
import { maskIdentifyingText } from "../src/report-text-mask";
import { sentryInitOptions, type SentryBakedConfig } from "../src/sentry";
import {
  arrayOf,
  capturedEvent,
  eventsFrom,
  fieldOf,
  resetSentry,
  startClient,
  startReleasedClient,
  startTunneledClient,
  wireOf,
} from "./sentry-test-support";

/** A transport the option-shape tests never send on. */
const NETWORK: NonNullable<BrowserOptions["transport"]> = () => ({
  send: () => Promise.resolve({ statusCode: 200 }),
  flush: () => Promise.resolve(true),
});

const nativeMocks = vi.hoisted(() => ({
  deviceGetInfo: vi.fn(),
  appGetInfo: vi.fn(),
}));

vi.mock("@capacitor/device", () => ({
  Device: {
    getInfo: nativeMocks.deviceGetInfo,
  },
}));

vi.mock("@capacitor/app", () => ({
  App: {
    getInfo: nativeMocks.appGetInfo,
  },
}));

const COMMIT = "9e22d16369e50665faa2bc7fc3c3caf25513046a";
const DEVICE_NAME = "PERSONAL-PHONE-NAME";
const APP_DISPLAY_NAME = "APP-DISPLAY-NAME";
const MEM_USED = 8675309;

function deviceInfo(): DeviceInfo {
  return {
    name: DEVICE_NAME,
    model: "iPhone17,2",
    platform: "ios",
    operatingSystem: "ios",
    osVersion: "18.6.2",
    manufacturer: "Apple",
    isVirtual: false,
    memUsed: MEM_USED,
    webViewVersion: "18.6.2",
  };
}

function appInfo(): AppInfo {
  return {
    name: APP_DISPLAY_NAME,
    id: "ai.traycer.app.ios",
    build: "42",
    version: "1.5.7",
  };
}

const environments: ReadonlyArray<SentryBakedConfig["environment"]> = [
  "dev",
  "staging",
  "production",
];

describe("sentryInitOptions", () => {
  it.each(environments)(
    "returns null for an empty DSN in the %s environment",
    (environment) => {
      const config: SentryBakedConfig = {
        sentryDsn: "",
        environment,
      };
      expect(sentryInitOptions(config, NETWORK)).toBeNull();
    },
  );

  it("returns init options carrying the DSN and environment through unchanged", () => {
    const config: SentryBakedConfig = {
      sentryDsn: "https://example.ingest.sentry.io/1",
      environment: "staging",
    };

    const options = sentryInitOptions(config, NETWORK);

    expect(options).not.toBeNull();
    expect(options).toMatchObject({
      dsn: config.sentryDsn,
      environment: config.environment,
      attachStacktrace: true,
      sendDefaultPii: false,
    });
  });

  it("omits release and tracing keys rather than leaving them undefined", () => {
    const config: SentryBakedConfig = {
      sentryDsn: "https://example.ingest.sentry.io/1",
      environment: "production",
    };

    const options = sentryInitOptions(config, NETWORK);

    expect(options).not.toBeNull();
    expect(options).not.toHaveProperty("release");
    expect(options).not.toHaveProperty("tracesSampleRate");
    expect(options).not.toHaveProperty("profilesSampleRate");
  });

  it("installs the shared scrub as its beforeSend hook", () => {
    const options = sentryInitOptions(
      {
        sentryDsn: "https://example.ingest.sentry.io/1",
        environment: "production",
      },
      NETWORK,
    );
    expect(options).not.toBeNull();
    const beforeSend = options?.beforeSend;
    expect(beforeSend).toBeTypeOf("function");
    if (beforeSend === undefined) return;
    const event: ErrorEvent = {
      type: undefined,
      exception: {
        values: [{ value: "refresh failed: Cookie: sessionid=abc123" }],
      },
    };
    const sent = beforeSend(event, {});
    expect(sent).toBe(event);
    expect(event.exception?.values?.[0]?.value).toBe(
      "refresh failed: Cookie: <redacted>",
    );
  });

  it("cuts a fetch breadcrumb URL to its origin at record time", () => {
    const options = sentryInitOptions(
      {
        sentryDsn: "https://example.ingest.sentry.io/1",
        environment: "staging",
      },
      NETWORK,
    );
    expect(options).not.toBeNull();
    const beforeBreadcrumb = options?.beforeBreadcrumb;
    expect(beforeBreadcrumb).toBeTypeOf("function");
    if (beforeBreadcrumb === undefined) return;
    // Record time runs the same projection as the transport: the origin, the
    // method, and the status, and nothing else the SDK recorded.
    const breadcrumb: Breadcrumb = {
      category: "fetch",
      data: {
        method: "get",
        url: "https://authn.test/api/v3/auth/link/status?code=ABCD-1234",
        status_code: 200,
        "ada@example.com": 99,
      },
    };
    const kept = beforeBreadcrumb(breadcrumb, {});
    expect(kept?.data).toEqual({
      method: "GET",
      url: "https://authn.test",
      status_code: 200,
    });
    expect(JSON.stringify(kept)).not.toContain("ABCD-1234");
    expect(JSON.stringify(kept)).not.toContain("ada@example.com");
  });

  it("redacts a non-string trail value and keeps a blob URL's origin", () => {
    const options = sentryInitOptions(
      {
        sentryDsn: "https://example.ingest.sentry.io/1",
        environment: "staging",
      },
      NETWORK,
    );
    expect(options).not.toBeNull();
    const beforeBreadcrumb = options?.beforeBreadcrumb;
    expect(beforeBreadcrumb).toBeTypeOf("function");
    if (beforeBreadcrumb === undefined) return;
    const breadcrumb: Breadcrumb = {
      category: "navigation",
      data: {
        from: "blob:https://authn.example/private-path",
        to: "https://authn.example/people/user-42",
      },
    };
    const kept = beforeBreadcrumb(breadcrumb, {});
    expect(kept?.data).toEqual({
      from: "https://authn.example",
      to: "https://authn.example",
    });
    const odd = beforeBreadcrumb(
      {
        category: "navigation",
        data: {
          from: ["https://authn.example/private-path"],
          to: { href: "https://authn.example/private-path" },
        },
      },
      {},
    );
    expect(odd?.data).toEqual({ from: "<redacted>", to: "<redacted>" });
    expect(JSON.stringify(kept)).not.toContain("private-path");
    expect(JSON.stringify(odd)).not.toContain("private-path");
    expect(JSON.stringify(kept)).not.toContain("user-42");
  });

  it("registers the transaction and span hooks even with no tracing", () => {
    const options = sentryInitOptions(
      {
        sentryDsn: "https://example.ingest.sentry.io/1",
        environment: "dev",
      },
      NETWORK,
    );
    expect(options?.beforeSendTransaction).toBeTypeOf("function");
    expect(options?.beforeSendSpan).toBeTypeOf("function");
  });

  it("does not mutate the config object passed in", () => {
    const config: SentryBakedConfig = Object.freeze({
      sentryDsn: "https://example.ingest.sentry.io/1",
      environment: "dev" as const,
    });

    expect(() => sentryInitOptions(config, NETWORK)).not.toThrow();
  });
});

const APP_CONTEXT = {
  app_identifier: "ai.traycer.app.ios",
  app_version: "1.5.7",
  app_build: "42",
};

function useNativeReads(
  device: Promise<DeviceInfo>,
  app: Promise<AppInfo>,
): void {
  nativeMocks.deviceGetInfo.mockReturnValue(device);
  nativeMocks.appGetInfo.mockReturnValue(app);
}

/**
 * `attachBuildAndPhoneDetails` keeps what it approved for the life of the
 * module, and a later call never clears an earlier one. Each phone test
 * reloads the module so a failed read is actually absent.
 */
async function openFresh(
  environment: SentryBakedConfig["environment"],
  tunnel: boolean,
): Promise<{
  readonly sent: unknown[];
  attach(commit: string): void;
  captured(): Promise<unknown>;
  close(): Promise<void>;
}> {
  vi.resetModules();
  const support = await import("./sentry-test-support");
  const sentry = await import("../src/sentry");
  const sent = tunnel
    ? support.startTunneledClient(environment)
    : support.startClient(environment);
  return {
    sent,
    attach: sentry.attachBuildAndPhoneDetails,
    captured: () => support.capturedEvent(sent),
    close: () => support.resetSentry(),
  };
}

describe("phone details on a captured crash", () => {
  beforeEach(async () => {
    await resetSentry();
    nativeMocks.deviceGetInfo.mockReset();
    nativeMocks.appGetInfo.mockReset();
  });

  it("tags the commit and sends the phone contexts, not the device name", async () => {
    const device = Promise.resolve(deviceInfo());
    const app = Promise.resolve(appInfo());
    useNativeReads(device, app);

    const phone = await openFresh("staging", false);
    phone.attach(COMMIT);
    await Promise.all([device, app]);
    const event = await phone.captured();
    await phone.close();
    const contexts = fieldOf(event, "contexts");

    expect(fieldOf(fieldOf(event, "tags"), "commit")).toBe(COMMIT);
    expect(fieldOf(contexts, "device")).toEqual({
      model: "iPhone17,2",
      manufacturer: "Apple",
      simulator: false,
    });
    expect(fieldOf(contexts, "os")).toEqual({
      name: "iOS",
      version: "18.6.2",
    });
    expect(fieldOf(contexts, "browser")).toEqual({
      name: "WebView",
      version: "18.6.2",
    });
    expect(fieldOf(contexts, "app")).toEqual(APP_CONTEXT);

    // Both plugins return a name, and the device payload also carries the
    // process's memory. A spread of either getInfo() would put them on the
    // event.
    const serialized = JSON.stringify(event);
    expect(serialized).not.toContain(DEVICE_NAME);
    expect(serialized).not.toContain(APP_DISPLAY_NAME);
    expect(serialized).not.toContain(String(MEM_USED));
    expect(serialized).not.toContain("memUsed");
  });

  it("keeps the app context when the device call fails, and a blank commit tags nothing", async () => {
    const device = Promise.reject(new Error("device unavailable"));
    const app = Promise.resolve(appInfo());
    useNativeReads(device, app);

    const phone = await openFresh("staging", false);
    phone.attach("");
    await Promise.allSettled([device, app]);
    const event = await phone.captured();
    await phone.close();
    const contexts = fieldOf(event, "contexts");

    expect(fieldOf(contexts, "app")).toEqual(APP_CONTEXT);
    expect(fieldOf(contexts, "device")).toBeUndefined();
    expect(fieldOf(contexts, "os")).toBeUndefined();
    expect(fieldOf(contexts, "browser")).toBeUndefined();
    expect(fieldOf(fieldOf(event, "tags"), "commit")).toBeUndefined();
  });

  it("keeps the device contexts when the app call fails", async () => {
    const device = Promise.resolve(deviceInfo());
    const app = Promise.reject(new Error("app unavailable"));
    useNativeReads(device, app);

    const phone = await openFresh("staging", false);
    phone.attach(COMMIT);
    await Promise.allSettled([device, app]);
    const event = await phone.captured();
    await phone.close();
    const contexts = fieldOf(event, "contexts");

    expect(fieldOf(fieldOf(event, "tags"), "commit")).toBe(COMMIT);
    expect(fieldOf(contexts, "device")).toEqual({
      model: "iPhone17,2",
      manufacturer: "Apple",
      simulator: false,
    });
    expect(fieldOf(contexts, "os")).toEqual({
      name: "iOS",
      version: "18.6.2",
    });
    expect(fieldOf(contexts, "browser")).toEqual({
      name: "WebView",
      version: "18.6.2",
    });
    expect(fieldOf(contexts, "app")).toBeUndefined();
  });

  it("sends the app context when the device read never settles", async () => {
    const device = new Promise<DeviceInfo>(() => {});
    const app = Promise.resolve(appInfo());
    useNativeReads(device, app);

    const phone = await openFresh("staging", false);
    phone.attach(COMMIT);
    await app;
    const event = await phone.captured();
    await phone.close();
    const contexts = fieldOf(event, "contexts");

    expect(fieldOf(fieldOf(event, "tags"), "commit")).toBe(COMMIT);
    expect(fieldOf(contexts, "app")).toEqual(APP_CONTEXT);
    expect(fieldOf(contexts, "device")).toBeUndefined();
    expect(fieldOf(contexts, "os")).toBeUndefined();
    expect(fieldOf(contexts, "browser")).toBeUndefined();
  });

  it("sends the device contexts when the app read never settles", async () => {
    const device = Promise.resolve(deviceInfo());
    const app = new Promise<AppInfo>(() => {});
    useNativeReads(device, app);

    const phone = await openFresh("staging", false);
    phone.attach(COMMIT);
    await device;
    const event = await phone.captured();
    await phone.close();
    const contexts = fieldOf(event, "contexts");

    expect(fieldOf(fieldOf(event, "tags"), "commit")).toBe(COMMIT);
    expect(fieldOf(contexts, "device")).toEqual({
      model: "iPhone17,2",
      manufacturer: "Apple",
      simulator: false,
    });
    expect(fieldOf(contexts, "os")).toEqual({
      name: "iOS",
      version: "18.6.2",
    });
    expect(fieldOf(contexts, "browser")).toEqual({
      name: "WebView",
      version: "18.6.2",
    });
    expect(fieldOf(contexts, "app")).toBeUndefined();
  });

  it("keeps the commit tag when both native calls fail", async () => {
    const device = Promise.reject(new Error("device unavailable"));
    const app = Promise.reject(new Error("app unavailable"));
    useNativeReads(device, app);

    const phone = await openFresh("staging", false);
    phone.attach(COMMIT);
    await Promise.allSettled([device, app]);
    const event = await phone.captured();
    await phone.close();
    const contexts = fieldOf(event, "contexts");

    expect(fieldOf(fieldOf(event, "tags"), "commit")).toBe(COMMIT);
    expect(fieldOf(contexts, "device")).toBeUndefined();
    expect(fieldOf(contexts, "os")).toBeUndefined();
    expect(fieldOf(contexts, "browser")).toBeUndefined();
    expect(fieldOf(contexts, "app")).toBeUndefined();
  });
});

const FREE_TEXT = [
  "user-42",
  "AB1234",
  "acct_x7Qk2",
  "01ARZ3NDEKTSV4RRFFQ69G5FAV",
  "01arz3ndektsv4rrffq69g5fav",
  "550e8400-e29b-41d4-a716-446655440000",
  "env_01JH8Z3K4M5N6P7Q8R9S0T1V2W",
  "7K3QD-M9X2P",
  "abcdefghijklmnopqrstuvwxyz0123456789ABCDEFG",
  "482915",
  "josé@example.invalid",
  "ada@example.com",
  "automation.example",
  "10.0.0.1",
  "https://authn.example/people/user-42/profile",
].join(" ");

const MASKED_TEXT = [
  "<id>",
  "<id>",
  "<id>",
  "<id>",
  "<id>",
  "<id>",
  "<id>",
  "<id>",
  "<id>",
  "<id>",
  "<email>",
  "<email>",
  "<host>",
  "<host>",
  "<url>",
].join(" ");

const READABLE = `${MASKED_TEXT} 404 automation`;
const ORDINARY =
  'TypeError: Cannot read properties of undefined (reading "length")';

const BUNDLE = "http://localhost:3000/assets/app.js";
const DEBUG_ID = "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee";
let debugKeyCount = 0;

describe("what leaves the phone", () => {
  beforeEach(async () => {
    await resetSentry();
    debugKeyCount = 0;
    Reflect.deleteProperty(globalThis, "_sentryDebugIds");
  });

  afterEach(async () => {
    Reflect.deleteProperty(globalThis, "_sentryDebugIds");
    await resetSentry();
  });

  it("keeps an id when only the shared scrub runs", () => {
    const event: ErrorEvent = {
      type: undefined,
      exception: { values: [{ value: "env_01JH8Z3K4M5N6P7Q8R9S0T1V2W" }] },
    };
    scrubSentryEventInPlace(event);
    expect(event.exception?.values?.[0]?.value).toBe(
      "env_01JH8Z3K4M5N6P7Q8R9S0T1V2W",
    );
  });

  it("cuts a long letter run and stays well under 50ms", () => {
    const text = "a".repeat(20_000);
    const started = performance.now();
    const masked = maskIdentifyingText(text);
    const elapsed = performance.now() - started;
    expect(elapsed).toBeLessThan(50);
    expect(masked).toBe(`${"a".repeat(4_000)} <cut>`);
  });

  it("masks free text on the wire and lets a short number through", async () => {
    const sent = startClient("production");
    addIntegration(webWorkerIntegration({ worker: [] }));
    const written = `${FREE_TEXT} 404 automation`;
    addBreadcrumb({
      category: "console",
      level: "error",
      message: written,
      data: {
        "ada@example.com": "hidden-key",
        arguments: [written, 482915, true, { userId: "user-42" }],
      },
    });
    addBreadcrumb({
      category: "fetch",
      data: {
        url: "https://authn.example/people/user-42",
        method: "post",
        status_code: 201,
        body: "secret-body",
      },
    });
    addBreadcrumb({
      category: "navigation",
      data: {
        from: "https://authn.example/people/user-42",
        to: "https://server.example/teams/team-acme",
        url: "https://authn.example/people/user-42",
      },
    });
    captureException(new Error(written));
    captureMessage(written);
    captureException(new Error(ORDINARY));
    reportRuntimeWorkerFatal(`worker ${written}`, null);
    await flushed();

    const wire = sent.map((envelope) => wireOf(envelope)).join("\n");
    const values = eventsFrom(sent).map((event) =>
      fieldOf(exceptionOf(event), "value"),
    );
    expect(wire).toContain(READABLE);
    expect(values).toContain(ORDINARY);
    expect(wire).toContain("worker <id>");
    for (const raw of FREE_TEXT.split(" ")) {
      expect(wire).not.toContain(raw);
    }
    expect(wire).not.toContain("secret-body");
    expect(wire).not.toContain("hidden-key");
    expect(wire).not.toContain("team-acme");
    const events = eventsFrom(sent);
    const consoleCrumb = breadcrumbsOf(events[0]).find(
      (breadcrumb) => fieldOf(breadcrumb, "category") === "console",
    );
    expect(fieldOf(consoleCrumb, "message")).toBe(READABLE);
    expect(fieldOf(fieldOf(consoleCrumb, "data"), "arguments")).toEqual([
      READABLE,
      "<id>",
      "true",
      "<redacted>",
    ]);
    const fetchCrumb = breadcrumbsOf(events[0]).find(
      (breadcrumb) => fieldOf(breadcrumb, "category") === "fetch",
    );
    expect(fieldOf(fetchCrumb, "data")).toEqual({
      url: "https://authn.example",
      method: "POST",
      status_code: 201,
    });
    const navigation = breadcrumbsOf(events[0]).find(
      (breadcrumb) => fieldOf(breadcrumb, "category") === "navigation",
    );
    expect(fieldOf(navigation, "data")).toEqual({
      from: "https://authn.example",
      to: "https://server.example",
    });
  });

  it("sends only the shell's tags and contexts", async () => {
    const device = Promise.resolve(deviceInfo());
    const app = Promise.resolve(appInfo());
    useNativeReads(device, app);
    const phone = await openFresh("production", true);
    phone.attach(COMMIT);
    await Promise.all([device, app]);
    setUser({
      email: "ada@example.com",
      id: "user-42",
      ip_address: "203.0.113.9",
    });
    setExtra("note", "acct_x7Qk2");
    setTag("team", "team-acme");
    setContext("account", { plan: "secret-plan" });
    getCurrentScope().setFingerprint(["fp-user-42"]);
    addEventProcessor((event) => {
      event.request = { url: "https://authn.example/people/user-42" };
      event.fingerprint = ["fp-user-42"];
      return event;
    });
    captureException(new Error("structured probe"));
    await flushed();
    await phone.close();

    const wire = wireOf(phone.sent[0]);
    const event = eventsFrom(phone.sent)[0];
    expect(headerKeys(wire)).not.toContain("dsn");
    expect(headerKeys(wire)).not.toContain("trace");
    expect(wire).not.toContain("sentry.invalid");
    expect(wire).not.toContain("ada@example.com");
    expect(wire).not.toContain("user-42");
    expect(wire).not.toContain("acct_x7Qk2");
    expect(wire).not.toContain("team-acme");
    expect(wire).not.toContain("secret-plan");
    expect(wire).not.toContain("fp-user-42");
    expect(wire).not.toContain("203.0.113.9");
    expect(wire).not.toContain(DEVICE_NAME);
    expect(fieldOf(fieldOf(event, "tags"), "commit")).toBe(COMMIT);
    expect(keysOf(fieldOf(event, "tags")).sort()).toEqual(["commit"]);
    expect(keysOf(fieldOf(event, "contexts")).sort()).toEqual([
      "app",
      "browser",
      "device",
      "os",
    ]);
    expect(fieldOf(event, "user")).toBeUndefined();
    expect(fieldOf(event, "extra")).toBeUndefined();
    expect(fieldOf(event, "request")).toBeUndefined();
    expect(fieldOf(event, "fingerprint")).toBeUndefined();
  });

  it("projects the SDK's own internal error, which beforeSend never sees", async () => {
    const sent = startClient("production");
    let armed = true;
    addEventProcessor((event) => {
      if (!armed) return event;
      armed = false;
      throw new Error("internal lost ada@example.com user-42");
    });
    captureException(new Error("the original ada@example.com"));
    await flushed();

    const wire = sent.map((envelope) => wireOf(envelope)).join("\n");
    expect(wire).toContain("internal lost <email> <id>");
    expect(wire).not.toContain("ada@example.com");
    expect(wire).not.toContain("user-42");
    expect(wire).not.toContain("the original");
    expect(headerKeys(wire)).not.toContain("dsn");
    expect(headerKeys(wire)).not.toContain("trace");
  });

  it("drops attachments and feedback", async () => {
    const sent = startClient("production");
    getCurrentScope().addAttachment({
      filename: "notes.txt",
      data: "attachment ada@example.com",
    });
    captureFeedback({
      message: "feedback ada@example.com",
      email: "ada@example.com",
      name: "Ada",
    });
    captureException(new Error("with attachment"));
    await flushed();

    const wire = sent.map((envelope) => wireOf(envelope)).join("\n");
    expect(wire).toContain("with attachment");
    expect(wire).not.toContain("ada@example.com");
    expect(wire).not.toContain("notes.txt");
    expect(wire).not.toContain('"type":"attachment"');
    expect(wire).not.toContain('"type":"feedback"');
  });

  it("keeps a session's counts and drops its device id", async () => {
    const sent = startReleasedClient("production", "traycer-mobile@test");
    const userAgent = navigator.userAgent;
    setUser({
      email: "ada@example.com",
      id: "user-42",
      ip_address: "203.0.113.9",
    });
    startSession();
    captureSession();
    await flushed();

    const session = sessionOf(sent);
    const wire = sent.map((envelope) => wireOf(envelope)).join("\n");
    expect(fieldOf(session, "sid")).toMatch(/^[0-9a-f]{32}$/u);
    expect(fieldOf(session, "init")).toBe(true);
    expect(fieldOf(session, "status")).toBe("ok");
    expect(fieldOf(session, "errors")).toBe(0);
    expect(fieldOf(session, "did")).toBeUndefined();
    expect(fieldOf(fieldOf(session, "attrs"), "release")).toBe(
      "traycer-mobile@test",
    );
    expect(fieldOf(fieldOf(session, "attrs"), "environment")).toBe(
      "production",
    );
    expect(fieldOf(fieldOf(session, "attrs"), "user_agent")).toBeUndefined();
    expect(fieldOf(fieldOf(session, "attrs"), "ip_address")).toBeUndefined();
    expect(keysOf(session).sort()).toEqual([
      "attrs",
      "duration",
      "errors",
      "init",
      "sid",
      "started",
      "status",
      "timestamp",
    ]);
    expect(wire).not.toContain("ada@example.com");
    expect(wire).not.toContain("user-42");
    expect(wire).not.toContain("203.0.113.9");
    expect(wire).not.toContain(userAgent);
    expect(headerKeys(wire)).not.toContain("dsn");
    expect(headerKeys(wire)).not.toContain("trace");
  });

  it("keeps a bundle file that has a debug id and redacts every other", async () => {
    const sent = startClient("production");
    installDebugIds(BUNDLE, DEBUG_ID);
    captureEvent({
      level: "error",
      exception: {
        values: [
          {
            type: "Error",
            value: "boom",
            stacktrace: {
              frames: [
                {
                  filename: `${BUNDLE}?account=user-42#section`,
                  function: "tick",
                  lineno: 12,
                  colno: 4,
                  in_app: true,
                },
                {
                  filename: "https://cdn.example/lib.js",
                  function: "libFn",
                  lineno: 3,
                  colno: 2,
                  in_app: false,
                },
              ],
            },
          },
        ],
      },
    });
    await flushed();

    const wire = wireOf(sent[0]);
    const frames = arrayOf(
      fieldOf(
        fieldOf(exceptionOf(eventsFrom(sent)[0]), "stacktrace"),
        "frames",
      ),
    );
    expect(frames).toEqual([
      { filename: BUNDLE, lineno: 12, colno: 4, in_app: true },
      { filename: "<redacted>", lineno: 3, colno: 2, in_app: false },
    ]);
    expect(
      fieldOf(fieldOf(eventsFrom(sent)[0], "debug_meta"), "images"),
    ).toEqual([{ type: "sourcemap", code_file: BUNDLE, debug_id: DEBUG_ID }]);
    expect(wire).not.toContain("user-42");
    expect(wire).not.toContain("tick");
    expect(wire).not.toContain("libFn");
    expect(wire).not.toContain("cdn.example");
    expect(wire).not.toContain('"function"');
  });
});

async function flushed(): Promise<void> {
  const done = await flush(2_000);
  if (!done) throw new Error("Sentry client did not flush");
}

function headerKeys(wire: string): string[] {
  const parsed: unknown = JSON.parse(wire.split("\n")[0] ?? "");
  return keysOf(parsed);
}

function keysOf(value: unknown): string[] {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new Error("expected a record");
  }
  return Object.keys(value);
}

function breadcrumbsOf(event: unknown): unknown[] {
  return arrayOf(fieldOf(event, "breadcrumbs"));
}

function exceptionOf(event: unknown): unknown {
  return arrayOf(fieldOf(fieldOf(event, "exception"), "values"))[0];
}

function sessionOf(envelopes: readonly unknown[]): unknown {
  for (const envelope of envelopes) {
    for (const item of arrayOf(arrayOf(envelope)[1])) {
      const pair = arrayOf(item);
      if (fieldOf(pair[0], "type") === "session") return pair[1];
    }
  }
  throw new Error("expected a session item");
}

/** The SDK caches the debug-id parse by key count, so each map grows. */
function installDebugIds(filename: string, debugId: string): void {
  debugKeyCount += 1;
  const map: Record<string, string> = {};
  for (let index = 0; index < debugKeyCount; index += 1) {
    const stack = `Error: boom\n    at tick (${filename}:${String(index + 1)}:1)`;
    map[stack] = debugId;
  }
  Reflect.set(globalThis, "_sentryDebugIds", map);
}
