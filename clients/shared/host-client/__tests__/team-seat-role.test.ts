import { afterEach, describe, expect, it, vi } from "vitest";
import { readOwnTeamSeatRoleViaHttp } from "../team-seat-role";

const AUTHN = "https://authn.example.test";
const BEARER = "user-jwt-secret";
const ENVIRONMENT_ID = "environment-1";
const MEMBERS_URL =
  "https://authn.example.test/api/v3/environments/environment-1/members";

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

function membersBody(effectiveRole: unknown): unknown {
  return {
    members: [],
    viewer: {
      membershipId: "seat-1",
      effectiveRole,
      legacyRoleNoticeSeenAt: null,
      legacyMembers: [],
    },
  };
}

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("readOwnTeamSeatRoleViaHttp", () => {
  it.each([AUTHN, `${AUTHN}/`])(
    "GETs the environment's members from %s with the bearer and no redirect following",
    async (base) => {
      const fetchMock = vi.fn<typeof fetch>(async () =>
        jsonResponse(200, membersBody("admin")),
      );
      vi.stubGlobal("fetch", fetchMock);

      await readOwnTeamSeatRoleViaHttp(base, BEARER, ENVIRONMENT_ID);

      expect(fetchMock).toHaveBeenCalledTimes(1);
      const [url, init] = fetchMock.mock.calls[0];
      expect(url).toBe(MEMBERS_URL);
      expect(init?.method).toBeUndefined();
      expect(init?.body).toBeUndefined();
      expect(init?.redirect).toBe("manual");
      expect(new Headers(init?.headers).get("authorization")).toBe(
        `Bearer ${BEARER}`,
      );
      expect(new Headers(init?.headers).get("accept")).toBe("application/json");
    },
  );

  it.each([
    { stated: "admin", role: "admin" },
    { stated: "editor", role: "editor" },
    { stated: null, role: "viewer" },
    { stated: "viewer", role: "viewer" },
  ])(
    "returns $role when the answer states $stated",
    async ({ stated, role }) => {
      vi.stubGlobal(
        "fetch",
        vi.fn<typeof fetch>(async () => jsonResponse(200, membersBody(stated))),
      );

      await expect(
        readOwnTeamSeatRoleViaHttp(AUTHN, BEARER, ENVIRONMENT_ID),
      ).resolves.toBe(role);
    },
  );

  it.each<{ name: string; answer: () => Promise<Response> }>([
    {
      name: "a 200 naming a role this client does not know",
      answer: async () => jsonResponse(200, membersBody("owner")),
    },
    {
      name: "a 200 with no viewer object",
      answer: async () => jsonResponse(200, { members: [] }),
    },
    {
      name: "a 200 whose viewer lacks effectiveRole",
      answer: async () =>
        jsonResponse(200, { members: [], viewer: { membershipId: "seat-1" } }),
    },
    {
      name: "a 200 whose body is not JSON",
      answer: async () => new Response("<html>gateway</html>", { status: 200 }),
    },
    { name: "a 401", answer: async () => jsonResponse(401, {}) },
    { name: "a 403", answer: async () => jsonResponse(403, {}) },
    {
      name: "a 404 environment_not_found",
      answer: async () => jsonResponse(404, { code: "environment_not_found" }),
    },
    { name: "a 500", answer: async () => jsonResponse(500, {}) },
    {
      name: "a 302 redirect",
      answer: async () =>
        new Response(null, {
          status: 302,
          headers: { location: "https://elsewhere.example.test/" },
        }),
    },
    {
      name: "a fetch that rejects",
      answer: async () => {
        throw new TypeError("fetch failed");
      },
    },
  ])("returns null for $name", async ({ answer }) => {
    vi.stubGlobal("fetch", vi.fn<typeof fetch>(answer));

    await expect(
      readOwnTeamSeatRoleViaHttp(AUTHN, BEARER, ENVIRONMENT_ID),
    ).resolves.toBeNull();
  });

  it("cancels the body of a refused answer it does not read", async () => {
    const cancelled = vi.fn<() => void>();
    const cancelRan = new Promise<void>((resolve) => {
      cancelled.mockImplementation(resolve);
    });
    vi.stubGlobal(
      "fetch",
      vi.fn<typeof fetch>(
        async () =>
          new Response(new ReadableStream({ cancel: cancelled }), {
            status: 503,
          }),
      ),
    );

    await expect(
      readOwnTeamSeatRoleViaHttp(AUTHN, BEARER, ENVIRONMENT_ID),
    ).resolves.toBeNull();
    await cancelRan;

    expect(cancelled).toHaveBeenCalledTimes(1);
  });

  it("returns null once the 10 s wait for an answer is over", async () => {
    vi.useFakeTimers();
    vi.stubGlobal(
      "fetch",
      vi.fn<typeof fetch>(
        (_url, init) =>
          new Promise<Response>((_resolve, reject) => {
            const signal = init?.signal;
            if (signal === undefined || signal === null) {
              reject(new Error("fetch was called without a signal"));
              return;
            }
            signal.addEventListener("abort", () => {
              reject(signal.reason);
            });
          }),
      ),
    );

    const result = readOwnTeamSeatRoleViaHttp(AUTHN, BEARER, ENVIRONMENT_ID);
    await vi.advanceTimersByTimeAsync(10_000);

    await expect(result).resolves.toBeNull();
  });
});
