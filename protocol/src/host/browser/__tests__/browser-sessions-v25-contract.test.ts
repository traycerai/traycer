import { describe, expect, it } from "vitest";
import { validateVersionedStreamRpcRegistry } from "@traycer/protocol/framework/versioned-stream-rpc";
import { SERVES_EVERY_INSTALLED_MAJOR } from "@traycer/protocol/framework/capability-manifest";
import {
  buildStreamManifest,
  checkStreamMethodCompatibility,
} from "@traycer/protocol/framework/stream-compat";
import {
  BROWSER_SESSIONS_V25_CLIENT_FRAME_KINDS,
  browserSessionsClientFrameSchema,
  browserSessionsClientFrameV22Schema,
  browserSessionsClientFrameV23Schema,
  browserSessionsClientFrameV24Schema,
  browserSessionsServerFrameSchema,
  browserSessionsV24,
  browserSessionsV25,
  projectBrowserSessionsClientFrameToV23,
  projectBrowserSessionsClientFrameToV24,
  type BrowserSessionsClientFrame,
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

const v25ClientFrames = [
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
] as const;

describe("browser.sessions@2.5 contract", () => {
  it("registers browserSessionsV25 cleanly in hostStreamRpcRegistry and validates the registry", () => {
    expect(() =>
      validateVersionedStreamRpcRegistry(hostStreamRpcRegistry),
    ).not.toThrow();

    const browserSessionsLine = hostStreamRpcRegistry["browser.sessions"][2];
    expect(browserSessionsLine.latestMinor).toBe(5);
    expect(browserSessionsLine.versions[4].contract).toBe(browserSessionsV24);
    expect(browserSessionsLine.versions[5].contract).toBe(browserSessionsV25);

    expect(browserSessionsV25.serverFrameSchema).toBe(
      browserSessionsServerFrameSchema,
    );
    expect(browserSessionsV25.clientFrameSchema).toBe(
      browserSessionsClientFrameSchema,
    );
    expect(browserSessionsV24.clientFrameSchema).toBe(
      browserSessionsClientFrameV24Schema,
    );

    const hostManifest = buildStreamManifest(
      hostStreamRpcRegistry,
      SERVES_EVERY_INSTALLED_MAJOR,
    );
    const v24PeerManifest = {
      ...hostManifest,
      "browser.sessions": {
        major: 2,
        minor: 4,
        supportedMajors: [1, 2],
      },
    };
    const compat = checkStreamMethodCompatibility(
      hostStreamRpcRegistry,
      hostManifest,
      v24PeerManifest,
      "host",
      "browser.sessions",
    );
    expect(compat).toEqual({ ok: true });
  });

  it("exposes all 2.5 client frame kinds and validates them strictly on @2.5", () => {
    expect(v25ClientFrames.map((frame) => frame.kind).sort()).toEqual(
      [...BROWSER_SESSIONS_V25_CLIENT_FRAME_KINDS].sort(),
    );

    for (const frame of v25ClientFrames) {
      expect(browserSessionsV25.clientFrameSchema.parse(frame)).toEqual(frame);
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
        hasBinaryPayload: true,
        cookies: [sampleCookie],
        capturedAt: 1_000,
      }).success,
    ).toBe(false);
  });

  it("keeps 2.5 client additions out of frozen 2.4 and earlier schemas and projects them to null", () => {
    for (const frame of v25ClientFrames) {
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
      expect(projectBrowserSessionsClientFrameToV24(parsed)).toBeNull();
      expect(projectBrowserSessionsClientFrameToV23(parsed)).toBeNull();
    }
  });

  it("preserves @2.4 and earlier client frames through projectBrowserSessionsClientFrameToV24", () => {
    const v24Frames = [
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

    for (const frame of v24Frames) {
      expect(browserSessionsClientFrameV24Schema.parse(frame)).toEqual(frame);
      expect(projectBrowserSessionsClientFrameToV24(frame)).toBe(frame);
    }
  });
});
