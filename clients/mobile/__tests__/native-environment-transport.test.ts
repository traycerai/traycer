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
} from "./sentry-test-support";

const native = vi.hoisted(() => ({ request: vi.fn() }));

vi.mock("@capacitor/core", () => ({
  CapacitorHttp: { request: native.request },
}));

const BEARER = "bearer-never-in-an-error";
const AUTHN = "https://authn.example.invalid";
const LINK_STATUS = "https://authn.example/api/v3/auth/link/status";
const SIGN_IN_CODE = "ABCD-1234";
const CLOUD = "https://authn.example/api/v3/environments/env-1/secrets";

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

afterEach(async () => {
  native.request.mockReset();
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
    expect(fieldOf(httpFetch(event), "data")).toEqual({
      method: "GET",
      url: LINK_STATUS,
      status_code: 200,
    });
    expect(JSON.stringify(event)).not.toContain(SIGN_IN_CODE);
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
      url: CLOUD,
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
      url: CLOUD,
    });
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
