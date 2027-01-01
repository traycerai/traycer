import { describe, expect, it, vi } from "vitest";
import type { EnvironmentTransport } from "../../environment/environment-cloud";
import {
  A2A_REVIEW_ROUTES,
  a2aReviewRequestViaHttp,
  isA2aReviewRoute,
} from "../a2a-review-request";

const ROUTE_BODY = {
  protocolVersion: 1,
  environmentId: "env-acme",
  reviewIds: ["review-1"],
};

describe("a2aReviewRequestViaHttp", () => {
  it.each(A2A_REVIEW_ROUTES)(
    "sends the %s route with protocol version 1 and the signed-in bearer",
    async (route) => {
      const transport = vi.fn<EnvironmentTransport>(async () => ({
        status: 200,
        text: '{"ok":true}',
      }));

      await expect(
        a2aReviewRequestViaHttp(
          "https://api.traycer.ai/",
          "user-token",
          null,
          transport,
          route,
          ROUTE_BODY,
        ),
      ).resolves.toEqual({
        kind: "answered",
        status: 200,
        text: '{"ok":true}',
      });

      expect(transport).toHaveBeenCalledTimes(1);
      expect(transport).toHaveBeenCalledWith(
        expect.objectContaining({
          url: `https://api.traycer.ai/api/message-reviews/${route}`,
          method: "POST",
          body: ROUTE_BODY,
        }),
      );
      const request = transport.mock.calls[0]?.[0];
      expect(new Headers(request?.headers).get("Authorization")).toBe(
        "Bearer user-token",
      );
    },
  );

  it.each(["admin", "../other", "list/read", "", 1, null])(
    "does not accept %j as a route",
    (route) => {
      expect(isA2aReviewRoute(route)).toBe(false);
    },
  );

  it("forwards an optional staging proxy token", async () => {
    const transport = vi.fn<EnvironmentTransport>(async () => ({
      status: 200,
      text: "{}",
    }));

    await a2aReviewRequestViaHttp(
      "https://api.traycer.ai",
      "user-token",
      "staging-proxy",
      transport,
      "screening/status",
      { protocolVersion: 1, environmentId: "env-acme" },
    );

    const request = transport.mock.calls[0]?.[0];
    expect(new Headers(request?.headers).get("Proxy-Authorization")).toBe(
      "Bearer staging-proxy",
    );
  });

  it("returns no_response when the transport fails", async () => {
    const transport = vi.fn<EnvironmentTransport>(async () => {
      throw new Error("offline");
    });

    await expect(
      a2aReviewRequestViaHttp(
        "https://api.traycer.ai",
        "user-token",
        null,
        transport,
        "list",
        ROUTE_BODY,
      ),
    ).resolves.toEqual({ kind: "no_response" });
  });
});
