import { describe, expect, it } from "vitest";
import {
  connectorGuestAction,
  connectorGuestPatterns,
  guestCallbackHeaders,
  guestCdpResult,
  guestVisibleUrl,
  isGuestCookie,
  refuseGuestTransport,
} from "../connector-guest-policy";
import type { BrowserCdpResult } from "../contracts";

const CONFIGURED_DEV = {
  authnApiUrl: "http://localhost:5005/authn",
};

describe("connector guest callback policy", () => {
  it.each([
    "https://traycer.ai/connect/launch?state=fixture",
    "https://dev.traycer.ai/connect%2Flaunch#fixture",
    "https://authn.traycer.ai/api/connector-returns/launch?state=fixture",
    "https://authn.dev.traycer.ai/api/connector-returns/%63allback/github",
    "https://authn.dev.traycer.ai/api/connector-returns/callback/other?code=fixture",
    "traycer://connector/return?code=fixture",
    "https://app.traycer.ai/connect/launch?state=fixture",
    "https://app.dev.traycer.ai/connect%2Flaunch#fixture",
    "traycer://connector/retry#fixture",
    "traycer-staging://connector/retry#fixture",
    "traycer://connector/%72etry/#fixture",
    "https://traycer.ai/connect/launch#fixture",
    "https://app.traycer.ai/connect/return?code=fixture",
  ])("denies a private connector return route: %s", (url) => {
    expect(connectorGuestAction(url, CONFIGURED_DEV)).toBe("deny");
    expect(guestVisibleUrl(url, CONFIGURED_DEV)).not.toContain("fixture");
  });

  it.each([
    "https://authn.traycer.ai/api/connector-returns/callback/jira?code=fixture",
    "https://authn.dev.traycer.ai/api/connector-returns/callback/sentry?code=fixture",
    "https://authn.dev.traycer.ai/api/github-app/callback?code=fixture",
    "https://authn.traycer.ai/api/connector-installs/teams/admin-consent?code=fixture",
    "http://localhost:5005/authn/api/connector-returns/callback/jira?code=fixture",
  ])("marks a shared callback for server ownership: %s", (url) => {
    expect(connectorGuestAction(url, CONFIGURED_DEV)).toBe("mark");
    expect(guestVisibleUrl(url, CONFIGURED_DEV)).not.toContain("fixture");
  });

  it.each([
    "https://unrelated.example/api/connector-returns/launch?code=fixture",
    "https://unrelated.example/api/connector-returns/linear-approval/open",
    "https://unrelated.example/linear/approve#fixture",
    "https://dev.traycer.ai/connect/settings",
    "https://traycer.ai/github?tab=home",
    "https://traycer.ai/github#section",
  ])("leaves unrelated destinations alone: %s", (url) => {
    expect(connectorGuestAction(url, CONFIGURED_DEV)).toBe("allow");
    expect(guestVisibleUrl(url, CONFIGURED_DEV)).toBe(url);
    expect(refuseGuestTransport(url, CONFIGURED_DEV)).toBe(false);
  });

  it.each([
    "https://authn.dev.traycer.ai/api/connector-returns/callback/jira?code=synthetic-test",
    "https://authn.traycer.ai/api/connector-returns/callback/sentry#synthetic-test",
    "https://authn.dev.traycer.ai/api/github-app/callback?state=synthetic-test",
    "https://authn.traycer.ai/api/connector-installs/teams/admin-consent?code=synthetic-test",
    "https://dev.traycer.ai/connector/oauth/callback/github#github_return=synthetic-test",
    "https://traycer.ai/github#github_return=synthetic-test",
    "https://traycer.ai/github#tab=home&github%5Flegacy=synthetic-test&source=fixture",
    "https://app.traycer.ai/connector/oauth/callback/slack?code=synthetic-test",
    "https://app.dev.traycer.ai/mcp/oauth/callback?code=synthetic-test",
    "https://app.traycer.ai/github?github_return=synthetic-test",
  ])(
    "refuses private callback data when sent across a transport: %s",
    (url) => {
      expect(refuseGuestTransport(url, CONFIGURED_DEV)).toBe(true);
      expect(guestVisibleUrl(url, CONFIGURED_DEV)).not.toContain(
        "synthetic-test",
      );
    },
  );

  it.each([
    "https://traycer.ai/github?tab=home&github_legacy=synthetic-test",
    "https://traycer.ai/github?github_return=synthetic-test",
    "https://traycer.ai/github?error_description=synthetic-test",
    "https://traycer.ai/github?error_uri=synthetic-test",
  ])(
    "scrubs misplaced private query values without changing dashboard routing: %s",
    (url) => {
      expect(connectorGuestAction(url, CONFIGURED_DEV)).toBe("dashboard");
      expect(refuseGuestTransport(url, CONFIGURED_DEV)).toBe(true);
      expect(guestVisibleUrl(url, CONFIGURED_DEV)).toBe(
        "https://traycer.ai/github",
      );
    },
  );

  it.each([
    "https://authn.dev.traycer.ai/api/connector-returns/callback/jira",
    "https://authn.traycer.ai/api/connector-returns/callback/sentry",
    "https://authn.dev.traycer.ai/api/github-app/callback",
    "https://authn.traycer.ai/api/connector-installs/teams/admin-consent",
  ])(
    "allows a clean shared route or unrelated dashboard query to cross transport: %s",
    (url) => {
      expect(refuseGuestTransport(url, CONFIGURED_DEV)).toBe(false);
    },
  );

  it("replaces any caller-supplied guest marker case-insensitively", () => {
    expect(
      guestCallbackHeaders({
        Accept: "text/html",
        "x-traycer-browser-guest": "spoofed",
        "X-TRAYCER-BROWSER-GUEST": "also-spoofed",
      }),
    ).toEqual({ Accept: "text/html", "X-Traycer-Browser-Guest": "1" });
  });

  it("intercepts the supported and configured development origins", () => {
    const patterns = connectorGuestPatterns("http://localhost:5005/authn");
    expect(
      patterns.some((pattern) => pattern.includes("http://localhost:5005")),
    ).toBe(true);
    expect(
      patterns.some((pattern) => pattern.includes("https://authn.traycer.ai")),
    ).toBe(true);
    expect(
      patterns.some((pattern) =>
        pattern.includes("https://authn.dev.traycer.ai"),
      ),
    ).toBe(true);
    expect(
      patterns.some((pattern) => pattern.includes("https://traycer.ai")),
    ).toBe(true);
    expect(
      patterns.some((pattern) => pattern.includes("https://dev.traycer.ai")),
    ).toBe(true);
    expect(patterns).toEqual(
      expect.arrayContaining([
        "https://app.traycer.ai/*",
        "https://app.dev.traycer.ai/*",
      ]),
    );
    expect(
      patterns.some((pattern) => pattern.includes("unrelated.example")),
    ).toBe(false);
  });

  it("keeps only the connector return binding out of browser jars", () => {
    expect(isGuestCookie({ name: "__Host-connector-return-state" })).toBe(
      false,
    );
    expect(isGuestCookie({ name: "__Host-session" })).toBe(true);
    expect(isGuestCookie({ name: "connector-return-state" })).toBe(true);
  });

  it.each([
    [
      "https://traycer.ai/linear/approve#fixture",
      "https://traycer.ai/linear/approve",
    ],
    [
      "https://dev.traycer.ai/linear/approve#fixture",
      "https://dev.traycer.ai/linear/approve",
    ],
    [
      "https://dev.traycer.ai/linear%2Fapprove#fixture",
      "https://dev.traycer.ai/linear%2Fapprove",
    ],
    [
      "https://authn.traycer.ai/api/connector-returns/linear-approval",
      "https://authn.traycer.ai/api/connector-returns/linear-approval",
    ],
    [
      "https://authn.traycer.ai/api/connector-returns/linear-approval/open",
      "https://authn.traycer.ai/api/connector-returns/linear-approval/open",
    ],
    [
      "https://authn.dev.traycer.ai/api/connector-returns/linear-approval/continue",
      "https://authn.dev.traycer.ai/api/connector-returns/linear-approval/continue",
    ],
    [
      "https://authn.dev.traycer.ai/api/connector-returns/linear-approval/receive?code=fixture",
      "https://authn.dev.traycer.ai/api/connector-returns/linear-approval/receive",
    ],
    [
      "http://localhost:5005/authn/api/connector-returns/linear-approval/open",
      "http://localhost:5005/authn/api/connector-returns/linear-approval/open",
    ],
  ])(
    "denies Linear admin approval routes and scrubs fragments: %s",
    (url, expectedVisible) => {
      expect(connectorGuestAction(url, CONFIGURED_DEV)).toBe("deny");
      expect(refuseGuestTransport(url, CONFIGURED_DEV)).toBe(true);
      expect(guestVisibleUrl(url, CONFIGURED_DEV)).toBe(expectedVisible);
      expect(guestVisibleUrl(url, CONFIGURED_DEV)).not.toContain("fixture");
    },
  );

  it("denies /linear/approve on a configured dashboard origin and scrubs its fragment", () => {
    const deployment = {
      authnBaseUrl: "http://localhost:5005",
      cloudUiBaseUrl: "http://localhost:3000",
    };
    const url = "http://localhost:3000/linear/approve#fixture";
    expect(connectorGuestAction(url, deployment)).toBe("deny");
    expect(refuseGuestTransport(url, deployment)).toBe(true);
    expect(guestVisibleUrl(url, deployment)).toBe(
      "http://localhost:3000/linear/approve",
    );
  });

  it("scrubs callback URLs from CDP history and frame metadata", () => {
    const history: BrowserCdpResult = {
      kind: "cdpGetNavigationHistory",
      ok: true,
      entries: [
        {
          id: 1,
          url: "https://authn.dev.traycer.ai/api/connector-returns/callback/jira?code=synthetic-test",
          title: "synthetic-test",
        },
        {
          id: 2,
          url: "https://dev.traycer.ai/linear/approve#fixture",
          title: "fixture",
        },
        {
          id: 3,
          url: "https://example.test/ordinary",
          title: "Ordinary page",
        },
      ],
      currentIndex: 2,
    };
    const frames: BrowserCdpResult = {
      kind: "cdpGetFrameTree",
      ok: true,
      frames: [
        {
          frameId: "main",
          parentFrameId: null,
          url: "https://authn.dev.traycer.ai/api/connector-returns/callback/sentry?code=synthetic-test",
        },
      ],
    };

    expect(guestCdpResult(history, CONFIGURED_DEV)).toMatchObject({
      entries: [
        {
          url: "https://authn.dev.traycer.ai/api/connector-returns/callback/jira",
          title: "",
        },
        {
          url: "https://dev.traycer.ai/linear/approve",
          title: "",
        },
        { url: "https://example.test/ordinary", title: "Ordinary page" },
      ],
    });
    expect(guestCdpResult(frames, CONFIGURED_DEV)).toMatchObject({
      frames: [
        {
          url: "https://authn.dev.traycer.ai/api/connector-returns/callback/sentry",
        },
      ],
    });
  });
});
