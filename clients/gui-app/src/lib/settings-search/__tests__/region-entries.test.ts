import { describe, expect, it } from "vitest";
import { LAYOUT_REGION_ENTRIES } from "@/components/layout-editor/layout-search.definitions";
import { LAYOUT_REGION_LIST } from "@/components/layout-editor/regions/region-facts";
import type { SettingsAvailabilityContext } from "@/lib/settings/settings-availability";
import { SETTINGS_SEARCH_ENTRIES } from "@/lib/settings-search/settings-search-entries";
import {
  searchSettings,
  settingsSearchResultKey,
} from "@/lib/settings-search/settings-search";

const CONTEXT: SettingsAvailabilityContext = {
  runnerHost: null,
  featureSettings: null,
  mobileApp: false,
  phoneLayout: false,
  soundtrackOffered: false,
  soundtrackRecordingOffered: false,
  soundtrackSetPiecesOffered: false,
  soundtrackOn: false,
};

/**
 * A region entry exists for every region, generated off the registry.
 * Search offers it only where that region's shell gate draws the row:
 * Access is a desktop-layout row, so a phone layout does not offer it.
 */
describe("Layout region entries", () => {
  it("has one entry per region, each naming an existing region id and its name", () => {
    expect(LAYOUT_REGION_ENTRIES.map((entry) => entry.region)).toEqual(
      LAYOUT_REGION_LIST.map((region) => region.id),
    );
    LAYOUT_REGION_ENTRIES.forEach((entry, index) => {
      expect(entry.label).toBe(LAYOUT_REGION_LIST[index].name);
      expect(entry.section).toBe("appearance");
    });
  });

  it("is part of the index, and is anchor-free so no anchor assertion sees it", () => {
    for (const entry of LAYOUT_REGION_ENTRIES) {
      expect(SETTINGS_SEARCH_ENTRIES).toContain(entry);
      expect(entry.anchor).toBeNull();
      expect(entry.region).not.toBeNull();
    }
  });

  it("gives every region entry its own result key", () => {
    const keys = LAYOUT_REGION_ENTRIES.map(settingsSearchResultKey);
    expect(new Set(keys).size).toBe(keys.length);
    expect(keys.every((key) => key.startsWith("appearance:region:"))).toBe(
      true,
    );
  });

  it("offers Access on the desktop layout and withholds it on the phone layout", () => {
    const phone: SettingsAvailabilityContext = {
      ...CONTEXT,
      phoneLayout: true,
    };
    const offered = (context: SettingsAvailabilityContext): boolean =>
      searchSettings("access", context).some(
        (result) => result.entry.region === "access",
      );

    expect(offered(CONTEXT)).toBe(true);
    expect(offered(phone)).toBe(false);
  });
});

describe("searching for a region by its keywords", () => {
  it("offers a region result naming the region", () => {
    const results = searchSettings("microphone", CONTEXT);

    expect(results.some((result) => result.entry.region === "mic")).toBe(true);
  });

  it("wears the Appearance & layout breadcrumb and the surface the region lives on", () => {
    const [result] = searchSettings("microphone", CONTEXT).filter(
      (candidate) => candidate.entry.region === "mic",
    );

    expect(result.sectionLabel).toBe("Appearance & layout");
    expect(result.entry.group).toBe("Composer");
  });
});
