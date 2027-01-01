import { describe, expect, it } from "vitest";
import { upgradeRequestToVersion } from "@traycer/protocol/framework/versioned-rpc";
import {
  claimShutdownRequestSchema,
  claimShutdownRequestSchemaV11,
  claimShutdownRequestSchemaV12,
  claimShutdownRequestSchemaV14,
  releaseShutdownRequestSchema,
  SHUTDOWN_CLAIM_MAX_TTL_MS,
} from "../schemas";
import {
  lifecycleClaimShutdownUpgradeV10ToV11,
  lifecycleClaimShutdownUpgradeV11ToV12,
  lifecycleClaimShutdownUpgradeV12ToV13,
  lifecycleClaimShutdownUpgradeV13ToV14,
  lifecycleClaimShutdownV10,
  lifecycleClaimShutdownV11,
  lifecycleClaimShutdownV12,
  lifecycleClaimShutdownV13,
  lifecycleClaimShutdownV14,
} from "../contracts";
import { hostRpcRegistry } from "../../registry";

describe("shutdown lifecycle contracts", () => {
  it("rejects an unschedulable shutdown claim TTL at the protocol boundary", () => {
    expect(
      claimShutdownRequestSchema.safeParse({
        transitionId: "transition-1",
        ttl: SHUTDOWN_CLAIM_MAX_TTL_MS,
      }).success,
    ).toBe(true);
    expect(
      claimShutdownRequestSchema.safeParse({
        transitionId: "transition-1",
        ttl: 2 ** 40,
      }).success,
    ).toBe(false);
  });

  it("registers releaseShutdown as an optional, bearer-token recovery arm", () => {
    expect(
      releaseShutdownRequestSchema.parse({ token: "claim-token" }),
    ).toEqual({
      token: "claim-token",
    });
    expect(hostRpcRegistry["lifecycle.releaseShutdown"]).toMatchObject({
      degrade: { kind: "unsupported" },
    });
  });

  describe("claimShutdown@1.1 restart-intent negotiation", () => {
    it("upgrades a @1.0 request to intent 'shutdown' by VALUE, and leaves the other fields untouched", () => {
      const upgraded = lifecycleClaimShutdownUpgradeV10ToV11.upgradeRequest({
        transitionId: "transition-legacy",
        ttl: 30_000,
      });
      expect(upgraded).toEqual({
        transitionId: "transition-legacy",
        ttl: 30_000,
        intent: "shutdown",
      });
    });
  });

  describe("claimShutdown@1.2 update restart cause", () => {
    it("upgrades a @1.1 restart without inventing a cause", () => {
      const upgraded = lifecycleClaimShutdownUpgradeV11ToV12.upgradeRequest({
        transitionId: "transition-restart",
        ttl: 30_000,
        intent: "restart",
      });

      expect(upgraded).toEqual({
        transitionId: "transition-restart",
        ttl: 30_000,
        intent: "restart",
      });
      expect("restartCause" in upgraded).toBe(false);
    });

    it("accepts only the typed update cause on restart and keeps older schemas cause-free", () => {
      const request = {
        transitionId: "transition-update",
        ttl: 30_000,
        intent: "restart",
        restartCause: "update",
      } as const;

      expect(claimShutdownRequestSchemaV12.parse(request)).toEqual(request);
      expect(
        claimShutdownRequestSchemaV12.safeParse({
          ...request,
          restartCause: "maintenance",
        }).success,
      ).toBe(false);
      expect(
        claimShutdownRequestSchemaV12.safeParse({
          ...request,
          intent: "shutdown",
        }).success,
      ).toBe(false);
      expect(
        claimShutdownRequestSchemaV11.parse({
          ...request,
        }),
      ).toEqual({
        transitionId: "transition-update",
        ttl: 30_000,
        intent: "restart",
      });
    });

    it("registers 1.4 as the canonical minor, gating response growth at 1.3, while retaining older upgrade paths", () => {
      const entry = hostRpcRegistry["lifecycle.claimShutdown"];
      expect(entry[1].latestMinor).toBe(4);
      expect(entry[1].versions[0]?.contract).toBe(lifecycleClaimShutdownV10);
      expect(entry[1].versions[0]?.upgradeFromPreviousVersion).toBeNull();
      expect(entry[1].versions[1]?.contract).toBe(lifecycleClaimShutdownV11);
      expect(entry[1].versions[1]?.upgradeFromPreviousVersion).toBe(
        lifecycleClaimShutdownUpgradeV10ToV11,
      );
      expect(entry[1].versions[2]?.contract).toBe(lifecycleClaimShutdownV12);
      expect(entry[1].versions[2]?.upgradeFromPreviousVersion).toBe(
        lifecycleClaimShutdownUpgradeV11ToV12,
      );
      expect(entry[1].versions[3]?.contract).toBe(lifecycleClaimShutdownV13);
      expect(entry[1].versions[3]?.upgradeFromPreviousVersion).toBe(
        lifecycleClaimShutdownUpgradeV12ToV13,
      );
      expect(entry[1].versions[3]?.responseGrowthProjectionGated).toBe(true);
      expect(entry[1].versions[4]?.contract).toBe(lifecycleClaimShutdownV14);
      expect(entry[1].versions[4]?.upgradeFromPreviousVersion).toBe(
        lifecycleClaimShutdownUpgradeV13ToV14,
      );
    });
  });

  describe("claimShutdown@1.3 update refusals", () => {
    it("accepts granted, busy and both update refusals, and refuses an unknown denial", () => {
      for (const response of [
        { granted: { token: "claim-token" } },
        { denied: "busy" },
        { denied: "update-unverified" },
        { denied: "update-unchecked" },
      ]) {
        expect(
          lifecycleClaimShutdownV13.responseSchema.parse(response),
        ).toEqual(response);
      }
      expect(
        lifecycleClaimShutdownV13.responseSchema.safeParse({
          denied: "maintenance",
        }).success,
      ).toBe(false);
    });

    it("keeps both refusals out of the @1.2 response", () => {
      expect(
        lifecycleClaimShutdownV12.responseSchema.safeParse({ denied: "busy" })
          .success,
      ).toBe(true);
      for (const denied of ["update-unverified", "update-unchecked"]) {
        expect(
          lifecycleClaimShutdownV12.responseSchema.safeParse({ denied })
            .success,
        ).toBe(false);
      }
    });

    it("takes @1.2's request: an update-cause restart passes and a shutdown with a cause does not", () => {
      const request = {
        transitionId: "transition-update",
        ttl: 30_000,
        intent: "restart",
        restartCause: "update",
      } as const;
      expect(lifecycleClaimShutdownV13.requestSchema.parse(request)).toEqual(
        request,
      );
      expect(
        lifecycleClaimShutdownV13.requestSchema.safeParse({
          ...request,
          intent: "shutdown",
        }).success,
      ).toBe(false);
    });

    it("projects a @1.2 claim through the registry onto @1.3 unchanged", () => {
      const entry = hostRpcRegistry["lifecycle.claimShutdown"];
      const withCause = {
        transitionId: "transition-update",
        ttl: 30_000,
        intent: "restart" as const,
        restartCause: "update" as const,
      };
      expect(
        upgradeRequestToVersion(
          entry,
          { major: 1, minor: 2 },
          { major: 1, minor: 3 },
          withCause,
        ),
      ).toStrictEqual(withCause);

      const withoutCause = {
        transitionId: "transition-restart",
        ttl: 30_000,
        intent: "restart" as const,
      };
      // `toStrictEqual` fails if the upgrade adds `restartCause: undefined`.
      // `toEqual` ignores a key whose value is undefined.
      expect(
        upgradeRequestToVersion(
          entry,
          { major: 1, minor: 2 },
          { major: 1, minor: 3 },
          withoutCause,
        ),
      ).toStrictEqual(withoutCause);
    });
  });
});

describe("claimShutdown@1.4 removal purpose", () => {
  it("accepts removal only with shutdown intent, and a 1.3 host reads it as an ordinary shutdown", () => {
    const removal = {
      transitionId: "transition-remove",
      ttl: 30_000,
      intent: "shutdown",
      purpose: "removal",
    } as const;
    expect(claimShutdownRequestSchemaV14.parse(removal)).toEqual(removal);
    expect(
      claimShutdownRequestSchemaV14.safeParse({ ...removal, intent: "restart" })
        .success,
    ).toBe(false);
    expect(
      lifecycleClaimShutdownV13.requestSchema.parse(removal),
    ).toStrictEqual({
      transitionId: "transition-remove",
      ttl: 30_000,
      intent: "shutdown",
    });
  });
});
