// @vitest-environment node
import { createSign, generateKeyPairSync, verify } from "node:crypto";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { log } from "../../app/logger";
import {
  createDesktopBearerVerifier,
  type FetchLike,
  type DesktopBearerVerifier,
} from "../bearer-verifier";
import {
  createSigningKey,
  encodeSegment,
  jwksResponse,
  userBearerClaims,
} from "./jws-fixture";
import vector from "./ml-dsa-65-vector.json";

vi.mock("node:crypto", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:crypto")>();
  return { ...actual, verify: vi.fn(actual.verify) };
});

vi.mock("../../app/logger", () => ({
  log: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));

const AUTHN_BASE_URL = "https://authn.example.test";
const USER_ID = "user-victim";
const REFRESH_FAILED = "[bearer-verifier] JWKS refresh failed";

beforeEach(() => {
  vi.mocked(log.warn).mockClear();
});

/** A correctly formed RS256 token plus the RSA JWK that would verify it. */
function createRs256Token(
  kid: string,
  payload: Record<string, unknown>,
): { readonly token: string; readonly publicJwk: Record<string, unknown> } {
  const { publicKey, privateKey } = generateKeyPairSync("rsa", {
    modulusLength: 2048,
  });
  const jwk = publicKey.export({ format: "jwk" });
  const signingInput = `${encodeSegment({ alg: "RS256", kid })}.${encodeSegment(payload)}`;
  const signature = createSign("RSA-SHA256")
    .update(signingInput)
    .sign(privateKey)
    .toString("base64url");
  return {
    token: `${signingInput}.${signature}`,
    publicJwk: {
      kty: "RSA",
      n: jwk.n,
      e: jwk.e,
      kid,
      alg: "RS256",
      use: "sig",
      traycer_class: "bearer",
    },
  };
}

/** The published JWK with its `pub` cut to 1,951 bytes, one short of ML-DSA-65's. */
function withShortPub(
  publicJwk: Record<string, unknown>,
): Record<string, unknown> {
  return {
    ...publicJwk,
    pub: Buffer.from(String(publicJwk["pub"]), "base64url")
      .subarray(0, 1_951)
      .toString("base64url"),
  };
}

const BASE64URL_ALPHABET =
  "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";

/**
 * The same bytes spelled non-canonically: a 1,952-byte key ends in a 2-byte
 * partial group whose last character has two unused bits, set here.
 */
function withTailBitSet(encoded: string): string {
  const index = BASE64URL_ALPHABET.indexOf(encoded.slice(-1));
  return `${encoded.slice(0, -1)}${BASE64URL_ALPHABET.charAt(index | 1)}`;
}

interface Harness {
  readonly verifier: DesktopBearerVerifier;
  readonly urls: string[];
  advance(ms: number): void;
  serve(keys: readonly Record<string, unknown>[]): void;
  fail(): void;
}

function buildHarness(
  initialKeys: readonly Record<string, unknown>[],
  nowMs: number,
): Harness {
  const urls: string[] = [];
  let clock = nowMs;
  let keys: readonly Record<string, unknown>[] | null = initialKeys;
  const verifier = createDesktopBearerVerifier({
    authnBaseUrl: AUTHN_BASE_URL,
    fetchImpl: (input) => {
      urls.push(input);
      if (keys === null) {
        return Promise.reject(new Error("network down"));
      }
      return Promise.resolve(jwksResponse(keys));
    },
    now: () => clock,
  });
  return {
    verifier,
    urls,
    advance: (ms) => {
      clock += ms;
    },
    serve: (next) => {
      keys = next;
    },
    fail: () => {
      keys = null;
    },
  };
}

describe("desktop bearer verifier", () => {
  const nowMs = Date.UTC(2026, 8, 2, 12, 0, 0);

  it("accepts an authentic bearer for the profile it was sent with", async () => {
    const key = createSigningKey("kid-1", "bearer");
    const harness = buildHarness([key.publicJwk], nowMs);

    const token = key.sign(userBearerClaims(USER_ID, nowMs + 60_000));

    expect(await harness.verifier.verify(token, USER_ID)).toBeNull();
    expect(harness.urls).toEqual([`${AUTHN_BASE_URL}/api/jwks`]);

    // The key set is cached: a second verify does not re-fetch.
    expect(await harness.verifier.verify(token, USER_ID)).toBeNull();
    expect(harness.urls).toHaveLength(1);
  });

  it("refuses a token whose signature was forged over authentic claims", async () => {
    const key = createSigningKey("kid-1", "bearer");
    const attacker = createSigningKey("kid-1", "bearer");
    const harness = buildHarness([key.publicJwk], nowMs);

    // Same `kid`, a key authn-v3 never published.
    const forged = attacker.sign(userBearerClaims(USER_ID, nowMs + 60_000));

    expect(await harness.verifier.verify(forged, USER_ID)).toBe(
      "bad-signature",
    );
  });

  it("refuses an authentic token minted for another account", async () => {
    const key = createSigningKey("kid-1", "bearer");
    const harness = buildHarness([key.publicJwk], nowMs);

    const attackerToken = key.sign(
      userBearerClaims("user-attacker", nowMs + 60_000),
    );

    expect(await harness.verifier.verify(attackerToken, USER_ID)).toBe(
      "subject-mismatch",
    );
  });

  it("refuses an expired token", async () => {
    const key = createSigningKey("kid-1", "bearer");
    const harness = buildHarness([key.publicJwk], nowMs);

    const token = key.sign(userBearerClaims(USER_ID, nowMs - 120_000));

    expect(await harness.verifier.verify(token, USER_ID)).toBe("expired");
  });

  it("refuses a token signed with a key of another class", async () => {
    // A leaked attach-grant/service key must not verify a bearer: the `kid`
    // resolves only against the bearer-class partition, so the published set
    // carries no usable key at all.
    const key = createSigningKey("kid-1", "attach-grant");
    const harness = buildHarness([key.publicJwk], nowMs);

    const token = key.sign(userBearerClaims(USER_ID, nowMs + 60_000));

    expect(await harness.verifier.verify(token, USER_ID)).toBe(
      "key-source-unavailable",
    );
  });

  it("refuses an unsigned token that names its own algorithm", async () => {
    const key = createSigningKey("kid-1", "bearer");
    const harness = buildHarness([key.publicJwk], nowMs);

    const header = encodeSegment({ alg: "none", typ: "JWT", kid: "kid-1" });
    const payload = encodeSegment(userBearerClaims(USER_ID, nowMs + 60_000));

    expect(
      await harness.verifier.verify(`${header}.${payload}.`, USER_ID),
    ).toBe("unsupported-algorithm");
  });

  it("follows a key rotation once the refetch cooldown has passed", async () => {
    const oldKey = createSigningKey("kid-old", "bearer");
    const newKey = createSigningKey("kid-new", "bearer");
    const harness = buildHarness([oldKey.publicJwk], nowMs);

    expect(
      await harness.verifier.verify(
        oldKey.sign(userBearerClaims(USER_ID, nowMs + 60_000)),
        USER_ID,
      ),
    ).toBeNull();

    harness.serve([newKey.publicJwk]);
    const rotated = newKey.sign(userBearerClaims(USER_ID, nowMs + 60_000));

    // Inside the cooldown an unknown `kid` is not chased - the same bound the
    // host runs with, so a forged `kid` cannot become a refetch storm.
    expect(await harness.verifier.verify(rotated, USER_ID)).toBe(
      "unknown-signing-key",
    );

    harness.advance(61_000);
    expect(await harness.verifier.verify(rotated, USER_ID)).toBeNull();
  });

  it("refuses rather than accepts when the key source cannot be reached", async () => {
    const key = createSigningKey("kid-1", "bearer");
    const harness = buildHarness([key.publicJwk], nowMs);
    harness.fail();

    const token = key.sign(userBearerClaims(USER_ID, nowMs + 60_000));

    expect(await harness.verifier.verify(token, USER_ID)).toBe(
      "key-source-unavailable",
    );
  });

  it("costs one JWKS attempt per verify while the key source is down", async () => {
    // The refetch cooldown applies from the FIRST attempt, so a renderer
    // looping `authSessionSet` against a down authn is not a 2x amplifier.
    const key = createSigningKey("kid-1", "bearer");
    const harness = buildHarness([key.publicJwk], nowMs);
    harness.fail();
    const token = key.sign(userBearerClaims(USER_ID, nowMs + 60_000));

    expect(await harness.verifier.verify(token, USER_ID)).toBe(
      "key-source-unavailable",
    );
    expect(harness.urls).toHaveLength(1);
    expect(log.warn).toHaveBeenCalledTimes(1);

    // And nothing at all until the cooldown has passed: no fetch, no warning.
    expect(await harness.verifier.verify(token, USER_ID)).toBe(
      "key-source-unavailable",
    );
    expect(harness.urls).toHaveLength(1);
    expect(log.warn).toHaveBeenCalledTimes(1);
  });

  it("lets verifies that arrive during the first key fetch share its answer", async () => {
    const key = createSigningKey("kid-1", "bearer");
    const token = key.sign(userBearerClaims(USER_ID, nowMs + 60_000));
    const pendingFetch = Promise.withResolvers<Response>();
    const fetchImpl = vi.fn<FetchLike>(() => pendingFetch.promise);
    const verifier = createDesktopBearerVerifier({
      authnBaseUrl: AUTHN_BASE_URL,
      fetchImpl,
      now: () => nowMs,
    });

    const verdicts = Promise.all([
      verifier.verify(token, USER_ID),
      verifier.verify(token, USER_ID),
    ]);
    pendingFetch.resolve(jwksResponse([key.publicJwk]));

    expect(await verdicts).toEqual([null, null]);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(log.warn).not.toHaveBeenCalled();
  });

  it("calls an unknown kid unknown once the live set is fresh again", async () => {
    const key = createSigningKey("kid-1", "bearer");
    const harness = buildHarness([key.publicJwk], nowMs);
    const stranger = createSigningKey("kid-stranger", "bearer");
    const strangerToken = stranger.sign(
      userBearerClaims(USER_ID, nowMs + 10 * 60_000),
    );

    expect(
      await harness.verifier.verify(
        key.sign(userBearerClaims(USER_ID, nowMs + 10 * 60_000)),
        USER_ID,
      ),
    ).toBeNull();

    // A refetch attempt fails while the fetched set is still inside its max
    // age: an outage, so the `kid` is inconclusive.
    harness.advance(61_000);
    harness.fail();
    expect(await harness.verifier.verify(strangerToken, USER_ID)).toBe(
      "key-source-unavailable",
    );

    // Inside the cooldown there is no new attempt, and the set we hold is
    // still the one that was confirmed live - so its silence is an answer.
    harness.advance(1_000);
    expect(await harness.verifier.verify(strangerToken, USER_ID)).toBe(
      "unknown-signing-key",
    );
  });

  it("keeps verifying against the stale set while the key source is down", async () => {
    const key = createSigningKey("kid-1", "bearer");
    const harness = buildHarness([key.publicJwk], nowMs);
    const token = key.sign(userBearerClaims(USER_ID, nowMs + 60_000 * 60));

    expect(await harness.verifier.verify(token, USER_ID)).toBeNull();

    harness.fail();
    harness.advance(11 * 60_000);

    // Public key material does not stop being valid because the network did.
    expect(await harness.verifier.verify(token, USER_ID)).toBeNull();
  });

  it("refuses an RS256 token even when its RSA key is published as a bearer key", async () => {
    const good = createSigningKey("kid-good", "bearer");
    const rs256 = createRs256Token(
      "kid-rsa",
      userBearerClaims(USER_ID, nowMs + 60_000),
    );
    const harness = buildHarness([good.publicJwk, rs256.publicJwk], nowMs);

    expect(await harness.verifier.verify(rs256.token, USER_ID)).toBe(
      "unsupported-algorithm",
    );
    expect(harness.urls).toEqual([]);
  });

  it.each([
    { name: "has the wrong length", transform: withShortPub },
    {
      name: "is not canonical base64url",
      transform: (jwk: Record<string, unknown>) => ({
        ...jwk,
        pub: withTailBitSet(String(jwk["pub"])),
      }),
    },
  ])(
    "skips a key whose public key $name and keeps the others",
    async ({ transform }) => {
      const good = createSigningKey("kid-good", "bearer");
      const bad = createSigningKey("kid-bad", "bearer");
      const published = transform(bad.publicJwk);
      expect(published["pub"]).not.toBe(bad.publicJwk["pub"]);
      const harness = buildHarness([good.publicJwk, published], nowMs);
      const claims = userBearerClaims(USER_ID, nowMs + 60_000);

      expect(await harness.verifier.verify(bad.sign(claims), USER_ID)).toBe(
        "unknown-signing-key",
      );
      expect(
        await harness.verifier.verify(good.sign(claims), USER_ID),
      ).toBeNull();
    },
  );

  it("refuses a validly signed token whose header segment is not canonical base64url", async () => {
    const key = createSigningKey("kid-1", "bearer");
    const harness = buildHarness([key.publicJwk], nowMs);
    const headerSegment = encodeSegment({ alg: "ML-DSA-65", kid: "kid-1" });
    const spelledHeader = `${headerSegment.slice(0, 10)} ${headerSegment.slice(10)}`;
    const payloadSegment = encodeSegment(
      userBearerClaims(USER_ID, nowMs + 60_000),
    );
    expect(Buffer.from(spelledHeader, "base64url")).toEqual(
      Buffer.from(headerSegment, "base64url"),
    );

    const token = key.signSegments(spelledHeader, payloadSegment);

    expect(await harness.verifier.verify(token, USER_ID)).toBe(
      "malformed-token",
    );
    expect(harness.urls).toEqual([]);
  });

  it("refuses a signature of the wrong length before looking up a key", async () => {
    const key = createSigningKey("kid-1", "bearer");
    const harness = buildHarness([key.publicJwk], nowMs);
    const [header, payload, signature] = key
      .sign(userBearerClaims(USER_ID, nowMs + 60_000))
      .split(".");
    const truncated = Buffer.from(signature ?? "", "base64url")
      .subarray(0, 3_308)
      .toString("base64url");

    expect(
      await harness.verifier.verify(
        `${header}.${payload}.${truncated}`,
        USER_ID,
      ),
    ).toBe("malformed-token");
    expect(harness.urls).toEqual([]);
  });

  // 3,309 bytes is exactly 1,103 groups of three, so a canonical signature has
  // no partial group and no tail bit to flip: a dangling character is the
  // tail-bit case, its 6 bits dropped by the decoder.
  it.each([
    { name: "padding", respell: (signature: string) => `${signature}=` },
    {
      name: "whitespace",
      respell: (signature: string) =>
        `${signature.slice(0, 10)} ${signature.slice(10)}`,
    },
    {
      name: "a dangling character",
      respell: (signature: string) => `${signature}A`,
    },
  ])(
    "refuses a signature segment spelled with $name before looking up a key",
    async ({ respell }) => {
      const key = createSigningKey("kid-1", "bearer");
      const harness = buildHarness([key.publicJwk], nowMs);
      const token = key.sign(userBearerClaims(USER_ID, nowMs + 60_000));
      const [header, payload, signature] = token.split(".");
      const respelled = respell(signature ?? "");
      expect(Buffer.from(respelled, "base64url")).toEqual(
        Buffer.from(signature ?? "", "base64url"),
      );

      expect(
        await harness.verifier.verify(
          `${header}.${payload}.${respelled}`,
          USER_ID,
        ),
      ).toBe("malformed-token");
      expect(harness.urls).toEqual([]);

      expect(await harness.verifier.verify(token, USER_ID)).toBeNull();
    },
  );

  it("answers bad-signature when the runtime's verification throws", async () => {
    const key = createSigningKey("kid-1", "bearer");
    const harness = buildHarness([key.publicJwk], nowMs);
    vi.mocked(verify).mockImplementationOnce(() => {
      throw new Error("verification could not be set up");
    });

    expect(
      await harness.verifier.verify(
        key.sign(userBearerClaims(USER_ID, nowMs + 60_000)),
        USER_ID,
      ),
    ).toBe("bad-signature");
    expect(log.warn).not.toHaveBeenCalled();
  });

  it("accepts the cross-check vector's user bearer under its published bearer key", async () => {
    const harness = buildHarness([vector.key], nowMs);
    const { header, payload, signature } = vector.userBearer;

    expect(
      await harness.verifier.verify(
        [header, payload, signature].join("."),
        vector.userId,
      ),
    ).toBeNull();
  });
});

type ExpectedRefreshFailure =
  | { readonly kind: "timeout" }
  | { readonly kind: "network" }
  | { readonly kind: "http-status"; readonly status: number }
  | { readonly kind: "invalid-body" }
  | { readonly kind: "no-usable-key" };

interface RefreshFailureCase {
  readonly name: string;
  readonly fetchImpl: FetchLike;
  readonly warning: ExpectedRefreshFailure;
}

describe("JWKS refresh failure logging", () => {
  const nowMs = Date.UTC(2026, 8, 2, 12, 0, 0);
  const timeoutMs = 60_000;
  const signingKey = createSigningKey("log-test-kid", "bearer");
  const token = signingKey.sign(userBearerClaims(USER_ID, nowMs + timeoutMs));
  const unusedKey = createSigningKey("unused-kid", "attach-grant");
  const shortKey = createSigningKey("short-kid", "bearer");
  const keyMaterial = JSON.stringify(unusedKey.publicJwk);
  const urlWithQuery = `${AUTHN_BASE_URL}/api/jwks?account=${USER_ID}`;
  const sensitiveFailure = `${token} ${keyMaterial} ${USER_ID} ${urlWithQuery}`;
  const failures: readonly RefreshFailureCase[] = [
    {
      name: "timeout",
      fetchImpl: () => {
        // A plain Error stands in for the abort; the real signal is exercised below.
        const timeoutError = new Error(sensitiveFailure);
        timeoutError.name = "TimeoutError";
        return Promise.reject(timeoutError);
      },
      warning: { kind: "timeout" },
    },
    {
      name: "network failure",
      fetchImpl: () => Promise.reject(new TypeError(sensitiveFailure)),
      warning: { kind: "network" },
    },
    {
      name: "non-2xx response",
      fetchImpl: () =>
        Promise.resolve(new Response(sensitiveFailure, { status: 503 })),
      warning: { kind: "http-status", status: 503 },
    },
    {
      name: "unparseable body",
      fetchImpl: () => Promise.resolve(new Response(sensitiveFailure)),
      warning: { kind: "invalid-body" },
    },
    {
      name: "answer with no usable bearer key",
      fetchImpl: () =>
        Promise.resolve(
          jwksResponse([{ ...unusedKey.publicJwk, marker: sensitiveFailure }]),
        ),
      warning: { kind: "no-usable-key" },
    },
    {
      name: "answer whose only bearer key has a wrong-length public key",
      fetchImpl: () =>
        Promise.resolve(jwksResponse([withShortPub(shortKey.publicJwk)])),
      warning: { kind: "no-usable-key" },
    },
  ];

  it.each(failures)(
    "logs $name once without changing the refusal",
    async ({ fetchImpl, warning }) => {
      const verifier = createDesktopBearerVerifier({
        authnBaseUrl: `${AUTHN_BASE_URL}?account=${USER_ID}`,
        fetchImpl,
        now: () => nowMs,
      });

      expect(await verifier.verify(token, USER_ID)).toBe(
        "key-source-unavailable",
      );
      expect(log.warn).toHaveBeenCalledTimes(1);
      expect(log.warn).toHaveBeenCalledWith(REFRESH_FAILED, warning);

      const logged = JSON.stringify(vi.mocked(log.warn).mock.calls);
      expect(logged).not.toContain(token);
      expect(logged).not.toContain(keyMaterial);
      expect(logged).not.toContain(USER_ID);
      expect(logged).not.toContain(urlWithQuery);
    },
  );

  it("logs the abort of the real request timeout as a timeout", async () => {
    // Fake timers do not drive the native `AbortSignal.timeout`, so the real signal gets
    // a 1 ms budget; the requested 3 s is asserted.
    const requestedMs: number[] = [];
    const realTimeout = AbortSignal.timeout.bind(AbortSignal);
    const timeoutSpy = vi
      .spyOn(AbortSignal, "timeout")
      .mockImplementation((ms) => {
        requestedMs.push(ms);
        return realTimeout(1);
      });
    const verifier = createDesktopBearerVerifier({
      authnBaseUrl: AUTHN_BASE_URL,
      fetchImpl: (_input, init) =>
        new Promise<Response>((_resolve, reject) => {
          const signal = init.signal;
          if (signal === undefined || signal === null) {
            reject(new Error("no abort signal was passed"));
            return;
          }
          signal.addEventListener("abort", () => reject(signal.reason), {
            once: true,
          });
        }),
      now: () => nowMs,
    });

    try {
      expect(await verifier.verify(token, USER_ID)).toBe(
        "key-source-unavailable",
      );
    } finally {
      timeoutSpy.mockRestore();
    }

    expect(requestedMs).toEqual([3_000]);
    expect(log.warn).toHaveBeenCalledTimes(1);
    expect(log.warn).toHaveBeenCalledWith(REFRESH_FAILED, { kind: "timeout" });
  });
});
