/**
 * Shared IAP id-token provider: a generated fake RSA key, a fake token
 * endpoint, and no packaged credential or live request. `keyFilePath` may be
 * an async function that returns that key's JSON, as the CLI staging SEA
 * asset loader does.
 */
import { generateKeyPairSync, createVerify } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import { createCachedIapTokenProvider } from "../iap-proxy-token";

const TOKEN_URL = "https://oauth2.googleapis.com/token";
const AUDIENCE = "audience-fixture.apps.googleusercontent.example";
const CLIENT_EMAIL = "signer@fixture.iam.example";
const ID_TOKEN = "id-token-fixture";
const MINUTE_MS = 60 * 1000;

function generatedKeyJson(): {
  readonly json: string;
  readonly publicKeyPem: string;
} {
  const { privateKey, publicKey } = generateKeyPairSync("rsa", {
    modulusLength: 2048,
  });
  return {
    publicKeyPem: publicKey.export({ type: "spki", format: "pem" }).toString(),
    json: JSON.stringify({
      client_email: CLIENT_EMAIL,
      private_key: privateKey
        .export({ type: "pkcs8", format: "pem" })
        .toString(),
      private_key_id: "key-id-fixture",
    }),
  };
}

function tokenResponse(): Response {
  return new Response(JSON.stringify({ id_token: ID_TOKEN }), { status: 200 });
}

function decodePart(part: string): Record<string, unknown> {
  return JSON.parse(Buffer.from(part, "base64url").toString("utf8"));
}

describe("createCachedIapTokenProvider", () => {
  it("answers null and neither reads a key nor fetches when the key is null", async () => {
    const keyFilePath = vi.fn(async () => generatedKeyJson().json);
    const fetchMock = vi.fn<typeof fetch>();
    const get = createCachedIapTokenProvider({
      keyFilePath: null,
      audience: AUDIENCE,
      fetch: fetchMock,
      now: Date.now,
      warn: () => {},
    });

    expect(await get()).toBeNull();
    expect(keyFilePath).not.toHaveBeenCalled();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("answers null and neither reads a key nor fetches when the audience is empty", async () => {
    const keyFilePath = vi.fn(async () => generatedKeyJson().json);
    const fetchMock = vi.fn<typeof fetch>();
    const get = createCachedIapTokenProvider({
      keyFilePath,
      audience: "",
      fetch: fetchMock,
      now: Date.now,
      warn: () => {},
    });

    expect(await get()).toBeNull();
    expect(keyFilePath).not.toHaveBeenCalled();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("exchanges a signed assertion from an async key JSON function for the id-token", async () => {
    const { json, publicKeyPem } = generatedKeyJson();
    const keyFilePath = vi.fn(async () => json);
    const fetchMock = vi.fn<typeof fetch>(async () => tokenResponse());
    const get = createCachedIapTokenProvider({
      keyFilePath,
      audience: AUDIENCE,
      fetch: fetchMock,
      now: () => 1_800_000_000_000,
      warn: () => {},
    });

    expect(await get()).toBe(ID_TOKEN);
    expect(keyFilePath).toHaveBeenCalledTimes(1);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe(TOKEN_URL);
    expect(init?.method).toBe("POST");
    const form = new URLSearchParams(String(init?.body));
    expect(form.get("grant_type")).toBe(
      "urn:ietf:params:oauth:grant-type:jwt-bearer",
    );
    const [header, claims, signature] = (form.get("assertion") ?? "").split(
      ".",
    );
    expect(decodePart(header)).toMatchObject({
      alg: "RS256",
      kid: "key-id-fixture",
    });
    expect(decodePart(claims)).toMatchObject({
      iss: CLIENT_EMAIL,
      aud: TOKEN_URL,
      target_audience: AUDIENCE,
    });
    const verifier = createVerify("RSA-SHA256").update(`${header}.${claims}`);
    expect(verifier.verify(publicKeyPem, signature, "base64url")).toBe(true);
  });

  it("reuses the cached id-token until five minutes before it expires", async () => {
    const keyFilePath = vi.fn(async () => generatedKeyJson().json);
    const fetchMock = vi.fn<typeof fetch>(async () => tokenResponse());
    let now = 1_800_000_000_000;
    const get = createCachedIapTokenProvider({
      keyFilePath,
      audience: AUDIENCE,
      fetch: fetchMock,
      now: () => now,
      warn: () => {},
    });

    expect(await get()).toBe(ID_TOKEN);
    now += 49 * MINUTE_MS;
    expect(await get()).toBe(ID_TOKEN);
    expect(keyFilePath).toHaveBeenCalledTimes(1);
    expect(fetchMock).toHaveBeenCalledTimes(1);

    now += 2 * MINUTE_MS;
    expect(await get()).toBe(ID_TOKEN);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("says the token endpoint's answer did not arrive in time when its body read times out", async () => {
    const response = new Response(null, { status: 200 });
    vi.spyOn(response, "json").mockRejectedValue(
      new DOMException("The operation timed out.", "TimeoutError"),
    );
    const warn = vi.fn<(message: string) => void>();
    const get = createCachedIapTokenProvider({
      keyFilePath: async () => generatedKeyJson().json,
      audience: AUDIENCE,
      fetch: vi.fn<typeof fetch>(async () => response),
      now: Date.now,
      warn,
    });

    expect(await get()).toBeNull();
    expect(warn).toHaveBeenCalledWith(
      "IAP proxy token unavailable: the token endpoint's answer did not arrive within 15 s",
    );
  });

  it("pauses retries for 5 s after a failed exchange and warns once per failure kind until it changes or recovers", async () => {
    let now = 1_800_000_000_000;
    let mode: "http400" | "http503" | "network" | "ok" = "http400";
    const warn = vi.fn<(message: string) => void>();
    const fetchMock = vi.fn<typeof fetch>(async () => {
      if (mode === "http400") return new Response("bad", { status: 400 });
      if (mode === "http503") return new Response("down", { status: 503 });
      if (mode === "network") throw new Error("network down");
      return tokenResponse();
    });
    const get = createCachedIapTokenProvider({
      keyFilePath: async () => generatedKeyJson().json,
      audience: AUDIENCE,
      fetch: fetchMock,
      now: () => now,
      warn,
    });

    // First HTTP 400 fetches and warns once.
    expect(await get()).toBeNull();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(warn).toHaveBeenCalledTimes(1);

    // Within 5 s: returns null without hitting the endpoint or warning again.
    now += 4_999;
    expect(await get()).toBeNull();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(warn).toHaveBeenCalledTimes(1);

    // At 5 s: retries once, gets the same HTTP 400 -> still does NOT repeat the same warning.
    now += 1;
    expect(await get()).toBeNull();
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(warn).toHaveBeenCalledTimes(1);

    // At +5 s with a different failure kind (HTTP 503): warns once for the new kind.
    mode = "http503";
    now += 5_000;
    expect(await get()).toBeNull();
    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(warn).toHaveBeenCalledTimes(2);

    // Recovers after 5 s -> returns token and resets warning dedup.
    mode = "ok";
    now += 5_000;
    expect(await get()).toBe(ID_TOKEN);
    expect(fetchMock).toHaveBeenCalledTimes(4);

    // After token expires, a new HTTP 503 warns again because it recovered in between.
    now += 51 * MINUTE_MS;
    mode = "http503";
    expect(await get()).toBeNull();
    expect(fetchMock).toHaveBeenCalledTimes(5);
    expect(warn).toHaveBeenCalledTimes(3);
  });
});
