import { afterEach, describe, expect, it, vi } from "vitest";
import { getClient } from "@sentry/browser";
import {
  listSecrets,
  verifySecret,
} from "@traycer-clients/shared/environment/configuration-secrets";
import {
  EnvironmentCloudError,
  sendSettings,
  type EnvironmentCloud,
} from "@traycer-clients/shared/environment/environment-cloud";
import { manualRedirectFetch } from "../src/manual-redirect-fetch";
import {
  nativeEnvironmentTransport,
  nativeRequest,
  type NativeRequest,
} from "../src/native-environment-transport";
import {
  arrayOf,
  capturedEvent,
  fieldOf,
  resetSentry,
  startClient,
  startClientWithFetchBreadcrumbs,
} from "./sentry-test-support";

const native = vi.hoisted(() => ({
  request: vi.fn(),
  nativePlatform: true,
}));

vi.mock("@capacitor/core", () => ({
  Capacitor: {
    isNativePlatform: () => native.nativePlatform,
  },
  CapacitorHttp: { request: native.request },
}));

// Sentry wraps `fetch` once per process. A later stub replaces that wrapper
// and the SDK then records nothing, so every test shares this one.
const fetchCalls = vi.fn(
  (_input: RequestInfo | URL, _init: RequestInit | undefined) =>
    Promise.resolve(new Response("ok", { status: 200 })),
);
vi.stubGlobal("fetch", fetchCalls);

const BEARER = "bearer-never-in-an-error";
const AUTHN = "https://authn.example.invalid";
// Request URLs are one slash. The sent breadcrumb is the origin plus the `/`
// the shared scrub appends when it runs again in `beforeSend`.
const AUTHN_HOST = "https://authn.example";
const SERVER_HOST = "https://server.example";
const AUTHN_ORIGIN = `${AUTHN_HOST}/`;
const SERVER_ORIGIN = `${SERVER_HOST}/`;
const LINK_STATUS = `${AUTHN_HOST}/api/v3/auth/link/status`;
const SIGN_IN_CODE = "ABCD-1234";
const CLOUD = `${AUTHN_HOST}/api/v3/environments/env-1/secrets`;
const PERSON = `${AUTHN_HOST}/api/v3/environments/env-7f3a/people/user-42`;
const RELATIVE_PERSON = "/api/v3/environments/env-7f3a/people/user-42";
const NOT_A_URL = "not-a-url";
const REDACTED = "<redacted>";

const ID_ROUTES: ReadonlyArray<{
  readonly url: string;
  readonly origin: string;
  readonly hidden: readonly string[];
}> = [
  {
    url: PERSON,
    origin: AUTHN_ORIGIN,
    hidden: [RELATIVE_PERSON, "env-7f3a", "user-42"],
  },
  {
    url: `${SERVER_HOST}/api/traycer/chat-auto-archive/teams/team-acme`,
    origin: SERVER_ORIGIN,
    hidden: ["/api/traycer/chat-auto-archive/teams/team-acme", "team-acme"],
  },
  {
    url: `${SERVER_HOST}/api/organization/acme-handle`,
    origin: SERVER_ORIGIN,
    hidden: ["/api/organization/acme-handle", "acme-handle"],
  },
  {
    url: `${AUTHN_HOST}/api/v3/user/sessions/family-9c1`,
    origin: AUTHN_ORIGIN,
    hidden: ["/api/v3/user/sessions/family-9c1", "family-9c1"],
  },
  {
    url: `${SERVER_HOST}/api/organization/automation`,
    origin: SERVER_ORIGIN,
    hidden: ["/api/organization/automation", "automation"],
  },
];

const ANSWERED_LEVELS: ReadonlyArray<{
  readonly status: number;
  readonly level: "warning" | "error" | undefined;
}> = [
  { status: 200, level: undefined },
  { status: 302, level: undefined },
  { status: 400, level: "warning" },
  { status: 500, level: "error" },
];

function breadcrumbsOf(event: unknown): unknown[] {
  return arrayOf(fieldOf(event, "breadcrumbs"));
}

function httpFetch(event: unknown): unknown {
  const matches = breadcrumbsOf(event).filter(
    (crumb) =>
      fieldOf(crumb, "category") === "fetch" &&
      fieldOf(crumb, "type") === "http",
  );
  expect(matches).toHaveLength(1);
  const crumb = matches[0];
  if (crumb === undefined) {
    throw new Error("expected the fetch breadcrumb");
  }
  return crumb;
}

function requestOf(url: string): NativeRequest {
  return { url, method: "get", headers: {}, data: null };
}

function answerWith(status: number, url: string): void {
  native.request.mockResolvedValue({
    status,
    data: "",
    headers: {},
    url,
  });
}

const PHONE_CLOUD: EnvironmentCloud = {
  authnBaseUrl: AUTHN,
  bearer: { kind: "cloud", getBearerToken: () => BEARER },
  transport: nativeEnvironmentTransport,
  onOriginSignIn: () => true,
};

function failOnBreadcrumb(): void {
  const client = getClient();
  if (client === undefined) {
    throw new Error("expected a Sentry client");
  }
  client.on("beforeAddBreadcrumb", () => {
    throw new Error("the breadcrumb hook failed");
  });
}

function fetchThroughGlobal(): void {
  native.request.mockImplementation(
    async (options: { url: string; method: string }) => {
      const response = await fetch(options.url, { method: options.method });
      return {
        status: response.status,
        data: await response.text(),
        headers: {},
        url: options.url,
      };
    },
  );
}

afterEach(async () => {
  native.request.mockReset();
  native.nativePlatform = true;
  fetchCalls.mockClear();
  await resetSentry();
});

describe("the phone's environment transport", () => {
  it("keeps a redirected GET as a non-success without following it", async () => {
    native.request.mockResolvedValue({
      status: 302,
      data: "",
      headers: { Location: "https://elsewhere.example.invalid/secrets" },
      url: `${AUTHN}/api/v3/environments/env-1/secrets`,
    });

    const answer = listSecrets(PHONE_CLOUD, "env-1");

    const error: unknown = await answer.catch((caught: unknown) => caught);
    if (!(error instanceof EnvironmentCloudError)) {
      throw new Error("expected the caller's refusal");
    }
    expect(error.kind).toBe("unavailable");
    expect(native.request).toHaveBeenCalledTimes(1);
    expect(native.request).toHaveBeenCalledWith(
      expect.objectContaining({
        url: expect.stringContaining(
          `${AUTHN}/api/v3/environments/env-1/secrets`,
        ),
        method: "GET",
        disableRedirects: true,
      }),
    );
  });

  it("answers a 307 on a POST as a refusal, sent once and never followed", async () => {
    native.request.mockResolvedValue({
      status: 307,
      data: "",
      headers: { Location: "https://elsewhere.example.invalid/verify" },
      url: `${AUTHN}/api/v3/environments/env-1/secrets/sec-1/verify`,
    });

    const answer = verifySecret(PHONE_CLOUD, "env-1", {
      environmentId: "env-1",
      target: "secret",
      secretId: "sec-1",
    });

    const error: unknown = await answer.catch((caught: unknown) => caught);
    if (!(error instanceof EnvironmentCloudError)) {
      throw new Error("expected the caller's refusal");
    }
    expect(error.kind).toBe("unavailable");
    expect(error.message).not.toContain(BEARER);
    expect(native.request).toHaveBeenCalledTimes(1);
    expect(native.request).toHaveBeenCalledWith(
      expect.objectContaining({
        url: `${AUTHN}/api/v3/environments/env-1/secrets/sec-1/verify`,
        method: "POST",
        disableRedirects: true,
      }),
    );
  });

  it("hands a payload-less DELETE to the native request as a typed empty JSON object", async () => {
    native.request.mockResolvedValue({
      status: 200,
      data: { deleted: true },
      headers: {},
      url: `${AUTHN}/api/v3/environments/env-1/mcp-servers/srv-1`,
    });

    await sendSettings(
      PHONE_CLOUD,
      "DELETE",
      "api/v3/environments/env-1/mcp-servers/srv-1",
      null,
    );

    expect(native.request).toHaveBeenCalledTimes(1);
    expect(native.request).toHaveBeenCalledWith(
      expect.objectContaining({
        url: `${AUTHN}/api/v3/environments/env-1/mcp-servers/srv-1`,
        method: "DELETE",
        headers: expect.objectContaining({
          "Content-Type": "application/json",
        }),
        data: {},
      }),
    );
  });
});

describe("a native request's report trail", () => {
  it("drops the link-login code from the fetch breadcrumb", async () => {
    const sent = startClient("production");
    answerWith(200, LINK_STATUS);
    await nativeRequest(requestOf(`${LINK_STATUS}?code=${SIGN_IN_CODE}`));

    const event = await capturedEvent(sent);
    expect(breadcrumbsOf(event)).toHaveLength(1);
    const serialized = JSON.stringify(event);
    expect(fieldOf(httpFetch(event), "data")).toEqual({
      method: "GET",
      url: AUTHN_ORIGIN,
      status_code: 200,
    });
    expect(serialized).not.toContain(SIGN_IN_CODE);
    expect(serialized).not.toContain("/api/v3/auth/link/status");
  });

  it("records a manual-redirect fetch and never calls the platform fetch", async () => {
    const sent = startClient("production");
    answerWith(200, CLOUD);
    const platform = vi.fn(
      (
        _input: RequestInfo | URL,
        _init: RequestInit | undefined,
      ): Promise<Response> => Promise.resolve(new Response("platform")),
    );

    const response = await manualRedirectFetch(platform, nativeRequest)(CLOUD, {
      method: "GET",
      redirect: "manual",
    });

    expect(response.status).toBe(200);
    expect(platform).not.toHaveBeenCalled();
    expect(native.request).toHaveBeenCalledTimes(1);
    expect(fieldOf(httpFetch(await capturedEvent(sent)), "data")).toEqual({
      method: "GET",
      url: AUTHN_ORIGIN,
      status_code: 200,
    });
  });

  it.each(ANSWERED_LEVELS)(
    "records status $status at level $level",
    async ({ status, level }) => {
      const sent = startClient("production");
      answerWith(status, CLOUD);
      await nativeRequest(requestOf(CLOUD));

      expect(fieldOf(httpFetch(await capturedEvent(sent)), "level")).toBe(
        level,
      );
    },
  );

  it("rethrows the native rejection and records an error breadcrumb with no status", async () => {
    const failure = new Error("nothing answered");
    native.request.mockRejectedValue(failure);
    const sent = startClient("production");

    await expect(nativeRequest(requestOf(CLOUD))).rejects.toBe(failure);

    const crumb = httpFetch(await capturedEvent(sent));
    expect(fieldOf(crumb, "level")).toBe("error");
    expect(fieldOf(crumb, "data")).toEqual({
      method: "GET",
      url: AUTHN_ORIGIN,
    });
  });

  it.each(ID_ROUTES)(
    "reduces $url to its origin and leaves the path out of the event",
    async ({ url, origin, hidden }) => {
      const sent = startClient("production");
      answerWith(200, url);
      await nativeRequest(requestOf(url));

      const event = await capturedEvent(sent);
      const serialized = JSON.stringify(event);
      for (const id of hidden) {
        expect(serialized).not.toContain(id);
      }
      expect(breadcrumbsOf(event)).toHaveLength(1);
      expect(fieldOf(httpFetch(event), "data")).toEqual({
        method: "GET",
        url: origin,
        status_code: 200,
      });
    },
  );

  it("redacts a relative url", async () => {
    const sent = startClient("production");
    answerWith(200, RELATIVE_PERSON);
    await nativeRequest(requestOf(RELATIVE_PERSON));

    const event = await capturedEvent(sent);
    const serialized = JSON.stringify(event);
    expect(serialized).not.toContain(RELATIVE_PERSON);
    expect(serialized).not.toContain("env-7f3a");
    expect(serialized).not.toContain("user-42");
    expect(breadcrumbsOf(event)).toHaveLength(1);
    expect(fieldOf(httpFetch(event), "data")).toEqual({
      method: "GET",
      url: REDACTED,
      status_code: 200,
    });
  });

  it("redacts a value that is not a url", async () => {
    const sent = startClient("production");
    answerWith(200, NOT_A_URL);
    await nativeRequest(requestOf(NOT_A_URL));

    const event = await capturedEvent(sent);
    expect(JSON.stringify(event)).not.toContain(NOT_A_URL);
    expect(breadcrumbsOf(event)).toHaveLength(1);
    expect(fieldOf(httpFetch(event), "data")).toEqual({
      method: "GET",
      url: REDACTED,
      status_code: 200,
    });
  });

  it("reduces a person url on a fetch breadcrumb the SDK records itself", async () => {
    const sent = startClientWithFetchBreadcrumbs("production");

    await fetch(PERSON);

    const event = await capturedEvent(sent);
    const serialized = JSON.stringify(event);
    expect(serialized).not.toContain(RELATIVE_PERSON);
    expect(serialized).not.toContain("env-7f3a");
    expect(serialized).not.toContain("user-42");
    expect(breadcrumbsOf(event)).toHaveLength(1);
    expect(fieldOf(fieldOf(httpFetch(event), "data"), "url")).toBe(
      AUTHN_ORIGIN,
    );
  });

  it("returns a 200 answer when the breadcrumb hook throws", async () => {
    startClient("production");
    failOnBreadcrumb();
    answerWith(200, CLOUD);

    await expect(nativeRequest(requestOf(CLOUD))).resolves.toEqual({
      status: 200,
      headers: {},
      text: "",
    });
  });

  it("rethrows the native rejection when the breadcrumb hook throws", async () => {
    const failure = new Error("nothing answered");
    native.request.mockRejectedValue(failure);
    startClient("production");
    failOnBreadcrumb();

    await expect(nativeRequest(requestOf(CLOUD))).rejects.toBe(failure);
  });

  it("records one fetch entry on the phone and does not call fetch", async () => {
    native.nativePlatform = true;
    const sent = startClient("production");
    answerWith(200, PERSON);

    await nativeRequest(requestOf(PERSON));

    expect(fetchCalls).not.toHaveBeenCalled();
    const event = await capturedEvent(sent);
    expect(breadcrumbsOf(event)).toHaveLength(1);
    expect(fieldOf(httpFetch(event), "data")).toEqual({
      method: "GET",
      url: AUTHN_ORIGIN,
      status_code: 200,
    });
  });

  it("records only the SDK fetch entry in the dev browser", async () => {
    native.nativePlatform = false;
    const sent = startClientWithFetchBreadcrumbs("production");
    fetchThroughGlobal();

    await nativeRequest(requestOf(PERSON));

    const event = await capturedEvent(sent);
    const serialized = JSON.stringify(event);
    expect(serialized).not.toContain(RELATIVE_PERSON);
    expect(serialized).not.toContain("env-7f3a");
    expect(serialized).not.toContain("user-42");
    expect(breadcrumbsOf(event)).toHaveLength(1);
    expect(fieldOf(fieldOf(httpFetch(event), "data"), "url")).toBe(
      AUTHN_ORIGIN,
    );
  });

  it("returns the native answer when reporting was never started", async () => {
    expect(getClient()).toBeUndefined();
    native.request.mockResolvedValue({
      status: 201,
      data: "created",
      headers: { "content-type": "text/plain" },
      url: CLOUD,
    });

    await expect(
      nativeRequest({
        url: CLOUD,
        method: "POST",
        headers: { "content-type": "text/plain" },
        data: "created",
      }),
    ).resolves.toEqual({
      status: 201,
      headers: { "content-type": "text/plain" },
      text: "created",
    });
  });
});
