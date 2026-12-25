import { expect, it } from "vitest";
import type { ThemeDefinition } from "@/lib/themes/theme-definition";
import { themesToSave, withAppearance, withColor } from "../theme/draft";

const draft: ThemeDefinition = {
  version: 1,
  id: "mine",
  name: "Mine",
  appearance: "dark",
  base: "neutral",
  colors: { card: "#ff0000ff" },
  syntax: null,
};

it.each(["background", "primary"] as const)(
  "sets the other colors again from %s unless it is set alone",
  (token) => {
    const all = withColor(draft, token, "#123456", false);
    expect(all.colors[token]).toBe("#123456ff");
    expect(all.colors.card).not.toBe("#ff0000ff");
    expect(withColor(draft, token, "#123456", true).colors).toEqual({
      card: "#ff0000ff",
      [token]: "#123456ff",
    });
  },
);

it("changes nothing for an invalid color", () => {
  expect(withColor(draft, "background", "not a color", false)).toBe(draft);
});

it("copies a pack's theme out and keeps edits across appearances", () => {
  const packed: ThemeDefinition = {
    ...draft,
    collection: { id: "openvsx:pack", name: "Pack" },
  };
  const light = withAppearance(packed, "light", {}, [packed], () => "new");
  expect(light.copied).toBe(true);
  expect(light.draft.id).not.toBe(packed.id);
  expect(light.draft.collection).toEqual({ id: "custom:new", name: "Mine" });

  const edited = withColor(light.draft, "card", "#00ff00", true);
  const dark = withAppearance(
    edited,
    "dark",
    light.variants,
    [packed],
    () => "other",
  );
  expect(dark.draft).toMatchObject({ id: "new", colors: draft.colors });
  const again = withAppearance(
    dark.draft,
    "light",
    dark.variants,
    [packed],
    () => "other",
  );
  expect(again.draft).toEqual(edited);
});

it("saves every version under the draft's trimmed name", () => {
  const collection = { id: "custom:mine", name: "Old" };
  const saved = themesToSave(
    { ...draft, name: "  New  ", collection },
    { light: { ...draft, id: "mine-light", appearance: "light", collection } },
  );
  expect(saved.map((theme) => [theme.name, theme.collection?.name])).toEqual([
    ["New", "New"],
    ["New", "New"],
  ]);
});
