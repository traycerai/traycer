import { describe, expect, it } from "vitest";

import {
  deriveProfileAccentColor,
  environmentProfileAccentColor,
  nextProfileAccentColor,
} from "../provider-profile-accent-color";
import { PROVIDER_PROFILE_ACCENT_COLORS } from "../provider-schemas";

const PROFILE_ID = "aaaaaaaa-1111-4111-8111-aaaaaaaaaaaa";

describe("deriveProfileAccentColor", () => {
  // The values are pinned: a profile with no saved colour keeps its colour
  // across releases, and the clients, the host and the account service agree.
  it.each([
    { seed: PROFILE_ID, color: "#3b82f6" },
    { seed: "bbbbbbbb-2222-4222-8222-bbbbbbbbbbbb", color: "#14b8a6" },
    { seed: "cccccccc-3333-4333-8333-cccccccccccc", color: "#84cc16" },
  ])("gives $seed the colour $color", ({ seed, color }) => {
    expect(deriveProfileAccentColor(seed)).toBe(color);
  });
});

describe("environmentProfileAccentColor", () => {
  it("shows the saved palette colour", () => {
    expect(environmentProfileAccentColor(PROFILE_ID, "#ec4899")).toBe(
      "#ec4899",
    );
  });

  it.each([null, "#123456", "blue", ""])(
    "shows the profile id's colour when %j is saved",
    (savedColor) => {
      expect(environmentProfileAccentColor(PROFILE_ID, savedColor)).toBe(
        deriveProfileAccentColor(PROFILE_ID),
      );
    },
  );
});

describe("nextProfileAccentColor", () => {
  const [first, second, third] = PROVIDER_PROFILE_ACCENT_COLORS;

  it("takes the first palette colour that nothing shows", () => {
    expect(nextProfileAccentColor([])).toBe(first);
    expect(nextProfileAccentColor([first, third])).toBe(second);
  });

  it("starts over when every colour is shown, on the one shown least", () => {
    expect(nextProfileAccentColor(PROVIDER_PROFILE_ACCENT_COLORS)).toBe(first);
    expect(
      nextProfileAccentColor([...PROVIDER_PROFILE_ACCENT_COLORS, first]),
    ).toBe(second);
  });
});
