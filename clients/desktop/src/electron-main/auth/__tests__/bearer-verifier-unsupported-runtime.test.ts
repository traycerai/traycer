import { beforeEach, describe, expect, it, vi } from "vitest";
import { log } from "../../app/logger";
import { createDesktopBearerVerifier } from "../bearer-verifier";
import {
  createSigningKey,
  jwksResponse,
  userBearerClaims,
} from "./jws-fixture";

vi.mock("../../app/logger", () => ({
  log: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));

// A runtime whose crypto library cannot load ML-DSA-65 keys: everything else
// stays real, so the fixture can still sign.
vi.mock("node:crypto", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:crypto")>();
  return {
    ...actual,
    createPublicKey: () => {
      throw Object.assign(new Error("Unsupported key type"), {
        code: "ERR_OSSL_EVP_UNSUPPORTED_ALGORITHM",
      });
    },
  };
});

const USER_ID = "user-victim";
const nowMs = Date.UTC(2026, 8, 2, 12, 0, 0);

function buildVerifier(keys: readonly Record<string, unknown>[]): {
  verify(token: string): Promise<string | null>;
  advance(ms: number): void;
} {
  let clock = nowMs;
  const verifier = createDesktopBearerVerifier({
    authnBaseUrl: "https://authn.example.test",
    fetchImpl: () => Promise.resolve(jwksResponse(keys)),
    now: () => clock,
  });
  return {
    verify: (token) => verifier.verify(token, USER_ID),
    advance: (ms) => {
      clock += ms;
    },
  };
}

describe("desktop bearer verifier on a runtime without ML-DSA-65", () => {
  beforeEach(() => {
    vi.mocked(log.warn).mockClear();
  });

  it("refuses as an unreachable key source and names the cause once", async () => {
    const key = createSigningKey("kid-1", "bearer");
    const token = key.sign(userBearerClaims(USER_ID, nowMs + 10 * 60_000));
    const harness = buildVerifier([key.publicJwk]);

    expect(await harness.verify(token)).toBe("key-source-unavailable");
    expect(log.warn).toHaveBeenCalledTimes(1);
    const [message, ...rest] = vi.mocked(log.warn).mock.calls[0];
    expect(message).toContain("ML-DSA-65");
    expect(rest).toEqual([]);

    // After the cooldown the key set is fetched and fails again, silently.
    harness.advance(61_000);
    expect(await harness.verify(token)).toBe("key-source-unavailable");
    expect(log.warn).toHaveBeenCalledTimes(1);
  });

  it("does not blame the runtime for a malformed key", async () => {
    const key = createSigningKey("kid-1", "bearer");
    const malformed = {
      ...key.publicJwk,
      pub: Buffer.from(key.pub, "base64url").subarray(1).toString("base64url"),
    };
    const harness = buildVerifier([malformed]);

    expect(
      await harness.verify(
        key.sign(userBearerClaims(USER_ID, nowMs + 10 * 60_000)),
      ),
    ).toBe("key-source-unavailable");
    expect(log.warn).not.toHaveBeenCalled();
  });
});
