import { describe, expect, it } from "vitest";
import { SERVES_EVERY_INSTALLED_MAJOR } from "@traycer/protocol/framework/capability-manifest";
import {
  buildStreamManifest,
  checkStreamMethodCompatibility,
} from "@traycer/protocol/framework/stream-compat";
import {
  browserSessionsClientFrameSchema,
  browserSessionsClientFrameV27Schema,
  browserSessionsClientFrameV25Schema,
  browserSessionsClientFrameV26Schema,
  browserSessionsServerFrameSchema,
  browserSessionsServerFrameV27Schema,
  browserSessionsServerFrameV26Schema,
  browserSessionsV26,
  browserSessionsV27,
  browserSessionsV28,
  isBrowserSessionsJarServerFrame,
  projectBrowserSessionsClientFrameToV25,
  projectBrowserSessionsClientFrameToV26,
  projectBrowserSessionsServerFrameToV25,
  projectBrowserSessionsServerFrameToV26,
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
  removedKeys: [{ ...removedWithDigest, withinRemovalGrace: false }],
  issuedAt: 1_000,
  removalId: "primary-removal-1",
  removalsOnly: false,
  justUsed: false,
} as const;

const remotePartitionDelta = {
  kind: "remotePartitionCookiesDelta",
  hasBinaryPayload: false,
  domain: "example.com",
  cookies: [sampleCookie],
  removedKeys: [removedWithDigest],
  capturedAt: 2_000,
  removalId: "removal-1",
  justUsed: false,
} as const;

describe("browser.sessions@2.7 contract", () => {
  it("keeps 2.7 frozen and preserves the 2.8 hybrid identity line", () => {
    const line = hostStreamRpcRegistry["browser.sessions"][2];
    expect(line.latestMinor).toBe(13);
    expect(line.versions[6].contract).toBe(browserSessionsV26);
    expect(line.versions[7].contract).toBe(browserSessionsV27);
    expect(line.versions[8].contract).toBe(browserSessionsV28);
    expect(browserSessionsV27.clientFrameSchema).toBe(
      browserSessionsClientFrameV27Schema,
    );
    expect(browserSessionsV27.serverFrameSchema).toBe(
      browserSessionsServerFrameV27Schema,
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
    const bareKey = { domain: "example.com", name: "sid", path: "/" };
    for (const [frame, bareRead] of [
      [
        primaryDelta,
        { ...bareKey, valueDigest: null, withinRemovalGrace: false },
      ],
      [remotePartitionDelta, { ...bareKey, valueDigest: null }],
    ] as const) {
      expect(browserSessionsClientFrameSchema.parse(frame)).toEqual(frame);
      expect(
        browserSessionsClientFrameSchema.parse({
          ...frame,
          removedKeys: [bareKey],
        }),
      ).toEqual({ ...frame, removedKeys: [bareRead] });
      expect(
        browserSessionsClientFrameSchema.safeParse({
          ...frame,
          removedKeys: [{ ...removedWithDigest, unexpectedField: true }],
        }).success,
      ).toBe(false);
    }
  });

  it("keeps the digest and the removal id off the frozen 2.6 and older lines, and projects them away for them", () => {
    const {
      removalId: _removalId,
      justUsed: _justUsed,
      ...remotePartitionDeltaV26
    } = remotePartitionDelta;
    const {
      removalId: _primaryRemovalId,
      removalsOnly: _removalsOnly,
      justUsed: _primaryJustUsed,
      ...primaryDeltaV26
    } = primaryDelta;
    for (const [frame, frozen] of [
      [primaryDelta, primaryDeltaV26],
      [remotePartitionDelta, remotePartitionDeltaV26],
    ] as const) {
      expect(browserSessionsClientFrameV26Schema.safeParse(frame).success).toBe(
        false,
      );
      const projected = projectBrowserSessionsClientFrameToV26(
        browserSessionsClientFrameSchema.parse(frame),
      );
      expect(browserSessionsClientFrameV26Schema.parse(projected)).toEqual({
        ...frozen,
        removedKeys: [{ domain: "example.com", name: "sid", path: "/" }],
      });
    }

    const projectedPrimary = projectBrowserSessionsClientFrameToV25(
      browserSessionsClientFrameSchema.parse(primaryDelta),
    );
    expect(browserSessionsClientFrameV25Schema.parse(projectedPrimary)).toEqual(
      {
        ...primaryDeltaV26,
        removedKeys: [{ domain: "example.com", name: "sid", path: "/" }],
      },
    );
  });

  it("drops a primary-jar removal from the sender's first minute for a 2.6 or older peer, and sends it at 2.7", () => {
    const firstMinute = {
      domain: "example.com",
      name: "early",
      path: "/",
      valueDigest: null,
      withinRemovalGrace: true,
    };
    const frame = browserSessionsClientFrameSchema.parse({
      ...primaryDelta,
      removedKeys: [...primaryDelta.removedKeys, firstMinute],
    });
    if (frame.kind !== "primaryProfileDelta") {
      throw new Error("expected a primaryProfileDelta");
    }
    expect(frame.removedKeys).toEqual([
      ...primaryDelta.removedKeys,
      firstMinute,
    ]);

    const bareKeys = [{ domain: "example.com", name: "sid", path: "/" }];
    const {
      removalId: _removalId,
      removalsOnly: _removalsOnly,
      justUsed: _justUsed,
      ...unnamed
    } = primaryDelta;
    expect(
      browserSessionsClientFrameV26Schema.parse(
        projectBrowserSessionsClientFrameToV26(frame),
      ),
    ).toEqual({ ...unnamed, removedKeys: bareKeys });
    expect(
      browserSessionsClientFrameV25Schema.parse(
        projectBrowserSessionsClientFrameToV25(frame),
      ),
    ).toEqual({ ...unnamed, removedKeys: bareKeys });
  });

  it("names the removals of both deltas, and reads a delta without a removal id as naming none", () => {
    for (const named of [remotePartitionDelta, primaryDelta]) {
      const { removalId, ...unnamed } = named;
      expect(browserSessionsClientFrameSchema.parse(named)).toMatchObject({
        removalId,
      });
      expect(browserSessionsClientFrameSchema.parse(unnamed)).toMatchObject({
        removalId: null,
      });
    }
  });

  it("marks a primary removal sent again as removals only, reads an unmarked delta as its domain's complete picture, and keeps the mark off the frozen 2.6 line", () => {
    const resent = { ...primaryDelta, cookies: [], removalsOnly: true };
    const { removalsOnly: _removalsOnly, ...unmarked } = primaryDelta;

    expect(browserSessionsClientFrameSchema.parse(resent)).toEqual(resent);
    expect(browserSessionsClientFrameSchema.parse(unmarked)).toEqual(
      primaryDelta,
    );
    expect(
      browserSessionsClientFrameSchema.safeParse({
        ...resent,
        removalsOnly: "yes",
      }).success,
    ).toBe(false);
    expect(browserSessionsClientFrameV26Schema.safeParse(resent).success).toBe(
      false,
    );
    expect(
      browserSessionsClientFrameV26Schema.parse(
        projectBrowserSessionsClientFrameToV26(
          browserSessionsClientFrameSchema.parse(resent),
        ),
      ),
    ).toEqual({
      kind: "primaryProfileDelta",
      hasBinaryPayload: false,
      domain: "example.com",
      cookies: [],
      removedKeys: [{ domain: "example.com", name: "sid", path: "/" }],
      issuedAt: 1_000,
    });
  });

  it("names a forget's desktop on 2.7, reads a forget naming none as null, and keeps the writer off the frozen 2.6 line", () => {
    const named = {
      kind: "forgetRemotePartitionCookies",
      hasBinaryPayload: false,
      forgottenAt: 3_000,
      writerId: "desktop-1",
    } as const;
    const { writerId: _writerId, ...unnamed } = named;

    expect(browserSessionsClientFrameSchema.parse(named)).toEqual(named);
    expect(browserSessionsClientFrameSchema.parse(unnamed)).toEqual({
      ...unnamed,
      writerId: null,
    });
    expect(
      browserSessionsClientFrameSchema.safeParse({ ...named, writerId: "" })
        .success,
    ).toBe(false);
    expect(browserSessionsClientFrameV26Schema.safeParse(named).success).toBe(
      false,
    );
    expect(
      browserSessionsClientFrameV26Schema.parse(
        projectBrowserSessionsClientFrameToV26(
          browserSessionsClientFrameSchema.parse(named),
        ),
      ),
    ).toEqual(unnamed);
  });

  it("answers a removal of either delta on the 2.7 server line only, as a frame main consumes", () => {
    const forgetApplied = {
      kind: "remotePartitionForgetApplied",
      hasBinaryPayload: false,
      forgottenAt: 3_000,
    } as const;

    for (const kind of [
      "remotePartitionRemovalApplied",
      "primaryProfileRemovalApplied",
    ] as const) {
      const answer = { kind, hasBinaryPayload: false, removalId: "removal-1" };
      const parsed = browserSessionsServerFrameSchema.parse(answer);
      expect(parsed).toEqual(answer);
      expect(
        browserSessionsServerFrameV26Schema.safeParse(answer).success,
      ).toBe(false);
      expect(projectBrowserSessionsServerFrameToV26(parsed)).toBeNull();
      expect(projectBrowserSessionsServerFrameToV25(parsed)).toBeNull();
      expect(isBrowserSessionsJarServerFrame(parsed)).toBe(true);
    }
    // A frame 2.6 already spoke reaches a 2.6 peer unchanged.
    expect(
      projectBrowserSessionsServerFrameToV26(
        browserSessionsServerFrameSchema.parse(forgetApplied),
      ),
    ).toEqual(forgetApplied);
  });

  it("digests a value as the first 16 bytes of its SHA-256, base64url", () => {
    expect(browserCookieValueDigest("abc")).toBe("ungWv48Bz-pBQUDeXa4iIw");
    expect(browserCookieValueDigest("session-v1")).toBe(
      removedWithDigest.valueDigest,
    );
  });
});
