import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
  type Mock,
} from "vitest";
import {
  SANDBOX_SECRETS_FETCH_TIMEOUT_MS,
  decideSecretRequestViaHttp,
  replaceEnvironmentApiKeyViaHttp,
  fetchEnvironmentProvidersViaHttp,
  fetchSandboxGrantsViaHttp,
  fetchTeamEnvironmentViaHttp,
  fetchGrantRequestDetailViaHttp,
  fetchPendingGrantRequestsViaHttp,
  resolveGrantRequestViaHttp,
} from "../sandbox-secrets";
import { createOpaqueRedirectResponse } from "../../test-fixtures/opaque-redirect";

const BASE = "https://auth.example.test";
const BEARER = "user-jwt";
const ENV_ID = "env_team-1";
const HOST_ID = "host_abc-123";
const REQUEST_ID = "req_01JBZ8K3M4N5P6Q7R8S9T0VWXY";

/** Ids that are not one plain path segment, so no URL is built from them. */
const UNSAFE_IDS = [
  "",
  ".",
  "..",
  "a/b",
  "../x",
  "a%2Fb",
  "odd id",
  "a?b",
  "a#b",
  "x".repeat(129),
] as const;

const INVALID_ID_RESULT = {
  kind: "network-error",
  detail: "the id is not one path segment",
};

const SUMMARY_BODY = {
  version: 3,
  grants: [
    {
      secretName: "DB_PASSWORD",
      kind: "password",
      protocol: "mysql",
      source: "approved",
      connectorName: null,
      rotation: null,
      routes: [
        {
          route: "route-1",
          destination: "db.example.com",
          port: 3306,
          unready: null,
        },
      ],
    },
  ],
  github: {
    linked: true,
    installations: [{ account: "traycerai", repositorySelection: "all" }],
  },
};

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

function textResponse(status: number, text: string): Response {
  return new Response(text, { status });
}

/** Stubs `fetch` with a responder that builds a fresh Response per call. */
function stubFetch(respond: () => Response): Mock<typeof fetch> {
  const fetchMock = vi.fn<typeof fetch>(() => Promise.resolve(respond()));
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

function stubRejectingFetch(error: unknown): Mock<typeof fetch> {
  const fetchMock = vi.fn<typeof fetch>(() => Promise.reject(error));
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("fetchSandboxGrantsViaHttp", () => {
  it("GETs the host's grants route with the user bearer and no body", async () => {
    const fetchMock = stubFetch(() => jsonResponse(200, SUMMARY_BODY));

    await fetchSandboxGrantsViaHttp(BASE, BEARER, ENV_ID, HOST_ID);

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock).toHaveBeenCalledWith(
      `${BASE}/api/v3/environments/${ENV_ID}/secrets/hosts/${HOST_ID}/grants`,
      expect.objectContaining({
        method: "GET",
        headers: {
          Authorization: `Bearer ${BEARER}`,
          Accept: "application/json",
        },
        body: null,
        signal: expect.any(AbortSignal),
      }),
    );
  });

  it("joins the path onto a base URL that already ends in a slash", async () => {
    const fetchMock = stubFetch(() => jsonResponse(200, SUMMARY_BODY));

    await fetchSandboxGrantsViaHttp(`${BASE}/`, BEARER, ENV_ID, HOST_ID);

    expect(fetchMock).toHaveBeenCalledWith(
      `${BASE}/api/v3/environments/${ENV_ID}/secrets/hosts/${HOST_ID}/grants`,
      expect.objectContaining({ method: "GET" }),
    );
  });

  it("keeps a path prefix on the base URL", async () => {
    const fetchMock = stubFetch(() => jsonResponse(200, SUMMARY_BODY));

    await fetchSandboxGrantsViaHttp(`${BASE}/gateway`, BEARER, ENV_ID, HOST_ID);

    expect(fetchMock).toHaveBeenCalledWith(
      `${BASE}/gateway/api/v3/environments/${ENV_ID}/secrets/hosts/${HOST_ID}/grants`,
      expect.objectContaining({ method: "GET" }),
    );
  });

  it("bounds the call with a positive timeout", () => {
    expect(SANDBOX_SECRETS_FETCH_TIMEOUT_MS).toBeGreaterThan(0);
  });

  it("returns the parsed summary on a 200", async () => {
    stubFetch(() => jsonResponse(200, SUMMARY_BODY));

    const result = await fetchSandboxGrantsViaHttp(
      BASE,
      BEARER,
      ENV_ID,
      HOST_ID,
    );

    expect(result).toEqual({ kind: "ok", summary: SUMMARY_BODY });
  });

  it("fills the defaults of a sparse 200 and drops fields it does not know", async () => {
    stubFetch(() =>
      jsonResponse(200, {
        version: 1,
        grants: [
          {
            secretName: "TOKEN",
            kind: "token",
            protocol: "https",
            source: "default",
            futureField: true,
          },
        ],
        futureTopLevel: 1,
      }),
    );

    const result = await fetchSandboxGrantsViaHttp(
      BASE,
      BEARER,
      ENV_ID,
      HOST_ID,
    );

    expect(result).toEqual({
      kind: "ok",
      summary: {
        version: 1,
        grants: [
          {
            secretName: "TOKEN",
            kind: "token",
            protocol: "https",
            source: "default",
            connectorName: null,
            rotation: null,
            routes: [],
          },
        ],
        github: null,
      },
    });
  });

  it("fails a 200 whose body does not match the contract", async () => {
    stubFetch(() => jsonResponse(200, { grants: "none" }));

    await expect(
      fetchSandboxGrantsViaHttp(BASE, BEARER, ENV_ID, HOST_ID),
    ).resolves.toEqual({
      kind: "network-error",
      detail: "the grants summary did not match the contract",
    });
  });

  it("fails a 200 with a body that is not JSON", async () => {
    stubFetch(() => textResponse(200, "<html>proxy error</html>"));

    await expect(
      fetchSandboxGrantsViaHttp(BASE, BEARER, ENV_ID, HOST_ID),
    ).resolves.toEqual({
      kind: "network-error",
      detail: "the grants summary did not match the contract",
    });
  });

  it("fails a 200 with an empty body", async () => {
    stubFetch(() => textResponse(200, ""));

    await expect(
      fetchSandboxGrantsViaHttp(BASE, BEARER, ENV_ID, HOST_ID),
    ).resolves.toEqual({
      kind: "network-error",
      detail: "the grants summary did not match the contract",
    });
  });

  it.each([401, 403])("reads a %i as unauthorized", async (status) => {
    stubFetch(() => jsonResponse(status, { error: "no" }));

    await expect(
      fetchSandboxGrantsViaHttp(BASE, BEARER, ENV_ID, HOST_ID),
    ).resolves.toEqual({ kind: "unauthorized", status });
  });

  it("reads a 404 as not-found, even with an unparsable body", async () => {
    stubFetch(() => textResponse(404, "<html>not found</html>"));

    await expect(
      fetchSandboxGrantsViaHttp(BASE, BEARER, ENV_ID, HOST_ID),
    ).resolves.toEqual({ kind: "not-found" });
  });

  it.each([500, 502, 400, 409, 201])(
    "reads a %i as a network error naming the status",
    async (status) => {
      stubFetch(() => jsonResponse(status, SUMMARY_BODY));

      await expect(
        fetchSandboxGrantsViaHttp(BASE, BEARER, ENV_ID, HOST_ID),
      ).resolves.toEqual({
        kind: "network-error",
        detail: `the broker answered HTTP ${status}`,
      });
    },
  );

  it("reads a thrown fetch as a network error that names only the error class", async () => {
    stubRejectingFetch(new TypeError("connect ECONNREFUSED 10.0.0.1:443"));

    await expect(
      fetchSandboxGrantsViaHttp(BASE, BEARER, ENV_ID, HOST_ID),
    ).resolves.toEqual({
      kind: "network-error",
      detail: "the request never completed (TypeError)",
    });
  });

  it("reads a thrown non-Error as a network error", async () => {
    stubRejectingFetch("offline");

    await expect(
      fetchSandboxGrantsViaHttp(BASE, BEARER, ENV_ID, HOST_ID),
    ).resolves.toEqual({
      kind: "network-error",
      detail: "the request never completed",
    });
  });

  it.each(UNSAFE_IDS)(
    "refuses the host id %j before any request",
    async (hostId) => {
      const fetchMock = stubFetch(() => jsonResponse(200, SUMMARY_BODY));

      await expect(
        fetchSandboxGrantsViaHttp(BASE, BEARER, ENV_ID, hostId),
      ).resolves.toEqual(INVALID_ID_RESULT);

      expect(fetchMock).not.toHaveBeenCalled();
    },
  );

  it("accepts a 128-character id", async () => {
    const fetchMock = stubFetch(() => jsonResponse(200, SUMMARY_BODY));
    const hostId = "h".repeat(128);

    await fetchSandboxGrantsViaHttp(BASE, BEARER, ENV_ID, hostId);

    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});

describe("decideSecretRequestViaHttp", () => {
  it("POSTs the decision as JSON to the request's decide route with the user bearer", async () => {
    const fetchMock = stubFetch(() =>
      jsonResponse(200, { status: "approved" }),
    );

    await decideSecretRequestViaHttp(
      BASE,
      BEARER,
      ENV_ID,
      REQUEST_ID,
      "approve",
    );

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock).toHaveBeenCalledWith(
      `${BASE}/api/v3/environments/${ENV_ID}/secrets/requests/${REQUEST_ID}/decide`,
      expect.objectContaining({
        method: "POST",
        headers: {
          Authorization: `Bearer ${BEARER}`,
          Accept: "application/json",
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ decision: "approve" }),
        signal: expect.any(AbortSignal),
      }),
    );
  });

  it.each(["approve", "approve_default", "decline"] as const)(
    "sends the %s decision as the body",
    async (decision) => {
      const fetchMock = stubFetch(() =>
        jsonResponse(200, { status: "approved" }),
      );

      await decideSecretRequestViaHttp(
        BASE,
        BEARER,
        ENV_ID,
        REQUEST_ID,
        decision,
      );

      expect(fetchMock).toHaveBeenCalledWith(
        expect.stringContaining("/decide"),
        expect.objectContaining({ body: JSON.stringify({ decision }) }),
      );
    },
  );

  it("returns ok with the status of a 200", async () => {
    stubFetch(() => jsonResponse(200, { status: "approved_default" }));

    await expect(
      decideSecretRequestViaHttp(
        BASE,
        BEARER,
        ENV_ID,
        REQUEST_ID,
        "approve_default",
      ),
    ).resolves.toEqual({
      kind: "ok",
      status: "approved_default",
      decidedBy: null,
    });
  });

  it("returns ok when a 200 carries a code too", async () => {
    stubFetch(() => jsonResponse(200, { status: "declined", code: null }));

    await expect(
      decideSecretRequestViaHttp(BASE, BEARER, ENV_ID, REQUEST_ID, "decline"),
    ).resolves.toEqual({ kind: "ok", status: "declined", decidedBy: null });
  });

  it("fails a 200 whose body does not match the contract", async () => {
    stubFetch(() => jsonResponse(200, { decided: true }));

    await expect(
      decideSecretRequestViaHttp(BASE, BEARER, ENV_ID, REQUEST_ID, "approve"),
    ).resolves.toEqual({
      kind: "network-error",
      detail: "the decision's answer did not match the contract",
    });
  });

  it("fails a 200 with a body that is not JSON", async () => {
    stubFetch(() => textResponse(200, "ok"));

    await expect(
      decideSecretRequestViaHttp(BASE, BEARER, ENV_ID, REQUEST_ID, "approve"),
    ).resolves.toEqual({
      kind: "network-error",
      detail: "the decision's answer did not match the contract",
    });
  });

  it("fails a 200 with an empty status", async () => {
    stubFetch(() => jsonResponse(200, { status: "" }));

    await expect(
      decideSecretRequestViaHttp(BASE, BEARER, ENV_ID, REQUEST_ID, "approve"),
    ).resolves.toEqual({
      kind: "network-error",
      detail: "the decision's answer did not match the contract",
    });
  });

  it("returns a conflict with the standing status and no code on a 409", async () => {
    stubFetch(() => jsonResponse(409, { status: "declined" }));

    await expect(
      decideSecretRequestViaHttp(BASE, BEARER, ENV_ID, REQUEST_ID, "approve"),
    ).resolves.toEqual({
      kind: "conflict",
      status: "declined",
      code: null,
      decidedBy: null,
    });
  });

  it("returns a conflict for an expired request", async () => {
    stubFetch(() => jsonResponse(409, { status: "expired" }));

    await expect(
      decideSecretRequestViaHttp(BASE, BEARER, ENV_ID, REQUEST_ID, "approve"),
    ).resolves.toEqual({
      kind: "conflict",
      status: "expired",
      code: null,
      decidedBy: null,
    });
  });

  it("returns a conflict carrying the secret_required code", async () => {
    stubFetch(() =>
      jsonResponse(409, { status: "pending", code: "secret_required" }),
    );

    await expect(
      decideSecretRequestViaHttp(BASE, BEARER, ENV_ID, REQUEST_ID, "approve"),
    ).resolves.toEqual({
      kind: "conflict",
      status: "pending",
      code: "secret_required",
      decidedBy: null,
    });
  });

  it("returns a conflict carrying a code it does not know", async () => {
    stubFetch(() =>
      jsonResponse(409, { status: "pending", code: "some_future_code" }),
    );

    await expect(
      decideSecretRequestViaHttp(BASE, BEARER, ENV_ID, REQUEST_ID, "approve"),
    ).resolves.toEqual({
      kind: "conflict",
      status: "pending",
      code: "some_future_code",
      decidedBy: null,
    });
  });

  it("fails a 409 whose body is not JSON", async () => {
    stubFetch(() => textResponse(409, "<html>conflict</html>"));

    await expect(
      decideSecretRequestViaHttp(BASE, BEARER, ENV_ID, REQUEST_ID, "approve"),
    ).resolves.toEqual({
      kind: "network-error",
      detail: "the decision's answer did not match the contract",
    });
  });

  it("fails a 409 with an empty body", async () => {
    stubFetch(() => textResponse(409, ""));

    await expect(
      decideSecretRequestViaHttp(BASE, BEARER, ENV_ID, REQUEST_ID, "approve"),
    ).resolves.toEqual({
      kind: "network-error",
      detail: "the decision's answer did not match the contract",
    });
  });

  it("fails a 409 whose body has no status", async () => {
    stubFetch(() => jsonResponse(409, { code: "secret_required" }));

    await expect(
      decideSecretRequestViaHttp(BASE, BEARER, ENV_ID, REQUEST_ID, "approve"),
    ).resolves.toEqual({
      kind: "network-error",
      detail: "the decision's answer did not match the contract",
    });
  });

  it.each([401, 403])("reads a %i as unauthorized", async (status) => {
    stubFetch(() => jsonResponse(status, { error: "no" }));

    await expect(
      decideSecretRequestViaHttp(BASE, BEARER, ENV_ID, REQUEST_ID, "approve"),
    ).resolves.toEqual({ kind: "unauthorized", status });
  });

  it("reads a 404 as not-found, even with an unparsable body", async () => {
    stubFetch(() => textResponse(404, "<html>not found</html>"));

    await expect(
      decideSecretRequestViaHttp(BASE, BEARER, ENV_ID, REQUEST_ID, "approve"),
    ).resolves.toEqual({ kind: "not-found" });
  });

  it.each([500, 502, 400, 201])(
    "reads a %i as a network error naming the status",
    async (status) => {
      stubFetch(() => jsonResponse(status, { status: "approved" }));

      await expect(
        decideSecretRequestViaHttp(BASE, BEARER, ENV_ID, REQUEST_ID, "approve"),
      ).resolves.toEqual({
        kind: "network-error",
        detail: `the broker answered HTTP ${status}`,
      });
    },
  );

  it("reads a thrown fetch as a network error that names only the error class", async () => {
    stubRejectingFetch(new TypeError("connect ECONNREFUSED 10.0.0.1:443"));

    await expect(
      decideSecretRequestViaHttp(BASE, BEARER, ENV_ID, REQUEST_ID, "approve"),
    ).resolves.toEqual({
      kind: "network-error",
      detail: "the request never completed (TypeError)",
    });
  });

  it.each(UNSAFE_IDS)(
    "refuses the request id %j before any request",
    async (requestId) => {
      const fetchMock = stubFetch(() =>
        jsonResponse(200, { status: "approved" }),
      );

      await expect(
        decideSecretRequestViaHttp(BASE, BEARER, ENV_ID, requestId, "approve"),
      ).resolves.toEqual(INVALID_ID_RESULT);

      expect(fetchMock).not.toHaveBeenCalled();
    },
  );
});

const ME_URL = `${BASE}/api/v3/environments/me`;
const PERSONAL_ENV_ID = "env_personal-9";

/** Stubs `fetch` with one responder per call, in order, and records the urls. */
function stubFetchSequence(
  responders: readonly (() => Response)[],
): Mock<typeof fetch> {
  let index = 0;
  const fetchMock = vi.fn<typeof fetch>(() => {
    const respond = responders[index];
    index += 1;
    if (respond === undefined) {
      return Promise.reject(new Error("unexpected extra fetch"));
    }
    return Promise.resolve(respond());
  });
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

describe("an environment id of null (Personal)", () => {
  it("reads environments/me first, then roots the grants call there", async () => {
    const fetchMock = stubFetchSequence([
      () => jsonResponse(200, { environmentId: PERSONAL_ENV_ID }),
      () => jsonResponse(200, SUMMARY_BODY),
    ]);

    const result = await fetchSandboxGrantsViaHttp(BASE, BEARER, null, HOST_ID);

    expect(result).toEqual({ kind: "ok", summary: SUMMARY_BODY });
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(fetchMock).toHaveBeenNthCalledWith(
      1,
      ME_URL,
      expect.objectContaining({
        method: "GET",
        headers: {
          Authorization: `Bearer ${BEARER}`,
          Accept: "application/json",
        },
        body: null,
      }),
    );
    expect(fetchMock).toHaveBeenNthCalledWith(
      2,
      `${BASE}/api/v3/environments/${PERSONAL_ENV_ID}/secrets/hosts/${HOST_ID}/grants`,
      expect.objectContaining({ method: "GET" }),
    );
  });

  it("reads environments/me first, then roots the decide call there", async () => {
    const fetchMock = stubFetchSequence([
      () => jsonResponse(200, { environmentId: PERSONAL_ENV_ID }),
      () => jsonResponse(200, { status: "approved" }),
    ]);

    const result = await decideSecretRequestViaHttp(
      BASE,
      BEARER,
      null,
      REQUEST_ID,
      "approve",
    );

    expect(result).toEqual({ kind: "ok", status: "approved", decidedBy: null });
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(fetchMock).toHaveBeenNthCalledWith(
      1,
      ME_URL,
      expect.objectContaining({ method: "GET" }),
    );
    expect(fetchMock).toHaveBeenNthCalledWith(
      2,
      `${BASE}/api/v3/environments/${PERSONAL_ENV_ID}/secrets/requests/${REQUEST_ID}/decide`,
      expect.objectContaining({
        method: "POST",
        body: JSON.stringify({ decision: "approve" }),
      }),
    );
  });

  it("does not read environments/me when the environment is given", async () => {
    const fetchMock = stubFetch(() => jsonResponse(200, SUMMARY_BODY));

    await fetchSandboxGrantsViaHttp(BASE, BEARER, ENV_ID, HOST_ID);

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock).not.toHaveBeenCalledWith(ME_URL, expect.anything());
  });

  it.each([401, 403])(
    "returns a %i from environments/me as unauthorized, without the second call",
    async (status) => {
      const fetchMock = stubFetch(() => jsonResponse(status, { error: "no" }));

      await expect(
        fetchSandboxGrantsViaHttp(BASE, BEARER, null, HOST_ID),
      ).resolves.toEqual({ kind: "unauthorized", status });
      expect(fetchMock).toHaveBeenCalledTimes(1);
    },
  );

  it("returns a 404 from environments/me as not-found, without the second call", async () => {
    const fetchMock = stubFetch(() => textResponse(404, "<html>nope</html>"));

    await expect(
      decideSecretRequestViaHttp(BASE, BEARER, null, REQUEST_ID, "approve"),
    ).resolves.toEqual({ kind: "not-found" });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it.each([
    [
      "an HTTP 500",
      () => jsonResponse(500, { environmentId: PERSONAL_ENV_ID }),
    ],
    ["a body that is not JSON", () => textResponse(200, "<html>proxy</html>")],
    ["an empty body", () => textResponse(200, "")],
    ["a body with no environmentId", () => jsonResponse(200, { id: "x" })],
    ["an empty environmentId", () => jsonResponse(200, { environmentId: "" })],
  ])(
    "returns %s from environments/me as a network error, without the second call",
    async (_name, respond) => {
      const fetchMock = stubFetch(respond);

      await expect(
        fetchSandboxGrantsViaHttp(BASE, BEARER, null, HOST_ID),
      ).resolves.toEqual({
        kind: "network-error",
        detail: expect.any(String),
      });
      expect(fetchMock).toHaveBeenCalledTimes(1);
    },
  );

  it("names the contract mismatch when environments/me answers a bad body", async () => {
    stubFetch(() => jsonResponse(200, { id: "x" }));

    await expect(
      fetchSandboxGrantsViaHttp(BASE, BEARER, null, HOST_ID),
    ).resolves.toEqual({
      kind: "network-error",
      detail: "the environment answer did not match the contract",
    });
  });

  it("returns a thrown environments/me fetch as a network error, without the second call", async () => {
    const fetchMock = stubRejectingFetch(new TypeError("offline"));

    await expect(
      decideSecretRequestViaHttp(BASE, BEARER, null, REQUEST_ID, "approve"),
    ).resolves.toEqual({
      kind: "network-error",
      detail: "the request never completed (TypeError)",
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("refuses an environmentId from environments/me that is not one path segment", async () => {
    const fetchMock = stubFetch(() =>
      jsonResponse(200, { environmentId: "../secrets" }),
    );

    await expect(
      fetchSandboxGrantsViaHttp(BASE, BEARER, null, HOST_ID),
    ).resolves.toEqual(INVALID_ID_RESULT);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("refuses a bad host id before even reading environments/me", async () => {
    const fetchMock = stubFetch(() => jsonResponse(200, SUMMARY_BODY));

    await expect(
      fetchSandboxGrantsViaHttp(BASE, BEARER, null, "a/b"),
    ).resolves.toEqual(INVALID_ID_RESULT);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe("a bad environment id", () => {
  it.each(UNSAFE_IDS)(
    "refuses the environment id %j for the grants call before any request",
    async (environmentId) => {
      const fetchMock = stubFetch(() => jsonResponse(200, SUMMARY_BODY));

      await expect(
        fetchSandboxGrantsViaHttp(BASE, BEARER, environmentId, HOST_ID),
      ).resolves.toEqual(INVALID_ID_RESULT);

      expect(fetchMock).not.toHaveBeenCalled();
    },
  );

  it.each(UNSAFE_IDS)(
    "refuses the environment id %j for the decide call before any request",
    async (environmentId) => {
      const fetchMock = stubFetch(() =>
        jsonResponse(200, { status: "approved" }),
      );

      await expect(
        decideSecretRequestViaHttp(
          BASE,
          BEARER,
          environmentId,
          REQUEST_ID,
          "approve",
        ),
      ).resolves.toEqual(INVALID_ID_RESULT);

      expect(fetchMock).not.toHaveBeenCalled();
    },
  );
});

describe("decidedBy on the decide answer", () => {
  it("carries the name of the person whose answer settled a 200", async () => {
    stubFetch(() =>
      jsonResponse(200, { status: "approved_default", decidedBy: "Ana" }),
    );

    await expect(
      decideSecretRequestViaHttp(
        BASE,
        BEARER,
        ENV_ID,
        REQUEST_ID,
        "approve_default",
      ),
    ).resolves.toEqual({
      kind: "ok",
      status: "approved_default",
      decidedBy: "Ana",
    });
  });

  it("carries the name of the person who got there first on a 409", async () => {
    stubFetch(() =>
      jsonResponse(409, { status: "approved", decidedBy: "Ana" }),
    );

    await expect(
      decideSecretRequestViaHttp(BASE, BEARER, ENV_ID, REQUEST_ID, "decline"),
    ).resolves.toEqual({
      kind: "conflict",
      status: "approved",
      code: null,
      decidedBy: "Ana",
    });
  });

  it("reads a null decidedBy as null", async () => {
    stubFetch(() => jsonResponse(409, { status: "expired", decidedBy: null }));

    await expect(
      decideSecretRequestViaHttp(BASE, BEARER, ENV_ID, REQUEST_ID, "approve"),
    ).resolves.toEqual({
      kind: "conflict",
      status: "expired",
      code: null,
      decidedBy: null,
    });
  });

  it("fails an answer whose decidedBy is an empty string", async () => {
    stubFetch(() => jsonResponse(200, { status: "approved", decidedBy: "" }));

    await expect(
      decideSecretRequestViaHttp(BASE, BEARER, ENV_ID, REQUEST_ID, "approve"),
    ).resolves.toEqual({
      kind: "network-error",
      detail: "the decision's answer did not match the contract",
    });
  });
});

const TEAM_ID = "team-acme";

describe("fetchTeamEnvironmentViaHttp", () => {
  it("GETs the team's environment route with the user bearer and no body", async () => {
    const fetchMock = stubFetch(() =>
      jsonResponse(200, { environmentId: "env_acme" }),
    );

    await fetchTeamEnvironmentViaHttp(BASE, BEARER, TEAM_ID);

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock).toHaveBeenCalledWith(
      `${BASE}/api/v3/teams/${TEAM_ID}/environment`,
      expect.objectContaining({
        method: "GET",
        headers: {
          Authorization: `Bearer ${BEARER}`,
          Accept: "application/json",
        },
        body: null,
        signal: expect.any(AbortSignal),
      }),
    );
  });

  it("joins the path onto a base URL that already ends in a slash", async () => {
    const fetchMock = stubFetch(() =>
      jsonResponse(200, { environmentId: "env_acme" }),
    );

    await fetchTeamEnvironmentViaHttp(`${BASE}/`, BEARER, TEAM_ID);

    expect(fetchMock).toHaveBeenCalledWith(
      `${BASE}/api/v3/teams/${TEAM_ID}/environment`,
      expect.objectContaining({ method: "GET" }),
    );
  });

  it("returns the environment id on a 200", async () => {
    stubFetch(() => jsonResponse(200, { environmentId: "env_acme" }));

    await expect(
      fetchTeamEnvironmentViaHttp(BASE, BEARER, TEAM_ID),
    ).resolves.toEqual({ kind: "ok", environmentId: "env_acme" });
  });

  it("reads a 404 as not-a-member, even with an unparsable body", async () => {
    stubFetch(() => textResponse(404, "<html>not found</html>"));

    await expect(
      fetchTeamEnvironmentViaHttp(BASE, BEARER, TEAM_ID),
    ).resolves.toEqual({ kind: "not-a-member" });
  });

  it("reads a 401 and a 403 as unauthorized", async () => {
    stubFetch(() => jsonResponse(401, { error: "bad token" }));
    await expect(
      fetchTeamEnvironmentViaHttp(BASE, BEARER, TEAM_ID),
    ).resolves.toEqual({ kind: "unauthorized", status: 401 });

    stubFetch(() => jsonResponse(403, { error: "forbidden" }));
    await expect(
      fetchTeamEnvironmentViaHttp(BASE, BEARER, TEAM_ID),
    ).resolves.toEqual({ kind: "unauthorized" });
  });

  it("fails a 200 whose body has no environment id, is empty or is not JSON", async () => {
    const mismatch = {
      kind: "network-error",
      detail: "the environment answer did not match the contract",
    };
    for (const respond of [
      () => jsonResponse(200, {}),
      () => jsonResponse(200, { environmentId: "" }),
      () => textResponse(200, ""),
      () => textResponse(200, "<html>proxy</html>"),
    ]) {
      stubFetch(respond);
      await expect(
        fetchTeamEnvironmentViaHttp(BASE, BEARER, TEAM_ID),
      ).resolves.toEqual(mismatch);
    }
  });

  it("fails a status it has no meaning for, even with a well-formed body", async () => {
    stubFetch(() => jsonResponse(500, { environmentId: "env_acme" }));

    await expect(
      fetchTeamEnvironmentViaHttp(BASE, BEARER, TEAM_ID),
    ).resolves.toEqual({
      kind: "network-error",
      detail: "the environment answer did not match the contract",
    });
  });

  it("refuses an environment id the server returns that is not one path segment", async () => {
    stubFetch(() => jsonResponse(200, { environmentId: "a/b" }));

    await expect(
      fetchTeamEnvironmentViaHttp(BASE, BEARER, TEAM_ID),
    ).resolves.toEqual(INVALID_ID_RESULT);
  });

  it("reads a thrown fetch as a network error that names only the error class", async () => {
    stubRejectingFetch(new TypeError("connect ECONNREFUSED 10.0.0.1:443"));

    await expect(
      fetchTeamEnvironmentViaHttp(BASE, BEARER, TEAM_ID),
    ).resolves.toEqual({
      kind: "network-error",
      detail: "the request never completed (TypeError)",
    });
  });

  it("refuses a team id that is not one path segment before any request", async () => {
    const fetchMock = stubFetch(() =>
      jsonResponse(200, { environmentId: "env_acme" }),
    );

    for (const unsafe of UNSAFE_IDS) {
      await expect(
        fetchTeamEnvironmentViaHttp(BASE, BEARER, unsafe),
      ).resolves.toEqual(INVALID_ID_RESULT);
    }
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

const PROVIDERS_ENV_ID = "env_acme";
const SECRETS_URL = `${BASE}/api/v3/environments/${PROVIDERS_ENV_ID}/secrets`;
const CONNECTIONS_URL = `${SECRETS_URL}/harness-connections`;

/** Stubs `fetch` with a responder per URL, so the two reads can differ. */
function stubFetchByUrl(
  respond: (url: string) => Response,
): Mock<typeof fetch> {
  const fetchMock = vi.fn<typeof fetch>((input) =>
    Promise.resolve(respond(String(input))),
  );
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

/** The two reads answering `secrets` and `connections` (each a 200 body). */
function providersResponder(
  secrets: unknown,
  connections: unknown,
): (url: string) => Response {
  return (url) =>
    url === SECRETS_URL
      ? jsonResponse(200, secrets)
      : jsonResponse(200, connections);
}

describe("fetchEnvironmentProvidersViaHttp", () => {
  it("GETs the secrets list without a trailing slash and the harness connections, each with the user bearer and no body", async () => {
    const fetchMock = stubFetchByUrl(
      providersResponder({ secrets: [] }, { connections: [] }),
    );

    await fetchEnvironmentProvidersViaHttp(BASE, BEARER, PROVIDERS_ENV_ID);

    expect(fetchMock).toHaveBeenCalledTimes(2);
    const urls = fetchMock.mock.calls.map(([input]) => String(input)).sort();
    expect(urls).toEqual([SECRETS_URL, CONNECTIONS_URL].sort());
    for (const [, init] of fetchMock.mock.calls) {
      expect(init).toEqual(
        expect.objectContaining({
          method: "GET",
          headers: {
            Authorization: `Bearer ${BEARER}`,
            Accept: "application/json",
          },
          body: null,
        }),
      );
    }
  });

  it("counts provider secrets by kind and connected plans by status, and keeps no name", async () => {
    stubFetchByUrl(
      providersResponder(
        {
          secrets: [
            { kind: "provider", name: "ANTHROPIC_API_KEY" },
            { kind: "provider", name: "OPENAI_API_KEY" },
            { kind: "password", name: "DB_PASSWORD" },
            { kind: "token", name: "GH_TOKEN" },
          ],
        },
        {
          connections: [
            { status: "connected", harness: "claude" },
            { status: "pending", harness: "codex" },
            { status: "connected", harness: "gemini" },
            { status: "disconnected", harness: "amp" },
          ],
        },
      ),
    );

    await expect(
      fetchEnvironmentProvidersViaHttp(BASE, BEARER, PROVIDERS_ENV_ID),
    ).resolves.toEqual({
      kind: "ok",
      counts: { providerSecretCount: 2, connectedPlanCount: 2 },
    });
  });

  it("counts zero and zero for an environment with nothing", async () => {
    stubFetchByUrl(providersResponder({ secrets: [] }, { connections: [] }));

    await expect(
      fetchEnvironmentProvidersViaHttp(BASE, BEARER, PROVIDERS_ENV_ID),
    ).resolves.toEqual({
      kind: "ok",
      counts: { providerSecretCount: 0, connectedPlanCount: 0 },
    });
  });

  it("returns the failure of the secrets read when only it fails", async () => {
    for (const [status, expected] of [
      [401, { kind: "unauthorized", status: 401 }],
      [403, { kind: "unauthorized", status: 403 }],
      [404, { kind: "not-found" }],
      [500, { kind: "network-error", detail: "the broker answered HTTP 500" }],
    ] as const) {
      stubFetchByUrl((url) =>
        url === SECRETS_URL
          ? jsonResponse(status, { error: "x" })
          : jsonResponse(200, { connections: [{ status: "connected" }] }),
      );
      await expect(
        fetchEnvironmentProvidersViaHttp(BASE, BEARER, PROVIDERS_ENV_ID),
      ).resolves.toEqual(expected);
    }
  });

  it("returns the failure of the connections read when only it fails", async () => {
    for (const [status, expected] of [
      [403, { kind: "unauthorized", status: 403 }],
      [404, { kind: "not-found" }],
      [502, { kind: "network-error", detail: "the broker answered HTTP 502" }],
    ] as const) {
      stubFetchByUrl((url) =>
        url === CONNECTIONS_URL
          ? jsonResponse(status, { error: "x" })
          : jsonResponse(200, { secrets: [{ kind: "provider" }] }),
      );
      await expect(
        fetchEnvironmentProvidersViaHttp(BASE, BEARER, PROVIDERS_ENV_ID),
      ).resolves.toEqual(expected);
    }
  });

  it("reads one thrown fetch as a network error naming only the error class", async () => {
    const fetchMock = vi.fn<typeof fetch>((input) =>
      String(input) === CONNECTIONS_URL
        ? Promise.reject(new TypeError("connect ECONNREFUSED 10.0.0.1:443"))
        : Promise.resolve(jsonResponse(200, { secrets: [] })),
    );
    vi.stubGlobal("fetch", fetchMock);

    await expect(
      fetchEnvironmentProvidersViaHttp(BASE, BEARER, PROVIDERS_ENV_ID),
    ).resolves.toEqual({
      kind: "network-error",
      detail: "the request never completed (TypeError)",
    });
  });

  it("fails a 200 from either read whose body does not match the contract", async () => {
    const mismatch = {
      kind: "network-error",
      detail: "the providers answer did not match the contract",
    };
    stubFetchByUrl(providersResponder({ nope: true }, { connections: [] }));
    await expect(
      fetchEnvironmentProvidersViaHttp(BASE, BEARER, PROVIDERS_ENV_ID),
    ).resolves.toEqual(mismatch);

    stubFetchByUrl(providersResponder({ secrets: [] }, { connections: 4 }));
    await expect(
      fetchEnvironmentProvidersViaHttp(BASE, BEARER, PROVIDERS_ENV_ID),
    ).resolves.toEqual(mismatch);

    stubFetchByUrl((url) =>
      url === SECRETS_URL
        ? textResponse(200, "<html>proxy</html>")
        : jsonResponse(200, { connections: [] }),
    );
    await expect(
      fetchEnvironmentProvidersViaHttp(BASE, BEARER, PROVIDERS_ENV_ID),
    ).resolves.toEqual(mismatch);
  });

  it("refuses an environment id that is not one path segment before any request", async () => {
    const fetchMock = stubFetchByUrl(
      providersResponder({ secrets: [] }, { connections: [] }),
    );

    for (const unsafe of UNSAFE_IDS) {
      await expect(
        fetchEnvironmentProvidersViaHttp(BASE, BEARER, unsafe),
      ).resolves.toEqual(INVALID_ID_RESULT);
    }
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe("decideSecretRequestViaHttp on a fetch that ignores its signal", () => {
  const TIMED_OUT = {
    kind: "network-error",
    detail: "the request never completed (TimeoutError)",
  };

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

    const pending = decideSecretRequestViaHttp(
      BASE,
      BEARER,
      ENV_ID,
      REQUEST_ID,
      "approve",
    );
    void pending.then(() => {
      settled = true;
    });

    await vi.advanceTimersByTimeAsync(SANDBOX_SECRETS_FETCH_TIMEOUT_MS - 1);
    expect(settled).toBe(false);

    await vi.advanceTimersByTimeAsync(1);
    expect(settled).toBe(true);
    expect(await pending).toEqual(TIMED_OUT);
  });

  it("settles at the deadline as a network error when a 200 body never arrives", async () => {
    const response = new Response(null, { status: 200 });
    const text = vi
      .spyOn(response, "text")
      .mockImplementation(() => new Promise<string>(() => undefined));
    vi.stubGlobal(
      "fetch",
      vi.fn<typeof fetch>(async () => response),
    );
    let settled = false;

    const pending = decideSecretRequestViaHttp(
      BASE,
      BEARER,
      ENV_ID,
      REQUEST_ID,
      "approve",
    );
    void pending.then(() => {
      settled = true;
    });

    await vi.advanceTimersByTimeAsync(SANDBOX_SECRETS_FETCH_TIMEOUT_MS - 1);
    expect(text).toHaveBeenCalledTimes(1);
    expect(settled).toBe(false);

    await vi.advanceTimersByTimeAsync(1);
    expect(settled).toBe(true);
    expect(await pending).toEqual(TIMED_OUT);
  });
});

describe("replaceEnvironmentApiKeyViaHttp", () => {
  const request = {
    environmentId: ENV_ID,
    profileId: "profile.with.dots",
    harnessId: "claude",
    key: "synthetic-provider-key-DO-NOT-LOG",
    expectedHostId: null,
  };
  const binding = {
    connections: [{ profileId: request.profileId, bindingVersion: 7 }],
  };

  it("reads the exact own row and sends its binding version in the POST body", async () => {
    const replies = [
      jsonResponse(200, binding),
      jsonResponse(200, {
        profileId: request.profileId,
        harnessId: request.harnessId,
        kind: "api_key",
        status: "connected",
      }),
    ];
    const fetchMock = vi.fn<typeof fetch>(async () => {
      const response = replies.shift();
      if (response === undefined) throw new Error("no response configured");
      return response;
    });
    vi.stubGlobal("fetch", fetchMock);

    const result = await replaceEnvironmentApiKeyViaHttp(BASE, BEARER, request);

    expect(result).toEqual({ kind: "ok" });
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(fetchMock.mock.calls[0][0]).toBe(
      `${BASE}/api/v3/environments/${ENV_ID}/secrets/harness-connections`,
    );
    expect(fetchMock.mock.calls[0][1]).toMatchObject({
      method: "GET",
      body: null,
    });
    const post = fetchMock.mock.calls[1][1];
    expect(fetchMock.mock.calls[1][0]).toBe(
      `${BASE}/api/v3/environments/${ENV_ID}/secrets/harness-connections/${request.profileId}/connect`,
    );
    expect(post?.method).toBe("POST");
    expect(JSON.parse(String(post?.body))).toEqual({
      kind: "api_key",
      harnessId: "claude",
      key: request.key,
      expectedBindingVersion: 7,
    });
    expect(
      String(fetchMock.mock.calls[0][0]) + String(fetchMock.mock.calls[1][0]),
    ).not.toContain(request.key);
    expect(JSON.stringify(result)).not.toContain(request.key);
  });

  it.each([
    [
      "missing exact own id",
      { connections: [{ profileId: "other", bindingVersion: 7 }] },
    ],
    [
      "duplicate exact own ids",
      {
        connections: [
          { profileId: request.profileId, bindingVersion: 7 },
          { profileId: request.profileId, bindingVersion: 8 },
        ],
      },
    ],
    [
      "missing binding version",
      { connections: [{ profileId: request.profileId }] },
    ],
    [
      "null binding version",
      { connections: [{ profileId: request.profileId, bindingVersion: null }] },
    ],
    [
      "family alias only",
      {
        connections: [
          {
            profileId: "family-entry",
            bindingVersion: 7,
            alias: request.profileId,
          },
        ],
      },
    ],
  ])("does not POST when the pre-read has %s", async (_case, body) => {
    const fetchMock = stubFetch(() => jsonResponse(200, body));

    await expect(
      replaceEnvironmentApiKeyViaHttp(BASE, BEARER, request),
    ).resolves.toEqual({ kind: "failed" });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[0][1]).toMatchObject({ method: "GET" });
  });

  it.each([
    ["unavailable read", jsonResponse(503, { message: "raw server details" })],
    ["malformed read", jsonResponse(200, { connections: "invalid" })],
  ])("does not POST after a %s", async (_case, response) => {
    const fetchMock = stubFetch(() => response);

    await expect(
      replaceEnvironmentApiKeyViaHttp(BASE, BEARER, request),
    ).resolves.toEqual({ kind: "failed" });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it.each([
    [
      "success",
      200,
      {
        profileId: request.profileId,
        harnessId: "claude",
        kind: "api_key",
        status: "connected",
      },
      "ok",
    ],
    ["unauthorized", 401, { code: "auth" }, "unauthorized"],
    ["forbidden", 403, { code: "role" }, "forbidden"],
    ["binding changed", 409, { code: "binding-changed" }, "binding-changed"],
    ["malformed key", 422, { code: "harness_token_shape" }, "malformed-key"],
    [
      "unproven account",
      409,
      { code: "profile_record_account_unproven" },
      "account-unproven",
    ],
    [
      "removed exact record",
      404,
      { code: "profile_record_not_found" },
      "removed",
    ],
    ["environment missing", 404, { code: "environment_not_found" }, "failed"],
    [
      "unknown hostile body",
      500,
      { message: request.key, nested: { key: request.key } },
      "failed",
    ],
  ] as const)(
    "maps %s to a closed result",
    async (_case, status, body, kind) => {
      const replies = [jsonResponse(200, binding), jsonResponse(status, body)];
      const fetchMock = vi.fn<typeof fetch>(async () => {
        const response = replies.shift();
        if (response === undefined) throw new Error("no response configured");
        return response;
      });
      vi.stubGlobal("fetch", fetchMock);

      const result = await replaceEnvironmentApiKeyViaHttp(
        BASE,
        BEARER,
        request,
      );

      expect(result).toEqual({ kind });
      expect(JSON.stringify(result)).not.toContain(request.key);
      expect(String(fetchMock.mock.calls[1][0])).not.toContain(request.key);
    },
  );

  it("turns a thrown error containing the key into a closed failure", async () => {
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(jsonResponse(200, binding))
      .mockRejectedValueOnce(new Error(`transport failed ${request.key}`));
    vi.stubGlobal("fetch", fetchMock);

    const result = await replaceEnvironmentApiKeyViaHttp(BASE, BEARER, request);

    expect(result).toEqual({ kind: "failed" });
    expect(JSON.stringify(result)).not.toContain(request.key);
  });
});

describe("a redirect answered to a sandbox secrets request", () => {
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
    "reads $name on the grants read as a network error, with the bearer sent once and never followed",
    async ({ answer }) => {
      const fetchMock = stubFetch(() => answer(SUMMARY_BODY));

      const result = await fetchSandboxGrantsViaHttp(
        BASE,
        BEARER,
        ENV_ID,
        HOST_ID,
      );

      expect(result).toMatchObject({ kind: "network-error" });
      expect(fetchMock).toHaveBeenCalledTimes(1);
      const [, init] = fetchMock.mock.calls[0];
      expect(init?.redirect).toBe("manual");
      expect(new Headers(init?.headers).get("authorization")).toBe(
        `Bearer ${BEARER}`,
      );
    },
  );

  it.each(redirects)(
    "reads $name on a decision as a network error, with the decision sent once and never followed",
    async ({ answer }) => {
      const fetchMock = stubFetch(() => answer({}));

      const result = await decideSecretRequestViaHttp(
        BASE,
        BEARER,
        ENV_ID,
        REQUEST_ID,
        "approve",
      );

      expect(result).toMatchObject({ kind: "network-error" });
      expect(fetchMock).toHaveBeenCalledTimes(1);
      const [, init] = fetchMock.mock.calls[0];
      expect(init?.redirect).toBe("manual");
      expect(JSON.parse(String(init?.body))).toMatchObject({
        decision: "approve",
      });
    },
  );

  it.each(redirects)(
    "reads $name on the team environment read as a network error, never as not-a-member",
    async ({ answer }) => {
      const fetchMock = stubFetch(() => answer({ environmentId: ENV_ID }));

      const result = await fetchTeamEnvironmentViaHttp(BASE, BEARER, "team-1");

      expect(result).toEqual({
        kind: "network-error",
        detail: "the environment answer did not match the contract",
      });
      expect(fetchMock).toHaveBeenCalledTimes(1);
      const [, init] = fetchMock.mock.calls[0];
      expect(init?.redirect).toBe("manual");
      expect(new Headers(init?.headers).get("authorization")).toBe(
        `Bearer ${BEARER}`,
      );
    },
  );

  it.each(redirects)(
    "reads $name on the providers read as a network error, with both requests told not to follow",
    async ({ answer }) => {
      const fetchMock = stubFetch(() => answer([]));

      const result = await fetchEnvironmentProvidersViaHttp(
        BASE,
        BEARER,
        ENV_ID,
      );

      expect(result).toMatchObject({ kind: "network-error" });
      expect(fetchMock).toHaveBeenCalledTimes(2);
      for (const [, init] of fetchMock.mock.calls) {
        expect(init?.redirect).toBe("manual");
        expect(new Headers(init?.headers).get("authorization")).toBe(
          `Bearer ${BEARER}`,
        );
      }
    },
  );
});

describe("grant request detail and resolve (environment wire)", () => {
  const REQ = "55555555-5555-4555-8555-555555555555";
  const HOST = "44444444-4444-4444-8444-444444444444";

  it("parses requestedSecretName on grant request detail", async () => {
    const detail = {
      requestId: REQ,
      environmentId: ENV_ID,
      environmentKind: "personal",
      teamName: null,
      hostId: HOST,
      hostName: null,
      destinationHost: "api.example.com",
      port: 443,
      protocol: "https",
      canDecide: true,
      redacted: false,
      reason: "need key",
      requestedSecretName: "MISSING_TOKEN",
      origin: {
        agentId: null,
        epicId: null,
        chatId: null,
        taskRef: null,
        requesterDisplayName: null,
      },
      linkedSecret: null,
      candidates: [],
      github: null,
      status: "pending",
      resolutionKind: null,
      decidedBy: null,
      decidedAt: null,
      createdAt: 1,
      expiresAt: 2,
      permittedActions: ["create-and-link", "decline"],
      revision: "1",
    };
    stubFetch(() => new Response(JSON.stringify(detail), { status: 200 }));

    const result = await fetchGrantRequestDetailViaHttp(
      BASE,
      BEARER,
      ENV_ID,
      REQ,
      null,
    );

    expect(result).toMatchObject({
      kind: "ok",
      detail: { requestedSecretName: "MISSING_TOKEN" },
    });
  });

  it.each([
    [null, `/environments/${ENV_ID}/secrets/requests/${REQ}`],
    [
      "traycer",
      `/environments/${ENV_ID}/secrets/requests/${REQ}?returnScheme=traycer`,
    ],
  ])(
    "requests grant detail with returnScheme %s",
    async (returnScheme, suffix) => {
      const fetchMock = stubFetch(() => new Response("", { status: 500 }));

      await fetchGrantRequestDetailViaHttp(
        BASE,
        BEARER,
        ENV_ID,
        REQ,
        returnScheme,
      );

      expect(String(fetchMock.mock.calls[0]?.[0]).endsWith(suffix)).toBe(true);
    },
  );

  it("parses projected pending rows with a string and a null requestedSecretName", async () => {
    const projectionRow = (
      requestId: string,
      requestedSecretName: string | null,
    ) => ({
      requestId,
      environmentId: ENV_ID,
      environmentKind: "personal",
      teamName: null,
      hostId: HOST,
      hostName: null,
      destinationHost: "api.example.com",
      port: 443,
      protocol: "https",
      secretId: null,
      secretName: null,
      requestedSecretName,
      reason: "need key",
      redacted: false,
      origin: {
        agentId: null,
        epicId: null,
        chatId: null,
        taskRef: null,
        requesterDisplayName: null,
      },
      status: "pending",
      permittedActions: ["create-and-link", "decline"],
      revision: "1",
      createdAt: 1,
      expiresAt: 2,
    });
    const fetchMock = stubFetch(
      () =>
        new Response(
          JSON.stringify({
            version: 2,
            canDecide: true,
            requests: [
              projectionRow(REQ, "MISSING_TOKEN"),
              projectionRow("66666666-6666-4666-8666-666666666666", null),
            ],
          }),
          { status: 200 },
        ),
    );

    const result = await fetchPendingGrantRequestsViaHttp(BASE, BEARER, ENV_ID);

    expect(String(fetchMock.mock.calls[0]?.[0])).toContain(
      "requests?projection=decision",
    );
    expect(result).toMatchObject({
      kind: "ok",
      body: {
        requests: [
          { requestId: REQ, requestedSecretName: "MISSING_TOKEN" },
          { requestedSecretName: null },
        ],
      },
    });
  });

  it("refuses create-and-link when accessMode and patterns are not paired", async () => {
    const fetchMock = stubFetch(() => new Response("", { status: 500 }));

    const result = await resolveGrantRequestViaHttp(BASE, BEARER, ENV_ID, REQ, {
      action: "create-and-link",
      revision: "1",
      operationId: "00000000-0000-4000-8000-000000000001",
      hostId: HOST,
      name: "API_KEY",
      value: "secret-value",
      accessMode: "environment",
    });

    expect(result).toMatchObject({
      kind: "network-error",
      detail: "the resolve body did not match the contract",
    });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("sends environment create-and-link with accessMode and patterns together", async () => {
    const fetchMock = stubFetch(
      () =>
        new Response(
          JSON.stringify({
            request: {
              requestId: REQ,
              environmentId: ENV_ID,
              environmentKind: "personal",
              teamName: null,
              hostId: HOST,
              hostName: null,
              destinationHost: "api.example.com",
              port: 443,
              protocol: "https",
              canDecide: false,
              redacted: false,
              reason: null,
              origin: {
                agentId: null,
                epicId: null,
                chatId: null,
                taskRef: null,
                requesterDisplayName: null,
              },
              linkedSecret: null,
              candidates: [],
              github: null,
              status: "approved",
              resolutionKind: "granted",
              decidedBy: "editor",
              decidedAt: 2,
              createdAt: 1,
              expiresAt: 3,
              permittedActions: [],
              revision: "2",
            },
            replayed: false,
          }),
          { status: 200 },
        ),
    );

    const result = await resolveGrantRequestViaHttp(BASE, BEARER, ENV_ID, REQ, {
      action: "create-and-link",
      revision: "1",
      operationId: "00000000-0000-4000-8000-000000000002",
      hostId: HOST,
      name: "API_KEY",
      value: "secret-value",
      accessMode: "environment",
      patterns: [],
    });

    expect(result.kind).toBe("ok");
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const body = JSON.parse(String(fetchMock.mock.calls[0]?.[1]?.body));
    expect(body).toMatchObject({
      action: "create-and-link",
      accessMode: "environment",
      patterns: [],
    });
  });
});
