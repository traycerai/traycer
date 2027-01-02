import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { CreditTransactionsPage } from "@traycer/protocol/auth/credit-transactions";
import {
  listCreditTransactionsViaHttp,
  type CreditTransactionsRequest,
} from "../credit-transactions";

const AUTHN_BASE_URL = "https://authn.example.test";
const BEARER = "bearer-token";
const FROM = "2027-01-01T00:00:00.000Z";
const TO = "2027-01-07T23:59:59.999Z";

const FIRST_PAGE: CreditTransactionsRequest = {
  from: FROM,
  to: null,
  cursor: null,
};

const PAGE: CreditTransactionsPage = {
  logs: [
    {
      id: "log-1",
      createdAt: "2027-01-02T12:00:00.000Z",
      name: "Sandbox compute",
      userQuery: "build it",
      status: "SUCCESS",
      amount: 0.055,
      sources: [{ kind: "plan", label: "Plan", amount: 0.055 }],
    },
  ],
  pagination: { nextCursor: "next" },
};

const fetchMock = vi.fn<typeof fetch>();

function respond(status: number, body: string): void {
  fetchMock.mockResolvedValue(
    new Response(body, {
      status,
      headers: { "content-type": "application/json" },
    }),
  );
}

function read(request: CreditTransactionsRequest) {
  return listCreditTransactionsViaHttp(AUTHN_BASE_URL, BEARER, request, null);
}

/** The address of the one request sent. */
function sentUrl(): URL {
  expect(fetchMock).toHaveBeenCalledTimes(1);
  return new URL(String(fetchMock.mock.calls[0]?.[0]));
}

beforeEach(() => {
  fetchMock.mockReset();
  vi.stubGlobal("fetch", fetchMock);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("listCreditTransactionsViaHttp", () => {
  it("sends one authenticated GET for the first page, with neither an end nor a cursor", async () => {
    respond(200, JSON.stringify(PAGE));

    expect(await read(FIRST_PAGE)).toEqual({ kind: "ok", page: PAGE });

    const url = sentUrl();
    expect(`${url.origin}${url.pathname}`).toBe(
      `${AUTHN_BASE_URL}/api/user/usage-logs`,
    );
    expect(Object.fromEntries(url.searchParams)).toEqual({
      limit: "50",
      from: FROM,
    });
    const init = fetchMock.mock.calls[0]?.[1];
    expect(init?.method).toBe("GET");
    expect(new Headers(init?.headers).get("Authorization")).toBe(
      `Bearer ${BEARER}`,
    );
  });

  it("sends the end and the cursor of a later page", async () => {
    respond(200, JSON.stringify(PAGE));

    await read({ from: FROM, to: TO, cursor: "next+/=" });

    expect(Object.fromEntries(sentUrl().searchParams)).toEqual({
      limit: "50",
      from: FROM,
      to: TO,
      cursor: "next+/=",
    });
  });

  it.each([
    { name: "a 401", status: 401, body: "{}", kind: "unauthorized" },
    { name: "a 403", status: 403, body: "{}", kind: "unauthorized" },
    {
      name: "a 500",
      status: 500,
      body: JSON.stringify(PAGE),
      kind: "network-error",
    },
    {
      name: "a 200 body that is no page",
      status: 200,
      body: "<html>",
      kind: "network-error",
    },
  ])("answers $kind for $name", async ({ status, body, kind }) => {
    respond(status, body);

    expect(await read(FIRST_PAGE)).toEqual({ kind });
  });

  it("answers network-error when the request never gets an answer", async () => {
    fetchMock.mockRejectedValue(new TypeError("Failed to fetch"));

    expect(await read(FIRST_PAGE)).toEqual({ kind: "network-error" });
  });
});
