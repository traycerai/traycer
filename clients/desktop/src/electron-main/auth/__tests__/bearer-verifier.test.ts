import { describe, expect, it } from "vitest";
import {
  createDesktopBearerVerifier,
  readBearerRevocationKey,
  type DesktopBearerVerifier,
} from "../bearer-verifier";
import {
  createSigningKey,
  encodeSegment,
  joinToken,
  jwksResponse,
  rsaPublicJwk,
  userBearerClaims,
} from "./jws-fixture";
import { PQ_VECTOR } from "./pq-vector";

const AUTHN_BASE_URL = "https://authn.example.test";
const USER_ID = "user-victim";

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

const BASE64URL_ALPHABET =
  "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";

/**
 * The same bytes spelled with nonzero unused bits: the last character's 6-bit
 * value with its low bit flipped. Only a segment of length 2 or 3 mod 4 has
 * unused bits.
 */
function withUnusedBits(segment: string): string {
  expect([2, 3]).toContain(segment.length % 4);
  const last = BASE64URL_ALPHABET.indexOf(segment.slice(-1));
  const respelled = segment.slice(0, -1) + BASE64URL_ALPHABET[last ^ 1];
  expect(respelled).not.toBe(segment);
  expect(respelled).toMatch(/^[A-Za-z0-9_-]+$/);
  return respelled;
}

/** A segment whose length is 1 mod 4, which no byte string spells. */
function withImpossibleLength(segment: string): string {
  return segment + "A".repeat((5 - (segment.length % 4)) % 4);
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

    // And nothing at all until the cooldown has passed.
    expect(await harness.verifier.verify(token, USER_ID)).toBe(
      "key-source-unavailable",
    );
    expect(harness.urls).toHaveLength(1);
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

  describe("side-by-side tokens", () => {
    const claims = (): Record<string, unknown> =>
      userBearerClaims(USER_ID, nowMs + 60_000);

    it("accepts a valid side-by-side token with both keys published", async () => {
      const key = createSigningKey("kid-1", "bearer");
      const harness = buildHarness(
        [rsaPublicJwk("bearer"), key.publicJwk],
        nowMs,
      );

      expect(await harness.verifier.verify(key.sign(claims()), USER_ID)).toBe(
        null,
      );
    });

    it("refuses an RS256-only token whose RS256 part is valid, without a fetch", async () => {
      const key = createSigningKey("kid-1", "bearer");
      const harness = buildHarness(
        [rsaPublicJwk("bearer"), key.publicJwk],
        nowMs,
      );
      const token = joinToken(key.signSegments(claims()), { pq: undefined });

      expect(await harness.verifier.verify(token, USER_ID)).toBe(
        "unsupported-algorithm",
      );
      expect(harness.urls).toHaveLength(0);
    });

    it.each(["none", "HS256", "ML-DSA-65"])(
      "refuses outer alg %s beside a valid pq, without a fetch",
      async (alg) => {
        const key = createSigningKey("kid-1", "bearer");
        const harness = buildHarness([key.publicJwk], nowMs);
        const token = joinToken(key.signSegments(claims()), { alg });

        expect(await harness.verifier.verify(token, USER_ID)).toBe(
          "unsupported-algorithm",
        );
        expect(harness.urls).toHaveLength(0);
      },
    );

    describe("a malformed pq beside a valid RS256 part", () => {
      const key = createSigningKey("kid-1", "bearer");
      const segments = key.signSegments(
        userBearerClaims(USER_ID, 4_102_444_800_000),
      );
      const { pqHeader, pqSignature } = segments;
      const signatureBytes = Buffer.from(pqSignature, "base64url");
      const pqWith = (header: unknown): string =>
        `${encodeSegment(header)}..${pqSignature}`;
      // A kid whose `<P>` has unused bits in its last character.
      const tailSegments = createSigningKey("kid-12", "bearer").signSegments(
        userBearerClaims(USER_ID, 4_102_444_800_000),
      );

      it.each<[string, Record<string, unknown>]>([
        ["a missing outer kid", { kid: undefined }],
        ["an empty outer kid", { kid: "" }],
        ["a non-string outer kid", { kid: 7 }],
        ["a crit member", { crit: [] }],
        ["a non-string pq", { pq: 7 }],
        ["a non-empty middle part", { pq: `${pqHeader}.x.${pqSignature}` }],
        ["a fourth part", { pq: `${pqHeader}..${pqSignature}.` }],
        ["two parts", { pq: `${pqHeader}.${pqSignature}` }],
        ["a padded header part", { pq: `${pqHeader}=..${pqSignature}` }],
        ["a padded signature part", { pq: `${pqHeader}..${pqSignature}=` }],
        [
          "a header part with nonzero unused bits",
          {
            pq: `${withUnusedBits(tailSegments.pqHeader)}..${tailSegments.pqSignature}`,
          },
        ],
        [
          "a header part of length 4n+1",
          { pq: `${withImpossibleLength(pqHeader)}..${pqSignature}` },
        ],
        ["a header part that is not an object", { pq: pqWith([]) }],
        [
          "another algorithm in the header part",
          { pq: pqWith({ alg: "ML-DSA-44", kid: "kid-1" }) },
        ],
        [
          "an empty kid in the header part",
          { pq: pqWith({ alg: "ML-DSA-65", kid: "" }) },
        ],
        [
          "a non-string kid in the header part",
          { pq: pqWith({ alg: "ML-DSA-65", kid: 1 }) },
        ],
        [
          "an extra member in the header part",
          { pq: pqWith({ alg: "ML-DSA-65", kid: "kid-1", typ: "JWT" }) },
        ],
        [
          "a signature of 3,308 bytes",
          {
            pq: `${pqHeader}..${signatureBytes.subarray(1).toString("base64url")}`,
          },
        ],
      ])("refuses %s", async (_name, outer) => {
        const harness = buildHarness(
          [rsaPublicJwk("bearer"), key.publicJwk],
          nowMs,
        );

        expect(
          await harness.verifier.verify(joinToken(segments, outer), USER_ID),
        ).toBe("malformed-token");
        expect(harness.urls).toHaveLength(0);
      });
    });

    it("refuses a token signed with a key of another class when no bearer key is published", async () => {
      // A leaked attach-grant/service key must not verify a bearer: the `kid`
      // resolves only against the bearer-class partition, so this published
      // set carries no usable bearer key at all and the fetch counts as failed.
      const attachGrant = createSigningKey("kid-grant", "attach-grant");
      const harness = buildHarness(
        [rsaPublicJwk("bearer"), attachGrant.publicJwk],
        nowMs,
      );

      expect(
        await harness.verifier.verify(attachGrant.sign(claims()), USER_ID),
      ).toBe("key-source-unavailable");
    });

    it("refuses a pq signed by a key of another class", async () => {
      const attachGrant = createSigningKey("kid-grant", "attach-grant");
      const bearer = createSigningKey("kid-1", "bearer");
      const harness = buildHarness(
        [rsaPublicJwk("bearer"), attachGrant.publicJwk, bearer.publicJwk],
        nowMs,
      );

      expect(
        await harness.verifier.verify(attachGrant.sign(claims()), USER_ID),
      ).toBe("unknown-signing-key");
    });

    it("refuses a pq signature made over another payload", async () => {
      const key = createSigningKey("kid-1", "bearer");
      const harness = buildHarness([key.publicJwk], nowMs);
      const other = key.signSegments(
        userBearerClaims("user-other", nowMs + 60_000),
      );
      const mine = key.signSegments(claims());
      const token = joinToken({ ...other, payload: mine.payload }, {});

      expect(await harness.verifier.verify(token, USER_ID)).toBe(
        "bad-signature",
      );
    });

    it("refuses a token whose kid names a different ML-DSA key", async () => {
      const signer = createSigningKey("kid-1", "bearer");
      const published = createSigningKey("kid-1", "bearer");
      const harness = buildHarness([published.publicJwk], nowMs);

      expect(
        await harness.verifier.verify(signer.sign(claims()), USER_ID),
      ).toBe("bad-signature");
    });

    it("uses no key when two bearer-class entries share its kid", async () => {
      const key = createSigningKey("kid-1", "bearer");
      const twin = createSigningKey("kid-1", "bearer");
      const other = createSigningKey("kid-other", "bearer");
      const harness = buildHarness(
        [key.publicJwk, twin.publicJwk, other.publicJwk],
        nowMs,
      );

      expect(await harness.verifier.verify(key.sign(claims()), USER_ID)).toBe(
        "unknown-signing-key",
      );
    });

    it.each<[string, Record<string, unknown>]>([
      ["a priv member", { priv: "AAAA" }],
      ["another alg", { alg: "ML-DSA-44" }],
      ["no pub", { pub: undefined }],
    ])(
      "uses no key when its kid is shared with an entry with %s",
      async (_name, twinChange) => {
        const key = createSigningKey("kid-1", "bearer");
        const other = createSigningKey("kid-other", "bearer");
        const harness = buildHarness(
          [key.publicJwk, { ...key.publicJwk, ...twinChange }, other.publicJwk],
          nowMs,
        );

        expect(await harness.verifier.verify(key.sign(claims()), USER_ID)).toBe(
          "unknown-signing-key",
        );
      },
    );

    describe("the published key's own rules", () => {
      const key = createSigningKey("kid-1", "bearer");
      const other = createSigningKey("kid-other", "bearer");
      const jwk = key.publicJwk;

      it.each<[string, Record<string, unknown>]>([
        ["a use other than sig", { ...jwk, use: "enc" }],
        ["key_ops other than verify", { ...jwk, key_ops: ["sign"] }],
        [
          "key_ops naming verify twice",
          { ...jwk, key_ops: ["verify", "verify"] },
        ],
        ["key_ops naming sign too", { ...jwk, key_ops: ["verify", "sign"] }],
        ["a non-boolean ext", { ...jwk, ext: "false" }],
        ["a priv member", { ...jwk, priv: "AAAA" }],
        ["a d member", { ...jwk, d: "AAAA" }],
        ["another alg", { ...jwk, alg: "ML-DSA-44" }],
        ["a padded pub", { ...jwk, pub: `${key.pub}=` }],
        [
          "a pub of 1,951 bytes",
          {
            ...jwk,
            pub: Buffer.from(key.pub, "base64url")
              .subarray(1)
              .toString("base64url"),
          },
        ],
        ["no traycer_class", { ...jwk, traycer_class: undefined }],
      ])("does not use a key with %s", async (_name, variant) => {
        const harness = buildHarness([variant, other.publicJwk], nowMs);

        expect(await harness.verifier.verify(key.sign(claims()), USER_ID)).toBe(
          "unknown-signing-key",
        );
      });

      it("uses a key that spells out use, key_ops and ext", async () => {
        const harness = buildHarness(
          [{ ...jwk, use: "sig", key_ops: ["verify"], ext: false }],
          nowMs,
        );

        expect(await harness.verifier.verify(key.sign(claims()), USER_ID)).toBe(
          null,
        );
      });
    });

    describe("non-canonical outer segments", () => {
      const key = createSigningKey("kid-1", "bearer");
      const valid = key.sign(userBearerClaims(USER_ID, 4_102_444_800_000));
      const [header, payload, signature] = valid.split(".");
      // The token's own claims plus one field, padded until the payload
      // segment contains "-" or "_"; the same bytes spelled with "+" and "/"
      // are a second spelling of a payload that otherwise verifies.
      const respelled = [0, 1, 2]
        .map((n) => {
          const segments = key.signSegments({
            ...userBearerClaims(USER_ID, 4_102_444_800_000),
            x: `${"a".repeat(n)}>>>???`,
          });
          return {
            segments,
            payload: segments.payload.replace(/-/g, "+").replace(/_/g, "/"),
          };
        })
        .find((candidate) => candidate.payload !== candidate.segments.payload);

      // Claims whose payload segment has unused bits (length 2 or 3 mod 4).
      const tailSegments = [0, 1, 2]
        .map((n) =>
          key.signSegments({
            ...userBearerClaims(USER_ID, 4_102_444_800_000),
            x: "a".repeat(n),
          }),
        )
        .find((candidate) => candidate.payload.length % 4 >= 2);

      it.each<[string, string]>([
        ["a padded header", `${header}=.${payload}.${signature}`],
        [
          "a payload of length 4n+1",
          `${header}.${withImpossibleLength(payload)}.${signature}`,
        ],
        ["a padded signature", `${header}.${payload}.${signature}=`],
        ["an empty signature", `${header}.${payload}.`],
        [
          "a header that is not an object",
          `${encodeSegment([])}.${payload}.${signature}`,
        ],
        [
          "a payload that is not the claims",
          `${header}.${encodeSegment({})}.${signature}`,
        ],
        ["a fourth segment", `${valid}.AAAA`],
      ])("refuses %s", async (_name, token) => {
        const harness = buildHarness([key.publicJwk], nowMs);

        expect(await harness.verifier.verify(token, USER_ID)).toBe(
          "malformed-token",
        );
        expect(harness.urls).toHaveLength(0);
      });

      it("refuses a payload spelled with nonzero unused bits", async () => {
        if (tailSegments === undefined) {
          throw new Error("no padding gave a payload with unused bits");
        }
        const harness = buildHarness([key.publicJwk], nowMs);
        const token = joinToken(
          { ...tailSegments, payload: withUnusedBits(tailSegments.payload) },
          {},
        );

        expect(await harness.verifier.verify(token, USER_ID)).toBe(
          "malformed-token",
        );
        expect(harness.urls).toHaveLength(0);
      });

      it("refuses a payload respelled in the standard alphabet", async () => {
        if (respelled === undefined) {
          throw new Error("no padding gave a payload with - or _");
        }
        const harness = buildHarness([key.publicJwk], nowMs);
        const token = joinToken(
          { ...respelled.segments, payload: respelled.payload },
          {},
        );

        expect(await harness.verifier.verify(token, USER_ID)).toBe(
          "malformed-token",
        );
        expect(harness.urls).toHaveLength(0);
      });
    });

    describe("the answer for an unusable token does not depend on the key cache", () => {
      const key = createSigningKey("kid-1", "bearer");
      const segments = key.signSegments(
        userBearerClaims(USER_ID, 4_102_444_800_000),
      );
      const malformed = `${joinToken(segments, {}).split(".")[0]}=.x.y`;
      const rs256Only = joinToken(segments, { pq: undefined });

      it.each<[string, (harness: Harness) => Promise<void>]>([
        ["cold", async () => {}],
        [
          "warm",
          async (harness) => {
            expect(
              await harness.verifier.verify(
                key.sign(userBearerClaims(USER_ID, nowMs + 60_000)),
                USER_ID,
              ),
            ).toBeNull();
          },
        ],
        [
          "origin failing",
          async (harness) => {
            harness.fail();
          },
        ],
      ])("with a %s cache", async (_name, prepare) => {
        const harness = buildHarness([key.publicJwk], nowMs);
        await prepare(harness);
        const fetchesBefore = harness.urls.length;

        expect(await harness.verifier.verify(malformed, USER_ID)).toBe(
          "malformed-token",
        );
        expect(await harness.verifier.verify(rs256Only, USER_ID)).toBe(
          "unsupported-algorithm",
        );
        expect(harness.urls).toHaveLength(fetchesBefore);
      });
    });

    describe("readBearerRevocationKey", () => {
      const key = createSigningKey("kid-1", "bearer");
      const token = key.sign(userBearerClaims(USER_ID, 4_102_444_800_000));
      const [header, payload] = token.split(".");

      it("is the same for two spellings of one token", () => {
        const parsed: Record<string, unknown> = JSON.parse(
          Buffer.from(header, "base64url").toString("utf8"),
        );
        const otherSignature = `${header}.${payload}.AAAA`;
        const extraMember = `${encodeSegment({ ...parsed, typ: "JWT" })}.${payload}.AAAA`;

        expect(readBearerRevocationKey(token)).not.toBeNull();
        expect(readBearerRevocationKey(otherSignature)).toBe(
          readBearerRevocationKey(token),
        );
        expect(readBearerRevocationKey(extraMember)).toBe(
          readBearerRevocationKey(token),
        );
      });

      it("is null for a token without pq", () => {
        const rs256Only = joinToken(
          key.signSegments(userBearerClaims(USER_ID, 4_102_444_800_000)),
          { pq: undefined },
        );

        expect(readBearerRevocationKey(rs256Only)).toBeNull();
      });

      it("differs between two mintings over the same claims", () => {
        const again = key.sign(userBearerClaims(USER_ID, 4_102_444_800_000));

        expect(readBearerRevocationKey(again)).not.toBe(
          readBearerRevocationKey(token),
        );
      });
    });

    describe("the fixed-seed vector", () => {
      const vectorJwk = {
        kty: "AKP",
        alg: "ML-DSA-65",
        pub: PQ_VECTOR.publicKey,
        kid: PQ_VECTOR.kid,
        use: "sig",
        traycer_class: "bearer",
      };
      // The outer RS256 signature is filler: the verifier never reads it.
      const vectorToken = (pqSignature: string): string =>
        [
          encodeSegment({
            alg: "RS256",
            kid: PQ_VECTOR.rsaKid,
            pq: `${PQ_VECTOR.pqHeader}..${pqSignature}`,
          }),
          PQ_VECTOR.payload,
          PQ_VECTOR.rsaSignature,
        ].join(".");

      it("accepts the vector", async () => {
        const harness = buildHarness([vectorJwk], nowMs);

        expect(
          await harness.verifier.verify(
            vectorToken(PQ_VECTOR.pqSignature),
            "user-vector",
          ),
        ).toBeNull();
      });

      it("refuses the vector with one signature byte flipped", async () => {
        const harness = buildHarness([vectorJwk], nowMs);
        const bytes = Buffer.from(PQ_VECTOR.pqSignature, "base64url");
        bytes[0] ^= 1;

        expect(
          await harness.verifier.verify(
            vectorToken(bytes.toString("base64url")),
            "user-vector",
          ),
        ).toBe("bad-signature");
      });
    });
  });
});
