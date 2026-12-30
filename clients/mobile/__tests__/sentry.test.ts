import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AppInfo } from "@capacitor/app";
import type { DeviceInfo } from "@capacitor/device";
import {
  addBreadcrumb,
  addEventProcessor,
  addIntegration,
  consoleIntegration,
  captureEvent,
  captureException,
  captureFeedback,
  captureMessage,
  captureSession,
  flush,
  getClient,
  getCurrentScope,
  globalHandlersIntegration,
  httpContextIntegration,
  init,
  linkedErrorsIntegration,
  logger,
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
import { appLogger } from "@traycer-clients/gui-app/src/lib/logger";
import { HostRpcError } from "@traycer-clients/shared/host-transport/host-messenger";
import { HostClient } from "@traycer-clients/shared/host-client/host-client";
import { MockHostMessenger } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import { hostRpcRegistry } from "@traycer/protocol/host/index";
import { dispatchEpicLaneUnary } from "@/stores/epics/open-epic/runtime/epic-lane-unary-dispatch";
import { reportRuntimeWorkerFatal } from "@/stores/epics/open-epic/runtime/worker/worker-error-reports";
import { maskReportText } from "@traycer-clients/shared/crash-reports/report-text-mask";
import {
  approveVisibleScreen,
  type SentryBakedConfig,
} from "@traycer-clients/shared/crash-reports/page-crash-reports";
import { sentryInitOptions } from "../src/sentry";
import {
  arrayOf,
  capturedEvent,
  eventsFrom,
  fieldOf,
  resetSentry,
  startClient,
  startClientWith,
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
      expect(sentryInitOptions(config, NETWORK, true)).toBeNull();
    },
  );

  it("returns init options carrying the DSN and environment through unchanged", () => {
    const config: SentryBakedConfig = {
      sentryDsn: "https://example.ingest.sentry.io/1",
      sentryRelease: "",
      environment: "staging",
    };

    const options = sentryInitOptions(config, NETWORK, true);

    expect(options).not.toBeNull();
    expect(options).toMatchObject({
      dsn: config.sentryDsn,
      environment: config.environment,
      attachStacktrace: true,
      traceLifecycle: "static",
      dataCollection: {
        userInfo: false,
        cookies: false,
        httpHeaders: false,
        httpBodies: [],
        urlQueryParams: false,
        graphQL: { document: false, variables: false },
        genAI: { inputs: false, outputs: false },
        mcp: { inputs: false, outputs: false },
        queues: false,
        databaseQueryData: false,
        stackFrameVariables: false,
      },
    });
  });

  it("names the baked release, and names none when the build has no version", () => {
    const unnamed = sentryInitOptions(
      {
        sentryDsn: "https://example.ingest.sentry.io/1",
        sentryRelease: "",
        environment: "production",
      },
      NETWORK,
      true,
    );
    const named = sentryInitOptions(
      {
        sentryDsn: "https://example.ingest.sentry.io/1",
        sentryRelease: "traycer-mobile@1.2.3",
        environment: "production",
      },
      NETWORK,
      true,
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
      true,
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
      true,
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
      true,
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
      true,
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

    expect(() => sentryInitOptions(config, NETWORK, true)).not.toThrow();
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
const BEARER = "abcdefghijklmnopqrstuvwxyz";

/** An error's own wording, which leaves as written. */
const WORDING = [
  "n.getModifierState is not a function",
  'TypeError: Cannot read properties of undefined (reading "length") at index-BE1HAKFl.js:12:4',
  "user 3f2b9c1e-1111-4a2b-9c3d-abcdefabcdef not in team env_01JH8Z3K4M5N6P7Q8R9S0T1V2W v1.2.3 retry 5000",
  "Loading chunk failed: capacitor://localhost/assets/index-BE1HAKFl.js",
  "@sentry/browser@10.70.0",
  "@handle",
].join(" ");

/**
 * An address, in any script, becomes `<email>`. Punctuation around it stays.
 * A quoted local part is part of the address, so the quotes go with it.
 * A version whose last label is all digits stays as written. An address in a
 * query value is masked and the URL before it stays.
 */
const EMAILS: ReadonlyArray<readonly [string, string]> = [
  ["ada@example.com", "<email>"],
  ["(josé@example.invalid)", "(<email>)"],
  ["<bob@例え.テスト>,", "<<email>>,"],
  ['"alice smith"@example.com', "<email>"],
  ["@tanstack/router-core@1.171.15", "@tanstack/router-core@1.171.15"],
  [
    "GET https://authn.example/chunks/index.js?recipient=person@example.test failed",
    "GET https://authn.example/chunks/index.js?recipient=<email> failed",
  ],
];

/** What the shared scrub takes out of free text. */
const CREDENTIALS: ReadonlyArray<readonly [string, string]> = [
  [`Authorization: Bearer ${BEARER}`, "Authorization: Bearer <redacted>"],
  ["password=hunter2", "password=<redacted>"],
  ["api_key=sk-live-secret", "api_key=<redacted>"],
  [
    "GET https://authn.example/api/v3/auth/link/status?code=482915 failed",
    "GET https://authn.example/api/v3/auth/link/status?code=<redacted> failed",
  ],
];

const PAGE_REJECTION = "auto.browser.global_handlers.onunhandledrejection";

class MarkerRejection {
  readonly secretField = "marker-instance-field";

  toString(): string {
    return "marker-instance-tostring";
  }
}

const NON_ERROR_REJECTIONS: ReadonlyArray<{
  label: string;
  reason: unknown;
  typeName: string;
  absent: readonly string[];
}> = [
  {
    label: "string",
    reason: "marker-string-reason",
    typeName: "string",
    absent: [
      "marker-string-reason",
      "captured with value",
      "captured as promise rejection with keys",
    ],
  },
  {
    label: "object",
    reason: { secretField: "marker-object-field" },
    typeName: "object",
    absent: [
      "marker-object-field",
      "secretField",
      "captured with value",
      "captured as promise rejection with keys",
    ],
  },
  {
    label: "class instance",
    reason: new MarkerRejection(),
    typeName: "object",
    absent: [
      "marker-instance-field",
      "marker-instance-tostring",
      "secretField",
      "captured with value",
      "captured as promise rejection with keys",
    ],
  },
  {
    label: "null",
    reason: null,
    typeName: "null",
    absent: ["captured with value", "captured as promise rejection with keys"],
  },
];

const REPORT = [
  WORDING,
  ...EMAILS.map(([raw]) => raw),
  ...CREDENTIALS.map(([raw]) => raw),
].join(" ");

const REPORT_MASKED = [
  WORDING,
  ...EMAILS.map(([, masked]) => masked),
  ...CREDENTIALS.map(([, masked]) => masked),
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
    expect(bearer).toBe("Authorization: Bearer <redacted> | next words");
    expect(bearer).not.toContain("abc");
    const setCookie = maskReportText("Set-Cookie: a=b; Path=/ then words");
    expect(setCookie).toBe("Set-Cookie: <redacted>");
    expect(setCookie).not.toContain("a=b");
    expect(maskReportText("The runtime failed while starting.")).toBe(
      "The runtime failed while starting.",
    );
    const firstPass = maskReportText(punctuation);
    const secondPass = maskReportText(firstPass);
    expect(firstPass).toContain("a1");
    expect(firstPass.endsWith(CUT_MARKER)).toBe(true);
    expect(secondPass).toBe(firstPass);
    expect(maskReportText(WORDING)).toBe(WORDING);
    expect(maskReportText(maskReportText(REPORT))).toBe(REPORT_MASKED);
    for (const [raw, masked] of [...EMAILS, ...CREDENTIALS]) {
      expect(maskReportText(raw)).toBe(masked);
      expect(maskReportText(masked)).toBe(masked);
    }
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
    // The cut marker lands where the password value was, and the next pass
    // reads that marker as the value, so the passphrase is gone.
    expect(masked.endsWith('{"password": <redacted>')).toBe(true);
    expect(masked).not.toContain("<cut>");
    expect(masked).not.toContain("horse");
    expect(masked).not.toContain("battery");
    expect(masked).not.toContain("staple");
    expect(masked).not.toContain("correct");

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

    const options = sentryInitOptions(phoneConfig(""), NETWORK, true);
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
      true,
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

  it("sends wording, ids, and the restored fields, and nothing past the bar", async () => {
    vi.resetModules();
    const sentry = await import("../src/sentry");
    const device = Promise.resolve(deviceInfo());
    const app = Promise.resolve(appInfo());
    useNativeReads(device, app);
    const sent: unknown[] = [];
    const options = sentry.sentryInitOptions(
      phoneConfig(RELEASE),
      () => ({
        send: (envelope) => {
          sent.push(envelope);
          return Promise.resolve({ statusCode: 200 });
        },
        flush: () => Promise.resolve(true),
      }),
      true,
    );
    if (options === null) throw new Error("expected options");
    init({
      ...options,
      dist: "dist-leaked",
      defaultIntegrations: false,
      integrations: [linkedErrorsIntegration(), httpContextIntegration()],
    });
    // The worker fatal is reported only when this client enrolled workers.
    addIntegration(webWorkerIntegration({ worker: [] }));
    sentry.attachBuildAndPhoneDetails(COMMIT);
    await Promise.all([device, app]);
    setUser({
      email: "ada@example.com",
      id: "user-42",
      ip_address: "203.0.113.9",
    });
    setExtra("note", { token: "extra-object-secret" });
    setTag("team", "team-outside");
    addBreadcrumb({
      category: "ui.click",
      message: "button.save",
      data: { selector: "button.save" },
    });
    addBreadcrumb({
      category: "console",
      level: "error",
      message: "console ada@example.com",
      data: {
        arguments: [
          "console ada@example.com",
          5000,
          true,
          { token: "object-field-secret" },
          ["array-item-secret"],
          null,
          new TypeError("boom"),
        ],
        "ada@example.com": "hidden-key",
      },
    });
    addBreadcrumb({
      category: "fetch",
      type: "http",
      data: {
        url: "https://authn.example/api/v3/auth/link/status?code=482915",
        method: "get",
        status_code: 500,
        body: "fetch-body-secret",
      },
    });
    addBreadcrumb({
      category: "xhr",
      type: "http",
      data: {
        url: "https://xhr.example/people/user-42",
        method: "POST",
        status_code: 204,
      },
    });
    addBreadcrumb({
      category: "navigation",
      data: {
        from: "https://authn.example/people/user-42",
        to: "https://server.example/teams/team-acme",
      },
    });
    const priorEventId = "ab".repeat(16);
    addBreadcrumb({
      category: "sentry.event",
      message: "earlier event",
      event_id: priorEventId,
    });
    const cause = new TypeError("cause boom");
    cause.stack = `TypeError: cause boom\n    at causeFn (${BUNDLE}:20:2)`;
    const error = new TypeError(REPORT);
    error.stack = `TypeError: ${REPORT}\n    at tick (${BUNDLE}:12:4)`;
    error.cause = cause;
    addEventProcessor((event) => {
      const values = event.exception?.values;
      if (values === undefined) return event;
      for (const value of values) {
        if (value.mechanism === undefined) continue;
        value.mechanism.data = { leak: "mech-data-secret" };
      }
      return event;
    });
    captureException(error, {
      tags: {
        correlationId: "corr-1",
        fingerprint: "fp-1",
        errorCode: "E_LOAD",
        operation: "open",
        causalProvider: "owner ada@example.com",
        team: "tag-should-drop",
      },
    });
    reportRuntimeWorkerFatal(
      "worker user 3f2b9c1e-1111-4a2b-9c3d-abcdefabcdef ada@example.com",
      null,
    );
    await flushed();

    const events = eventsFrom(sent);
    const ordinary = events.find((event) =>
      exceptionValues(event).some(
        (value) => fieldOf(value, "value") === REPORT_MASKED,
      ),
    );
    if (ordinary === undefined) throw new Error("expected the ordinary event");
    const ordinaryEnvelope = sent.find((envelope) =>
      eventsFrom([envelope]).includes(ordinary),
    );
    const ordinaryWire = wireOf(ordinaryEnvelope);
    const wire = sent.map((envelope) => wireOf(envelope)).join("\n");
    expect(wire).toContain(
      "worker user 3f2b9c1e-1111-4a2b-9c3d-abcdefabcdef <email>",
    );
    for (const secret of [
      "ada@example.com",
      "example.com",
      "example.invalid",
      "josé",
      "例え",
      "smith",
      "bob@",
      BEARER,
      "hunter2",
      "sk-live-secret",
      "482915",
      "object-field-secret",
      "array-item-secret",
      "extra-object-secret",
      "mech-data-secret",
      "fetch-body-secret",
      "hidden-key",
      "user-42",
      "team-acme",
      "team-outside",
      "tag-should-drop",
      "dist-leaked",
      "203.0.113.9",
      "/people/",
      "/teams/",
      DEVICE_NAME,
    ]) {
      expect(wire).not.toContain(secret);
    }

    const crumbs = breadcrumbsOf(ordinary);
    const click = crumbOf(crumbs, "ui.click");
    expect(fieldOf(click, "message")).toBeUndefined();
    expect(fieldOf(click, "data")).toBeUndefined();
    const consoleCrumb = crumbOf(crumbs, "console");
    expect(fieldOf(consoleCrumb, "message")).toBe("console <email>");
    expect(fieldOf(fieldOf(consoleCrumb, "data"), "arguments")).toEqual([
      "console <email>",
      "5000",
      "true",
      "[object]",
      "[array]",
      "[null]",
      "TypeError: boom",
    ]);
    expect(fieldOf(crumbOf(crumbs, "fetch"), "data")).toEqual({
      url: "https://authn.example",
      method: "GET",
      status_code: 500,
    });
    expect(fieldOf(crumbOf(crumbs, "xhr"), "data")).toEqual({
      url: "https://xhr.example",
      method: "POST",
      status_code: 204,
    });
    expect(fieldOf(crumbOf(crumbs, "navigation"), "data")).toEqual({
      from: "https://authn.example",
      to: "https://server.example",
    });
    const prior = crumbOf(crumbs, "sentry.event");
    expect(fieldOf(prior, "event_id")).toBe(priorEventId);
    expect(fieldOf(prior, "message")).toBe("earlier event");

    expect(fieldOf(ordinary, "release")).toBe(RELEASE);
    expect(fieldOf(ordinary, "environment")).toBe("production");
    expect(fieldOf(ordinary, "dist")).toBeUndefined();
    expect(fieldOf(fieldOf(ordinary, "tags"), "commit")).toBe(COMMIT);
    expect(fieldOf(ordinary, "tags")).toEqual({
      commit: COMMIT,
      correlationId: "corr-1",
      fingerprint: "fp-1",
      errorCode: "E_LOAD",
      operation: "open",
      causalProvider: "owner <email>",
    });
    expect(keysOf(fieldOf(ordinary, "contexts")).sort()).toEqual([
      "app",
      "browser",
      "device",
      "os",
      "trace",
    ]);
    const trace = fieldOf(fieldOf(ordinary, "contexts"), "trace");
    expect(fieldOf(trace, "trace_id")).toMatch(/^[0-9a-f]{32}$/u);
    expect(fieldOf(trace, "span_id")).toMatch(/^[0-9a-f]{16}$/u);
    expect(keysOf(trace).sort()).toEqual(["span_id", "trace_id"]);
    expect(fieldOf(ordinary, "sdk")).toEqual(phoneSdk());
    expect(fieldOf(ordinary, "user")).toBeUndefined();
    expect(fieldOf(ordinary, "extra")).toBeUndefined();
    expect(fieldOf(ordinary, "request")).toBeUndefined();
    expect(headerKeys(ordinaryWire)).not.toContain("dsn");
    expect(headerKeys(ordinaryWire)).not.toContain("trace");
    expect(fieldOf(headerOf(ordinaryWire), "sdk")).toEqual({
      name: "sentry.javascript.browser",
      version: SDK_VERSION,
    });

    const values = exceptionValues(ordinary);
    expect(values).toHaveLength(2);
    const caused = values.find(
      (value) => fieldOf(fieldOf(value, "mechanism"), "source") === "cause",
    );
    const parent = values.find(
      (value) => fieldOf(value, "value") === REPORT_MASKED,
    );
    const causeMechanism = fieldOf(caused, "mechanism");
    expect(fieldOf(causeMechanism, "type")).toBe("chained");
    expect(fieldOf(causeMechanism, "exception_id")).toBe(1);
    expect(fieldOf(causeMechanism, "parent_id")).toBe(0);
    expect(fieldOf(causeMechanism, "source")).toBe("cause");
    expect(fieldOf(causeMechanism, "data")).toBeUndefined();
    const parentMechanism = fieldOf(parent, "mechanism");
    expect(fieldOf(parentMechanism, "type")).toBe("generic");
    expect(fieldOf(parentMechanism, "exception_id")).toBe(0);
    expect(fieldOf(parentMechanism, "parent_id")).toBeUndefined();
    expect(fieldOf(parentMechanism, "source")).toBeUndefined();
    expect(fieldOf(parentMechanism, "data")).toBeUndefined();
    expect(framesOn(parent)).toEqual([
      {
        filename: BUNDLE,
        function: "tick",
        lineno: 12,
        colno: 4,
        in_app: true,
      },
    ]);
    expect(framesOn(caused)).toEqual([
      {
        filename: BUNDLE,
        function: "causeFn",
        lineno: 20,
        colno: 2,
        in_app: true,
      },
    ]);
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
      true,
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
    expect(fieldOf(event, "sdk")).toEqual(phoneSdk());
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
      "trace",
    ]);
    const trace = fieldOf(fieldOf(event, "contexts"), "trace");
    expect(fieldOf(trace, "trace_id")).toMatch(/^[0-9a-f]{32}$/u);
    expect(fieldOf(trace, "span_id")).toMatch(/^[0-9a-f]{16}$/u);
    expect(fieldOf(event, "user")).toBeUndefined();
    expect(fieldOf(event, "extra")).toBeUndefined();
    expect(fieldOf(event, "request")).toBeUndefined();
    expect(fieldOf(event, "fingerprint")).toBeUndefined();
  });

  it("sends only a drop count when a processor throws a bearer token", async () => {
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
    expect(wire).not.toContain(BEARER);
    expect(wire).not.toContain("the original");
    expect(eventsFrom(sent)).toEqual([]);
    expect(wire).toContain('"reason":"callback_error"');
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

  it("keeps an unhandled browser session update without the user id", async () => {
    const sent = startReleasedClient("production", "traycer-mobile@test");
    setUser({ id: "user-42" });
    startSession();
    captureEvent({
      exception: {
        values: [
          {
            value: "rejection",
            mechanism: { type: PAGE_REJECTION, handled: false },
          },
        ],
      },
    });
    await flushed();
    const session = sessionOf(sent);
    expect(fieldOf(session, "status")).toBe("unhandled");
    expect(fieldOf(session, "did")).toBeUndefined();
  });

  it("does not forward structured logs that bypass event scrubbing", async () => {
    const sent = startClient("production");
    logger.info(BEARER);
    await flushed();
    const wire = sent.map((envelope) => wireOf(envelope)).join("\n");
    expect(wire).not.toContain(BEARER);
    expect(wire).not.toContain('"type":"log"');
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
      {
        filename: BUNDLE,
        function: "tick",
        lineno: 12,
        colno: 4,
        in_app: true,
      },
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
    expect(wire).toContain('"function":"tick"');
    expect(wire).not.toContain("pageFn");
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
    expect(fieldOf(later, "sdk")).toEqual(phoneSdk());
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
        function: "secretFn",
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
        function: "secretFn",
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
      {
        filename,
        function: "secretFn",
        lineno: 21,
        colno: 4,
        in_app: true,
      },
    ]);
    expect(fieldOf(event, "debug_meta")).toBeUndefined();
    expect(wireOf(recorded)).not.toContain(DEBUG_ID);
  });

  it("masks an email in any script and keeps an at-name", async () => {
    const sent = startClient("production");
    captureException(
      new Error(
        "user@example.বাংলা @sentry/browser@10.70.0 @handle 用户@例子。公司",
      ),
    );
    await flushed();

    const wire = eventWire(sent);
    const value = fieldOf(exceptionOf(eventsFrom(sent)[0]), "value");
    expect(value).toBe("<email> @sentry/browser@10.70.0 @handle <email>");
    expect(wire).toContain("@sentry/browser@10.70.0");
    expect(wire).toContain("@handle");
    expect(wire).not.toContain("user@example.বাংলা");
    expect(wire).not.toContain("用户@例子。公司");
  });

  it("sends only the sdk name, version and infer_ip when a processor adds more", async () => {
    const sent = startClientWith([
      {
        name: "ForgeSdk",
        processEvent(event) {
          const sdk = event.sdk ?? {
            name: "sentry.javascript.browser",
            version: SDK_VERSION,
          };
          Reflect.set(sdk, "integrations", ["evil@example.com"]);
          Reflect.set(sdk, "packages", [
            { name: "https://user:pw@host/x", version: "1" },
          ]);
          event.sdk = sdk;
          return event;
        },
      },
    ]);
    captureException(new Error("sdk shape"));
    await flushed();

    const wire = eventWire(sent);
    const sdk = fieldOf(eventsFrom(sent)[0], "sdk");
    expect(sdk).toEqual(phoneSdk());
    expect(keysOf(sdk).sort()).toEqual(["name", "settings", "version"]);
    expect(wire).not.toContain("evil@example.com");
    expect(wire).not.toContain("user:pw");
    expect(wire).not.toContain("integrations");
    expect(wire).not.toContain("packages");
  });

  it.each(NON_ERROR_REJECTIONS)(
    "reports a non-Error $label rejection by its type only",
    async ({ reason, typeName, absent }) => {
      const sent = startClientWith([globalHandlersIntegration()]);
      rejectOnPage(reason);
      await flushed();

      const wire = eventWire(sent);
      const event = eventsFrom(sent)[0];
      const exception = exceptionOf(event);
      const mechanism = fieldOf(exception, "mechanism");
      expect(fieldOf(exception, "type")).toBe("UnhandledRejection");
      expect(fieldOf(exception, "value")).toBe(
        `Non-Error rejection: ${typeName}`,
      );
      expect(fieldOf(event, "message")).toBeUndefined();
      expect(fieldOf(mechanism, "type")).toBe(PAGE_REJECTION);
      expect(fieldOf(mechanism, "handled")).toBe(false);
      for (const secret of absent) {
        expect(wire).not.toContain(secret);
      }
    },
  );

  it("keeps an Error rejection's own type and wording", async () => {
    const sent = startClientWith([globalHandlersIntegration()]);
    rejectOnPage(new TypeError("n.getModifierState is not a function"));
    await flushed();

    const event = eventsFrom(sent)[0];
    const exception = exceptionOf(event);
    const mechanism = fieldOf(exception, "mechanism");
    expect(fieldOf(exception, "type")).toBe("TypeError");
    expect(fieldOf(exception, "value")).toBe(
      "n.getModifierState is not a function",
    );
    expect(fieldOf(mechanism, "type")).toBe(PAGE_REJECTION);
    expect(fieldOf(mechanism, "handled")).toBe(false);
  });

  it("keeps a gui-app log record's labels and an ordinary console line", async () => {
    const sent = startClientWith([consoleIntegration()]);
    const labels =
      '[traycer-gui] {"source":"gui-app","level":"error","message":"sync failed","fields":{"error":{"name":"TypeError","message":"boom happened"}}}';
    appLogger.error(
      "sync failed",
      {
        epicId: "e-1",
        secretField: "marker-field",
        nested: { deep: "marker-nested" },
      },
      new TypeError("boom happened"),
    );
    console.error("plain text 42 ids-abc");
    console.error("[traycer-gui] {not json");
    captureException(new Error("after the log"));
    await flushed();

    const wire = eventWire(sent);
    const crumbs = breadcrumbsOf(eventsFrom(sent)[0]);
    const logged = consoleMessage(crumbs, labels);
    const plain = consoleMessage(crumbs, "plain text 42 ids-abc");
    const broken = consoleMessage(crumbs, "[traycer-gui] {not json");
    expect(fieldOf(logged, "message")).toBe(labels);
    expect(fieldOf(fieldOf(logged, "data"), "arguments")).toEqual([labels]);
    expect(fieldOf(plain, "message")).toBe("plain text 42 ids-abc");
    expect(fieldOf(fieldOf(plain, "data"), "arguments")).toEqual([
      "plain text 42 ids-abc",
    ]);
    expect(fieldOf(broken, "message")).toBe("[traycer-gui] {not json");
    expect(fieldOf(fieldOf(broken, "data"), "arguments")).toEqual([
      "[traycer-gui] {not json",
    ]);
    expect(wire).not.toContain("marker-field");
    expect(wire).not.toContain("marker-nested");
    expect(wire).not.toContain("epicId");
    expect(wire).not.toContain("logger.ts");
    expect(wire).not.toContain("<path-");
  });

  it("keeps a computer's error text off the wire and its labels on", async () => {
    const sent = startClientWith([consoleIntegration()]);
    const failure = new HostRpcError({
      code: "RPC_ERROR",
      message: "could not open the secret plan for the launch",
      requestId: "req-77",
      method: "epic.get",
      fatalDetails: null,
    });
    appLogger.error("sync failed", { epicId: "e-1" }, failure);
    console.error("label for a bare error", failure);
    captureException(new Error("after the log"));
    await flushed();

    const crumbs = breadcrumbsOf(eventsFrom(sent)[0]);
    const logged =
      '[traycer-gui] {"source":"gui-app","level":"error","message":"sync failed","fields":{"error":{"name":"HostRpcError","code":"RPC_ERROR","method":"epic.get","requestId":"req-77"}}}';
    const bare =
      "label for a bare error HostRpcError: code=RPC_ERROR method=epic.get requestId=req-77";
    expect(
      fieldOf(fieldOf(consoleMessage(crumbs, logged), "data"), "arguments"),
    ).toEqual([logged]);
    expect(
      fieldOf(fieldOf(consoleMessage(crumbs, bare), "data"), "arguments"),
    ).toEqual([
      "label for a bare error",
      "HostRpcError: code=RPC_ERROR method=epic.get requestId=req-77",
    ]);
    expect(eventWire(sent)).not.toContain("secret plan");
  });

  it("sends a computer's error without its text", async () => {
    const sent = startClient("production");
    const failure = new HostRpcError({
      code: "RPC_ERROR",
      message: "could not open the secret plan for the launch",
      requestId: "req-77",
      method: "epic.get",
      fatalDetails: null,
    });
    captureException(failure);
    await flushed();

    expect(fieldOf(exceptionOf(eventsFrom(sent)[0]), "value")).toBe(
      `code=RPC_ERROR method=epic.get requestId=req-77 <${failure.message.length} chars>`,
    );
    expect(eventWire(sent)).not.toContain("secret plan");
  });

  it("keeps a computer's text out of what the worker makes of a failed call", async () => {
    const sent = startClientWith([consoleIntegration()]);
    const requester = new HostClient<typeof hostRpcRegistry>({
      registry: hostRpcRegistry,
      invalidator: { invalidateHostScope: () => undefined },
      messenger: new MockHostMessenger<typeof hostRpcRegistry>({
        registry: hostRpcRegistry,
        requestId: () => "req-77",
        handlers: {},
      }),
    });
    vi.spyOn(requester, "request").mockRejectedValue(
      new HostRpcError({
        code: "RPC_ERROR",
        message: "could not open the secret plan for the launch",
        requestId: "req-77",
        method: "epic.retryMigration",
        fatalDetails: null,
      }),
    );
    const outcome = await dispatchEpicLaneUnary(
      { epicId: "epic-1", requester: () => requester },
      { kind: "retry-migration" },
    );
    if (outcome.ok) throw new Error("expected the call to fail");

    // As the worker does with the reason it is handed.
    const failure = new Error(outcome.reason);
    console.warn("lane call failed", failure);
    captureException(failure);
    await flushed();

    const event = eventsFrom(sent)[0];
    expect(fieldOf(exceptionOf(event), "value")).toContain("code=RPC_ERROR");
    expect(JSON.stringify(crumbOf(breadcrumbsOf(event), "console"))).toContain(
      "code=RPC_ERROR",
    );
    expect(eventWire(sent)).not.toContain("secret plan");
  });

  it("masks a console line the same way at record time and on the wire", async () => {
    const punctuation = Array.from({ length: 1_400 }, () => "a1").join(" ");
    const options = sentryInitOptions(phoneConfig(""), NETWORK, true);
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

  it("keeps the canvas counts on a fatal captured before the queued render", async () => {
    const sent = startClientWith([webWorkerIntegration({ worker: [] })]);
    approveVisibleScreen({
      kind: "canvas",
      counts: { boards: 200, liveBoards: 3, inCanvasPage: true },
    });
    // The teardown queues this render, which withdraws the counts, and then
    // reports the fatal. Captured in place, the fatal still has both.
    const message = "deliberate test of a runtime worker fatal";
    queueMicrotask(() => {
      approveVisibleScreen({ kind: "canvas", counts: null });
    });
    reportRuntimeWorkerFatal(message, null);
    await flushed();

    const fatal = eventsFrom(sent).find(
      (event) => fieldOf(exceptionOf(event), "value") === message,
    );
    if (fatal === undefined) throw new Error("expected the fatal");
    expect(fieldOf(fieldOf(fatal, "tags"), "screen")).toBe("canvas");
    expect(fieldOf(fieldOf(fatal, "contexts"), "screen_details")).toEqual({
      boards: 200,
      live_boards: 3,
      canvas_page: true,
    });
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

function rejectOnPage(reason: unknown): void {
  const event = new Event("unhandledrejection");
  Object.defineProperty(event, "reason", { value: reason });
  Object.defineProperty(event, "promise", { value: Promise.resolve() });
  window.dispatchEvent(event);
}

function eventWire(envelopes: readonly unknown[]): string {
  const envelope = envelopes.find(
    (candidate) => eventsFrom([candidate]).length > 0,
  );
  if (envelope === undefined) throw new Error("expected an event envelope");
  return wireOf(envelope);
}

function consoleMessage(crumbs: readonly unknown[], message: string): unknown {
  const found = crumbs.find(
    (breadcrumb) => fieldOf(breadcrumb, "message") === message,
  );
  if (found === undefined) {
    const saw = crumbs
      .filter((breadcrumb) => fieldOf(breadcrumb, "category") === "console")
      .map((breadcrumb) => String(fieldOf(breadcrumb, "message")));
    throw new Error(
      `expected console message ${message}, saw ${saw.join(" | ")}`,
    );
  }
  return found;
}

function crumbOf(crumbs: readonly unknown[], category: string): unknown {
  const found = crumbs.find(
    (breadcrumb) => fieldOf(breadcrumb, "category") === category,
  );
  if (found === undefined) {
    throw new Error(`expected a ${category} breadcrumb`);
  }
  return found;
}

function exceptionValues(event: unknown): unknown[] {
  return arrayOf(fieldOf(fieldOf(event, "exception"), "values"));
}

function framesOn(exception: unknown): unknown[] {
  return arrayOf(fieldOf(fieldOf(exception, "stacktrace"), "frames"));
}

function phoneSdk(): {
  name: string;
  version: string;
  settings: { infer_ip: "never" };
} {
  return {
    name: "sentry.javascript.browser",
    version: SDK_VERSION,
    settings: { infer_ip: "never" },
  };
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
  const options = sentryInitOptions(
    config,
    () => ({
      send: (item) => {
        sent.push(item);
        return Promise.resolve({ statusCode: 200 });
      },
      flush: () => Promise.resolve(true),
    }),
    true,
  );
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
