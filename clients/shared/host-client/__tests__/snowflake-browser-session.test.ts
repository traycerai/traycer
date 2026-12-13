import { afterEach, describe, expect, it, vi, type Mock } from "vitest";
import {
  codeChallengeOf,
  runSnowflakeBrowserSession,
  type SnowflakeBrowserSessionPlatform,
  type SnowflakeBrowserSessionRequest,
  type SnowflakeLoopback,
} from "../snowflake-browser-session";

const BASE = "https://auth.example.test";
const ACCOUNT_HOST = "acme-test.snowflakecomputing.com";
const REDIRECT_URI = "http://127.0.0.1:54321";

const REQUEST: SnowflakeBrowserSessionRequest = {
  authnBaseUrl: BASE,
  bearerToken: "user-jwt",
  environmentId: "env_team-1",
  hostId: "host_abc-123",
  route: "route-1",
};

function authorizationBody(authorizeUrl: string, expiresAt: number): unknown {
  return {
    authorization: {
      id: "auth_1",
      accountHost: ACCOUNT_HOST,
      authorizeUrl,
      clientId: "client-1",
      expiresAt,
    },
  };
}

const SESSION = {
  route: "route-1",
  accountHost: ACCOUNT_HOST,
  loginName: "SYNTH_LOGIN",
  expiresAt: 1_900_000_000_000,
};

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

/** Answers authorize with `authorizeUrl` and redeem with a session. */
function stubBroker(authorizeResponse: Response): Mock<typeof fetch> {
  const fetchMock = vi.fn<typeof fetch>((input) => {
    const url = typeof input === "string" ? input : input.toString();
    return Promise.resolve(
      url.endsWith("/authorize")
        ? authorizeResponse
        : jsonResponse(200, { session: SESSION }),
    );
  });
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

function stubBrokerAuthorizing(authorizeUrl: string): Mock<typeof fetch> {
  return stubBroker(
    jsonResponse(200, authorizationBody(authorizeUrl, Date.now() + 60_000)),
  );
}

interface Fixture {
  readonly platform: SnowflakeBrowserSessionPlatform;
  readonly listenLoopback: Mock<
    (expectedState: string) => Promise<SnowflakeLoopback>
  >;
  readonly openBrowser: Mock<(url: string) => Promise<void>>;
  readonly close: Mock<() => void>;
  readonly waitForCallback: Mock<
    (timeoutMs: number) => Promise<URLSearchParams | null>
  >;
}

/** `answer` builds the callback from the state the browser URL carried. */
function createFixture(
  answer: (state: string) => URLSearchParams | null,
): Fixture {
  const close = vi.fn<() => void>();
  const openBrowser = vi.fn<(url: string) => Promise<void>>();
  let state = "";
  openBrowser.mockImplementation((url) => {
    state = new URL(url).searchParams.get("state") ?? "";
    return Promise.resolve();
  });
  const waitForCallback = vi.fn<
    (timeoutMs: number) => Promise<URLSearchParams | null>
  >(() => Promise.resolve(answer(state)));
  const loopback: SnowflakeLoopback = {
    redirectUri: REDIRECT_URI,
    waitForCallback,
    close,
  };
  const listenLoopback = vi.fn<
    (expectedState: string) => Promise<SnowflakeLoopback>
  >(() => Promise.resolve(loopback));
  return {
    platform: { listenLoopback, openBrowser },
    listenLoopback,
    openBrowser,
    close,
    waitForCallback,
  };
}

function redeemCalls(fetchMock: Mock<typeof fetch>): readonly RequestInit[] {
  return fetchMock.mock.calls
    .filter(([input]) => String(input).endsWith("/redeem"))
    .map(([, init]) => init ?? {});
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("codeChallengeOf", () => {
  it("matches the RFC 7636 appendix B vector", async () => {
    await expect(
      codeChallengeOf("dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk"),
    ).resolves.toBe("E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM");
  });
});

describe("runSnowflakeBrowserSession", () => {
  it("opens the account page with PKCE params and redeems with the matching verifier", async () => {
    const fetchMock = stubBrokerAuthorizing(
      `https://${ACCOUNT_HOST}/oauth/authorize`,
    );
    const fixture = createFixture(
      (state) => new URLSearchParams({ state, code: "code-1" }),
    );

    const result = await runSnowflakeBrowserSession(fixture.platform, REQUEST);

    expect(result).toEqual({ kind: "ok", session: SESSION });
    const opened = new URL(fixture.openBrowser.mock.calls[0][0]);
    expect(opened.origin + opened.pathname).toBe(
      `https://${ACCOUNT_HOST}/oauth/authorize`,
    );
    const params = opened.searchParams;
    expect(params.get("response_type")).toBe("code");
    expect(params.get("client_id")).toBe("client-1");
    expect(params.get("redirect_uri")).toBe(REDIRECT_URI);
    expect(params.get("code_challenge_method")).toBe("S256");
    expect(params.get("state")).not.toBe("");
    expect(fixture.listenLoopback).toHaveBeenCalledWith(params.get("state"));

    const [redeem] = redeemCalls(fetchMock);
    const body = JSON.parse(String(redeem.body)) as {
      authorizationId: string;
      code: string;
      codeVerifier: string;
      redirectUri: string;
    };
    expect(body).toEqual({
      authorizationId: "auth_1",
      code: "code-1",
      codeVerifier: body.codeVerifier,
      redirectUri: REDIRECT_URI,
    });
    await expect(codeChallengeOf(body.codeVerifier)).resolves.toBe(
      params.get("code_challenge"),
    );
    expect(fixture.close).toHaveBeenCalledTimes(1);
  });

  it.each([
    ["not https", `http://${ACCOUNT_HOST}/oauth/authorize`],
    ["another host", "https://other.example.test/oauth/authorize"],
    ["a port", `https://${ACCOUNT_HOST}:8443/oauth/authorize`],
    ["credentials", `https://user:pw@${ACCOUNT_HOST}/oauth/authorize`],
    ["not a URL", "not a url"],
  ])(
    "answers mismatch and opens no browser when the URL has %s",
    async (_name, url) => {
      const fetchMock = stubBrokerAuthorizing(url);
      const fixture = createFixture(() => null);

      const result = await runSnowflakeBrowserSession(
        fixture.platform,
        REQUEST,
      );

      expect(result).toEqual({ kind: "mismatch" });
      expect(fixture.openBrowser).not.toHaveBeenCalled();
      expect(redeemCalls(fetchMock)).toHaveLength(0);
      expect(fixture.close).toHaveBeenCalledTimes(1);
    },
  );

  it("answers mismatch and does not redeem on a wrong state", async () => {
    const fetchMock = stubBrokerAuthorizing(
      `https://${ACCOUNT_HOST}/oauth/authorize`,
    );
    const fixture = createFixture(
      () => new URLSearchParams({ state: "forged", code: "code-1" }),
    );

    const result = await runSnowflakeBrowserSession(fixture.platform, REQUEST);

    expect(result).toEqual({ kind: "mismatch" });
    expect(redeemCalls(fetchMock)).toHaveLength(0);
    expect(fixture.close).toHaveBeenCalledTimes(1);
  });

  it("answers cancelled on a null callback", async () => {
    const fetchMock = stubBrokerAuthorizing(
      `https://${ACCOUNT_HOST}/oauth/authorize`,
    );
    const fixture = createFixture(() => null);

    const result = await runSnowflakeBrowserSession(fixture.platform, REQUEST);

    expect(result).toEqual({ kind: "cancelled" });
    expect(redeemCalls(fetchMock)).toHaveLength(0);
    expect(fixture.close).toHaveBeenCalledTimes(1);
  });

  it("answers cancelled when the callback carries no code", async () => {
    const fetchMock = stubBrokerAuthorizing(
      `https://${ACCOUNT_HOST}/oauth/authorize`,
    );
    const fixture = createFixture(
      (state) => new URLSearchParams({ state, error: "access_denied" }),
    );

    const result = await runSnowflakeBrowserSession(fixture.platform, REQUEST);

    expect(result).toEqual({ kind: "cancelled" });
    expect(redeemCalls(fetchMock)).toHaveLength(0);
  });

  it("opens no browser when the authorization has no time left", async () => {
    const fetchMock = stubBroker(
      jsonResponse(
        200,
        authorizationBody(
          `https://${ACCOUNT_HOST}/oauth/authorize`,
          Date.now() - 1,
        ),
      ),
    );
    const fixture = createFixture(() => null);

    const result = await runSnowflakeBrowserSession(fixture.platform, REQUEST);

    expect(result).toEqual({
      kind: "refused",
      status: 410,
      code: "snowflake_authorization_expired",
    });
    expect(fixture.openBrowser).not.toHaveBeenCalled();
    expect(fixture.waitForCallback).not.toHaveBeenCalled();
    expect(redeemCalls(fetchMock)).toHaveLength(0);
    expect(fixture.close).toHaveBeenCalledTimes(1);
  });

  it("closes the loopback and opens no browser when the authorize is refused", async () => {
    stubBroker(jsonResponse(409, { code: "snowflake_route_unsupported" }));
    const fixture = createFixture(() => null);

    const result = await runSnowflakeBrowserSession(fixture.platform, REQUEST);

    expect(result).toEqual({
      kind: "refused",
      status: 409,
      code: "snowflake_route_unsupported",
    });
    expect(fixture.openBrowser).not.toHaveBeenCalled();
    expect(fixture.close).toHaveBeenCalledTimes(1);
  });
});
