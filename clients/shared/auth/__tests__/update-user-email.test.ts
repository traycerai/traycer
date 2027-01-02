import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { setAuthnFetch, type AuthnFetch } from "../authn-fetch";
import { updateUserEmailViaHttp } from "../update-user-email";

const AUTHN_BASE_URL = "http://localhost:5005";
const BEARER = "bearer-token";
const CHANGE = { email: "ada@example.com", code: "123456" };

const fetchMock = vi.fn<typeof fetch>();

beforeEach(() => {
  fetchMock.mockReset();
  vi.stubGlobal("fetch", fetchMock);
});

afterEach(() => {
  setAuthnFetch((url, init) => fetch(url, init));
  vi.unstubAllGlobals();
});

describe("updateUserEmailViaHttp", () => {
  it("posts the address and code with the bearer through the shell's sign-in fetch", async () => {
    const shellFetch = vi.fn<AuthnFetch>(() =>
      Promise.resolve(Response.json({})),
    );
    setAuthnFetch(shellFetch);

    await updateUserEmailViaHttp(AUTHN_BASE_URL, BEARER, CHANGE);

    expect(shellFetch).toHaveBeenCalledTimes(1);
    const [url, init] = shellFetch.mock.calls[0];
    expect(url).toBe(`${AUTHN_BASE_URL}/api/user/update-email`);
    expect(init.method).toBe("POST");
    const headers = new Headers(init.headers);
    expect(headers.get("Authorization")).toBe(`Bearer ${BEARER}`);
    expect(headers.get("Content-Type")).toBe("application/json");
    expect(init.body).toBe(
      JSON.stringify({ email: "ada@example.com", otp: "123456" }),
    );
  });

  it.each([
    { status: 200, body: { success: true }, kind: "ok" },
    { status: 200, body: { success: false }, kind: "network-error" },
    { status: 200, body: {}, kind: "network-error" },
    {
      status: 401,
      body: { reason: "step_up_required" },
      kind: "step-up-required",
    },
    { status: 401, body: {}, kind: "unauthorized" },
    { status: 403, body: {}, kind: "unauthorized" },
    { status: 409, body: {}, kind: "address-in-use" },
    { status: 400, body: { reason: "code_wrong" }, kind: "code-wrong" },
    { status: 400, body: { reason: "code_expired" }, kind: "code-expired" },
    { status: 400, body: { reason: "too_many_tries" }, kind: "code-locked" },
    { status: 400, body: { error: "Invalid OTP" }, kind: "code-refused" },
    { status: 400, body: { error: "Invalid email" }, kind: "invalid-email" },
    { status: 500, body: {}, kind: "network-error" },
  ])("answers $kind for a $status $body", async ({ status, body, kind }) => {
    fetchMock.mockResolvedValue(Response.json(body, { status }));

    expect(
      await updateUserEmailViaHttp(AUTHN_BASE_URL, BEARER, CHANGE),
    ).toEqual({ kind });
  });

  it.each([
    { label: "an HTML page", body: "<html><body>Sign in</body></html>" },
    { label: "an empty body", body: "" },
  ])(
    "answers network-error for a 200 that is $label, as a proxy sends",
    async ({ body }) => {
      fetchMock.mockResolvedValue(new Response(body, { status: 200 }));

      expect(
        await updateUserEmailViaHttp(AUTHN_BASE_URL, BEARER, CHANGE),
      ).toEqual({ kind: "network-error" });
    },
  );

  it("answers network-error when nothing comes back", async () => {
    fetchMock.mockRejectedValue(new TypeError("offline"));

    expect(
      await updateUserEmailViaHttp(AUTHN_BASE_URL, BEARER, CHANGE),
    ).toEqual({ kind: "network-error" });
  });
});
