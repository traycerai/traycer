import { describe, expect, it } from "vitest";
import { SERVES_EVERY_INSTALLED_MAJOR } from "@traycer/protocol/framework/capability-manifest";
import {
  buildStreamManifest,
  checkStreamMethodCompatibility,
} from "@traycer/protocol/framework/stream-compat";
import {
  BROWSER_SESSIONS_JAR_SERVER_FRAME_KINDS,
  BROWSER_SESSIONS_UX_CLIENT_FRAME_KINDS,
  BROWSER_SESSIONS_V26_CLIENT_FRAME_KINDS,
  BROWSER_SESSIONS_V26_SERVER_FRAME_KINDS,
  browserSessionsClientFrameSchema,
  browserSessionsClientFrameV22Schema,
  browserSessionsClientFrameV23Schema,
  browserSessionsClientFrameV24Schema,
  browserSessionsClientFrameV25Schema,
  browserSessionsClientFrameV26Schema,
  browserSessionsServerFrameSchema,
  browserSessionsServerFrameV26Schema,
  browserSessionsServerFrameV21Schema,
  browserSessionsServerFrameV23Schema,
  browserSessionsServerFrameV24Schema,
  browserSessionsServerFrameV25Schema,
  browserSessionsV25,
  browserSessionsV26,
  browserSessionsV28,
  isBrowserSessionsJarServerFrame,
  projectBrowserSessionsClientFrameToV22,
  projectBrowserSessionsClientFrameToV23,
  projectBrowserSessionsClientFrameToV24,
  projectBrowserSessionsClientFrameToV25,
  projectBrowserSessionsServerFrameToV22,
  projectBrowserSessionsServerFrameToV23,
  projectBrowserSessionsServerFrameToV24,
  projectBrowserSessionsServerFrameToV25,
  type BrowserSessionsClientFrame,
  type BrowserSessionsServerFrame,
} from "@traycer/protocol/host/browser/contracts";
import { hostStreamRpcRegistry } from "@traycer/protocol/host/registry";

const sampleCookie = {
  name: "sid",
  value: "secret-session",
  domain: "example.com",
  path: "/",
  expires: -1,
  httpOnly: true,
  secure: true,
  sameSite: "Lax",
  partitionKey: null,
} as const;

const v26ClientFrames = [
  {
    kind: "remotePartitionCookiesSnapshot",
    hasBinaryPayload: false,
    cookies: [sampleCookie],
    capturedAt: 1_000,
  },
  {
    kind: "remotePartitionCookiesDelta",
    hasBinaryPayload: false,
    domain: "example.com",
    cookies: [sampleCookie],
    removedKeys: [{ domain: "example.com", name: "old", path: "/" }],
    capturedAt: 2_000,
  },
  {
    kind: "forgetRemotePartitionCookies",
    hasBinaryPayload: false,
    forgottenAt: 3_000,
  },
  {
    kind: "remotePartitionReleaseFlushed",
    hasBinaryPayload: false,
    sessionId: "browser-session-1",
    tabId: "browser-tab-1",
    registrationId: "registration-1",
  },
  {
    kind: "electronTabGuestClosed",
    hasBinaryPayload: false,
    sessionId: "browser-session-1",
    tabId: "browser-tab-1",
    registrationId: "registration-1",
    reason: "replaced",
  },
] as const;

const forgetApplied = {
  kind: "remotePartitionForgetApplied",
  hasBinaryPayload: false,
  forgottenAt: 3_000,
} as const;

describe("browser.sessions@2.6 contract", () => {
  it("registers browserSessionsV26 cleanly in hostStreamRpcRegistry and preserves 2.5/2.4 stream compatibility", () => {
    const browserSessionsLine = hostStreamRpcRegistry["browser.sessions"][2];
    expect(browserSessionsLine.latestMinor).toBe(15);
    expect(browserSessionsLine.versions[5].contract).toBe(browserSessionsV25);
    expect(browserSessionsLine.versions[6].contract).toBe(browserSessionsV26);
    expect(browserSessionsLine.versions[8].contract).toBe(browserSessionsV28);

    expect(browserSessionsV26.serverFrameSchema).toBe(
      browserSessionsServerFrameV26Schema,
    );
    expect(browserSessionsV26.clientFrameSchema).toBe(
      browserSessionsClientFrameV26Schema,
    );
    expect(browserSessionsV25.serverFrameSchema).toBe(
      browserSessionsServerFrameV25Schema,
    );
    expect(browserSessionsV25.clientFrameSchema).toBe(
      browserSessionsClientFrameV25Schema,
    );

    const hostManifest = buildStreamManifest(
      hostStreamRpcRegistry,
      SERVES_EVERY_INSTALLED_MAJOR,
    );
    for (const peerMinor of [5, 4]) {
      const peerManifest = {
        ...hostManifest,
        "browser.sessions": {
          major: 2,
          minor: peerMinor,
          supportedMajors: [1, 2],
        },
      };
      expect(
        checkStreamMethodCompatibility(
          hostStreamRpcRegistry,
          hostManifest,
          peerManifest,
          "host",
          "browser.sessions",
        ),
      ).toEqual({ ok: true });
      expect(
        checkStreamMethodCompatibility(
          hostStreamRpcRegistry,
          hostManifest,
          peerManifest,
          "client",
          "browser.sessions",
        ),
      ).toEqual({ ok: true });
    }
  });

  it("exposes all 2.6 client frame kinds and validates them strictly on @2.6", () => {
    expect(v26ClientFrames.map((frame) => frame.kind).sort()).toEqual(
      [...BROWSER_SESSIONS_V26_CLIENT_FRAME_KINDS].sort(),
    );

    for (const frame of v26ClientFrames) {
      expect(browserSessionsV26.clientFrameSchema.parse(frame)).toEqual(frame);
      expect(
        browserSessionsClientFrameSchema.safeParse({
          ...frame,
          unexpectedField: true,
        }).success,
      ).toBe(false);
    }

    expect(
      browserSessionsClientFrameSchema.safeParse({
        kind: "remotePartitionCookiesDelta",
        hasBinaryPayload: false,
        domain: "example.com",
        cookies: [sampleCookie],
        removedKeys: [],
      }).success,
    ).toBe(false);

    expect(
      browserSessionsClientFrameSchema.safeParse({
        kind: "remotePartitionCookiesSnapshot",
        hasBinaryPayload: false,
        cookies: [sampleCookie],
      }).success,
    ).toBe(false);

    expect(
      browserSessionsClientFrameSchema.safeParse({
        kind: "forgetRemotePartitionCookies",
        hasBinaryPayload: false,
      }).success,
    ).toBe(false);

    expect(
      browserSessionsClientFrameSchema.safeParse({
        kind: "remotePartitionReleaseFlushed",
        hasBinaryPayload: false,
        sessionId: "browser-session-1",
        tabId: "browser-tab-1",
      }).success,
    ).toBe(false);
    const guestClosed = {
      kind: "electronTabGuestClosed",
      hasBinaryPayload: false,
      sessionId: "browser-session-1",
      tabId: "browser-tab-1",
      registrationId: "registration-1",
    } as const;
    expect(
      browserSessionsClientFrameSchema.safeParse({
        ...guestClosed,
        registrationId: undefined,
        reason: "replaced",
      }).success,
    ).toBe(false);
    expect(
      browserSessionsClientFrameSchema.safeParse({
        ...guestClosed,
        reason: "closedHere",
      }).success,
    ).toBe(true);
    // Required, with no default, and only the two reasons.
    expect(
      browserSessionsClientFrameSchema.safeParse(guestClosed).success,
    ).toBe(false);
    expect(
      browserSessionsClientFrameSchema.safeParse({
        ...guestClosed,
        reason: "crashed",
      }).success,
    ).toBe(false);

    for (const frame of v26ClientFrames) {
      expect(
        browserSessionsClientFrameSchema.safeParse({
          ...frame,
          hasBinaryPayload: true,
        }).success,
      ).toBe(false);
      expect(BROWSER_SESSIONS_UX_CLIENT_FRAME_KINDS).not.toContain(frame.kind);
    }
  });

  it("keeps 2.6 client additions out of frozen 2.5 and earlier schemas and projects them to null", () => {
    for (const frame of v26ClientFrames) {
      expect(browserSessionsClientFrameV25Schema.safeParse(frame).success).toBe(
        false,
      );
      expect(browserSessionsClientFrameV24Schema.safeParse(frame).success).toBe(
        false,
      );
      expect(browserSessionsClientFrameV23Schema.safeParse(frame).success).toBe(
        false,
      );
      expect(browserSessionsClientFrameV22Schema.safeParse(frame).success).toBe(
        false,
      );

      const parsed: BrowserSessionsClientFrame =
        browserSessionsClientFrameSchema.parse(frame);
      expect(projectBrowserSessionsClientFrameToV25(parsed)).toBeNull();
      expect(projectBrowserSessionsClientFrameToV24(parsed)).toBeNull();
      expect(projectBrowserSessionsClientFrameToV23(parsed)).toBeNull();
      expect(projectBrowserSessionsClientFrameToV22(parsed)).toBeNull();
    }
  });

  it("adds remotePartitionForgetApplied to the 2.6 server line only, strictly, for main alone", () => {
    expect([...BROWSER_SESSIONS_V26_SERVER_FRAME_KINDS]).toEqual([
      "remotePartitionForgetApplied",
    ]);
    expect(browserSessionsV26.serverFrameSchema.parse(forgetApplied)).toEqual(
      forgetApplied,
    );
    for (const variant of [
      { ...forgetApplied, unexpectedField: true },
      { ...forgetApplied, hasBinaryPayload: true },
      { kind: forgetApplied.kind, hasBinaryPayload: false },
    ]) {
      expect(browserSessionsServerFrameSchema.safeParse(variant).success).toBe(
        false,
      );
    }
    for (const frozen of [
      browserSessionsServerFrameV25Schema,
      browserSessionsServerFrameV24Schema,
      browserSessionsServerFrameV23Schema,
      browserSessionsServerFrameV21Schema,
    ]) {
      expect(frozen.safeParse(forgetApplied).success).toBe(false);
    }

    const parsed: BrowserSessionsServerFrame =
      browserSessionsServerFrameSchema.parse(forgetApplied);
    expect(projectBrowserSessionsServerFrameToV25(parsed)).toBeNull();
    expect(projectBrowserSessionsServerFrameToV24(parsed)).toBeNull();
    expect(projectBrowserSessionsServerFrameToV23(parsed)).toBeNull();
    expect(projectBrowserSessionsServerFrameToV22(parsed)).toBeNull();

    // Main retires its pending forget on it; a renderer has no reader.
    expect(BROWSER_SESSIONS_JAR_SERVER_FRAME_KINDS).toContain(
      "remotePartitionForgetApplied",
    );
    expect(isBrowserSessionsJarServerFrame(parsed)).toBe(true);
  });

  it("passes @2.5 server frames through projectBrowserSessionsServerFrameToV25 unchanged", () => {
    const v25Frames = [
      browserSessionsServerFrameSchema.parse({
        kind: "reopenTabHereResult",
        hasBinaryPayload: false,
        requestId: "req-reopen-1",
        result: { ok: false, reason: "no_runtime" },
      }),
      browserSessionsServerFrameSchema.parse({
        kind: "remoteDesktopLifecycleAcceptance",
        hasBinaryPayload: false,
        desktopWindowId: "win-1",
        accepted: true,
        refusalReason: null,
      }),
    ] as const;
    for (const frame of v25Frames) {
      expect(browserSessionsServerFrameV25Schema.parse(frame)).toEqual(frame);
      expect(projectBrowserSessionsServerFrameToV25(frame)).toBe(frame);
    }
  });

  it("preserves @2.5 and earlier client frames through projectBrowserSessionsClientFrameToV25", () => {
    const v25AndEarlierFrames = [
      browserSessionsClientFrameSchema.parse({
        kind: "reopenTabHere",
        hasBinaryPayload: false,
        requestId: "req-reopen-1",
        sessionId: "browser-session-1",
        tabId: "browser-tab-1",
        targetWindowId: "win-1",
      }),
      browserSessionsClientFrameSchema.parse({
        kind: "remoteDesktopLifecycleReady",
        hasBinaryPayload: false,
        desktopWindowId: "win-1",
        deviceLabel: "Work MacBook",
      }),
      browserSessionsClientFrameSchema.parse({
        kind: "openTabOnWindow",
        hasBinaryPayload: false,
        requestId: "req-1",
        sessionId: null,
        tabId: null,
        url: "https://example.com",
        desktopWindowId: "win-1",
      }),
      browserSessionsClientFrameSchema.parse({
        kind: "forgetLogins",
        hasBinaryPayload: false,
      }),
    ] as const;

    for (const frame of v25AndEarlierFrames) {
      expect(browserSessionsClientFrameV25Schema.parse(frame)).toEqual(frame);
      expect(projectBrowserSessionsClientFrameToV25(frame)).toBe(frame);
    }

    expect(
      projectBrowserSessionsClientFrameToV24(v25AndEarlierFrames[0]),
    ).toBeNull();
    for (const frame of v25AndEarlierFrames.slice(1)) {
      expect(browserSessionsClientFrameV24Schema.parse(frame)).toEqual(frame);
      expect(projectBrowserSessionsClientFrameToV24(frame)).toBe(frame);
    }
  });
});
