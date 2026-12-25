import { expect, it } from "vitest";
import { THEME_PRESETS } from "@/lib/theme-presets";
import { appColors, contrastRatio, withContrast } from "../theme/palette";

const opaque = /^#[0-9a-f]{6}$/;

it.each(
  THEME_PRESETS.flatMap(({ id }) =>
    (["light", "dark"] as const).map((mode) => [id, mode] as const),
  ),
)("draws %s %s in opaque colors, cards apart from the page", (id, mode) => {
  const colors = appColors(id, mode, undefined);
  for (const [role, color] of Object.entries(colors))
    if (role !== "fill") expect(color, role).toMatch(opaque);
  expect(colors.card).not.toBe(colors.background);
});

it("flattens a translucent custom color", () => {
  const { background, card } = appColors("neutral", "dark", {
    background: "#10101080",
    card: "#ffffff22",
  });
  expect(background).toMatch(opaque);
  expect(card).toMatch(opaque);
});

it("moves text contrast either way from 100", () => {
  const colors = appColors("dracula", "dark", undefined);
  const ratio = (contrast: number) => {
    const { text, background } = withContrast(colors, contrast);
    return contrastRatio(text, background);
  };
  expect(withContrast(colors, 100)).toBe(colors);
  expect(ratio(130)).toBeGreaterThan(ratio(100));
  expect(ratio(70)).toBeLessThan(ratio(100));
});
