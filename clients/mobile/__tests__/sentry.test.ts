import { beforeEach, describe, expect, it, vi } from "vitest";
import type { AppInfo } from "@capacitor/app";
import type { DeviceInfo } from "@capacitor/device";
import {
  captureException,
  close,
  flush,
  getCurrentScope,
  getGlobalScope,
  getIsolationScope,
  init,
  type Breadcrumb,
  type ErrorEvent,
} from "@sentry/browser";
import {
  attachDeviceContexts,
  sentryInitOptions,
  type SentryBakedConfig,
} from "../src/sentry";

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

const DSN = "https://public@sentry.invalid/1";
const COMMIT = "9e22d16369e50665faa2bc7fc3c3caf25513046a";
const DEVICE_NAME = "PERSONAL-PHONE-NAME";
const APP_DISPLAY_NAME = "APP-DISPLAY-NAME";
const MEM_USED = 8675309;

function fieldOf(value: unknown, key: string): unknown {
  if (value === null || typeof value !== "object") {
    return undefined;
  }
  return Reflect.get(value, key);
}

function arrayOf(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

function eventFrom(envelopes: readonly unknown[]): unknown {
  for (const envelope of envelopes) {
    for (const item of arrayOf(arrayOf(envelope)[1])) {
      const pair = arrayOf(item);
      if (fieldOf(pair[0], "type") === "event") {
        return pair[1];
      }
    }
  }
  return undefined;
}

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

function bakedConfig(buildCommit: string): SentryBakedConfig {
  return {
    sentryDsn: DSN,
    environment: "staging",
    buildCommit,
  };
}

/**
 * The shell's options, sent through the real browser SDK. `integrations: []`
 * keeps the SDK's own device/os/browser contexts out, so the contexts on the
 * envelope are the ones `attachDeviceContexts` set.
 */
function startClient(buildCommit: string): unknown[] {
  const options = sentryInitOptions(bakedConfig(buildCommit));
  if (options === null) {
    throw new Error("sentryInitOptions returned null for a configured DSN");
  }
  const sent: unknown[] = [];
  init({
    ...options,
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

async function capturedEvent(sent: readonly unknown[]): Promise<unknown> {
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

async function resetSentry(): Promise<void> {
  await close(2_000);
  getGlobalScope().clear();
  getIsolationScope().clear();
  getCurrentScope().clear();
  nativeMocks.deviceGetInfo.mockReset();
  nativeMocks.appGetInfo.mockReset();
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
        buildCommit: "",
      };
      expect(sentryInitOptions(config)).toBeNull();
    },
  );

  it("returns init options carrying the DSN and environment through unchanged", () => {
    const config: SentryBakedConfig = {
      sentryDsn: "https://example.ingest.sentry.io/1",
      buildCommit: "",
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
      buildCommit: "",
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
      buildCommit: "",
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

  it("reduces a fetch breadcrumb URL to origin and path at record time", () => {
    const options = sentryInitOptions({
      sentryDsn: "https://example.ingest.sentry.io/1",
      buildCommit: "",
      environment: "staging",
    });
    expect(options).not.toBeNull();
    const beforeBreadcrumb = options?.beforeBreadcrumb;
    expect(beforeBreadcrumb).toBeTypeOf("function");
    if (beforeBreadcrumb === undefined) return;
    // The link-login sign-in code travels in a query string; the browser SDK
    // records the full fetch URL. The hook must drop the query.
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
    expect(breadcrumb.data?.["url"]).toBe(
      "https://authn.test/api/v3/auth/link/status",
    );
  });

  it("registers the transaction and span hooks even with no tracing", () => {
    const options = sentryInitOptions({
      sentryDsn: "https://example.ingest.sentry.io/1",
      buildCommit: "",
      environment: "dev",
    });
    expect(options?.beforeSendTransaction).toBeTypeOf("function");
    expect(options?.beforeSendSpan).toBeTypeOf("function");
  });

  it("does not mutate the config object passed in", () => {
    const config: SentryBakedConfig = Object.freeze({
      sentryDsn: "https://example.ingest.sentry.io/1",
      buildCommit: "",
      environment: "dev" as const,
    });

    expect(() => sentryInitOptions(config)).not.toThrow();
  });

  it("omits initialScope when the build commit is empty", () => {
    const options = sentryInitOptions({
      sentryDsn: "https://example.ingest.sentry.io/1",
      buildCommit: "",
      environment: "production",
    });

    expect(options).not.toBeNull();
    expect(options).not.toHaveProperty("initialScope");
  });
});

describe("phone details on a captured crash", () => {
  beforeEach(async () => {
    await resetSentry();
  });

  it("tags the commit and sends the phone contexts, not the device name", async () => {
    nativeMocks.deviceGetInfo.mockResolvedValue(deviceInfo());
    nativeMocks.appGetInfo.mockResolvedValue(appInfo());

    const sent = startClient(COMMIT);
    await attachDeviceContexts();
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
    expect(fieldOf(contexts, "app")).toEqual({
      app_identifier: "ai.traycer.app.ios",
      app_version: "1.5.7",
      app_build: "42",
    });

    // Both plugins return a name, and the device payload also carries the
    // process's memory. A spread of either getInfo() would put them on the
    // event.
    const serialized = JSON.stringify(event);
    expect(serialized).not.toContain(DEVICE_NAME);
    expect(serialized).not.toContain(APP_DISPLAY_NAME);
    expect(serialized).not.toContain(String(MEM_USED));
    expect(serialized).not.toContain("memUsed");
  });

  it("keeps the app context when the device call fails", async () => {
    nativeMocks.deviceGetInfo.mockRejectedValue(
      new Error("device unavailable"),
    );
    nativeMocks.appGetInfo.mockResolvedValue(appInfo());

    const sent = startClient("");
    await expect(attachDeviceContexts()).resolves.toBeUndefined();
    const event = await capturedEvent(sent);
    const contexts = fieldOf(event, "contexts");

    expect(fieldOf(contexts, "app")).toEqual({
      app_identifier: "ai.traycer.app.ios",
      app_version: "1.5.7",
      app_build: "42",
    });
    expect(fieldOf(contexts, "device")).toBeUndefined();
    expect(fieldOf(contexts, "os")).toBeUndefined();
    expect(fieldOf(contexts, "browser")).toBeUndefined();
    expect(fieldOf(fieldOf(event, "tags"), "commit")).toBeUndefined();
  });

  it("resolves without phone contexts when both native calls fail", async () => {
    nativeMocks.deviceGetInfo.mockRejectedValue(
      new Error("device unavailable"),
    );
    nativeMocks.appGetInfo.mockRejectedValue(new Error("app unavailable"));

    const sent = startClient(COMMIT);
    await expect(attachDeviceContexts()).resolves.toBeUndefined();
    const event = await capturedEvent(sent);
    const contexts = fieldOf(event, "contexts");

    expect(fieldOf(fieldOf(event, "tags"), "commit")).toBe(COMMIT);
    expect(fieldOf(contexts, "device")).toBeUndefined();
    expect(fieldOf(contexts, "os")).toBeUndefined();
    expect(fieldOf(contexts, "browser")).toBeUndefined();
    expect(fieldOf(contexts, "app")).toBeUndefined();
  });
});
