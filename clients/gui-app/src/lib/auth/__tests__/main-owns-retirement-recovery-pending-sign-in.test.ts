import { describe, expect, it } from "vitest";
import * as shared from "./main-owns-retirement.fixture";

describe("main owns retirement: recovery interleavings", () => {
  shared.setupMainRetirementSuite();

  it(
    "A1. a pending A2 survives A1's real removal and writes under the renewed admission",
    async () => {
      const observed = await shared.pendingA2AfterRemoval();
      expect(observed.sessionToken).toBe("account-a2-token");
      expect(observed.firstUserId).toBe("user-1");
      expect(observed.secondUserId).toBe("user-1");
      expect(observed.admissionId).toBeGreaterThan(
        observed.previousAdmissionId,
      );
      expect(observed.surfaceA2).toEqual(shared.surfacePick("fresh-a2-pick"));
      expect(observed.surfaceB).toEqual(shared.surfacePick("saved-b"));
    },
    shared.TEST_TIMEOUT_MS,
  );
});
