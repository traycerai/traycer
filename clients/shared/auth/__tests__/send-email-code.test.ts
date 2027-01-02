import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { setAuthnFetch, type AuthnFetch } from "../authn-fetch";
import { sendEmailCodeViaHttp } from "../send-email-code";

const AUTHN_BASE_URL = "http://localhost:5005";
const BEARER = "bearer-token";
const EMAIL = "ada@example.com";

const fetchMock = vi.fn<typeof fetch>();

beforeEach(() => {
  fetchMock.mockReset();
  vi.stubGlobal("fetch", fetchMock);
});

afterEach(() => {
  setAuthnFetch((url, init) => fetch(url, init));
  vi.unstubAllGlobals();
});

describe("sendEmailCodeViaHttp", () => {
  it("posts the address, asking for a resend, with the bearer", async () => {
    const shellFetch = vi.fn<AuthnFetch>(() =>
      Promise.resolve(Response.json({ success: true })),
    );
    setAuthnFetch(shellFetch);

    await sendEmailCodeViaHttp(AUTHN_BASE_URL, BEARER, EMAIL);

    expect(shellFetch).toHaveBeenCalledTimes(1);
    const [url, init] = shellFetch.mock.calls[0];
    expect(url).toBe(`${AUTHN_BASE_URL}/api/user/email-verification`);
    expect(init.method).toBe("POST");
    const headers = new Headers(init.headers);
    expect(headers.get("Authorization")).toBe(`Bearer ${BEARER}`);
    expect(headers.get("Content-Type")).toBe("application/json");
    expect(init.body).toBe(JSON.stringify({ email: EMAIL, resend: true }));
  });

  it.each([
    { status: 200, body: { success: true }, kind: "sent" },
    { status: 200, body: { success: false }, kind: "not-sent" },
    { status: 400, body: {}, kind: "not-sent" },
    { status: 401, body: {}, kind: "unauthorized" },
    { status: 403, body: {}, kind: "unauthorized" },
    { status: 500, body: {}, kind: "network-error" },
  ])("answers $kind for a $status $body", async ({ status, body, kind }) => {
    fetchMock.mockResolvedValue(Response.json(body, { status }));

    expect(await sendEmailCodeViaHttp(AUTHN_BASE_URL, BEARER, EMAIL)).toEqual({
      kind,
    });
  });

  it("answers network-error when nothing comes back", async () => {
    fetchMock.mockRejectedValue(new TypeError("offline"));

    expect(await sendEmailCodeViaHttp(AUTHN_BASE_URL, BEARER, EMAIL)).toEqual({
      kind: "network-error",
    });
  });
});
