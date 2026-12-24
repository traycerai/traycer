/**
 * Appearance & layout with every section's rows left out: its tabs, lists,
 * headers and landings are the real ones. For a suite about which section is
 * open, whose cases would otherwise each draw every setting on the page.
 * Imported first, so the mock is in place when the page loads.
 */
import { vi } from "vitest";

vi.mock(
  "@/components/settings/appearance/appearance-section-views",
  async (importOriginal) => {
    const { APPEARANCE_SECTION_VIEWS } =
      await importOriginal<
        typeof import("@/components/settings/appearance/appearance-section-views")
      >();
    return {
      APPEARANCE_SECTION_VIEWS: Object.fromEntries(
        Object.entries(APPEARANCE_SECTION_VIEWS).map(([id, view]) => [
          id,
          { ...view, body: null },
        ]),
      ),
    };
  },
);
