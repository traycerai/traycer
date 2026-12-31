import { describe, expect, it } from "vitest";
import {
  APPEARANCE_TABS,
  appearanceSectionForAnchor,
} from "@/components/settings/appearance/appearance-sections";
import { APPEARANCE } from "@/components/settings/panels/appearance-settings.definitions";

/** Groups drawn inside a section of another name. */
const DRAWN_IN: Readonly<Record<string, string>> = {
  resetLayout: "presets",
  customizeEntry: "presets",
};

describe("the section of a settings anchor", () => {
  it("is its definition's group, and every section has one", () => {
    const found = new Set<string>();
    for (const definition of Object.values(APPEARANCE.definitions)) {
      // Its words belong to another row's result.
      if (definition.anchor === null) continue;
      const group =
        definition.kind === "row"
          ? (definition.group ?? definition.key)
          : definition.key;
      const section = appearanceSectionForAnchor(definition.anchor);
      expect(section, definition.key).toBe(DRAWN_IN[group] ?? group);
      found.add(section ?? "");
    }
    expect([...found].sort()).toEqual(
      APPEARANCE_TABS.flatMap((tab) => tab.sections).sort(),
    );
  });

  it("is Theme for the page itself, and nothing for another page's anchor", () => {
    expect(appearanceSectionForAnchor(null)).toBe("themes");
    expect(appearanceSectionForAnchor("not-this-page")).toBeNull();
  });
});
