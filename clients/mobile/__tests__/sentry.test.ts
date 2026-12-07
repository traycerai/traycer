import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AppInfo } from "@capacitor/app";
import type { DeviceInfo } from "@capacitor/device";
import {
  addBreadcrumb,
  addIntegration,
  captureException,
  flush,
  webWorkerIntegration,
  type Breadcrumb,
  type ErrorEvent,
} from "@sentry/browser";
import { scrubSentryEventInPlace } from "@traycer-clients/shared/platform/sentry-scrub";
import { reportRuntimeWorkerFatal } from "@/stores/epics/open-epic/runtime/worker/worker-error-reports";
import {
  attachBuildAndPhoneDetails,
  sentryInitOptions,
  type SentryBakedConfig,
} from "../src/sentry";
import {
  arrayOf,
  capturedEvent,
  eventsFrom,
  fieldOf,
  resetSentry,
  startClient,
} from "./sentry-test-support";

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
      expect(sentryInitOptions(config)).toBeNull();
    },
  );

  it("returns init options carrying the DSN and environment through unchanged", () => {
    const config: SentryBakedConfig = {
      sentryDsn: "https://example.ingest.sentry.io/1",
      environment: "staging",
    };

    const options = sentryInitOptions(config);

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

    const options = sentryInitOptions(config);

    expect(options).not.toBeNull();
    expect(options).not.toHaveProperty("release");
    expect(options).not.toHaveProperty("tracesSampleRate");
    expect(options).not.toHaveProperty("profilesSampleRate");
  });

  it("installs the shared scrub as its beforeSend hook", () => {
    const options = sentryInitOptions({
      sentryDsn: "https://example.ingest.sentry.io/1",
      environment: "production",
    });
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
    const options = sentryInitOptions({
      sentryDsn: "https://example.ingest.sentry.io/1",
      environment: "staging",
    });
    expect(options).not.toBeNull();
    const beforeBreadcrumb = options?.beforeBreadcrumb;
    expect(beforeBreadcrumb).toBeTypeOf("function");
    if (beforeBreadcrumb === undefined) return;
    // The origin is read first, the shared scrub appends `/`, and masking
    // reads the origin again, so the stored url is the bare origin.
    // The link-login sign-in code is in the query of the URL the SDK records.
    const breadcrumb: Breadcrumb = {
      category: "fetch",
      data: {
        method: "GET",
        url: "https://authn.test/api/v3/auth/link/status?code=ABCD-1234",
        status_code: 200,
      },
    };
    const kept = beforeBreadcrumb(breadcrumb, {});
    expect(kept).toBe(breadcrumb);
    expect(breadcrumb.data?.["url"]).toBe("https://authn.test");
    expect(JSON.stringify(kept)).not.toContain("/api/v3/auth/link/status");
  });

  it("redacts a non-string trail value and keeps a blob URL's origin", () => {
    const options = sentryInitOptions({
      sentryDsn: "https://example.ingest.sentry.io/1",
      environment: "staging",
    });
    expect(options).not.toBeNull();
    const beforeBreadcrumb = options?.beforeBreadcrumb;
    expect(beforeBreadcrumb).toBeTypeOf("function");
    if (beforeBreadcrumb === undefined) return;
    const breadcrumb: Breadcrumb = {
      category: "navigation",
      data: {
        url: "blob:https://authn.example/private-path",
        from: ["https://authn.example/private-path"],
        to: { href: "https://authn.example/private-path" },
      },
    };
    const kept = beforeBreadcrumb(breadcrumb, {});
    expect(kept).toBe(breadcrumb);
    expect(breadcrumb.data?.["url"]).toBe("https://authn.example");
    expect(breadcrumb.data?.["from"]).toBe("<redacted>");
    expect(breadcrumb.data?.["to"]).toBe("<redacted>");
    expect(JSON.stringify(kept)).not.toContain("private-path");
  });

  it("registers the transaction and span hooks even with no tracing", () => {
    const options = sentryInitOptions({
      sentryDsn: "https://example.ingest.sentry.io/1",
      environment: "dev",
    });
    expect(options?.beforeSendTransaction).toBeTypeOf("function");
    expect(options?.beforeSendSpan).toBeTypeOf("function");
  });

  it("does not mutate the config object passed in", () => {
    const config: SentryBakedConfig = Object.freeze({
      sentryDsn: "https://example.ingest.sentry.io/1",
      environment: "dev" as const,
    });

    expect(() => sentryInitOptions(config)).not.toThrow();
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

    const sent = startClient("staging");
    attachBuildAndPhoneDetails(COMMIT);
    await Promise.all([device, app]);
    const event = await capturedEvent(sent);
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

    const sent = startClient("staging");
    attachBuildAndPhoneDetails("");
    await Promise.allSettled([device, app]);
    const event = await capturedEvent(sent);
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

    const sent = startClient("staging");
    attachBuildAndPhoneDetails(COMMIT);
    await Promise.allSettled([device, app]);
    const event = await capturedEvent(sent);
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

    const sent = startClient("staging");
    attachBuildAndPhoneDetails(COMMIT);
    await app;
    const event = await capturedEvent(sent);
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

    const sent = startClient("staging");
    attachBuildAndPhoneDetails(COMMIT);
    await device;
    const event = await capturedEvent(sent);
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

    const sent = startClient("staging");
    attachBuildAndPhoneDetails(COMMIT);
    await Promise.allSettled([device, app]);
    const event = await capturedEvent(sent);
    const contexts = fieldOf(event, "contexts");

    expect(fieldOf(fieldOf(event, "tags"), "commit")).toBe(COMMIT);
    expect(fieldOf(contexts, "device")).toBeUndefined();
    expect(fieldOf(contexts, "os")).toBeUndefined();
    expect(fieldOf(contexts, "browser")).toBeUndefined();
    expect(fieldOf(contexts, "app")).toBeUndefined();
  });
});

const IDENTIFYING = [
  "ada@example.com",
  "550e8400-e29b-41d4-a716-446655440000",
  "env_01JH8Z3K4M5N6P7Q8R9S0T1V2W",
  "01ARZ3NDEKTSV4RRFFQ69G5FAV",
  "01arz3ndektsv4rrffq69g5fav",
  "7K3QD-M9X2P",
  "abcdefghijklmnopqrstuvwxyz0123456789ABCDEFG",
  "482915",
  "acct_x7Qk2",
  "see https://authn.example/people/user-42/profile",
].join(" ");

const MASKED =
  "<email> <id> <id> <id> <id> <id> <id> <id> <id> see https://authn.example";

const ORDINARY =
  'TypeError: Cannot read properties of undefined (reading "length")';

describe("identifying text in a phone report", () => {
  beforeEach(async () => {
    await resetSentry();
  });

  afterEach(async () => {
    await resetSentry();
  });

  it("masks each account-shaped token and leaves an ordinary error readable", () => {
    const options = sentryInitOptions({
      sentryDsn: "https://public@sentry.invalid/1",
      environment: "production",
    });
    const beforeSend = options?.beforeSend;
    const beforeBreadcrumb = options?.beforeBreadcrumb;
    if (beforeSend === undefined || beforeBreadcrumb === undefined) {
      throw new Error(
        "the phone's options have no beforeSend/beforeBreadcrumb",
      );
    }
    const event: ErrorEvent = {
      type: undefined,
      exception: { values: [{ value: IDENTIFYING }] },
    };
    expect(beforeSend(event, {})).toBe(event);
    expect(event.exception?.values?.[0]?.value).toBe(MASKED);
    const ordinary: ErrorEvent = {
      type: undefined,
      exception: { values: [{ value: ORDINARY }] },
    };
    expect(beforeSend(ordinary, {})).toBe(ordinary);
    expect(ordinary.exception?.values?.[0]?.value).toBe(ORDINARY);
    const breadcrumb: Breadcrumb = {
      category: "console",
      message: IDENTIFYING,
    };
    expect(beforeBreadcrumb(breadcrumb, {})?.message).toBe(MASKED);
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

  it("masks a page error, a worker fatal, and a console breadcrumb on the way out", async () => {
    const sent = startClient("production");
    addIntegration(webWorkerIntegration({ worker: [] }));
    addBreadcrumb({
      category: "console",
      level: "error",
      message: "sign-in failed for ada@example.com code 482915",
      data: {
        arguments: ["user env_01JH8Z3K4M5N6P7Q8R9S0T1V2W", "acct_x7Qk2"],
      },
    });
    captureException(new Error("page lost ada@example.com"));
    reportRuntimeWorkerFatal("worker lost acct_x7Qk2", null);
    const done = await flush(2_000);
    if (!done) throw new Error("Sentry client did not flush");

    const events = eventsFrom(sent);
    expect(events).toHaveLength(2);
    const serialized = JSON.stringify(events);
    expect(serialized).toContain("page lost <email>");
    expect(serialized).toContain("worker lost <id>");
    for (const identifying of [
      "ada@example.com",
      "acct_x7Qk2",
      "env_01JH8Z3K4M5N6P7Q8R9S0T1V2W",
      "482915",
    ]) {
      expect(serialized).not.toContain(identifying);
    }
    for (const event of events) {
      const crumb = arrayOf(fieldOf(event, "breadcrumbs")).find(
        (breadcrumb) => fieldOf(breadcrumb, "category") === "console",
      );
      expect(fieldOf(crumb, "message")).toBe(
        "sign-in failed for <email> code <id>",
      );
      expect(fieldOf(fieldOf(crumb, "data"), "arguments")).toEqual([
        "user <id>",
        "<id>",
      ]);
    }
  });
});
