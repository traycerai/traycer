import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createOpaqueRedirectResponse } from "../../test-fixtures/opaque-redirect";
import {
  claimWhatsNewViaHttp,
  listUserSessionsViaHttp,
  mintHostCredentialViaHttp,
  requestStepUpChallengeViaHttp,
  revokeAllSessionsViaHttp,
  revokeUserSessionViaHttp,
  toRetainedStepUpVerifyResult,
  verifyStepUpChallengeViaHttp,
  signOutSessionViaHttp,
} from "../devices-sessions-fetcher";
import {
  removeNativeAbortHelpers,
  signalOfLastFetch,
  stubHangingFetch,
} from "./no-native-abort-helpers";

const AUTHN = "https://authn.example.test";

function sessionListBody() {
  return {
    sessions: [
      {
        familyId: "family-1",
        clientKind: "desktop",
        displayLabel: "Traycer on Mac",
        platform: "macOS",
        appVersion: "1.2.3",
        location: "Ahmedabad, Gujarat, IN",
        createdAt: "2026-07-01T00:00:00.000Z",
        lastSeenAt: "2026-07-08T00:00:00.000Z",
        revoked: false,
        revokedAt: null,
        revokedBy: null,
        current: true,
      },
    ],
  };
}

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("claimWhatsNewViaHttp", () => {
  const CLAIM = { show: true, earlierUse: "computer" };

  it("asks for the release with the person's bearer", async () => {
    const fetchMock = vi.fn(
      async (_url: string, _init: RequestInit | undefined) =>
        jsonResponse(200, CLAIM),
    );
    vi.stubGlobal("fetch", fetchMock);

    await expect(
      claimWhatsNewViaHttp(AUTHN, "jwt-abc", "2.0"),
    ).resolves.toEqual({ kind: "ok", response: CLAIM });
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe("https://authn.example.test/api/v3/user/whats-new");
    expect(init?.method).toBe("POST");
    expect(init?.body).toBe(JSON.stringify({ release: "2.0" }));
    expect(new Headers(init?.headers).get("authorization")).toBe(
      "Bearer jwt-abc",
    );
  });

  it.each([
    [401, {}, "unauthorized"],
    // A server from before the route.
    [404, {}, "network-error"],
    [200, { show: "yes" }, "network-error"],
  ] as const)("answers a %i of %o as %s", async (status, body, kind) => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => jsonResponse(status, body)),
    );
    await expect(
      claimWhatsNewViaHttp(AUTHN, "jwt-abc", "2.0"),
    ).resolves.toEqual({ kind });
  });
});

describe("devices/sessions authn fetcher", () => {
  it("GETs /api/v3/user/sessions with the user bearer and parses the session list", async () => {
    // Typed args (not `vi.fn(async () => …)`) so `mock.calls[0]` is a real
    // [url, init] tuple rather than `[]` — the assertions below read both.
    const fetchMock = vi.fn(
      async (_url: string, _init: RequestInit | undefined) =>
        jsonResponse(200, sessionListBody()),
    );
    vi.stubGlobal("fetch", fetchMock);

    const result = await listUserSessionsViaHttp(AUTHN, "jwt-abc", null);

    expect(result.kind).toBe("ok");
    if (result.kind === "ok") {
      expect(result.response.sessions[0]?.familyId).toBe("family-1");
    }
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe(
      "https://authn.example.test/api/v3/user/sessions?include=sandbox,setUpBy",
    );
    expect(init?.method).toBe("GET");
    expect((init?.headers as Record<string, string>).Authorization).toBe(
      "Bearer jwt-abc",
    );
  });

  it("aborts the session-list request when the reader's signal aborts", async () => {
    // The in-process shells (browser/dev) own this request, so a cancelled
    // read must abort the real fetch rather than just discard its reply. The
    // per-call timeout has to survive alongside it.
    const fetchMock = vi.fn(
      async (_url: string, init: RequestInit | undefined) => {
        await new Promise<void>((resolve, reject) => {
          init?.signal?.addEventListener("abort", () => {
            reject(init.signal?.reason);
          });
        });
        return jsonResponse(200, sessionListBody());
      },
    );
    vi.stubGlobal("fetch", fetchMock);

    const controller = new AbortController();
    const pending = listUserSessionsViaHttp(
      AUTHN,
      "jwt-abc",
      controller.signal,
    );
    const [, init] = fetchMock.mock.calls[0] ?? [];
    expect(init?.signal?.aborted).toBe(false);

    controller.abort();

    expect(init?.signal?.aborted).toBe(true);
    // An abort is indistinguishable from any other transport failure here; the
    // only caller re-checks its own signal before reading this result.
    await expect(pending).resolves.toEqual({ kind: "network-error" });
  });

  it("still sends the request and aborts it with the reader's signal on a WebView without AbortSignal.any", async () => {
    // `AbortSignal.any` is Chromium 116 / iOS 17.4; older WebViews threw a
    // TypeError out of the call and the session list never loaded (#2308).
    const nativeAny = Object.getOwnPropertyDescriptor(AbortSignal, "any");
    Object.defineProperty(AbortSignal, "any", {
      value: undefined,
      writable: true,
      configurable: true,
    });
    try {
      const fetchMock = vi.fn(
        async (_url: string, init: RequestInit | undefined) => {
          await new Promise<void>((_resolve, reject) => {
            init?.signal?.addEventListener("abort", () => {
              reject(init.signal?.reason);
            });
          });
          return jsonResponse(200, sessionListBody());
        },
      );
      vi.stubGlobal("fetch", fetchMock);

      const controller = new AbortController();
      const pending = listUserSessionsViaHttp(
        AUTHN,
        "jwt-abc",
        controller.signal,
      );
      const [, init] = fetchMock.mock.calls[0] ?? [];
      expect(init?.signal?.aborted).toBe(false);

      controller.abort();

      expect(init?.signal?.aborted).toBe(true);
      await expect(pending).resolves.toEqual({ kind: "network-error" });
    } finally {
      if (nativeAny === undefined) {
        Reflect.deleteProperty(AbortSignal, "any");
      } else {
        Object.defineProperty(AbortSignal, "any", nativeAny);
      }
    }
  });

  it("maps per-session 401 step_up_required to step-up-required", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => jsonResponse(401, { reason: "step_up_required" })),
    );

    const result = await revokeUserSessionViaHttp(AUTHN, "jwt", "family-1");

    expect(result.kind).toBe("step-up-required");
  });

  it.each([
    [
      "a sandbox's session refusal",
      { statusCode: 409, code: "sandbox_session", hostId: "host-1" },
      { kind: "sandbox", hostId: "host-1" },
    ],
    [
      "any other 409",
      { statusCode: 409, code: "revision_conflict" },
      { kind: "network-error" },
    ],
  ])("maps %s to a session revoke's result", async (_name, body, expected) => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => jsonResponse(409, body)),
    );

    await expect(
      revokeUserSessionViaHttp(AUTHN, "jwt-abc", "family-1"),
    ).resolves.toEqual(expected);
  });

  it("maps global revoke 401 step_up_required to step-up-required", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => jsonResponse(401, { reason: "step_up_required" })),
    );

    const result = await revokeAllSessionsViaHttp(AUTHN, "jwt");

    expect(result.kind).toBe("step-up-required");
  });

  it("sends an empty JSON object on a session revoke's DELETE and on a revoke of every session", async () => {
    const fetchMock = vi.fn<typeof fetch>(async () => jsonResponse(200, {}));
    vi.stubGlobal("fetch", fetchMock);

    await revokeUserSessionViaHttp(AUTHN, "jwt", "family-1");
    await revokeAllSessionsViaHttp(AUTHN, "jwt");

    expect(fetchMock).toHaveBeenCalledTimes(2);
    const revokeInit = fetchMock.mock.calls[0]?.[1];
    const revokeAllInit = fetchMock.mock.calls[1]?.[1];
    expect(fetchMock.mock.calls[0]?.[0]).toBe(
      "https://authn.example.test/api/v3/user/sessions/family-1",
    );
    expect(revokeInit?.method).toBe("DELETE");
    expect(revokeInit?.body).toBe("{}");
    const revokeHeaders = new Headers(revokeInit?.headers);
    expect(revokeHeaders.get("Content-Type")).toBe("application/json");
    expect(revokeHeaders.get("Authorization")).toBe("Bearer jwt");
    expect(revokeHeaders.get("Accept")).toBe("application/json");
    expect(revokeAllInit?.method).toBe("POST");
    expect(revokeAllInit?.body).toBe("{}");
    expect(new Headers(revokeAllInit?.headers).get("Content-Type")).toBe(
      "application/json",
    );
  });

  it("maps invalid OTP verify responses to invalid", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => jsonResponse(400, { error: "invalid code" })),
    );

    const result = await verifyStepUpChallengeViaHttp(AUTHN, "jwt", "123456");

    expect(result.kind).toBe("invalid");
  });

  it.each([
    {
      name: "the step-up challenge",
      send: () => requestStepUpChallengeViaHttp(AUTHN, "jwt"),
    },
    {
      name: "the step-up verify",
      send: () => verifyStepUpChallengeViaHttp(AUTHN, "jwt", "123456"),
    },
  ])("maps a 429 on $name to too-many-requests", async ({ send }) => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => jsonResponse(429, {})),
    );

    await expect(send()).resolves.toEqual({ kind: "too-many-requests" });
  });

  it("fails closed on a contract-violating verify success body", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => jsonResponse(200, { access_token: "step-up" })),
    );

    const result = await verifyStepUpChallengeViaHttp(AUTHN, "jwt", "123456");

    expect(result.kind).toBe("network-error");
  });

  it("strips the raw step-up bearer from retained verify results", () => {
    expect(
      toRetainedStepUpVerifyResult({
        kind: "ok",
        response: {
          access_token: "step-up-secret",
          token_type: "Bearer",
          expires_in: 900,
        },
      }),
    ).toEqual({
      kind: "ok",
      response: { expires_in: 900 },
    });
  });

  it.each([true, false])(
    "sends the sign-out with keepalive %s when asked",
    async (keepalive) => {
      const fetchMock = vi.fn<typeof fetch>(async () => jsonResponse(200, {}));
      vi.stubGlobal("fetch", fetchMock);

      await signOutSessionViaHttp(
        "https://authn.example",
        "refresh-token",
        keepalive,
      );

      expect(fetchMock.mock.calls[0]?.[1]?.keepalive).toBe(keepalive);
    },
  );

  describe("mintHostCredentialViaHttp", () => {
    const request = {
      hostId: "host-abc",
      hostLabel: "Mac",
      platform: null,
    };

    const okBody = {
      token: "host-access-jws",
      refreshToken: "host-refresh-jwe",
      familyId: "family-host-1",
      hostId: "host-abc",
      expiresIn: 900,
      provisionedAt: "2026-07-08T12:00:00.123Z",
    };

    it("POSTs /api/v3/hosts/token and parses a provisioned response", async () => {
      const fetchMock = vi.fn(
        async (_url: string, _init: RequestInit | undefined) =>
          jsonResponse(200, okBody),
      );
      vi.stubGlobal("fetch", fetchMock);

      const result = await mintHostCredentialViaHttp(
        AUTHN,
        "step-up-jwt",
        request,
        null,
      );

      expect(result).toEqual({ kind: "ok", response: okBody });
      const [url, init] = fetchMock.mock.calls[0];
      expect(url).toBe("https://authn.example.test/api/v3/hosts/token");
      expect(init?.method).toBe("POST");
      expect((init?.headers as Record<string, string>).Authorization).toBe(
        "Bearer step-up-jwt",
      );
      expect(JSON.parse(String(init?.body))).toEqual(request);
    });

    it("maps 409 to superseded so the caller retries WITHOUT handoff", async () => {
      // 409 means another client won the race and its credential is already on
      // the way. Returning a body (or ok) would hand the host a retired row.
      vi.stubGlobal(
        "fetch",
        vi.fn(async () => jsonResponse(409, { error: "superseded" })),
      );

      const result = await mintHostCredentialViaHttp(
        AUTHN,
        "jwt",
        request,
        null,
      );

      expect(result).toEqual({ kind: "superseded" });
    });

    it("maps 401 step_up_required to step-up-required", async () => {
      vi.stubGlobal(
        "fetch",
        vi.fn(async () => jsonResponse(401, { reason: "step_up_required" })),
      );

      const result = await mintHostCredentialViaHttp(
        AUTHN,
        "jwt",
        request,
        null,
      );

      expect(result).toEqual({ kind: "step-up-required" });
    });

    it("fails closed when provisionedAt is unparseable (network-error, not ok)", async () => {
      vi.stubGlobal(
        "fetch",
        vi.fn(async () =>
          jsonResponse(200, {
            ...okBody,
            provisionedAt: "yesterday-ish",
          }),
        ),
      );

      const result = await mintHostCredentialViaHttp(
        AUTHN,
        "jwt",
        request,
        null,
      );

      expect(result).toEqual({ kind: "network-error" });
    });

    it("maps 400 to rejected (unmintable hostId)", async () => {
      vi.stubGlobal(
        "fetch",
        vi.fn(async () => jsonResponse(400, { error: "invalid hostId" })),
      );

      const result = await mintHostCredentialViaHttp(
        AUTHN,
        "jwt",
        request,
        null,
      );

      expect(result).toEqual({ kind: "rejected" });
    });
  });
});

describe("devices/sessions authn fetcher on a WebView without AbortSignal.timeout or AbortSignal.any (iOS 15.5)", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    removeNativeAbortHelpers();
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it("still makes the session-list request and parses a 200 JSON body", async () => {
    const fetchMock = vi.fn<typeof fetch>(async () =>
      jsonResponse(200, sessionListBody()),
    );
    vi.stubGlobal("fetch", fetchMock);

    const result = await listUserSessionsViaHttp(AUTHN, "jwt-abc", null);

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(result.kind).toBe("ok");
    if (result.kind === "ok") {
      expect(result.response.sessions[0]?.familyId).toBe("family-1");
    }
  });

  it("still reads a 401 step_up_required reason out of the buffered response", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn<typeof fetch>(async () =>
        jsonResponse(401, { reason: "step_up_required" }),
      ),
    );

    const result = await revokeUserSessionViaHttp(AUTHN, "jwt", "family-1");

    expect(result.kind).toBe("step-up-required");
  });

  it("handles a 204 without throwing: it has no body to parse, so it reads as a failed request, as before", async () => {
    const fetchMock = vi.fn<typeof fetch>(
      async () => new Response(null, { status: 204 }),
    );
    vi.stubGlobal("fetch", fetchMock);

    const result = await revokeUserSessionViaHttp(AUTHN, "jwt", "family-1");

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(result).toEqual({ kind: "network-error" });
  });

  it("maps an empty-bodied 404 to not-found", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn<typeof fetch>(async () => new Response("", { status: 404 })),
    );

    const result = await revokeUserSessionViaHttp(AUTHN, "jwt", "family-1");

    expect(result.kind).toBe("not-found");
  });

  it("aborts a request that never answers once its 10 s timeout passes, and resolves to network-error", async () => {
    const fetchMock = stubHangingFetch();

    const pending = revokeAllSessionsViaHttp(AUTHN, "jwt");
    const signal = signalOfLastFetch(fetchMock);
    await vi.advanceTimersByTimeAsync(9_999);
    expect(signal.aborted).toBe(false);

    await vi.advanceTimersByTimeAsync(1);

    expect(signal.aborted).toBe(true);
    expect(await pending).toEqual({ kind: "network-error" });
  });

  it("aborts the session-list request when the reader's signal aborts, well before the timeout", async () => {
    const fetchMock = stubHangingFetch();
    const controller = new AbortController();

    const pending = listUserSessionsViaHttp(
      AUTHN,
      "jwt-abc",
      controller.signal,
    );
    const signal = signalOfLastFetch(fetchMock);
    expect(signal.aborted).toBe(false);

    controller.abort();

    expect(signal.aborted).toBe(true);
    expect(await pending).toEqual({ kind: "network-error" });
  });

  it("leaves no timer behind once a response has been buffered", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn<typeof fetch>(async () => jsonResponse(200, sessionListBody())),
    );

    await listUserSessionsViaHttp(AUTHN, "jwt-abc", null);

    expect(vi.getTimerCount()).toBe(0);
  });
});

describe("devices/sessions authn fetcher on a fetch that ignores its signal", () => {
  // DEVICES_SESSIONS_FETCH_TIMEOUT_MS
  const FETCH_TIMEOUT_MS = 10_000;

  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("settles a revoke at the deadline as a network error when the request never completes", async () => {
    // Like CapacitorHttp's patched fetch: the signal is dropped, so only the
    // deadline can settle the request.
    vi.stubGlobal(
      "fetch",
      vi.fn<typeof fetch>(() => new Promise<Response>(() => undefined)),
    );
    let settled = false;

    const pending = revokeAllSessionsViaHttp(AUTHN, "jwt");
    void pending.then(() => {
      settled = true;
    });

    await vi.advanceTimersByTimeAsync(FETCH_TIMEOUT_MS - 1);
    expect(settled).toBe(false);

    await vi.advanceTimersByTimeAsync(1);
    expect(settled).toBe(true);
    expect(await pending).toEqual({ kind: "network-error" });
  });

  it("settles a revoke whose 200 body never arrives at the deadline as a network error", async () => {
    const response = new Response(null, { status: 200 });
    const text = vi
      .spyOn(response, "text")
      .mockImplementation(() => new Promise<string>(() => undefined));
    vi.stubGlobal(
      "fetch",
      vi.fn<typeof fetch>(async () => response),
    );
    let settled = false;

    const pending = revokeAllSessionsViaHttp(AUTHN, "jwt");
    void pending.then(() => {
      settled = true;
    });

    await vi.advanceTimersByTimeAsync(FETCH_TIMEOUT_MS - 1);
    expect(text).toHaveBeenCalledTimes(1);
    expect(settled).toBe(false);

    await vi.advanceTimersByTimeAsync(1);
    expect(settled).toBe(true);
    expect(await pending).toEqual({ kind: "network-error" });
  });
});

describe("a redirect answered to a devices and sessions request", () => {
  const redirects = [
    {
      name: "a 307 with a Location",
      answer: (body: unknown) =>
        new Response(JSON.stringify(body), {
          status: 307,
          headers: { location: "https://elsewhere.test/collect" },
        }),
    },
    {
      name: "a browser's opaque redirect",
      answer: () => createOpaqueRedirectResponse(),
    },
  ];

  it.each(redirects)(
    "reads $name on the session list as a network error, with the bearer sent once and never followed",
    async ({ answer }) => {
      const fetchMock = vi.fn(
        async (_url: string, _init: RequestInit | undefined) =>
          answer(sessionListBody()),
      );
      vi.stubGlobal("fetch", fetchMock);

      const result = await listUserSessionsViaHttp(AUTHN, "jwt-abc", null);

      expect(result).toEqual({ kind: "network-error" });
      expect(fetchMock).toHaveBeenCalledTimes(1);
      const [, init] = fetchMock.mock.calls[0];
      expect(init?.redirect).toBe("manual");
      expect((init?.headers as Record<string, string>).Authorization).toBe(
        "Bearer jwt-abc",
      );
    },
  );

  it.each(redirects)(
    "reads $name on the step-up verify as a network error, and never as an answer to the code",
    async ({ answer }) => {
      const fetchMock = vi.fn(
        async (_url: string, _init: RequestInit | undefined) =>
          answer({ access_token: "step-up" }),
      );
      vi.stubGlobal("fetch", fetchMock);

      const result = await verifyStepUpChallengeViaHttp(
        AUTHN,
        "jwt-abc",
        "123456",
      );

      expect(result).toEqual({ kind: "network-error" });
      expect(fetchMock).toHaveBeenCalledTimes(1);
      const [, init] = fetchMock.mock.calls[0];
      expect(init?.redirect).toBe("manual");
      expect(JSON.parse(String(init?.body))).toEqual({ code: "123456" });
      expect((init?.headers as Record<string, string>).Authorization).toBe(
        "Bearer jwt-abc",
      );
    },
  );

  it.each(redirects)(
    "reads $name on a single-session revoke as a network error, with the bearer sent once and never followed",
    async ({ answer }) => {
      const fetchMock = vi.fn(
        async (_url: string, _init: RequestInit | undefined) => answer({}),
      );
      vi.stubGlobal("fetch", fetchMock);

      const result = await revokeUserSessionViaHttp(
        AUTHN,
        "jwt-abc",
        "family-1",
      );

      expect(result).toEqual({ kind: "network-error" });
      expect(fetchMock).toHaveBeenCalledTimes(1);
      const [, init] = fetchMock.mock.calls[0];
      expect(init?.redirect).toBe("manual");
      expect((init?.headers as Record<string, string>).Authorization).toBe(
        "Bearer jwt-abc",
      );
    },
  );

  it.each(redirects)(
    "reads $name on a revoke of every session as a network error, with the bearer sent once and never followed",
    async ({ answer }) => {
      const fetchMock = vi.fn(
        async (_url: string, _init: RequestInit | undefined) => answer({}),
      );
      vi.stubGlobal("fetch", fetchMock);

      const result = await revokeAllSessionsViaHttp(AUTHN, "jwt-abc");

      expect(result).toEqual({ kind: "network-error" });
      expect(fetchMock).toHaveBeenCalledTimes(1);
      const [, init] = fetchMock.mock.calls[0];
      expect(init?.redirect).toBe("manual");
      expect((init?.headers as Record<string, string>).Authorization).toBe(
        "Bearer jwt-abc",
      );
    },
  );

  it.each(redirects)(
    "reads $name on a host credential mint as a network error, never as rejected or superseded",
    async ({ answer }) => {
      const fetchMock = vi.fn(
        async (_url: string, _init: RequestInit | undefined) =>
          answer({
            token: "host-access-word",
            refreshToken: "host-refresh-word",
            familyId: "family-host-1",
            hostId: "host-abc",
            expiresIn: 900,
            provisionedAt: "2026-07-08T12:00:00.123Z",
          }),
      );
      vi.stubGlobal("fetch", fetchMock);

      const result = await mintHostCredentialViaHttp(
        AUTHN,
        "jwt-abc",
        { hostId: "host-abc", hostLabel: "Mac", platform: null },
        null,
      );

      expect(result).toEqual({ kind: "network-error" });
      expect(fetchMock).toHaveBeenCalledTimes(1);
      const [, init] = fetchMock.mock.calls[0];
      expect(init?.redirect).toBe("manual");
      expect((init?.headers as Record<string, string>).Authorization).toBe(
        "Bearer jwt-abc",
      );
    },
  );

  it.each(redirects)(
    "reads $name on a step-up challenge request as a network error, with the bearer sent once and never followed",
    async ({ answer }) => {
      const fetchMock = vi.fn(
        async (_url: string, _init: RequestInit | undefined) => answer({}),
      );
      vi.stubGlobal("fetch", fetchMock);

      const result = await requestStepUpChallengeViaHttp(AUTHN, "jwt-abc");

      expect(result).toEqual({ kind: "network-error" });
      expect(fetchMock).toHaveBeenCalledTimes(1);
      const [, init] = fetchMock.mock.calls[0];
      expect(init?.redirect).toBe("manual");
      expect((init?.headers as Record<string, string>).Authorization).toBe(
        "Bearer jwt-abc",
      );
    },
  );
});
