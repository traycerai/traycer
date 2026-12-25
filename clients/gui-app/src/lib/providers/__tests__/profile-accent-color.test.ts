import { describe, expect, it } from "vitest";
import { configurationProfile } from "@/components/settings/environment/configuration-profile";
import { resolveProfileAccentColor } from "../profile-accent-color";

describe("resolveProfileAccentColor", () => {
  it("prefers the host-assigned accent color when present", () => {
    expect(resolveProfileAccentColor("profile-1", "#123456")).toBe("#123456");
  });

  it("falls back to a deterministic palette hash of profileId when null", () => {
    const first = resolveProfileAccentColor("profile-1", null);
    const second = resolveProfileAccentColor("profile-1", null);
    expect(first).toBe(second);
    expect(first).toMatch(/^#[0-9a-f]{6}$/);
  });

  it("spreads distinct profileIds across different palette buckets", () => {
    const colors = new Set(
      ["profile-1", "profile-2", "profile-3", "profile-4"].map((id) =>
        resolveProfileAccentColor(id, null),
      ),
    );
    expect(colors.size).toBeGreaterThan(1);
  });
});

describe("a profile that saved no color", () => {
  it("is drawn on the environment page as on a computer's row", () => {
    const profileId = "66666666-6666-4666-8666-666666666666";

    const onEnvironmentPage = configurationProfile({
      kind: "managed_profile",
      key: `claude:${profileId}`,
      os: null,
      value: {
        name: "Work",
        color: null,
        harnessId: "claude",
        accountIdentity: null,
        needsLink: false,
        enabled: true,
      },
      revision: 1,
      updatedAt: 1,
      writtenBy: { source: "live", hostId: null, hostName: null },
    });

    // A computer names the profile by its id, not by the environment's item key.
    expect(onEnvironmentPage.accentColor).toBe(
      resolveProfileAccentColor(profileId, null),
    );
  });
});
