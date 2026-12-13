import { afterEach, describe, expect, it, vi, type Mock } from "vitest";
import {
  authorizeSnowflakeSessionViaHttp,
  decideSandboxAccessRequestViaHttp,
  endSnowflakeSessionViaHttp,
  redeemSnowflakeSessionViaHttp,
  revokeSandboxAccessViaHttp,
} from "../sandbox-secrets";

const BASE = "https://auth.example.test";
const BEARER = "user-jwt";
const ENV_ID = "env_team-1";
const HOST_ID = "host_abc-123";
const REQUEST_ID = "req_01JBZ8K3M4N5P6Q7R8S9T0VWXY";
const ACCESS_ID = "acc_01JBZ8K3M4N5P6Q7R8S9T0VWXY";
const ENV_URL = `${BASE}/api/v3/environments/${ENV_ID}`;
const SESSIONS_URL = `${ENV_URL}/secrets/hosts/${HOST_ID}/snowflake-sessions`;

const INVALID_ID_RESULT = {
  kind: "network-error",
  detail: "the id is not one path segment",
};

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

function stubFetch(respond: () => Response): Mock<typeof fetch> {
  const fetchMock = vi.fn<typeof fetch>(() => Promise.resolve(respond()));
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

function postedTo(fetchMock: Mock<typeof fetch>): {
  url: unknown;
  method: string | undefined;
  body: unknown;
} {
  const [url, init] = fetchMock.mock.calls[0];
  return { url, method: init?.method, body: init?.body };
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("decideSandboxAccessRequestViaHttp", () => {
  it("POSTs the decision to the sandbox-access decide route", async () => {
    const fetchMock = stubFetch(() =>
      jsonResponse(200, { status: "approved" }),
    );

    const result = await decideSandboxAccessRequestViaHttp(
      BASE,
      BEARER,
      ENV_ID,
      REQUEST_ID,
      "approve",
    );

    expect(postedTo(fetchMock)).toEqual({
      url: `${ENV_URL}/sandbox-access/requests/${REQUEST_ID}/decide`,
      method: "POST",
      body: JSON.stringify({ decision: "approve" }),
    });
    expect(result).toEqual({
      kind: "ok",
      status: "approved",
      decidedBy: null,
    });
  });

  it("reads a 409 as a conflict carrying its code and who answered", async () => {
    stubFetch(() =>
      jsonResponse(409, {
        status: "pending",
        code: "sandbox_access_route_required",
        decidedBy: "Sam",
      }),
    );

    await expect(
      decideSandboxAccessRequestViaHttp(
        BASE,
        BEARER,
        ENV_ID,
        REQUEST_ID,
        "decline",
      ),
    ).resolves.toEqual({
      kind: "conflict",
      status: "pending",
      code: "sandbox_access_route_required",
      decidedBy: "Sam",
    });
  });

  it("reads a 404 as not-found and a 401 as unauthorized", async () => {
    stubFetch(() => jsonResponse(404, {}));
    await expect(
      decideSandboxAccessRequestViaHttp(
        BASE,
        BEARER,
        ENV_ID,
        REQUEST_ID,
        "approve",
      ),
    ).resolves.toEqual({ kind: "not-found" });

    stubFetch(() => jsonResponse(401, {}));
    await expect(
      decideSandboxAccessRequestViaHttp(
        BASE,
        BEARER,
        ENV_ID,
        REQUEST_ID,
        "approve",
      ),
    ).resolves.toEqual({ kind: "unauthorized" });
  });

  it("refuses an invalid id without a request", async () => {
    const fetchMock = stubFetch(() =>
      jsonResponse(200, { status: "approved" }),
    );

    await expect(
      decideSandboxAccessRequestViaHttp(BASE, BEARER, ENV_ID, "a/b", "approve"),
    ).resolves.toEqual(INVALID_ID_RESULT);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe("revokeSandboxAccessViaHttp", () => {
  it("POSTs an empty object to the access's revoke route", async () => {
    const fetchMock = stubFetch(() => jsonResponse(200, { status: "revoked" }));

    const result = await revokeSandboxAccessViaHttp(
      BASE,
      BEARER,
      ENV_ID,
      ACCESS_ID,
    );

    expect(postedTo(fetchMock)).toEqual({
      url: `${ENV_URL}/sandbox-access/${ACCESS_ID}/revoke`,
      method: "POST",
      body: "{}",
    });
    expect(result).toEqual({ kind: "ok", status: "revoked" });
  });

  it("reads a 404 as not-found and refuses an invalid id without a request", async () => {
    stubFetch(() => jsonResponse(404, {}));
    await expect(
      revokeSandboxAccessViaHttp(BASE, BEARER, ENV_ID, ACCESS_ID),
    ).resolves.toEqual({ kind: "not-found" });

    const fetchMock = stubFetch(() => jsonResponse(200, { status: "revoked" }));
    await expect(
      revokeSandboxAccessViaHttp(BASE, BEARER, ENV_ID, ".."),
    ).resolves.toEqual(INVALID_ID_RESULT);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe("Snowflake session calls", () => {
  const AUTHORIZATION = {
    id: "auth_1",
    accountHost: "acme-test.snowflakecomputing.com",
    authorizeUrl: "https://acme-test.snowflakecomputing.com/oauth/authorize",
    clientId: "client-1",
    expiresAt: 1_900_000_000_000,
  };
  const SESSION = {
    route: "route-1",
    accountHost: AUTHORIZATION.accountHost,
    loginName: null,
    expiresAt: 1_900_000_000_000,
  };

  it("authorize posts the route and returns the authorization", async () => {
    const fetchMock = stubFetch(() =>
      jsonResponse(200, { authorization: AUTHORIZATION }),
    );

    const result = await authorizeSnowflakeSessionViaHttp(
      BASE,
      BEARER,
      ENV_ID,
      HOST_ID,
      "route-1",
    );

    expect(postedTo(fetchMock)).toEqual({
      url: `${SESSIONS_URL}/authorize`,
      method: "POST",
      body: JSON.stringify({ route: "route-1" }),
    });
    expect(result).toEqual({ kind: "ok", authorization: AUTHORIZATION });
  });

  it("redeem posts the four fields and returns the session", async () => {
    const fetchMock = stubFetch(() => jsonResponse(200, { session: SESSION }));

    const result = await redeemSnowflakeSessionViaHttp(
      BASE,
      BEARER,
      ENV_ID,
      HOST_ID,
      {
        authorizationId: "auth_1",
        code: "code-1",
        codeVerifier: "verifier-1",
        redirectUri: "http://127.0.0.1:54321",
      },
    );

    expect(postedTo(fetchMock)).toEqual({
      url: `${SESSIONS_URL}/redeem`,
      method: "POST",
      body: JSON.stringify({
        authorizationId: "auth_1",
        code: "code-1",
        codeVerifier: "verifier-1",
        redirectUri: "http://127.0.0.1:54321",
      }),
    });
    expect(result).toEqual({ kind: "ok", session: SESSION });
  });

  it("end posts the route and returns whether a session was open", async () => {
    const fetchMock = stubFetch(() => jsonResponse(200, { ended: true }));

    const result = await endSnowflakeSessionViaHttp(
      BASE,
      BEARER,
      ENV_ID,
      HOST_ID,
      "route-1",
    );

    expect(postedTo(fetchMock)).toEqual({
      url: `${SESSIONS_URL}/end`,
      method: "POST",
      body: JSON.stringify({ route: "route-1" }),
    });
    expect(result).toEqual({ kind: "ok", ended: true });
  });

  it("reads a coded refusal as refused with its status and code", async () => {
    stubFetch(() =>
      jsonResponse(410, { code: "snowflake_authorization_expired" }),
    );

    await expect(
      authorizeSnowflakeSessionViaHttp(
        BASE,
        BEARER,
        ENV_ID,
        HOST_ID,
        "route-1",
      ),
    ).resolves.toEqual({
      kind: "refused",
      status: 410,
      code: "snowflake_authorization_expired",
    });
  });

  it("reads a plain 403 as refused forbidden, a plain 404 as not-found, a 401 as unauthorized", async () => {
    stubFetch(() => jsonResponse(403, {}));
    await expect(
      endSnowflakeSessionViaHttp(BASE, BEARER, ENV_ID, HOST_ID, "route-1"),
    ).resolves.toEqual({ kind: "refused", status: 403, code: "forbidden" });

    stubFetch(() => jsonResponse(404, {}));
    await expect(
      endSnowflakeSessionViaHttp(BASE, BEARER, ENV_ID, HOST_ID, "route-1"),
    ).resolves.toEqual({ kind: "not-found" });

    stubFetch(() => jsonResponse(401, { code: "ignored" }));
    await expect(
      endSnowflakeSessionViaHttp(BASE, BEARER, ENV_ID, HOST_ID, "route-1"),
    ).resolves.toEqual({ kind: "unauthorized", status: 401 });
  });

  it("refuses an invalid host id without a request", async () => {
    const fetchMock = stubFetch(() => jsonResponse(200, { ended: true }));

    await expect(
      endSnowflakeSessionViaHttp(BASE, BEARER, ENV_ID, "a/b", "route-1"),
    ).resolves.toEqual(INVALID_ID_RESULT);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
