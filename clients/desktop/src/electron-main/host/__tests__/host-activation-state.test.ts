import { describe, expect, it } from "vitest";
import { deriveActivationState } from "../host-state";

// A missing runtime must trigger launch recovery even with a valid install.
// Checking registration alone would leave a crashed host down.
describe("deriveActivationState", () => {
  it("reports `unavailable` whenever no host is running, whatever is installed", () => {
    expect(deriveActivationState("1.1.9", null)).toBe("unavailable");
    expect(deriveActivationState(null, null)).toBe("unavailable");
  });

  it("reports `activated` only when the running runtime matches the installed one", () => {
    expect(deriveActivationState("1.1.9", "1.1.9")).toBe("activated");
  });

  it("reports `pendingActivation` when a different runtime is live", () => {
    // Equality-only, never SemVer-ordered: a downgrade is still "pending".
    expect(deriveActivationState("1.1.10", "1.1.9")).toBe("pendingActivation");
    expect(deriveActivationState("1.1.9", "1.1.10")).toBe("pendingActivation");
  });

  it("reports `activationUnknown` when something runs but nothing is installed", () => {
    expect(deriveActivationState(null, "1.1.9")).toBe("activationUnknown");
  });
});
