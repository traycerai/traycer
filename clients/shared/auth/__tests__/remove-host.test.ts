import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { setAuthnFetch, type AuthnFetch } from "../authn-fetch";
import { readReferralsViaHttp } from "../referrals";
import { removeHostViaHttp } from "../remove-host";

const AUTHN_BASE_URL = "https://authn.example.test";
const BEARER = "bearer-token";

const fetchMock = vi.fn<typeof fetch>();

function respond(status: number): void {
  fetchMock.mockImplementation(() =>
    Promise.resolve(new Response("{}", { status })),
  );
}

beforeEach(() => {
  fetchMock.mockReset();
  vi.stubGlobal("fetch", fetchMock);
});

afterEach(() => {
  setAuthnFetch((url, init) => fetch(url, init));
  vi.unstubAllGlobals();
});

describe("removeHostViaHttp", () => {
  it("sends one authenticated DELETE with the host id encoded", async () => {
    respond(200);

    const result = await removeHostViaHttp(
      AUTHN_BASE_URL,
      BEARER,
      "host/a b?c",
    );

    expect(result).toEqual({ kind: "ok" });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe(`${AUTHN_BASE_URL}/api/v3/hosts/host%2Fa%20b%3Fc`);
    expect(init?.method).toBe("DELETE");
    const headers = new Headers(init?.headers);
    expect(headers.get("Authorization")).toBe(`Bearer ${BEARER}`);
    // A body-less request leaves its content type to the platform.
    expect(headers.get("Content-Type")).toBe("application/json");
    expect(init?.body).toBe("{}");
  });

  it.each([
    { status: 401, kind: "unauthorized" },
    { status: 403, kind: "unauthorized" },
    { status: 404, kind: "not-found" },
    { status: 409, kind: "sandbox" },
    { status: 500, kind: "network-error" },
  ])("answers $kind for a $status", async ({ status, kind }) => {
    respond(status);

    expect(await removeHostViaHttp(AUTHN_BASE_URL, BEARER, "host-1")).toEqual({
      kind,
    });
  });

  it("answers network-error when nothing comes back", async () => {
    fetchMock.mockRejectedValue(new TypeError("offline"));

    expect(await removeHostViaHttp(AUTHN_BASE_URL, BEARER, "host-1")).toEqual({
      kind: "network-error",
    });
  });

  it("sends the DELETE, and no read, through the shell's sign-in fetch", async () => {
    respond(200);
    const shellFetch = vi.fn<AuthnFetch>(() =>
      Promise.resolve(new Response("{}", { status: 200 })),
    );
    setAuthnFetch(shellFetch);

    await removeHostViaHttp(AUTHN_BASE_URL, BEARER, "host-1");
    await readReferralsViaHttp(AUTHN_BASE_URL, BEARER, null);

    expect(shellFetch.mock.calls.map(([, init]) => init.method)).toEqual([
      "DELETE",
    ]);
    expect(fetchMock.mock.calls.map(([, init]) => init?.method)).toEqual([
      "GET",
    ]);
  });
});
