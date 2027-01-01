import { afterEach, describe, expect, it, vi, type Mock } from "vitest";
import {
  postDeskPresenceViaHttp,
  type DeskPresenceReport,
} from "../desk-presence";

const BASE = "https://server.example.test";
const BEARER = "desktop-session";
const REPORT: DeskPresenceReport = {
  sessionId: "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee",
  seq: 7,
  state: "here",
  idleMs: 12_000,
  alertSeverities: ["needs_action", "failure"],
};

function stubFetch(respond: () => Promise<Response>): Mock<typeof fetch> {
  const fetchMock = vi.fn<typeof fetch>(async () => respond());
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("postDeskPresenceViaHttp", () => {
  it("posts the report with the person's bearer and does not follow redirects", async () => {
    const fetchMock = stubFetch(
      async () => new Response(null, { status: 204 }),
    );

    const result = await postDeskPresenceViaHttp(BASE, BEARER, null, REPORT);

    expect(result).toBe("ok");
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[0]?.[0]).toBe(
      "https://server.example.test/api/notification-feed/desk-presence",
    );
    const init = fetchMock.mock.calls[0]?.[1];
    expect(init?.method).toBe("POST");
    expect(init?.redirect).toBe("manual");
    expect(init?.headers).toMatchObject({
      Authorization: `Bearer ${BEARER}`,
      "Content-Type": "application/json",
    });
    expect(init?.headers).not.toHaveProperty("Proxy-Authorization");
    expect(JSON.parse(String(init?.body))).toEqual(REPORT);
  });

  it("sends the IAP proxy token beside the bearer", async () => {
    const fetchMock = stubFetch(
      async () => new Response(null, { status: 204 }),
    );

    await postDeskPresenceViaHttp(BASE, BEARER, "iap-token", REPORT);

    expect(fetchMock.mock.calls[0]?.[1]?.headers).toMatchObject({
      "Proxy-Authorization": "Bearer iap-token",
      Authorization: `Bearer ${BEARER}`,
    });
  });

  it.each([
    [404, "unavailable"],
    [401, "failed"],
    [500, "failed"],
  ])("maps HTTP %i to %s", async (status, expected) => {
    stubFetch(async () => new Response(null, { status }));

    await expect(
      postDeskPresenceViaHttp(BASE, BEARER, null, REPORT),
    ).resolves.toBe(expected);
  });

  it("resolves failed, without throwing, when the request does not complete", async () => {
    stubFetch(async () => {
      throw new TypeError("network down");
    });

    await expect(
      postDeskPresenceViaHttp(BASE, BEARER, null, REPORT),
    ).resolves.toBe("failed");
  });
});
