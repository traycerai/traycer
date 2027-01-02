import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { BillingPlanResponse } from "@traycer/protocol/auth/billing-plan";
import { setAuthnFetch, type AuthnFetch } from "../authn-fetch";
import {
  openBillingPortalViaHttp,
  readBillingPlanViaHttp,
} from "../billing-plan";

const AUTHN_BASE_URL = "https://authn.example.test";
const BEARER = "bearer-token";
const PORTAL_URL = "https://billing.example.test/session/1";

const PLAN: BillingPlanResponse = {
  role: "admin",
  plan: {
    kind: "current",
    name: "Pro",
    state: "active",
    total: { cents: 2400, currency: "usd" },
    interval: "month",
    discount: { kind: "percent", percentOff: 20 },
    trialEndsAt: null,
    endsAt: null,
    changeable: true,
  },
  seats: { members: 2, empty: 1, billed: 3 },
  next: {
    kind: "bill",
    at: "2027-02-01T12:00:00.000Z",
    amountDue: { cents: 1900, currency: "usd" },
    planName: "Pro",
    interval: "month",
    seats: 3,
    discount: null,
    accountCredit: { cents: 500, currency: "usd" },
  },
  accountCredit: { cents: 500, currency: "usd" },
  card: { onFile: true },
  trialAvailable: false,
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

describe("readBillingPlanViaHttp", () => {
  it("sends one authenticated GET for the encoded account and returns the answer", async () => {
    respond(200, PLAN);

    const result = await readBillingPlanViaHttp(
      AUTHN_BASE_URL,
      BEARER,
      "team 1&x",
      null,
    );

    expect(result).toEqual({ kind: "ok", plan: PLAN });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe(
      `${AUTHN_BASE_URL}/api/v3/billing/plan?account=team%201%26x`,
    );
    expect(init?.method).toBe("GET");
    expect(new Headers(init?.headers).get("Authorization")).toBe(
      `Bearer ${BEARER}`,
    );
  });

  it.each([
    {
      name: "a 200 body that is no answer",
      status: 200,
      body: { plan: "Pro" },
      kind: "network-error",
    },
    {
      name: "a team the person is not in",
      status: 404,
      body: { code: "team_not_found" },
      kind: "no-access",
    },
    {
      name: "a server without the read",
      status: 404,
      body: { error: "NOT_FOUND" },
      kind: "unsupported",
    },
    { name: "a 401", status: 401, body: {}, kind: "unauthorized" },
    { name: "a 503", status: 503, body: {}, kind: "network-error" },
  ])("answers $kind for $name", async ({ status, body, kind }) => {
    respond(status, body);

    expect(
      await readBillingPlanViaHttp(AUTHN_BASE_URL, BEARER, "personal", null),
    ).toEqual({ kind });
  });
});

describe("openBillingPortalViaHttp", () => {
  const open = () =>
    openBillingPortalViaHttp(
      AUTHN_BASE_URL,
      BEARER,
      { account: "team-1", page: "invoices" },
      null,
    );

  it("posts the account and page and returns the address", async () => {
    respond(200, { url: PORTAL_URL });

    expect(await open()).toEqual({ kind: "ok", url: PORTAL_URL });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe(`${AUTHN_BASE_URL}/api/v3/billing/portal`);
    expect(init?.method).toBe("POST");
    expect(init?.body).toBe(
      JSON.stringify({ account: "team-1", page: "invoices" }),
    );
    expect(new Headers(init?.headers).get("Authorization")).toBe(
      `Bearer ${BEARER}`,
    );
  });

  it("goes out the shell's own way to the sign-in server", async () => {
    const shellFetch = vi
      .fn<AuthnFetch>()
      .mockResolvedValue(new Response(JSON.stringify({ url: PORTAL_URL })));
    setAuthnFetch(shellFetch);
    try {
      expect(await open()).toEqual({ kind: "ok", url: PORTAL_URL });
    } finally {
      setAuthnFetch((url, init) => fetch(url, init));
    }
    expect(shellFetch).toHaveBeenCalledTimes(1);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it.each([
    {
      name: "an address that is not a web page",
      status: 200,
      body: { url: "javascript:alert(1)" },
      kind: "network-error",
    },
    {
      name: "a 404 with no code",
      status: 404,
      body: {},
      kind: "nothing-yet",
    },
    {
      name: "a team the person is not in",
      status: 404,
      body: { code: "team_not_found" },
      kind: "no-access",
    },
    { name: "a 403", status: 403, body: {}, kind: "no-access" },
    { name: "a 503", status: 503, body: {}, kind: "network-error" },
  ])("answers $kind for $name", async ({ status, body, kind }) => {
    respond(status, body);

    expect(await open()).toEqual({ kind });
  });
});
