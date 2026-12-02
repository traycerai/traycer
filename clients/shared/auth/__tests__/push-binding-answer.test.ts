import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  parseBindingAnswer,
  registerDevicePushTokenViaHttp,
  removeDevicePushTokenViaHttp,
  type BindingAnswer,
  type BindingEnvelope,
} from "../push-token-fetcher";

const AUTHN = "https://authn.example.test";
const BINDING: BindingEnvelope = {
  stamp: "stamp-bytes",
  signature: "signature-bytes",
  publicKey: null,
};
const ANSWER: BindingAnswer = {
  outcome: "applied",
  closedReason: null,
  incarnation: 3,
  bindingRevision: 8,
  prefRevision: 5,
};

function versionedAnswer(): Record<string, unknown> {
  return { v: 1, ...ANSWER };
}

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("parseBindingAnswer", () => {
  it("accepts versioned answers with null and string close reasons", () => {
    expect(parseBindingAnswer(versionedAnswer())).toEqual(ANSWER);
    expect(
      parseBindingAnswer({
        ...versionedAnswer(),
        outcome: "closed",
        closedReason: "legacy",
      }),
    ).toEqual({ ...ANSWER, outcome: "closed", closedReason: "legacy" });
  });

  it.each([
    ["unknown version", { ...versionedAnswer(), v: 2 }],
    ["unknown outcome", { ...versionedAnswer(), outcome: "future-outcome" }],
    ["string closed reason", { ...versionedAnswer(), closedReason: 4 }],
    ["fractional incarnation", { ...versionedAnswer(), incarnation: 1.5 }],
    [
      "negative binding revision",
      { ...versionedAnswer(), bindingRevision: -1 },
    ],
    [
      "unsafe preference revision",
      { ...versionedAnswer(), prefRevision: Number.MAX_SAFE_INTEGER + 1 },
    ],
  ])("rejects %s", (_label, body) => {
    expect(parseBindingAnswer(body)).toBeNull();
  });
});

describe("stamped push-token fetches", () => {
  it("returns a parsed answer from a stamped 2xx", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn<typeof fetch>(
        async () =>
          new Response(JSON.stringify(versionedAnswer()), { status: 200 }),
      ),
    );

    await expect(
      registerDevicePushTokenViaHttp(AUTHN, "bearer", {
        token: "device-token",
        platform: "ios",
        environment: "production",
        mutedSeverities: [],
        binding: BINDING,
      }),
    ).resolves.toEqual({ kind: "ok", answer: ANSWER });
  });

  it("keeps an old authn 2xx as ok without an answer", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn<typeof fetch>(
        async () =>
          new Response(JSON.stringify({ legacy: true }), { status: 200 }),
      ),
    );

    await expect(
      registerDevicePushTokenViaHttp(AUTHN, "bearer", {
        token: "device-token",
        platform: "ios",
        environment: "production",
        mutedSeverities: [],
        binding: BINDING,
      }),
    ).resolves.toEqual({ kind: "ok" });
  });

  it("does not read the body of an unstamped 2xx", async () => {
    let bodyReads = 0;
    const fetchMock = vi.fn<typeof fetch>(async () => {
      const response = new Response("{}", { status: 200 });
      Object.defineProperty(response, "json", {
        value: async () => {
          bodyReads += 1;
          return versionedAnswer();
        },
      });
      return response;
    });
    vi.stubGlobal("fetch", fetchMock);

    await expect(
      removeDevicePushTokenViaHttp(AUTHN, "bearer", "device-token", null),
    ).resolves.toEqual({ kind: "ok" });
    expect(bodyReads).toBe(0);
  });

  it("treats a stamped answer body that misses the deadline as a network error", async () => {
    const fetchMock = vi.fn<typeof fetch>(async () => {
      const response = new Response("{}", { status: 200 });
      Object.defineProperty(response, "json", {
        value: () => new Promise<unknown>(() => undefined),
      });
      return response;
    });
    vi.stubGlobal("fetch", fetchMock);

    const pending = registerDevicePushTokenViaHttp(AUTHN, "bearer", {
      token: "device-token",
      platform: "ios",
      environment: "production",
      mutedSeverities: [],
      binding: BINDING,
    });
    await vi.advanceTimersByTimeAsync(10_000);

    await expect(pending).resolves.toEqual({ kind: "network-error" });
  });

  it("includes binding only when supplied on register", async () => {
    const fetchMock = vi.fn<typeof fetch>(
      async () => new Response("{}", { status: 200 }),
    );
    vi.stubGlobal("fetch", fetchMock);

    await registerDevicePushTokenViaHttp(AUTHN, "bearer", {
      token: "device-token",
      platform: "ios",
      environment: "production",
      mutedSeverities: [],
    });
    await registerDevicePushTokenViaHttp(AUTHN, "bearer", {
      token: "device-token",
      platform: "ios",
      environment: "production",
      mutedSeverities: [],
      binding: BINDING,
    });

    expect(
      JSON.parse(String(fetchMock.mock.calls[0][1]?.body)),
    ).not.toHaveProperty("binding");
    expect(JSON.parse(String(fetchMock.mock.calls[1][1]?.body))).toMatchObject({
      binding: BINDING,
    });
  });

  it("includes binding only when supplied on remove", async () => {
    const fetchMock = vi.fn<typeof fetch>(
      async () => new Response("{}", { status: 200 }),
    );
    vi.stubGlobal("fetch", fetchMock);

    await removeDevicePushTokenViaHttp(AUTHN, "bearer", "device-token", null);
    await removeDevicePushTokenViaHttp(
      AUTHN,
      "bearer",
      "device-token",
      BINDING,
    );

    expect(
      JSON.parse(String(fetchMock.mock.calls[0][1]?.body)),
    ).not.toHaveProperty("binding");
    expect(JSON.parse(String(fetchMock.mock.calls[1][1]?.body))).toMatchObject({
      binding: BINDING,
    });
  });
});
