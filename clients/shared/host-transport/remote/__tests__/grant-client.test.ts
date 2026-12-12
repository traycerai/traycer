import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  type MockInstance,
  vi,
} from "vitest";
import {
  type AttachGrantProvision,
  createAttachGrantProvider,
  createSandboxAttachGrantProvider,
  mintHostTokenViaHttp,
  mintRelayPassWithHostTokenViaHttp,
  mintAttachGrantViaHttp,
} from "../grant-client";
import {
  removeNativeAbortHelpers,
  signalOfLastFetch,
  stubHangingFetch,
} from "../../../auth/__tests__/no-native-abort-helpers";
import {
  installHostConnectionRegistrySource,
  resetHostConnectionRegistryForTest,
} from "../../../host-client/host-connection-registry";
import type { HostDirectoryEntry } from "../../../host-client/host-directory";
import type { RemoteHostDirectoryEntry } from "../../../host-client/remote-fetcher";
import {
  SANDBOX_FROZEN_MESSAGE,
  SANDBOX_OUT_OF_CREDITS,
} from "../../../host-client/sandbox-control";
import { AUTHENTICATED_USER_FIXTURE_ID } from "../../../test-fixtures/authenticated-user";

const AUTHN = "https://authn.test";
const HOST_ID = "host-1";
const BEARER = "user-bearer";

function jsonResponse(body: unknown, status: number): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("mintAttachGrantViaHttp on a WebView without AbortSignal.timeout or AbortSignal.any (iOS 15.5)", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    removeNativeAbortHelpers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("still makes the mint request and parses the grant", async () => {
    const fetchMock = vi.fn<typeof fetch>(async () =>
      jsonResponse({ grant: "jws-abc", role: "client", expires_in: 120 }, 200),
    );
    vi.stubGlobal("fetch", fetchMock);

    const result = await mintAttachGrantViaHttp(AUTHN, HOST_ID, BEARER);

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(result).toMatchObject({
      kind: "ok",
      grant: { grant: "jws-abc", expiresInSeconds: 120 },
    });
  });

  it("aborts a mint that never answers once its 10 s timeout passes, and resolves to network-error", async () => {
    const fetchMock = stubHangingFetch();

    const pending = mintAttachGrantViaHttp(AUTHN, HOST_ID, BEARER);
    const signal = signalOfLastFetch(fetchMock);
    await vi.advanceTimersByTimeAsync(9_999);
    expect(signal.aborted).toBe(false);

    await vi.advanceTimersByTimeAsync(1);

    expect(signal.aborted).toBe(true);
    expect(await pending).toMatchObject({ kind: "network-error" });
  });
});

describe("mintAttachGrantViaHttp on a fetch that ignores its signal", () => {
  // GRANT_FETCH_TIMEOUT_MS
  const MINT_TIMEOUT_MS = 10_000;

  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("settles at the deadline as a network error when the request never completes", async () => {
    // Like CapacitorHttp's patched fetch: the signal is dropped, so only the
    // deadline can settle the request.
    vi.stubGlobal(
      "fetch",
      vi.fn<typeof fetch>(() => new Promise<Response>(() => undefined)),
    );
    let settled = false;

    const pending = mintAttachGrantViaHttp(AUTHN, HOST_ID, BEARER);
    void pending.then(() => {
      settled = true;
    });

    await vi.advanceTimersByTimeAsync(MINT_TIMEOUT_MS - 1);
    expect(settled).toBe(false);

    await vi.advanceTimersByTimeAsync(1);
    expect(settled).toBe(true);
    expect(await pending).toEqual({
      kind: "network-error",
      detail: "the mint request never completed (TimeoutError)",
      context: "The request timed out.",
    });
  });

  function stubBodyThatNeverArrives(): MockInstance<Response["json"]> {
    const response = new Response(null, { status: 200 });
    const json = vi
      .spyOn(response, "json")
      .mockImplementation(() => new Promise<unknown>(() => undefined));
    vi.stubGlobal(
      "fetch",
      vi.fn<typeof fetch>(async () => response),
    );
    return json;
  }

  it("settles at the deadline as a timeout of the body read when a 200 body never arrives", async () => {
    const json = stubBodyThatNeverArrives();
    let settled = false;

    const pending = mintAttachGrantViaHttp(AUTHN, HOST_ID, BEARER);
    void pending.then(() => {
      settled = true;
    });

    await vi.advanceTimersByTimeAsync(MINT_TIMEOUT_MS - 1);
    expect(json).toHaveBeenCalledTimes(1);
    expect(settled).toBe(false);

    await vi.advanceTimersByTimeAsync(1);
    expect(settled).toBe(true);
    expect(await pending).toEqual({
      kind: "network-error",
      detail: "authn answered HTTP 200 but its body did not arrive within 10 s",
      context: "",
    });
  });

  it("reports a relay pass whose 200 body never arrives as a timeout of the body read", async () => {
    stubBodyThatNeverArrives();

    const pending = mintRelayPassWithHostTokenViaHttp(AUTHN, HOST_ID, BEARER);
    await vi.advanceTimersByTimeAsync(MINT_TIMEOUT_MS);

    expect(await pending).toEqual({
      kind: "unreachable",
      provision: {
        kind: "unavailable",
        detail:
          "authn answered HTTP 200 but its body did not arrive within 10 s",
        context: "",
      },
    });
  });

  it("reports a host-token mint cancelled during its body read as cancelled", async () => {
    stubBodyThatNeverArrives();
    const caller = new AbortController();

    const pending = mintHostTokenViaHttp(AUTHN, HOST_ID, BEARER, caller.signal);
    await vi.advanceTimersByTimeAsync(0);
    caller.abort();

    expect(await pending).toEqual({
      kind: "unavailable",
      detail: "the mint was cancelled before authn's HTTP 200 body arrived",
    });
  });

  it("settles at the deadline as a network error when a failure body never arrives", async () => {
    const pull = vi.fn(() => new Promise<void>(() => undefined));
    vi.stubGlobal(
      "fetch",
      vi.fn<typeof fetch>(
        async () => new Response(new ReadableStream({ pull }), { status: 500 }),
      ),
    );
    let settled = false;

    const pending = mintAttachGrantViaHttp(AUTHN, HOST_ID, BEARER);
    void pending.then(() => {
      settled = true;
    });

    await vi.advanceTimersByTimeAsync(MINT_TIMEOUT_MS - 1);
    expect(pull).toHaveBeenCalled();
    expect(settled).toBe(false);

    await vi.advanceTimersByTimeAsync(1);
    expect(settled).toBe(true);
    expect(await pending).toEqual({
      kind: "network-error",
      detail: "authn answered HTTP 500",
      context: "",
    });
  });
});

describe("a 200 whose body is not JSON", () => {
  beforeEach(() => {
    vi.stubGlobal(
      "fetch",
      vi.fn<typeof fetch>(
        async () => new Response("<!doctype html>", { status: 200 }),
      ),
    );
  });

  it("is reported as not valid JSON by the attach-grant mint", async () => {
    expect(await mintAttachGrantViaHttp(AUTHN, HOST_ID, BEARER)).toEqual({
      kind: "network-error",
      detail: "authn answered HTTP 200 with a body that is not valid JSON",
      context: "",
    });
  });

  it("is reported as not valid JSON by the relay-pass mint", async () => {
    expect(
      await mintRelayPassWithHostTokenViaHttp(AUTHN, HOST_ID, BEARER),
    ).toEqual({
      kind: "unreachable",
      provision: {
        kind: "unavailable",
        detail: "authn answered HTTP 200 with a body that is not valid JSON",
        context: "",
      },
    });
  });
});

describe("mintAttachGrantViaHttp", () => {
  it("parses T9's { grant, role, expires_in } shape and carries the TTL in seconds", async () => {
    const fetchMock = vi.fn<typeof fetch>(async () =>
      jsonResponse({ grant: "jws-abc", role: "client", expires_in: 120 }, 200),
    );
    vi.stubGlobal("fetch", fetchMock);

    const result = await mintAttachGrantViaHttp(AUTHN, HOST_ID, BEARER);
    expect(result).toEqual({
      kind: "ok",
      grant: { grant: "jws-abc", expiresInSeconds: 120 },
      sessionGrant: null,
    });

    // POST with the user bearer + a role:"client" body to the T9 endpoint.
    const [url, init] = fetchMock.mock.calls[0];
    expect(String(url)).toBe(
      "https://authn.test/api/v3/hosts/host-1/attach-grant",
    );
    expect(init?.method).toBe("POST");
    const headers = new Headers(init?.headers);
    expect(headers.get("Authorization")).toBe(`Bearer ${BEARER}`);
    expect(JSON.parse(String(init?.body))).toEqual({ role: "client" });
  });

  it("maps 401/403 to unauthorized, with the status in the detail and the body alongside it", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn<typeof fetch>(async () => jsonResponse({ error: "nope" }, 403)),
    );
    const result = await mintAttachGrantViaHttp(AUTHN, HOST_ID, BEARER);
    expect(result).toMatchObject({ kind: "unauthorized" });
    if (result.kind === "unauthorized") {
      expect(result.detail).toContain("HTTP 403");
      expect(result.context).toContain("nope");
    }
  });

  it("maps a 5xx to network-error, carrying the status in the detail", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn<typeof fetch>(async () => jsonResponse({}, 503)),
    );
    const result = await mintAttachGrantViaHttp(AUTHN, HOST_ID, BEARER);
    expect(result).toMatchObject({ kind: "network-error" });
    if (result.kind === "network-error") {
      expect(result.detail).toContain("HTTP 503");
    }
  });

  it("fails closed on a body missing expires_in (old ISO shape)", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn<typeof fetch>(async () =>
        jsonResponse({ grant: "jws", expiresAt: "2026-01-01" }, 200),
      ),
    );
    expect(await mintAttachGrantViaHttp(AUTHN, HOST_ID, BEARER)).toMatchObject({
      kind: "network-error",
    });
  });

  it("maps a thrown fetch (transport/timeout) to network-error", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn<typeof fetch>(async () => {
        throw new Error("boom");
      }),
    );
    const result = await mintAttachGrantViaHttp(AUTHN, HOST_ID, BEARER);
    expect(result).toMatchObject({ kind: "network-error" });
    if (result.kind === "network-error") {
      // The thrown error's message survives - a DNS failure, a refusal and the
      // mint timeout must not read identically. It survives in `context`, not
      // in `detail`: a message is per-attempt text (it carries the address the
      // attempt resolved), and `detail` is the dedup key. What discriminates
      // those three in the key is the error class and the cause's `code`, which
      // is what the fetch-throw dedup tests below pin.
      expect(result.context).toContain("boom");
    }
  });
});

describe("mintAttachGrantViaHttp 403 handling", () => {
  it("a 403 whose body carries reason plan_restricted is an ordinary unauthorized, like any other 403", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn<typeof fetch>(async () =>
        jsonResponse(
          {
            statusCode: 403,
            error: "Remote host connectivity requires a paid plan",
            reason: "plan_restricted",
          },
          403,
        ),
      ),
    );
    const result = await mintAttachGrantViaHttp(AUTHN, HOST_ID, BEARER);
    expect(result).toMatchObject({ kind: "unauthorized" });
    if (result.kind === "unauthorized") {
      expect(result.detail).toContain("HTTP 403");
      expect(result.context).toContain("plan_restricted");
    }
  });

  it("403 with an unparsable body stays a credential rejection", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn<typeof fetch>(async () => new Response("nope", { status: 403 })),
    );
    expect(await mintAttachGrantViaHttp(AUTHN, HOST_ID, BEARER)).toMatchObject({
      kind: "unauthorized",
    });
  });
});

describe("createAttachGrantProvider", () => {
  it("returns unavailable when signed out (no bearer)", async () => {
    const provider = createAttachGrantProvider({
      authnBaseUrl: AUTHN,
      hostId: HOST_ID,
      getBearerToken: () => null,
    });
    const provision = await provider();
    expect(provision).toMatchObject({ kind: "unavailable" });
    if (provision.kind === "unavailable") {
      // Points at sign-in state, not at authn's endpoint.
      expect(provision.detail).toContain("signed out");
    }
  });

  it("returns the minted grant on success", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn<typeof fetch>(async () =>
        jsonResponse(
          { grant: "jws-xyz", role: "client", expires_in: 300 },
          200,
        ),
      ),
    );
    const provider = createAttachGrantProvider({
      authnBaseUrl: AUTHN,
      hostId: HOST_ID,
      getBearerToken: () => BEARER,
    });
    expect(await provider()).toEqual({
      kind: "ok",
      grant: { grant: "jws-xyz", expiresInSeconds: 300 },
    });
  });

  it("collapses every non-ok mint to unavailable, a plan_restricted 403 body included", async () => {
    const provider = createAttachGrantProvider({
      authnBaseUrl: AUTHN,
      hostId: HOST_ID,
      getBearerToken: () => BEARER,
    });

    vi.stubGlobal(
      "fetch",
      vi.fn<typeof fetch>(async () =>
        jsonResponse(
          { statusCode: 403, error: "x", reason: "plan_restricted" },
          403,
        ),
      ),
    );
    expect(await provider()).toMatchObject({ kind: "unavailable" });

    vi.stubGlobal(
      "fetch",
      vi.fn<typeof fetch>(async () =>
        jsonResponse({ statusCode: 403, error: "revoked" }, 403),
      ),
    );
    expect(await provider()).toMatchObject({ kind: "unavailable" });

    vi.stubGlobal(
      "fetch",
      vi.fn<typeof fetch>(async () => jsonResponse({}, 503)),
    );
    expect(await provider()).toMatchObject({ kind: "unavailable" });
  });
});

describe("mint failure detail", () => {
  it("carries a 500 body through the provider - the body frequently names the outage", async () => {
    // The real staging outage body: authn had no attach-grant signing key.
    vi.stubGlobal(
      "fetch",
      vi.fn<typeof fetch>(async () =>
        jsonResponse(
          {
            statusCode: 500,
            message: `JWE key with ID 'signing class "attach-grant"' not found`,
          },
          500,
        ),
      ),
    );
    const provider = createAttachGrantProvider({
      authnBaseUrl: AUTHN,
      hostId: HOST_ID,
      getBearerToken: () => BEARER,
    });
    const provision = await provider();
    expect(provision).toMatchObject({ kind: "unavailable" });
    if (provision.kind === "unavailable") {
      expect(provision.detail).toContain("HTTP 500");
      expect(provision.context).toContain("attach-grant");
    }
  });

  it("keeps the body OUT of the dedup key, so a varying body cannot defeat the throttle", async () => {
    // `detail` is what `DialFailureLog` compares to decide whether anything
    // changed. Two attempts against the same fault must produce the same
    // `detail` even when the server tags each response differently - otherwise
    // every retry reads as a cause change and the throttle is bypassed.
    vi.stubGlobal(
      "fetch",
      vi.fn<typeof fetch>(async () =>
        jsonResponse({ error: "internal", request_id: "req-1" }, 500),
      ),
    );
    const first = await mintAttachGrantViaHttp(AUTHN, HOST_ID, BEARER);
    vi.stubGlobal(
      "fetch",
      vi.fn<typeof fetch>(async () =>
        jsonResponse({ error: "internal", request_id: "req-2" }, 500),
      ),
    );
    const second = await mintAttachGrantViaHttp(AUTHN, HOST_ID, BEARER);
    if (first.kind !== "network-error" || second.kind !== "network-error") {
      throw new Error("expected two network-error results");
    }
    expect(first.detail).toBe(second.detail);
    expect(first.context).not.toBe(second.context);
    expect(first.context).toContain("req-1");
  });

  it("keeps a per-attempt ADDRESS out of the dedup key on the fetch-throw path", async () => {
    // The other half of the same rule, on the path that never reaches a
    // response at all. `connect ECONNREFUSED 10.0.0.1:443` names the address
    // THIS attempt resolved, so a multi-address endpoint (or a proxy pool)
    // rotates it while the outage never changes - and a `detail` built from
    // that message would read as a fresh cause on every single retry.
    const details = new Set<string>();
    const contexts: string[] = [];
    for (const address of ["10.0.0.1:443", "10.0.0.2:443", "10.0.0.3:443"]) {
      const cause = new Error(`connect ECONNREFUSED ${address}`);
      Object.assign(cause, { code: "ECONNREFUSED" });
      vi.stubGlobal(
        "fetch",
        vi.fn<typeof fetch>(async () => {
          throw new TypeError("fetch failed", { cause });
        }),
      );
      const result = await mintAttachGrantViaHttp(AUTHN, HOST_ID, BEARER);
      if (result.kind !== "network-error") {
        throw new Error(`expected network-error, got ${result.kind}`);
      }
      details.add(result.detail);
      contexts.push(result.context);
    }
    // One unchanged fault: one unchanged key.
    expect(details.size).toBe(1);
    expect([...details][0]).toContain("ECONNREFUSED");
    // ...and the address is still REPORTED, just as context rather than as
    // identity - so a reader can still see which endpoint refused.
    expect(contexts).toEqual([
      "fetch failed: connect ECONNREFUSED 10.0.0.1:443",
      "fetch failed: connect ECONNREFUSED 10.0.0.2:443",
      "fetch failed: connect ECONNREFUSED 10.0.0.3:443",
    ]);
  });

  it("separates two DIFFERENT network faults, so the key is not stable-by-being-useless", async () => {
    // Guards the obvious over-correction: collapsing every fetch throw to one
    // constant would also dedup perfectly, and would hide a DNS failure
    // turning into a refusal.
    const refused = new Error("connect ECONNREFUSED 10.0.0.1:443");
    Object.assign(refused, { code: "ECONNREFUSED" });
    vi.stubGlobal(
      "fetch",
      vi.fn<typeof fetch>(async () => {
        throw new TypeError("fetch failed", { cause: refused });
      }),
    );
    const first = await mintAttachGrantViaHttp(AUTHN, HOST_ID, BEARER);

    const notFound = new Error("getaddrinfo ENOTFOUND authn.test");
    Object.assign(notFound, { code: "ENOTFOUND" });
    vi.stubGlobal(
      "fetch",
      vi.fn<typeof fetch>(async () => {
        throw new TypeError("fetch failed", { cause: notFound });
      }),
    );
    const second = await mintAttachGrantViaHttp(AUTHN, HOST_ID, BEARER);

    if (first.kind !== "network-error" || second.kind !== "network-error") {
      throw new Error("expected two network-error results");
    }
    expect(first.detail).not.toBe(second.detail);
    expect(first.detail).toContain("ECONNREFUSED");
    expect(second.detail).toContain("ENOTFOUND");
  });

  it("stops READING an oversized body rather than buffering it to truncate it", async () => {
    // The 200-character log cap is not a memory cap: `response.text()` would
    // decode the whole body first, and a 5xx here enters the session's
    // forever-retrying mint loop. This body never ends, so anything that
    // buffers it to completion hangs here instead of returning.
    const chunk = new TextEncoder().encode("x".repeat(64 * 1024));
    let chunksPulled = 0;
    let cancelled = false;
    const body = new ReadableStream<Uint8Array>({
      pull: (controller) => {
        chunksPulled += 1;
        controller.enqueue(chunk);
      },
      cancel: () => {
        cancelled = true;
      },
    });
    vi.stubGlobal(
      "fetch",
      vi.fn<typeof fetch>(async () => new Response(body, { status: 502 })),
    );
    const result = await mintAttachGrantViaHttp(AUTHN, HOST_ID, BEARER);
    if (result.kind !== "network-error") {
      throw new Error(`expected network-error, got ${result.kind}`);
    }
    expect(result.detail).toContain("HTTP 502");
    expect(result.context.length).toBeLessThan(300);
    // A couple of 64 KiB chunks at most, and the rest of the stream released
    // rather than drained into memory nobody reads.
    expect(chunksPulled).toBeLessThanOrEqual(3);
    expect(cancelled).toBe(true);
  });

  it("decodes at most the cap even when ONE chunk exceeds it", async () => {
    // The read loop only re-checks the budget between reads, so a single
    // oversized chunk would be decoded whole — into a JS string, the expensive
    // half — and the advertised cap would bound nothing. Counted at the
    // decoder, which is the thing actually paying the cost.
    const decodeSpy = vi.spyOn(TextDecoder.prototype, "decode");
    const oneHugeChunk = new TextEncoder().encode("x".repeat(1024 * 1024));
    let delivered = false;
    const body = new ReadableStream<Uint8Array>({
      pull: (controller) => {
        if (delivered) {
          controller.close();
          return;
        }
        delivered = true;
        controller.enqueue(oneHugeChunk);
      },
    });
    vi.stubGlobal(
      "fetch",
      vi.fn<typeof fetch>(async () => new Response(body, { status: 502 })),
    );
    const result = await mintAttachGrantViaHttp(AUTHN, HOST_ID, BEARER);
    if (result.kind !== "network-error") {
      throw new Error(`expected network-error, got ${result.kind}`);
    }
    const decodedBytes = decodeSpy.mock.calls.reduce(
      (total, [input]) =>
        total + (input instanceof Uint8Array ? input.byteLength : 0),
      0,
    );
    expect(decodedBytes).toBeLessThanOrEqual(64 * 1024);
    expect(result.context.length).toBeLessThan(300);
    decodeSpy.mockRestore();
  });

  it("never echoes a 2xx body - it carries the grant", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn<typeof fetch>(
        async () => new Response("secret-grant-bytes {", { status: 200 }),
      ),
    );
    const result = await mintAttachGrantViaHttp(AUTHN, HOST_ID, BEARER);
    expect(result).toMatchObject({ kind: "network-error" });
    if (result.kind === "network-error") {
      expect(result.detail).not.toContain("secret-grant-bytes");
      expect(result.context).toBe("");
    }
  });
});

describe("mintAttachGrantViaHttp session grant", () => {
  it("carries the host-bound session grant authn mints beside the attach grant for a sandbox", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn<typeof fetch>(async () =>
        jsonResponse(
          {
            grant: "jws-abc",
            role: "client",
            expires_in: 120,
            session_grant: "session-jws",
            session_grant_expires_in: 600,
          },
          200,
        ),
      ),
    );
    expect(await mintAttachGrantViaHttp(AUTHN, HOST_ID, BEARER)).toEqual({
      kind: "ok",
      grant: { grant: "jws-abc", expiresInSeconds: 120 },
      sessionGrant: "session-jws",
    });
  });

  it("rejects an empty session grant as a malformed body rather than reading it as a grant", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn<typeof fetch>(async () =>
        jsonResponse(
          {
            grant: "jws-abc",
            role: "client",
            expires_in: 120,
            session_grant: "",
          },
          200,
        ),
      ),
    );
    const result = await mintAttachGrantViaHttp(AUTHN, HOST_ID, BEARER);
    expect(result.kind).toBe("network-error");
  });
});

describe("createSandboxAttachGrantProvider", () => {
  const deps = (token: string | null) => ({
    authnBaseUrl: AUTHN,
    hostId: HOST_ID,
    getBearerToken: () => token,
    purpose: "remote" as const,
  });

  it("keeps the remote purpose body compatible and adds local purpose only for local grants", async () => {
    const fetchMock = vi.fn<typeof fetch>(async () =>
      jsonResponse(
        {
          grant: "jws-remote",
          role: "client",
          expires_in: 120,
          session_grant: "session-remote",
        },
        200,
      ),
    );
    vi.stubGlobal("fetch", fetchMock);

    const remote = createSandboxAttachGrantProvider(deps(BEARER));
    await remote.provider();
    const [, remoteInit] = fetchMock.mock.calls[0];
    expect(JSON.parse(String(remoteInit?.body))).toEqual({ role: "client" });

    fetchMock.mockImplementation(async () =>
      jsonResponse(
        {
          grant: "jws-local",
          role: "client",
          expires_in: 120,
          session_grant: "session-local",
        },
        200,
      ),
    );
    const local = createSandboxAttachGrantProvider({
      ...deps(BEARER),
      purpose: "local",
    });
    await local.provider();
    const [, localInit] = fetchMock.mock.calls[1];
    expect(JSON.parse(String(localInit?.body))).toEqual({
      role: "client",
      purpose: "local",
    });
    expect(remote.readSessionGrant()).toBe("session-remote");
    expect(local.readSessionGrant()).toBe("session-local");
  });

  it("aborts a held HTTP mint when the caller signal aborts and clears the request timeout", async () => {
    vi.useFakeTimers();
    try {
      const controller = new AbortController();
      const fetchMock = vi.fn<typeof fetch>(
        () => new Promise<Response>(() => undefined),
      );
      vi.stubGlobal("fetch", fetchMock);
      const source = createSandboxAttachGrantProvider({
        ...deps(BEARER),
        signal: controller.signal,
      });

      const pending = source.provider();
      const requestSignal = signalOfLastFetch(fetchMock);
      controller.abort();

      expect(requestSignal.aborted).toBe(true);
      expect(await pending).toMatchObject({ kind: "unavailable" });
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it("returns the attach grant and exposes the session grant minted for the same attach", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn<typeof fetch>(async () =>
        jsonResponse(
          {
            grant: "jws-abc",
            role: "client",
            expires_in: 120,
            session_grant: "session-1",
          },
          200,
        ),
      ),
    );
    const source = createSandboxAttachGrantProvider(deps(BEARER));
    expect(source.readSessionGrant()).toBeNull();

    expect(await source.provider()).toEqual({
      kind: "ok",
      grant: { grant: "jws-abc", expiresInSeconds: 120 },
    });
    expect(source.readSessionGrant()).toBe("session-1");
  });

  it("fails closed when authn mints no session grant for a sandbox, never falling back to the user bearer", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn<typeof fetch>(async () =>
        jsonResponse(
          { grant: "jws-abc", role: "client", expires_in: 120 },
          200,
        ),
      ),
    );
    const source = createSandboxAttachGrantProvider(deps(BEARER));
    expect(await source.provider()).toEqual({
      kind: "unavailable",
      detail: "authn minted no session grant for a sandbox target",
      context: "",
    });
    expect(source.readSessionGrant()).toBeNull();
  });

  it("keeps the last session grant through a failed re-mint and replaces it on the next good one", async () => {
    const answers = [
      jsonResponse(
        { grant: "g1", role: "client", expires_in: 120, session_grant: "s1" },
        200,
      ),
      jsonResponse({}, 503),
      jsonResponse(
        { grant: "g2", role: "client", expires_in: 120, session_grant: "s2" },
        200,
      ),
    ];
    let call = 0;
    vi.stubGlobal(
      "fetch",
      vi.fn<typeof fetch>(async () => answers[call++]),
    );
    const source = createSandboxAttachGrantProvider(deps(BEARER));
    await source.provider();
    expect(source.readSessionGrant()).toBe("s1");
    expect((await source.provider()).kind).toBe("unavailable");
    expect(source.readSessionGrant()).toBe("s1");
    await source.provider();
    expect(source.readSessionGrant()).toBe("s2");
  });

  it("says there is no user bearer, and calls authn not at all, when signed out", async () => {
    const fetchMock = vi.fn<typeof fetch>();
    vi.stubGlobal("fetch", fetchMock);
    const source = createSandboxAttachGrantProvider(deps(null));
    expect(await source.provider()).toEqual({
      kind: "unavailable",
      detail: "no user bearer available (signed out?)",
      context: "",
    });
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe("createSandboxAttachGrantProvider membership outcomes", () => {
  const deps = {
    authnBaseUrl: AUTHN,
    hostId: HOST_ID,
    getBearerToken: () => BEARER,
    purpose: "remote" as const,
  };
  const requiredFatal = {
    code: "TEAM_MEMBERSHIP_REQUIRED",
    reason:
      "This account cannot access this computer. Switch accounts to use it.",
    retryable: false,
    incompatibleMethods: null,
    upgradeGuidance: null,
  };
  const unavailableRetryCause = {
    code: "TEAM_MEMBERSHIP_UNAVAILABLE",
    reason:
      "Membership could not be checked. Check your connection and try again.",
    retryable: true,
    incompatibleMethods: null,
    upgradeGuidance: null,
  };

  it("turns a typed team membership requirement and any 404 into a fixed terminal refusal", async () => {
    const fetchMock = vi.fn<typeof fetch>(async () =>
      jsonResponse(
        { code: "team_membership_required", request_id: "fake-1" },
        403,
      ),
    );
    vi.stubGlobal("fetch", fetchMock);

    const typed = createSandboxAttachGrantProvider(deps);
    const typedResult = await typed.provider();
    expect(typedResult).toMatchObject({
      kind: "refused",
      fatal: requiredFatal,
      context: "",
    });
    expect(typed.readSessionGrant()).toBeNull();

    fetchMock.mockImplementation(async () =>
      jsonResponse({ message: "not found", request_id: "fake-2" }, 404),
    );
    const missing = createSandboxAttachGrantProvider(deps);
    const missingResult = await missing.provider();
    expect(missingResult).toMatchObject({
      kind: "refused",
      fatal: requiredFatal,
      context: "",
    });
    expect(missing.readSessionGrant()).toBeNull();
    if (typedResult.kind !== "refused" || missingResult.kind !== "refused") {
      throw new Error("expected terminal membership refusals");
    }
    expect(typedResult.detail).toBe(missingResult.detail);
    expect(typedResult.fatal.reason).not.toContain("fake-1");
    expect(missingResult.fatal.reason).not.toContain("fake-2");
  });

  it("keeps an unavailable typed membership check retryable and does the same for network and 5xx failures", async () => {
    const fetchMock = vi.fn<typeof fetch>(async () =>
      jsonResponse(
        { code: "team_membership_unavailable", request_id: "fake-3" },
        403,
      ),
    );
    vi.stubGlobal("fetch", fetchMock);

    const typed = await createSandboxAttachGrantProvider(deps).provider();
    expect(typed).toMatchObject({
      kind: "unavailable",
      retryCause: unavailableRetryCause,
    });

    fetchMock.mockImplementation(async () => jsonResponse({}, 503));
    const serverError = await createSandboxAttachGrantProvider(deps).provider();
    expect(serverError).toMatchObject({
      kind: "unavailable",
      retryCause: unavailableRetryCause,
    });

    fetchMock.mockImplementation(async () => {
      throw new Error("fake network failure");
    });
    const networkError =
      await createSandboxAttachGrantProvider(deps).provider();
    expect(networkError).toMatchObject({
      kind: "unavailable",
      retryCause: unavailableRetryCause,
    });
  });
});

describe("mintAttachGrantViaHttp 402 handling", () => {
  const FROZEN_DETAIL =
    "authn refused the mint: the sandbox is frozen (HTTP 402 sandbox_frozen)";

  it("maps a 402 whose JSON body code is sandbox_frozen to sandbox-frozen, with the stable detail", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn<typeof fetch>(async () =>
        jsonResponse({ code: "sandbox_frozen" }, 402),
      ),
    );
    const result = await mintAttachGrantViaHttp(AUTHN, HOST_ID, BEARER);
    expect(result).toMatchObject({
      kind: "sandbox-frozen",
      detail: FROZEN_DETAIL,
    });
  });

  it("keeps the same detail when the body carries extra fields, such as a message", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn<typeof fetch>(async () =>
        jsonResponse(
          { code: "sandbox_frozen", message: "credits ran out at 12:03" },
          402,
        ),
      ),
    );
    const result = await mintAttachGrantViaHttp(AUTHN, HOST_ID, BEARER);
    expect(result).toMatchObject({
      kind: "sandbox-frozen",
      detail: FROZEN_DETAIL,
    });
  });

  it("leaves a 402 with any other code a network-error", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn<typeof fetch>(async () =>
        jsonResponse({ code: "insufficient_credit" }, 402),
      ),
    );
    const result = await mintAttachGrantViaHttp(AUTHN, HOST_ID, BEARER);
    expect(result).toMatchObject({
      kind: "network-error",
      detail: "authn answered HTTP 402",
    });
  });

  it("leaves a 402 with a non-JSON body a network-error", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn<typeof fetch>(
        async () =>
          new Response("<html>payment required</html>", { status: 402 }),
      ),
    );
    const result = await mintAttachGrantViaHttp(AUTHN, HOST_ID, BEARER);
    expect(result).toMatchObject({
      kind: "network-error",
      detail: "authn answered HTTP 402",
    });
  });

  it("leaves a 402 with a JSON body that has no code a network-error", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn<typeof fetch>(async () => jsonResponse({ error: "pay up" }, 402)),
    );
    const result = await mintAttachGrantViaHttp(AUTHN, HOST_ID, BEARER);
    expect(result).toMatchObject({
      kind: "network-error",
      detail: "authn answered HTTP 402",
    });
  });

  it("keeps a 403 unauthorized even when its body names sandbox_frozen", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn<typeof fetch>(async () =>
        jsonResponse({ code: "sandbox_frozen" }, 403),
      ),
    );
    const result = await mintAttachGrantViaHttp(AUTHN, HOST_ID, BEARER);
    expect(result).toMatchObject({ kind: "unauthorized" });
  });
});

describe("attach grant providers on a frozen sandbox", () => {
  const FROZEN_DETAIL =
    "authn refused the mint: the sandbox is frozen (HTTP 402 sandbox_frozen)";
  const deps = {
    authnBaseUrl: AUTHN,
    hostId: HOST_ID,
    getBearerToken: () => BEARER,
    purpose: "remote" as const,
  };

  function stub402(body: unknown): void {
    vi.stubGlobal(
      "fetch",
      vi.fn<typeof fetch>(async () => jsonResponse(body, 402)),
    );
  }

  function sandboxRow(
    owner: RemoteHostDirectoryEntry["owner"],
    team: { readonly id: string; readonly name: string } | null,
  ): RemoteHostDirectoryEntry {
    return {
      hostId: HOST_ID,
      label: "Sandbox",
      kind: "remote",
      websocketUrl: "wss://relay.invalid/attach",
      version: "1.2.3",
      transportDialability: "dialable",
      remoteStatus: {
        connectivity: "connectable",
        viewerReachability: "ok",
        clientCloud: "ok",
        updateState: "current",
        appVersion: null,
        lastSeenAt: null,
      },
      publicKey: "pubkey-host-1",
      owner,
      pqPublicKey: null,
      relayFuseGrace: false,
      sandbox: {
        state: "awake",
        frozen: false,
        profile: "agent",
        ownerTeamName: team === null ? null : team.name,
        ownerTeamId: team === null ? null : team.id,
      },
    };
  }

  function installRows(rows: ReadonlyArray<HostDirectoryEntry>): void {
    const byId = new Map(rows.map((row) => [row.hostId, row]));
    installHostConnectionRegistrySource({
      directory: {
        findById: (hostId) => byId.get(hostId) ?? null,
        onDirectoryChanged: () => ({ dispose: () => undefined }),
      },
      leases: null,
    });
  }

  const PERSONAL_ROW = sandboxRow(
    { kind: "user", id: AUTHENTICATED_USER_FIXTURE_ID },
    null,
  );
  const TEAM = { id: "team-1", name: "Acme" };
  const TEAM_ROW = sandboxRow(
    { kind: "team", id: TEAM.id, name: TEAM.name },
    TEAM,
  );

  afterEach(() => {
    resetHostConnectionRegistryForTest();
  });

  const PROVIDERS = [
    ["createAttachGrantProvider", () => createAttachGrantProvider(deps)()],
    [
      "createSandboxAttachGrantProvider",
      () => createSandboxAttachGrantProvider(deps).provider(),
    ],
  ] as const;

  describe.each(PROVIDERS)("%s", (_name, refusedProvision) => {
    function expectFatal(
      provision: AttachGrantProvision,
      reason: string,
    ): void {
      expect(provision).toMatchObject({
        kind: "refused",
        detail: FROZEN_DETAIL,
        fatal: {
          code: "SANDBOX_FROZEN",
          reason,
          incompatibleMethods: null,
          upgradeGuidance: null,
        },
      });
    }

    it("keeps the paused-credits sentence for a sandbox its row names as the reader's own", async () => {
      stub402({ code: "sandbox_frozen" });
      installRows([PERSONAL_ROW]);
      expectFatal(await refusedProvision(), SANDBOX_FROZEN_MESSAGE);
    });

    it("says the sandbox is out of credits, with no remedy, for a team's sandbox", async () => {
      stub402({ code: "sandbox_frozen" });
      installRows([TEAM_ROW]);
      expectFatal(await refusedProvision(), SANDBOX_OUT_OF_CREDITS);
    });

    it("does not read a sandbox row with no owner and no team as the reader's own", async () => {
      stub402({ code: "sandbox_frozen" });
      installRows([sandboxRow(null, null)]);
      expectFatal(await refusedProvision(), SANDBOX_OUT_OF_CREDITS);
    });

    it("says the sandbox is out of credits when the directory has no row for the host", async () => {
      stub402({ code: "sandbox_frozen" });
      installRows([{ ...PERSONAL_ROW, hostId: "another-host" }]);
      expectFatal(await refusedProvision(), SANDBOX_OUT_OF_CREDITS);
    });

    it("says the sandbox is out of credits, without throwing, when no directory is installed", async () => {
      stub402({ code: "sandbox_frozen" });
      resetHostConnectionRegistryForTest();
      expectFatal(await refusedProvision(), SANDBOX_OUT_OF_CREDITS);
    });
  });

  describe("mintRelayPassWithHostTokenViaHttp, a remote open's one call", () => {
    async function refusedMint(): Promise<AttachGrantProvision> {
      const outcome = await mintRelayPassWithHostTokenViaHttp(
        AUTHN,
        HOST_ID,
        BEARER,
      );
      if (outcome.kind === "ok") throw new Error("the mint was not refused");
      return outcome.provision;
    }

    function expectReason(provision: AttachGrantProvision, reason: string) {
      expect(provision).toMatchObject({
        kind: "refused",
        fatal: { code: "SANDBOX_FROZEN", reason },
      });
    }

    it("keeps the paused-credits sentence for a frozen sandbox its row names as the reader's own", async () => {
      stub402({ code: "sandbox_frozen" });
      installRows([PERSONAL_ROW]);
      expectReason(await refusedMint(), SANDBOX_FROZEN_MESSAGE);
    });

    it("says the sandbox is out of credits when the directory has no row for the host", async () => {
      stub402({ code: "sandbox_frozen" });
      installRows([{ ...PERSONAL_ROW, hostId: "another-host" }]);
      expectReason(await refusedMint(), SANDBOX_OUT_OF_CREDITS);
    });
  });

  it("createSandboxAttachGrantProvider keeps no session grant after a frozen refusal", async () => {
    stub402({ code: "sandbox_frozen" });
    installRows([PERSONAL_ROW]);
    const source = createSandboxAttachGrantProvider(deps);
    expect(await source.provider()).toMatchObject({ kind: "refused" });
    expect(source.readSessionGrant()).toBeNull();
  });

  it("both providers keep a 402 with any other code unavailable", async () => {
    stub402({ code: "insufficient_credit" });
    expect(await createAttachGrantProvider(deps)()).toMatchObject({
      kind: "unavailable",
      detail: "authn answered HTTP 402",
    });
    expect(
      await createSandboxAttachGrantProvider(deps).provider(),
    ).toMatchObject({
      kind: "unavailable",
      detail: "authn answered HTTP 402",
    });
  });

  it("both providers keep a 403 unavailable, not refused", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn<typeof fetch>(async () => jsonResponse({ error: "revoked" }, 403)),
    );
    expect(await createAttachGrantProvider(deps)()).toMatchObject({
      kind: "unavailable",
    });
    expect(
      await createSandboxAttachGrantProvider(deps).provider(),
    ).toMatchObject({ kind: "unavailable" });
  });
});
