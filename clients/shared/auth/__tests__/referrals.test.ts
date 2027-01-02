import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Referrals } from "@traycer/protocol/auth/referrals";
import { readReferralsViaHttp } from "../referrals";

const AUTHN_BASE_URL = "https://authn.example.test";
const BEARER = "bearer-token";

const REFERRALS: Referrals = {
  referralLink: "https://app.example.com/?ref=example",
  creditsPerReferral: 7,
  referredBy: { handle: "example-handle", name: null },
  stats: { totalReferrals: 0, convertedReferrals: 0, creditsEarned: 0 },
  referrals: [],
};

const fetchMock = vi.fn<typeof fetch>();

function respond(status: number, body: unknown): void {
  fetchMock.mockResolvedValue(
    new Response(JSON.stringify(body), {
      status,
      headers: { "content-type": "application/json" },
    }),
  );
}

beforeEach(() => {
  fetchMock.mockReset();
  vi.stubGlobal("fetch", fetchMock);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("readReferralsViaHttp", () => {
  it("sends one authenticated GET and returns the answer", async () => {
    respond(200, REFERRALS);

    const result = await readReferralsViaHttp(AUTHN_BASE_URL, BEARER, null);

    expect(result).toEqual({ kind: "ok", referrals: REFERRALS });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe(`${AUTHN_BASE_URL}/api/user/referrals`);
    expect(init?.method).toBe("GET");
    expect(new Headers(init?.headers).get("Authorization")).toBe(
      `Bearer ${BEARER}`,
    );
  });

  it.each([
    { name: "a 401", status: 401, body: {}, kind: "unauthorized" },
    { name: "a 500", status: 500, body: {}, kind: "network-error" },
    {
      name: "a 200 body that is no answer",
      status: 200,
      body: { referralLink: "https://app.example.com/?ref=example" },
      kind: "network-error",
    },
  ])("answers $kind for $name", async ({ status, body, kind }) => {
    respond(status, body);

    expect(await readReferralsViaHttp(AUTHN_BASE_URL, BEARER, null)).toEqual({
      kind,
    });
  });
});
