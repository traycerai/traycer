import { describe, expect, it } from "vitest";
import {
  listUserSessionsResponseSchema,
  mintHostCredentialResponseSchema,
  userSessionListItemSchema,
  verifyStepUpResponseSchema,
} from "../devices-sessions";

describe("devices and sessions auth DTO schemas", () => {
  it("accepts the user session list wire shape", () => {
    const parsed = listUserSessionsResponseSchema.parse({
      sessions: [
        {
          familyId: "family-1",
          clientKind: "desktop",
          displayLabel: "Traycer on Mac",
          platform: "macOS",
          appVersion: "1.2.3",
          location: "Ahmedabad, Gujarat, IN",
          createdAt: "2026-07-01T00:00:00.000Z",
          lastSeenAt: "2026-07-08T00:00:00.000Z",
          revoked: false,
          revokedAt: null,
          revokedBy: null,
          current: true,
        },
      ],
    });

    expect(parsed.sessions[0]?.familyId).toBe("family-1");
  });

  it("reads a session with, without and with a null hostId and setUpBy, and no other new key", () => {
    const item = {
      familyId: "family-1",
      clientKind: "sandbox",
      displayLabel: "build box",
      platform: "linux",
      appVersion: null,
      location: null,
      createdAt: "2026-07-01T00:00:00.000Z",
      lastSeenAt: "2026-07-08T00:00:00.000Z",
      revoked: false,
      revokedAt: null,
      revokedBy: null,
      current: false,
    };

    expect(userSessionListItemSchema.parse(item)).toEqual(item);
    for (const hostId of ["host-1", null]) {
      expect(userSessionListItemSchema.parse({ ...item, hostId })).toEqual({
        ...item,
        hostId,
      });
    }
    for (const setUpBy of ["family-2", null]) {
      expect(
        listUserSessionsResponseSchema.parse({
          sessions: [{ ...item, setUpBy }],
        }),
      ).toEqual({ sessions: [{ ...item, setUpBy }] });
    }
    expect(() =>
      userSessionListItemSchema.parse({ ...item, hostName: "build box" }),
    ).toThrow();
  });

  it("rejects unexpected fields so account-security contract drift fails closed", () => {
    expect(() =>
      verifyStepUpResponseSchema.parse({
        access_token: "token",
        token_type: "Bearer",
        expires_in: 900,
        refresh_token: "not-part-of-step-up",
      }),
    ).toThrow();
  });

  // Match server ordering by (provisionedAt, familyId). Token iat reflects
  // signing order, which can differ from row creation order.
  describe("mintHostCredentialResponseSchema", () => {
    const validBody = {
      token: "host-access-jws",
      refreshToken: "host-refresh-jwe",
      familyId: "family-host-1",
      hostId: "host-abc",
      expiresIn: 900,
      provisionedAt: "2026-07-08T12:00:00.123Z",
    };

    it("accepts a body that carries provisionedAt and familyId (the adoption tuple)", () => {
      const parsed = mintHostCredentialResponseSchema.parse(validBody);
      expect(parsed.provisionedAt).toBe("2026-07-08T12:00:00.123Z");
      expect(parsed.familyId).toBe("family-host-1");
    });

    it("rejects an unparseable provisionedAt so a stuck host cannot adopt NaN ordering", () => {
      const result = mintHostCredentialResponseSchema.safeParse({
        ...validBody,
        provisionedAt: "not-a-timestamp",
      });
      expect(result.success).toBe(false);
    });

    // Each of these parses fine under `Date.parse`, so a permissive
    // `refine(!Number.isNaN(Date.parse(value)))` schema would accept them -
    // they are exactly what proves `isoMillisecondTimestampSchema` (offset +
    // millisecond precision required) tightened the contract.
    it("rejects date-only, human-readable, and non-millisecond-precision provisionedAt", () => {
      expect(
        mintHostCredentialResponseSchema.safeParse({
          ...validBody,
          provisionedAt: "2026-07-08",
        }).success,
      ).toBe(false);
      expect(
        mintHostCredentialResponseSchema.safeParse({
          ...validBody,
          provisionedAt: "Tue, 08 Jul 2026 12:00:00 GMT",
        }).success,
      ).toBe(false);
      expect(
        mintHostCredentialResponseSchema.safeParse({
          ...validBody,
          provisionedAt: "2026-07-08T12:00:00.123456Z",
        }).success,
      ).toBe(false);
      expect(
        mintHostCredentialResponseSchema.safeParse({
          ...validBody,
          provisionedAt: "2026-07-08T12:00:00Z",
        }).success,
      ).toBe(false);
    });

    it("accepts the canonical toISOString() millisecond-precision form", () => {
      const result = mintHostCredentialResponseSchema.safeParse({
        ...validBody,
        provisionedAt: new Date("2026-07-08T12:00:00.123Z").toISOString(),
      });
      expect(result.success).toBe(true);
    });

    it("rejects a body missing provisionedAt", () => {
      const { provisionedAt: _drop, ...without } = validBody;
      void _drop;
      expect(mintHostCredentialResponseSchema.safeParse(without).success).toBe(
        false,
      );
    });
  });
});
