import { describe, expect, it } from "vitest";
import { SERVES_EVERY_INSTALLED_MAJOR } from "@traycer/protocol/framework/capability-manifest";
import {
  buildStreamManifest,
  checkStreamMethodCompatibility,
} from "@traycer/protocol/framework/stream-compat";
import {
  browserSessionsClientFrameSchema,
  browserSessionsClientFrameV25Schema,
  browserSessionsClientFrameV26Schema,
  browserSessionsServerFrameSchema,
  browserSessionsV26,
  browserSessionsV27,
  projectBrowserSessionsClientFrameToV25,
  projectBrowserSessionsClientFrameToV26,
} from "@traycer/protocol/host/browser/contracts";
import { browserCookieValueDigest } from "@traycer/protocol/host/browser/cookie-value-digest";
import { hostStreamRpcRegistry } from "@traycer/protocol/host/registry";

const sampleCookie = {
  name: "sid",
  value: "session-v2",
  domain: "example.com",
  path: "/",
  expires: 2_000_000_000,
  httpOnly: true,
  secure: true,
  sameSite: "Lax",
  partitionKey: null,
} as const;

const removedWithDigest = {
  domain: "example.com",
  name: "sid",
  path: "/",
  valueDigest: "xaCwDGCyYjDnGLHnt_BDkg",
} as const;

const primaryDelta = {
  kind: "primaryProfileDelta",
  hasBinaryPayload: false,
  domain: "example.com",
  cookies: [sampleCookie],
  removedKeys: [removedWithDigest],
  issuedAt: 1_000,
} as const;

const remotePartitionDelta = {
  kind: "remotePartitionCookiesDelta",
  hasBinaryPayload: false,
  domain: "example.com",
  cookies: [sampleCookie],
  removedKeys: [removedWithDigest],
  capturedAt: 2_000,
} as const;

describe("browser.sessions@2.7 contract", () => {
  it("registers browserSessionsV27 as the latest line and keeps 2.6 on its frozen client schema", () => {
    const line = hostStreamRpcRegistry["browser.sessions"][2];
    expect(line.latestMinor).toBe(7);
    expect(line.versions[6].contract).toBe(browserSessionsV26);
    expect(line.versions[7].contract).toBe(browserSessionsV27);
    expect(browserSessionsV27.clientFrameSchema).toBe(
      browserSessionsClientFrameSchema,
    );
    expect(browserSessionsV27.serverFrameSchema).toBe(
      browserSessionsServerFrameSchema,
    );

    const hostManifest = buildStreamManifest(
      hostStreamRpcRegistry,
      SERVES_EVERY_INSTALLED_MAJOR,
    );
    const peerManifest = {
      ...hostManifest,
      "browser.sessions": { major: 2, minor: 6, supportedMajors: [1, 2] },
    };
    for (const side of ["host", "client"] as const) {
      expect(
        checkStreamMethodCompatibility(
          hostStreamRpcRegistry,
          hostManifest,
          peerManifest,
          side,
          "browser.sessions",
        ),
      ).toEqual({ ok: true });
    }
  });

  it("carries a removed key's value digest on both deltas, and reads a 2.6 sender's key as having none", () => {
    for (const frame of [primaryDelta, remotePartitionDelta]) {
      expect(browserSessionsClientFrameSchema.parse(frame)).toEqual(frame);
      expect(
        browserSessionsClientFrameSchema.parse({
          ...frame,
          removedKeys: [{ domain: "example.com", name: "sid", path: "/" }],
        }),
      ).toEqual({
        ...frame,
        removedKeys: [
          { domain: "example.com", name: "sid", path: "/", valueDigest: null },
        ],
      });
      expect(
        browserSessionsClientFrameSchema.safeParse({
          ...frame,
          removedKeys: [{ ...removedWithDigest, unexpectedField: true }],
        }).success,
      ).toBe(false);
    }
  });

  it("keeps the digest off the frozen 2.6 and older lines, and projects it away for them", () => {
    for (const frame of [primaryDelta, remotePartitionDelta]) {
      expect(browserSessionsClientFrameV26Schema.safeParse(frame).success).toBe(
        false,
      );
      const projected = projectBrowserSessionsClientFrameToV26(
        browserSessionsClientFrameSchema.parse(frame),
      );
      expect(browserSessionsClientFrameV26Schema.parse(projected)).toEqual({
        ...frame,
        removedKeys: [{ domain: "example.com", name: "sid", path: "/" }],
      });
    }

    const projectedPrimary = projectBrowserSessionsClientFrameToV25(
      browserSessionsClientFrameSchema.parse(primaryDelta),
    );
    expect(browserSessionsClientFrameV25Schema.parse(projectedPrimary)).toEqual(
      {
        ...primaryDelta,
        removedKeys: [{ domain: "example.com", name: "sid", path: "/" }],
      },
    );
  });

  it("digests a value as the first 16 bytes of its SHA-256, base64url", () => {
    expect(browserCookieValueDigest("abc")).toBe("ungWv48Bz-pBQUDeXa4iIw");
    expect(browserCookieValueDigest("session-v1")).toBe(
      removedWithDigest.valueDigest,
    );
  });
});
