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
  getClient,
  getCurrentScope,
  init,
  setContext,
  setExtra,
  setTag,
  setUser,
  SDK_VERSION,
  startSession,
  webWorkerIntegration,
  type Breadcrumb,
  type BrowserOptions,
  type ErrorEvent,
} from "@sentry/browser";
import { type Envelope } from "@sentry/core";
import { scrubSentryEventInPlace } from "@traycer-clients/shared/platform/sentry-scrub";
import { reportRuntimeWorkerFatal } from "@/stores/epics/open-epic/runtime/worker/worker-error-reports";
import { maskReportText } from "../src/report-text-mask";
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

/**
 * The shared hooks run after the projection. Recording the text they are
 * handed shows they never scan the original, uncapped string.
 */
const scrubSeen = vi.hoisted(() => ({
  events: [] as string[],
  breadcrumbs: [] as string[],
}));

vi.mock("@traycer-clients/shared/platform/sentry-scrub", async () => {
  const actual = await vi.importActual<
    typeof import("@traycer-clients/shared/platform/sentry-scrub")
  >("@traycer-clients/shared/platform/sentry-scrub");
  return {
    ...actual,
    scrubSentryEventInPlace(
      event: Parameters<typeof actual.scrubSentryEventInPlace>[0],
    ): void {
      if (typeof event.message === "string")
        scrubSeen.events.push(event.message);
      actual.scrubSentryEventInPlace(event);
    },
    scrubSentryBreadcrumbInPlace(
      breadcrumb: Parameters<typeof actual.scrubSentryBreadcrumbInPlace>[0],
    ): void {
      if (typeof breadcrumb.message === "string") {
        scrubSeen.breadcrumbs.push(breadcrumb.message);
      }
      actual.scrubSentryBreadcrumbInPlace(breadcrumb);
    },
  };
});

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
        sentryRelease: "",
        environment,
      };
      expect(sentryInitOptions(config, NETWORK)).toBeNull();
    },
  );

  it("returns init options carrying the DSN and environment through unchanged", () => {
    const config: SentryBakedConfig = {
      sentryDsn: "https://example.ingest.sentry.io/1",
      sentryRelease: "",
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

  it("names the baked release, and names none when the build uploads nothing", () => {
    const unnamed = sentryInitOptions(
      {
        sentryDsn: "https://example.ingest.sentry.io/1",
        sentryRelease: "",
        environment: "production",
      },
      NETWORK,
    );
    const named = sentryInitOptions(
      {
        sentryDsn: "https://example.ingest.sentry.io/1",
        sentryRelease: "traycer-mobile@1.2.3",
        environment: "production",
      },
      NETWORK,
    );

    expect(unnamed?.release).toBeUndefined();
    expect(named?.release).toBe("traycer-mobile@1.2.3");
    expect(unnamed).not.toHaveProperty("tracesSampleRate");
    expect(unnamed).not.toHaveProperty("profilesSampleRate");
  });

  it("projects an event before the shared scrub sees it", () => {
    const options = sentryInitOptions(
      {
        sentryDsn: "https://example.ingest.sentry.io/1",
        sentryRelease: "",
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
    const sent = returnedEvent(beforeSend(event, {}));
    expect(sent).not.toBe(event);
    expect(event.exception?.values?.[0]?.value).toBe(
      "refresh failed: Cookie: sessionid=abc123",
    );
    expect(sent.exception?.values?.[0]?.value).toBe(
      "refresh failed: Cookie: <redacted>",
    );
    expect(sent.platform).toBe("javascript");
  });

  it("cuts a fetch breadcrumb URL to its origin at record time", () => {
    const options = sentryInitOptions(
      {
        sentryDsn: "https://example.ingest.sentry.io/1",
        sentryRelease: "",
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
    // The shared scrub runs after the projection and writes an origin with a
    // trailing slash. The transport projects again, so the wire origin is bare.
    expect(kept?.data).toEqual({
      method: "GET",
      url: "https://authn.test/",
      status_code: 200,
    });
    expect(JSON.stringify(kept)).not.toContain("ABCD-1234");
    expect(JSON.stringify(kept)).not.toContain("ada@example.com");
  });

  it("redacts a non-string trail value and keeps a blob URL's origin", () => {
    const options = sentryInitOptions(
      {
        sentryDsn: "https://example.ingest.sentry.io/1",
        sentryRelease: "",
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
      from: "https://authn.example/",
      to: "https://authn.example/",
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
        sentryRelease: "",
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
      sentryRelease: "",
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
    const phone = await openFresh("staging", false);
    const device = Promise.reject(new Error("device unavailable"));
    const app = Promise.resolve(appInfo());
    useNativeReads(device, app);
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
    const phone = await openFresh("staging", false);
    const device = Promise.resolve(deviceInfo());
    const app = Promise.reject(new Error("app unavailable"));
    useNativeReads(device, app);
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
    const phone = await openFresh("staging", false);
    const device = Promise.reject(new Error("device unavailable"));
    const app = Promise.reject(new Error("app unavailable"));
    useNativeReads(device, app);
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

const RELEASE = "traycer-mobile@1.2.3";
const PAGE = "http://localhost:3000";
const BUNDLE = `${PAGE}/assets/index-BE1HAKFl.js`;
const WORKER_BUNDLE = `${PAGE}/assets/epic-runtime-worker-entry-BE1HAKFl.js`;
const MERMAID_BUNDLE = `${PAGE}/assets/mermaid.core-ugXtKVM9.js`;
const PDF_BUNDLE = `${PAGE}/assets/pdf.worker.min-iDqQPrd3.mjs`;
const TEXT_LIMIT = 2_000;
const CUT_MARKER = " <cut>";
const DEBUG_ID = "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee";
const EVIL_FILE = "https://evil.example/assets/x.js";
const EVIL_DEBUG_ID = "bbbbbbbb-cccc-dddd-eeee-ffffffffffff";
const ORDINARY =
  'TypeError: Cannot read properties of undefined (reading "length")';
const BEARER = "abcdefghijklmnopqrstuvwxyz";

const REPLACED = [
  "acct/42",
  "org_qxvz",
  "data:text/plain,secretpayload",
  "//localhost/api/team/night-sky",
  "foo。bar",
  "user-42",
  "AB1234",
  "5000",
];

const KEPT = [
  "don't",
  "re-try",
  "O’Neill",
  "«bonjour»",
  "¿qué?",
  "404,",
  ORDINARY,
];

const ALLOW_TEXT = [...REPLACED, ...KEPT, '"alice smith"@example.com'].join(
  " ",
);

const ALLOW_MASKED = [
  ...REPLACED.map(() => "<redacted>"),
  ...KEPT,
  '"alice <redacted>',
].join(" ");

let debugKeyCount = 0;

describe("what leaves the phone", () => {
  beforeEach(async () => {
    await resetSentry();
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

  it("cuts a span the length limit falls inside, and masking twice is once", () => {
    const email = "alicia@example.com";
    const spanBefore = "a".repeat(TEXT_LIMIT - 1);
    const input = `${spanBefore} ${email} tail`;
    expect(input.length).toBeGreaterThan(TEXT_LIMIT);
    expect(input.charAt(TEXT_LIMIT)).toBe("a");
    const masked = maskReportText(input);
    expect(masked).toBe("<cut>");
    expect(masked).not.toContain("alicia");
    const punctuation = Array.from({ length: 1_400 }, () => "a1").join(" ");
    const words = "alpha ".repeat(5_000).slice(0, 25_000);
    const letters = `${"a".repeat(TEXT_LIMIT)} word`;
    const cookie = "Cookie: $ | summary";
    const samples = [
      "The runtime failed while starting.",
      punctuation,
      ";".repeat(5_000),
      words,
      "a".repeat(20_000),
      letters,
      input,
      cookie,
      "Authorization: Bearer abc | next words",
      "Set-Cookie: a=b; Path=/ then words",
    ];
    for (const sample of samples) {
      const once = maskReportText(sample);
      expect(once.length).toBeLessThanOrEqual(TEXT_LIMIT);
      expect(maskReportText(once)).toBe(once);
    }
    expect(maskReportText(";".repeat(5_000))).toBe("<cut>");
    expect(maskReportText("a".repeat(20_000))).toBe("<cut>");
    expect(maskReportText(letters)).toBe("<cut>");
    expect(maskReportText(letters).length).toBeLessThanOrEqual(TEXT_LIMIT);
    const maskedWords = maskReportText(words);
    expect(maskedWords.length).toBeLessThanOrEqual(TEXT_LIMIT);
    expect(maskedWords.endsWith(CUT_MARKER)).toBe(true);
    const cookieOnce = maskReportText(cookie);
    const cookieTwice = maskReportText(cookieOnce);
    expect(cookieOnce).toBe("Cookie: <redacted>");
    expect(cookieTwice).toBe(cookieOnce);
    expect(cookieOnce).not.toContain("summary");
    const bearer = maskReportText("Authorization: Bearer abc | next words");
    expect(bearer).toBe(
      "Authorization: Bearer <redacted> <redacted> next words",
    );
    expect(bearer).not.toContain("abc");
    const setCookie = maskReportText("Set-Cookie: a=b; Path=/ then words");
    expect(setCookie).toBe("Set-Cookie: <redacted>");
    expect(setCookie).not.toContain("a=b");
    expect(maskReportText("The runtime failed while starting.")).toBe(
      "The runtime failed while starting.",
    );
    const firstPass = maskReportText(punctuation);
    const secondPass = maskReportText(firstPass);
    expect(firstPass).not.toContain("a1");
    expect(secondPass).toBe(firstPass);
    expect(maskReportText(maskReportText(ALLOW_TEXT))).toBe(ALLOW_MASKED);
  });

  it("drops an open quote before the cut, and keeps a closed one", async () => {
    const probe =
      "info ".repeat(360) +
      '{"password": "correct ' +
      "horse battery staple ".repeat(1000) +
      '"}';
    const ordinary = `${"info ".repeat(600)}the end`;
    const apostrophes = "don't O’Neill ".repeat(200);
    const singleOpen = `${"info ".repeat(360)}'secret ${"horse ".repeat(1000)}`;
    const closed = `${"info ".repeat(300)}'kept' ${"info ".repeat(300)}`;
    const samples = [probe, ordinary, apostrophes, singleOpen, closed];
    for (const sample of samples) {
      expect(sample.length).toBeGreaterThan(TEXT_LIMIT);
      const once = maskReportText(sample);
      expect(once.length).toBeLessThanOrEqual(TEXT_LIMIT);
      expect(maskReportText(once)).toBe(once);
    }

    const masked = maskReportText(probe);
    expect(masked).toContain("info");
    expect(masked.endsWith(`<redacted>${CUT_MARKER}`)).toBe(true);
    expect(masked).not.toContain("horse");
    expect(masked).not.toContain("battery");
    expect(masked).not.toContain("staple");

    const cut = maskReportText(ordinary);
    expect(cut).toContain("info");
    expect(cut.endsWith(CUT_MARKER)).toBe(true);
    expect(cut).not.toContain("end");

    const words = maskReportText(apostrophes);
    expect(words).toContain("don't");
    expect(words).toContain("O’Neill");

    const single = maskReportText(singleOpen);
    expect(single).toContain("info");
    expect(single).not.toContain("secret");
    expect(single).not.toContain("horse");

    const kept = maskReportText(closed);
    expect(kept).toContain("kept");
    expect(kept).toContain("info");

    const options = sentryInitOptions(phoneConfig(""), NETWORK);
    const beforeBreadcrumb = options?.beforeBreadcrumb;
    const beforeSend = options?.beforeSend;
    if (beforeBreadcrumb === undefined || beforeSend === undefined) {
      throw new Error("expected the phone hooks");
    }
    const recordedCrumb = beforeBreadcrumb(
      { category: "console", message: probe },
      {},
    );
    const atRecord = recordedCrumb?.message;
    const recordedEvent = returnedEvent(
      beforeSend(
        {
          type: undefined,
          exception: { values: [{ type: "Error", value: probe }] },
        },
        {},
      ),
    );
    const recordedValue = recordedEvent.exception?.values?.[0]?.value;

    const sent = startClient("production");
    addBreadcrumb({
      category: "console",
      level: "error",
      message: probe,
    });
    captureException(new Error(probe));
    await flushed();
    const event = eventsFrom(sent)[0];
    const consoleCrumb = breadcrumbsOf(event).find(
      (breadcrumb) => fieldOf(breadcrumb, "category") === "console",
    );
    const wireMessage = fieldOf(consoleCrumb, "message");
    const wireValue = fieldOf(exceptionOf(event), "value");
    expect(atRecord).toBe(masked);
    expect(wireMessage).toBe(atRecord);
    expect(recordedValue).toBe(masked);
    expect(wireValue).toBe(recordedValue);
  });

  it("caps a long message before the shared hooks scan it", () => {
    const options = sentryInitOptions(
      {
        sentryDsn: "https://example.ingest.sentry.io/1",
        sentryRelease: "",
        environment: "production",
      },
      NETWORK,
    );
    const beforeSend = options?.beforeSend;
    const beforeBreadcrumb = options?.beforeBreadcrumb;
    if (beforeSend === undefined || beforeBreadcrumb === undefined) {
      throw new Error("expected the phone hooks");
    }
    const long = "a".repeat(20_000);
    scrubSeen.events.length = 0;
    scrubSeen.breadcrumbs.length = 0;
    const event: ErrorEvent = { type: undefined, message: long };
    const sent = returnedEvent(beforeSend(event, {}));
    expect(event.message).toBe(long);
    expect(sent.message).toBe("<cut>");
    expect(scrubSeen.events).toEqual(["<cut>"]);
    const breadcrumb: Breadcrumb = {
      category: "console",
      type: "http",
      message: long,
    };
    const kept = beforeBreadcrumb(breadcrumb, {});
    expect(breadcrumb.message).toBe(long);
    expect(kept?.message).toBe("<cut>");
    expect(scrubSeen.breadcrumbs).toEqual(["<cut>"]);
  });

  it("keeps an allow-listed span and replaces every other one", async () => {
    const sent = startClient("production");
    addIntegration(webWorkerIntegration({ worker: [] }));
    addBreadcrumb({
      category: "console",
      level: "error",
      message: ALLOW_TEXT,
      data: {
        "ada@example.com": "hidden-key",
        arguments: [ALLOW_TEXT, 482915, true, { userId: "user-42" }],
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
    captureException(new Error(ALLOW_TEXT));
    reportRuntimeWorkerFatal(`worker ${ALLOW_TEXT}`, null);
    await flushed();

    const values = eventsFrom(sent).map((event) =>
      fieldOf(exceptionOf(event), "value"),
    );
    expect(values).toContain(ALLOW_MASKED);
    expect(values).toContain(`worker ${ALLOW_MASKED}`);
    const wire = sent.map((envelope) => wireOf(envelope)).join("\n");
    for (const raw of [...REPLACED, "smith", "example.com", "secretpayload"]) {
      expect(wire).not.toContain(raw);
    }
    expect(wire).not.toContain("secret-body");
    expect(wire).not.toContain("hidden-key");
    expect(wire).not.toContain("team-acme");
    const consoleCrumb = breadcrumbsOf(eventsFrom(sent)[0]).find(
      (breadcrumb) => fieldOf(breadcrumb, "category") === "console",
    );
    expect(fieldOf(consoleCrumb, "message")).toBe(ALLOW_MASKED);
    expect(fieldOf(fieldOf(consoleCrumb, "data"), "arguments")).toEqual([
      ALLOW_MASKED,
      "<redacted>",
      "true",
      "<redacted>",
    ]);
    const fetchCrumb = breadcrumbsOf(eventsFrom(sent)[0]).find(
      (breadcrumb) => fieldOf(breadcrumb, "category") === "fetch",
    );
    expect(fieldOf(fetchCrumb, "data")).toEqual({
      url: "https://authn.example",
      method: "POST",
      status_code: 201,
    });
    const navigation = breadcrumbsOf(eventsFrom(sent)[0]).find(
      (breadcrumb) => fieldOf(breadcrumb, "category") === "navigation",
    );
    expect(fieldOf(navigation, "data")).toEqual({
      from: "https://authn.example",
      to: "https://server.example",
    });
  });

  it("copies release and environment from the config, never the report", async () => {
    const sent: unknown[] = [];
    const options = sentryInitOptions(
      {
        sentryDsn: "https://public@sentry.invalid/1",
        sentryRelease: RELEASE,
        environment: "production",
      },
      () => ({
        send: (envelope) => {
          sent.push(envelope);
          return Promise.resolve({ statusCode: 200 });
        },
        flush: () => Promise.resolve(true),
      }),
    );
    if (options === null) throw new Error("expected options");
    init({
      ...options,
      dist: "acct-42",
      environment: "ada@example.com",
      defaultIntegrations: false,
      integrations: [],
    });
    let armed = true;
    addEventProcessor((event) => {
      if (!armed) return event;
      armed = false;
      event.sdk = { name: "forged.sdk", version: "0" };
      event.release = "forged-release";
      event.platform = "forged";
      return event;
    });
    captureException(new Error("trusted source"));
    startSession();
    captureSession();
    await flushed();

    const eventEnvelope = sent.find(
      (envelope) => eventsFrom([envelope]).length > 0,
    );
    const eventWire = wireOf(eventEnvelope);
    const event = eventsFrom(sent)[0];
    expect(fieldOf(event, "release")).toBe(RELEASE);
    expect(fieldOf(event, "environment")).toBe("production");
    expect(fieldOf(event, "dist")).toBeUndefined();
    expect(fieldOf(event, "platform")).toBe("javascript");
    expect(fieldOf(event, "sdk")).toEqual({
      name: "sentry.javascript.browser",
      version: SDK_VERSION,
      settings: { infer_ip: "never" },
    });
    expect(fieldOf(headerOf(eventWire), "sdk")).toEqual({
      name: "sentry.javascript.browser",
      version: SDK_VERSION,
    });
    expect(headerKeys(eventWire)).not.toContain("dsn");
    expect(headerKeys(eventWire)).not.toContain("trace");
    expect(eventWire).not.toContain("acct-42");
    expect(eventWire).not.toContain("ada@example.com");
    expect(eventWire).not.toContain("forged");
    const session = sessionOf(sent);
    expect(fieldOf(fieldOf(session, "attrs"), "release")).toBe(RELEASE);
    expect(fieldOf(fieldOf(session, "attrs"), "environment")).toBe(
      "production",
    );
  });

  it("rebuilds a client report from its valid counts", () => {
    const recorded = sendProjected(
      {
        sentryDsn: "https://public@sentry.invalid/1",
        sentryRelease: RELEASE,
        environment: "production",
      },
      envelopeFrom([
        {
          dsn: "https://public@sentry.invalid/1",
          trace: { trace_id: "aa".repeat(16) },
          sdk: { name: "forged.sdk", version: "0" },
          event_id: "ab".repeat(16),
        },
        [
          [
            { type: "client_report", extra: "header-field" },
            {
              timestamp: 1_700_000_000,
              extra: "body-field",
              discarded_events: [
                {
                  reason: "queue_overflow",
                  category: "error",
                  quantity: 2,
                  extra: "nested",
                },
                { reason: "not_a_reason", category: "error", quantity: 1 },
                {
                  reason: "queue_overflow",
                  category: "not_a_category",
                  quantity: 1,
                },
                {
                  reason: "sample_rate",
                  category: "transaction",
                  quantity: -3,
                },
                { reason: "network_error", category: "span", quantity: 1.5 },
                { reason: "before_send", category: "default", quantity: 4 },
              ],
            },
          ],
        ],
      ]),
    );
    const wire = wireOf(recorded);
    const pair = arrayOf(arrayOf(arrayOf(recorded)[1])[0]);
    expect(pair[0]).toEqual({ type: "client_report" });
    expect(pair[1]).toEqual({
      timestamp: 1_700_000_000,
      discarded_events: [
        { reason: "queue_overflow", category: "error", quantity: 2 },
        { reason: "before_send", category: "default", quantity: 4 },
      ],
    });
    expect(headerKeys(wire).sort()).toEqual(["sdk"]);
    expect(fieldOf(headerOf(wire), "sdk")).toEqual({
      name: "sentry.javascript.browser",
      version: SDK_VERSION,
    });
    expect(wire).not.toContain("header-field");
    expect(wire).not.toContain("body-field");
    expect(wire).not.toContain("nested");
    expect(wire).not.toContain("not_a_reason");
    expect(wire).not.toContain("not_a_category");
    expect(wire).not.toContain("forged");
    expect(headerKeys(wire)).not.toContain("dsn");
    expect(headerKeys(wire)).not.toContain("trace");
  });

  it("drops a name that is outside the fixed lists", () => {
    const recorded = sendProjected(
      {
        sentryDsn: "https://public@sentry.invalid/1",
        sentryRelease: "",
        environment: "production",
      },
      envelopeFrom([
        { event_id: "cd".repeat(16) },
        [
          [
            { type: "event" },
            {
              event_id: "cd".repeat(16),
              message: "names",
              exception: {
                values: [
                  {
                    type: "Error",
                    value: "unknown mechanism",
                    mechanism: { type: "acct.42", handled: false },
                  },
                  {
                    type: "Error",
                    value: "onerror mechanism",
                    mechanism: {
                      type: "auto.browser.global_handlers.onerror",
                      handled: false,
                    },
                  },
                  {
                    type: "Error",
                    value: "chained mechanism",
                    mechanism: { type: "chained", handled: true },
                  },
                  {
                    type: "Error",
                    value: "worker mechanism",
                    mechanism: {
                      type: "epic_runtime_worker.fatal",
                      handled: false,
                    },
                  },
                ],
              },
              breadcrumbs: [
                {
                  category: "acct.42",
                  type: "http",
                  message: "dropped category",
                },
                {
                  category: "weird.cat",
                  type: "http",
                  message: "second category",
                },
                {
                  category: "console",
                  type: "debug",
                  message: "dropped type",
                },
                { category: "ui.click", type: "http", message: "kept click" },
                {
                  category: "console",
                  type: "http",
                  message: "kept console",
                },
                {
                  category: "fetch",
                  type: "http",
                  data: {
                    method: "CONNECT",
                    url: "https://authn.example/secret",
                    status_code: 200,
                  },
                },
                {
                  category: "fetch",
                  type: "http",
                  data: {
                    method: "post",
                    url: "https://authn.example/secret",
                    status_code: 201,
                  },
                },
              ],
            },
          ],
        ],
      ]),
    );
    const event = eventsFrom([recorded])[0];
    const exceptions = arrayOf(fieldOf(fieldOf(event, "exception"), "values"));
    expect(fieldOf(exceptions[0], "mechanism")).toBeUndefined();
    expect(fieldOf(fieldOf(exceptions[1], "mechanism"), "type")).toBe(
      "auto.browser.global_handlers.onerror",
    );
    expect(fieldOf(fieldOf(exceptions[2], "mechanism"), "type")).toBe(
      "chained",
    );
    expect(fieldOf(fieldOf(exceptions[3], "mechanism"), "type")).toBe(
      "epic_runtime_worker.fatal",
    );
    const crumbs = breadcrumbsOf(event);
    expect(fieldOf(crumbs[0], "category")).toBeUndefined();
    expect(fieldOf(crumbs[0], "message")).toBe("dropped category");
    expect(fieldOf(crumbs[1], "category")).toBeUndefined();
    expect(fieldOf(crumbs[2], "category")).toBe("console");
    expect(fieldOf(crumbs[2], "type")).toBeUndefined();
    expect(fieldOf(crumbs[3], "category")).toBe("ui.click");
    expect(fieldOf(crumbs[3], "type")).toBe("http");
    expect(fieldOf(crumbs[4], "category")).toBe("console");
    expect(fieldOf(crumbs[5], "data")).toEqual({
      url: "https://authn.example",
      status_code: 200,
    });
    expect(fieldOf(crumbs[6], "data")).toEqual({
      url: "https://authn.example",
      method: "POST",
      status_code: 201,
    });
    const wire = wireOf(recorded);
    expect(wire).not.toContain("acct.42");
    expect(wire).not.toContain("weird.cat");
    expect(wire).not.toContain("CONNECT");
    expect(wire).not.toContain("secret");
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

  it("redacts a bearer token on the SDK's own internal error", async () => {
    const sent = startClient("production");
    let armed = true;
    addEventProcessor((event) => {
      if (!armed) return event;
      armed = false;
      throw new Error(`Authorization: Bearer ${BEARER}`);
    });
    captureException(new Error("the original"));
    await flushed();

    const wire = sent.map((envelope) => wireOf(envelope)).join("\n");
    expect(wire).toContain("Bearer <redacted>");
    expect(wire).not.toContain(BEARER);
    expect(wire).not.toContain("the original");
    const internal = eventsFrom(sent)[0];
    expect(fieldOf(internal, "sdk")).toEqual({
      name: "sentry.javascript.browser",
      version: SDK_VERSION,
      settings: { infer_ip: "never" },
    });
    expect(fieldOf(headerOf(wire), "sdk")).toEqual({
      name: "sentry.javascript.browser",
      version: SDK_VERSION,
    });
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

  it("keeps a same-origin bundle file and drops every other frame", () => {
    installDebugIds([
      { filename: EVIL_FILE, debugId: EVIL_DEBUG_ID },
      { filename: `${BUNDLE}?v=acct-42`, debugId: DEBUG_ID },
      {
        filename: "http://localhost:3000/index.html",
        debugId: "cccccccc-dddd-eeee-ffff-000000000000",
      },
    ]);
    const recorded = sendProjected(
      {
        sentryDsn: "https://public@sentry.invalid/1",
        sentryRelease: "",
        environment: "production",
      },
      envelopeFrom([
        { event_id: "ef".repeat(16) },
        [
          [
            { type: "event" },
            {
              event_id: "ef".repeat(16),
              exception: {
                values: [
                  {
                    type: "Error",
                    value: "frames",
                    stacktrace: {
                      frames: [
                        {
                          filename: EVIL_FILE,
                          function: "evilFn",
                          lineno: 7771,
                          colno: 8882,
                          in_app: true,
                        },
                        {
                          filename: `${BUNDLE}?account=user-42#section`,
                          function: "tick",
                          lineno: 12,
                          colno: 4,
                          in_app: true,
                        },
                        {
                          filename: "http://localhost:3000/index.html?q=1#top",
                          function: "pageFn",
                          lineno: 5555,
                          colno: 6666,
                          in_app: true,
                        },
                      ],
                    },
                  },
                ],
              },
            },
          ],
        ],
      ]),
    );
    const event = eventsFrom([recorded])[0];
    const frames = arrayOf(
      fieldOf(fieldOf(exceptionOf(event), "stacktrace"), "frames"),
    );
    const images = arrayOf(fieldOf(fieldOf(event, "debug_meta"), "images"));
    expect(frames).toEqual([
      { filename: BUNDLE, lineno: 12, colno: 4, in_app: true },
    ]);
    expect(images).toEqual([
      { type: "sourcemap", code_file: BUNDLE, debug_id: DEBUG_ID },
    ]);
    const wire = wireOf(recorded);
    expect(wire).not.toContain("evil.example");
    expect(wire).not.toContain("7771");
    expect(wire).not.toContain("8882");
    expect(wire).not.toContain("5555");
    expect(wire).not.toContain("6666");
    expect(wire).not.toContain("index.html");
    expect(wire).not.toContain("user-42");
    expect(wire).not.toContain("acct-42");
    expect(wire).not.toContain("evilFn");
    expect(wire).not.toContain("tick");
    expect(wire).not.toContain("pageFn");
    expect(wire).not.toContain('"function"');
    expect(wire).not.toContain(EVIL_DEBUG_ID);
  });

  it("builds a fresh sdk for each event, so a later edit cannot leak", async () => {
    const sent = startReleasedClient("production", RELEASE);
    const client = getClient();
    if (client === undefined) throw new Error("expected a client");
    const seen: Array<{
      sdk: object;
      settings: object | undefined;
      name: unknown;
      inferIp: unknown;
      extra: unknown;
    }> = [];
    client.on("beforeSendEvent", (event) => {
      const sdk = event.sdk;
      if (sdk === undefined) throw new Error("expected event sdk");
      const settings = sdk.settings;
      seen.push({
        sdk,
        settings,
        name: sdk.name,
        inferIp: settings?.infer_ip,
        extra: fieldOf(sdk, "extra"),
      });
      sdk.name = "x";
      Reflect.set(sdk, "extra", 1);
      if (settings !== undefined) settings.infer_ip = "auto";
    });
    captureException(new Error("first report"));
    captureException(new Error("second report"));
    startSession();
    captureSession();
    await flushed();

    expect(seen).toHaveLength(2);
    const first = seen[0];
    const second = seen[1];
    if (first === undefined || second === undefined) {
      throw new Error("expected both events");
    }
    expect(first.sdk).not.toBe(second.sdk);
    expect(first.settings).not.toBe(second.settings);
    expect(fieldOf(first.sdk, "name")).toBe("x");
    expect(fieldOf(first.sdk, "extra")).toBe(1);
    expect(second.name).toBe("sentry.javascript.browser");
    expect(second.inferIp).toBe("never");
    expect(second.extra).toBeUndefined();

    const later = eventsFrom(sent)[1];
    expect(fieldOf(later, "sdk")).toEqual({
      name: "sentry.javascript.browser",
      version: SDK_VERSION,
      settings: { infer_ip: "never" },
    });
    const sessionHeader = headerOf(sessionWire(sent));
    expect(fieldOf(sessionHeader, "sdk")).toEqual({
      name: "sentry.javascript.browser",
      version: SDK_VERSION,
    });
    expect(keysOf(fieldOf(sessionHeader, "sdk")).sort()).toEqual([
      "name",
      "version",
    ]);
    const wires = sent.map((envelope) => wireOf(envelope)).join("\n");
    expect(wires).not.toContain('"name":"x"');
    expect(wires).not.toContain('"extra":1');
  });

  it("keeps only a hash-shaped bundle file, registry entry or not", () => {
    const dropped = [
      `${PAGE}/assets/fake/fixture@example.test.js`,
      `${PAGE}/assets/fixture@example.test.js`,
      `${PAGE}/assets/app.js`,
      `${PAGE}/assets/x-ABCDEFGH.js.map`,
    ];
    const kept = [BUNDLE, WORKER_BUNDLE, MERMAID_BUNDLE, PDF_BUNDLE];
    const frames = [
      ...dropped.map((filename, index) =>
        stackFrame(`${filename}?account=user-42#team-acme`, 8_100 + index),
      ),
      ...kept.map((filename, index) =>
        stackFrame(`${filename}?account=user-42#team-acme`, 12 + index),
      ),
    ];
    const bare = sendProjected(
      phoneConfig(""),
      eventEnvelope("aa".repeat(16), frames),
    );
    expect(framesOf(eventsFrom([bare])[0])).toEqual(
      kept.map((filename, index) => ({
        filename,
        lineno: 12 + index,
        colno: 4,
        in_app: true,
      })),
    );
    expect(fieldOf(eventsFrom([bare])[0], "debug_meta")).toBeUndefined();

    installDebugIds(
      [...dropped, ...kept].map((filename) => ({
        filename: `${filename}?v=acct-42`,
        debugId: DEBUG_ID,
      })),
    );
    const registered = sendProjected(
      phoneConfig(""),
      eventEnvelope("ab".repeat(16), frames),
    );
    const event = eventsFrom([registered])[0];
    expect(framesOf(event)).toEqual(
      kept.map((filename, index) => ({
        filename,
        lineno: 12 + index,
        colno: 4,
        in_app: true,
      })),
    );
    const images = arrayOf(fieldOf(fieldOf(event, "debug_meta"), "images"));
    expect(images).toEqual(
      kept.map((filename) => ({
        type: "sourcemap",
        code_file: filename,
        debug_id: DEBUG_ID,
      })),
    );
    const wire = wireOf(registered);
    expect(wire).not.toContain("fixture@example.test.js");
    expect(wire).not.toContain("/assets/app.js");
    expect(wire).not.toContain("x-ABCDEFGH.js.map");
    expect(wire).not.toContain("/assets/fake/");
    expect(wire).not.toContain("user-42");
    expect(wire).not.toContain("team-acme");
    expect(wire).not.toContain("acct-42");
    for (const line of [8100, 8101, 8102, 8103]) {
      expect(wire).not.toContain(String(line));
    }
  });

  it("keeps a frame whose debug id is an array and builds no image", () => {
    const filename = `${PAGE}/assets/array-id-AAAAAAAA.js`;
    installArrayDebugId(filename, DEBUG_ID);
    const recorded = sendProjected(
      phoneConfig(""),
      eventEnvelope("ac".repeat(16), [stackFrame(filename, 21)]),
    );
    const event = eventsFrom([recorded])[0];
    expect(framesOf(event)).toEqual([
      { filename, lineno: 21, colno: 4, in_app: true },
    ]);
    expect(fieldOf(event, "debug_meta")).toBeUndefined();
    expect(wireOf(recorded)).not.toContain(DEBUG_ID);
  });

  it("masks a console line the same way at record time and on the wire", async () => {
    const punctuation = Array.from({ length: 1_400 }, () => "a1").join(" ");
    const options = sentryInitOptions(phoneConfig(""), NETWORK);
    const beforeBreadcrumb = options?.beforeBreadcrumb;
    if (beforeBreadcrumb === undefined) {
      throw new Error("expected the phone hooks");
    }
    const recorded = beforeBreadcrumb(
      { category: "console", message: punctuation },
      {},
    );
    const atRecord = recorded?.message;
    const cookie = "Cookie: $ | summary";
    const cookieRecorded = beforeBreadcrumb(
      { category: "console", message: cookie },
      {},
    );
    const cookieAtRecord = cookieRecorded?.message;
    const sent = startClient("production");
    addBreadcrumb({
      category: "console",
      level: "error",
      message: punctuation,
    });
    addBreadcrumb({
      category: "console",
      level: "error",
      message: cookie,
    });
    captureException(new Error("ordinary"));
    await flushed();
    const consoleCrumb = breadcrumbsOf(eventsFrom(sent)[0]).find(
      (breadcrumb) => fieldOf(breadcrumb, "category") === "console",
    );
    expect(fieldOf(consoleCrumb, "message")).toBe(atRecord);
    expect(atRecord).toBe(maskReportText(punctuation));
    const cookieCrumb = breadcrumbsOf(eventsFrom(sent)[0]).find(
      (breadcrumb) => fieldOf(breadcrumb, "message") === cookieAtRecord,
    );
    expect(fieldOf(cookieCrumb, "message")).toBe(cookieAtRecord);
    expect(cookieAtRecord).toBe("Cookie: <redacted>");
    expect(cookieAtRecord).toBe(maskReportText(cookie));
  });
});

async function flushed(): Promise<void> {
  const done = await flush(2_000);
  if (!done) throw new Error("Sentry client did not flush");
}

function headerOf(wire: string): unknown {
  const parsed: unknown = JSON.parse(wire.split("\n")[0] ?? "");
  return parsed;
}

function headerKeys(wire: string): string[] {
  return keysOf(headerOf(wire));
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

function sessionWire(envelopes: readonly unknown[]): string {
  for (const envelope of envelopes) {
    for (const item of arrayOf(arrayOf(envelope)[1])) {
      const pair = arrayOf(item);
      if (fieldOf(pair[0], "type") === "session") return wireOf(envelope);
    }
  }
  throw new Error("expected a session envelope");
}

function phoneConfig(sentryRelease: string): SentryBakedConfig {
  return {
    sentryDsn: "https://public@sentry.invalid/1",
    sentryRelease,
    environment: "production",
  };
}

function stackFrame(
  filename: string,
  lineno: number,
): {
  filename: string;
  function: string;
  lineno: number;
  colno: number;
  in_app: boolean;
} {
  return {
    filename,
    function: "secretFn",
    lineno,
    colno: 4,
    in_app: true,
  };
}

function framesOf(event: unknown): unknown[] {
  return arrayOf(fieldOf(fieldOf(exceptionOf(event), "stacktrace"), "frames"));
}

function eventEnvelope(
  eventId: string,
  frames: readonly {
    filename: string;
    function: string;
    lineno: number;
    colno: number;
    in_app: boolean;
  }[],
): Envelope {
  return envelopeFrom([
    { event_id: eventId },
    [
      [
        { type: "event" },
        {
          event_id: eventId,
          exception: {
            values: [
              {
                type: "Error",
                value: "frames",
                stacktrace: { frames },
              },
            ],
          },
        },
      ],
    ],
  ]);
}

function isEnvelope(value: unknown): value is Envelope {
  return Array.isArray(value) && Array.isArray(value[1]);
}

function envelopeFrom(value: unknown): Envelope {
  if (!isEnvelope(value)) throw new Error("expected an envelope");
  return value;
}

/** The phone's own transport option, with the memory transport as network. */
function sendProjected(config: SentryBakedConfig, envelope: Envelope): unknown {
  const sent: unknown[] = [];
  const options = sentryInitOptions(config, () => ({
    send: (item) => {
      sent.push(item);
      return Promise.resolve({ statusCode: 200 });
    },
    flush: () => Promise.resolve(true),
  }));
  if (options === null || options.transport === undefined) {
    throw new Error("expected the phone transport");
  }
  const transport = options.transport({
    url: "https://sentry.invalid/api/1/envelope/",
    recordDroppedEvent: () => undefined,
  });
  void transport.send(envelope);
  const recorded = sent[0];
  if (recorded === undefined) throw new Error("transport sent nothing");
  return recorded;
}

/**
 * The debug-id snippet keys the map by a stack string. The SDK caches that
 * parse by key count, so each map grows by one extra key.
 */
function installDebugIds(
  entries: readonly { filename: string; debugId: string }[],
): void {
  debugKeyCount += 1;
  const map: Record<string, string> = {};
  for (const [index, entry] of entries.entries()) {
    const stack = `Error: boom\n    at tick (${entry.filename}:${String(index + 1)}:1)`;
    map[stack] = entry.debugId;
  }
  const first = entries[0];
  if (first === undefined) throw new Error("expected a debug id");
  // The SDK caches the parsed map by key count, so each install grows.
  for (let pad = 0; pad < debugKeyCount; pad += 1) {
    const extra = `Error: extra\n    at pad (${first.filename}:${String(pad + 50)}:1)`;
    map[extra] = first.debugId;
  }
  Reflect.set(globalThis, "_sentryDebugIds", map);
}

/** A one-element array where the registry is supposed to hold a string. */
function installArrayDebugId(filename: string, debugId: string): void {
  debugKeyCount += 1;
  const map: Record<string, unknown> = {};
  const stack = `Error: boom\n    at tick (${filename}:1:1)`;
  map[stack] = [debugId];
  for (let pad = 0; pad < debugKeyCount; pad += 1) {
    const extra = `Error: extra\n    at pad (${filename}:${String(pad + 80)}:1)`;
    map[extra] = [debugId];
  }
  Reflect.set(globalThis, "_sentryDebugIds", map);
}

/** `beforeSend`'s answer, which the phone's hook gives synchronously. */
function returnedEvent(
  answer: ErrorEvent | PromiseLike<ErrorEvent | null> | null,
): ErrorEvent {
  if (answer === null || "then" in answer) {
    throw new Error("expected beforeSend to return an event");
  }
  return answer;
}
