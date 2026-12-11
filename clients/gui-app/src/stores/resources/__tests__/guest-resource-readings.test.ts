import { describe, expect, it } from "vitest";
import {
  useGuestResourceReadings,
  type GuestResourceReading,
} from "@/stores/resources/guest-resource-readings";

describe("useGuestResourceReadings claim", () => {
  it.each([
    { claimant: "a publisher that carries it", token: {}, carry: true },
    { claimant: "any other new publisher", token: {}, carry: false },
    {
      claimant: "no publisher, even if asked to carry",
      token: null,
      carry: true,
    },
  ])(
    "on a claim by $claimant, keeps the reading only if it is carried over",
    ({ token, carry }) => {
      const first = {};
      const reading: GuestResourceReading = {
        viewerId: "viewer-1",
        instanceId: "stream-a",
        transportIdentity: "identity-a",
        token: first,
        trackedCount: 1,
        receivedAt: 1_000,
        guest: {
          sampledAt: 1_000,
          cpuPercent: 25,
          memoryUsedBytes: 1024,
          memoryTotalBytes: 2048,
        },
      };
      const { claim, put } = useGuestResourceReadings.getState();
      claim("host-a", first, false);
      put("host-a", reading, first);

      claim("host-a", token, carry);

      // A carried reading is re-tagged, so the reader's publisher check holds.
      expect(
        useGuestResourceReadings.getState().byHost.get("host-a"),
      ).toStrictEqual(
        token !== null && carry ? { ...reading, token } : undefined,
      );
      claim("host-a", null, false);
    },
  );
});
