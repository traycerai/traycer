import { cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { AppFrameRailEntries } from "@/components/layout-editor/inspector/app-frame-chrome";
import { layoutAreaSummary } from "@/components/layout-editor/inspector/layout-areas";
import { railPanelOrderItem } from "@/components/layout-editor/inspector/rows/order-row-items";
import { regionStateWord } from "@/components/layout-editor/regions/region-facts";
import { DEFAULT_ARRANGEMENT } from "@/lib/layout/layout-arrangement";
import { effectiveLayoutValues } from "@/lib/layout/layout-presets";
import type { LayoutSnapshot } from "@/lib/layout/layout-snapshot";
import { DEFAULT_LAYOUT_SNAPSHOT } from "@/stores/layout/layout-store";

afterEach(cleanup);

/** A layout saved while Bots could still be hidden. */
const SAVED_HIDDEN_BOTS: LayoutSnapshot = {
  ...DEFAULT_LAYOUT_SNAPSHOT,
  overrides: { railBots: { shown: "hidden" } },
};

const SHIPPED_VALUES = effectiveLayoutValues(
  DEFAULT_LAYOUT_SNAPSHOT.basePreset,
  DEFAULT_LAYOUT_SNAPSHOT.overrides,
);
const SAVED_VALUES = effectiveLayoutValues(
  SAVED_HIDDEN_BOTS.basePreset,
  SAVED_HIDDEN_BOTS.overrides,
);

describe("a saved hidden Bots in the layout editor", () => {
  it("is not counted as hidden in the sidebar's summary", () => {
    expect(layoutAreaSummary("sidebar", SAVED_HIDDEN_BOTS)).toBe(
      layoutAreaSummary("sidebar", DEFAULT_LAYOUT_SNAPSHOT),
    );
    expect(layoutAreaSummary("sidebar", SAVED_HIDDEN_BOTS)).not.toContain(
      "2 hidden",
    );
  });

  it("reads Shown in its state word", () => {
    expect(
      regionStateWord("railBots", SAVED_VALUES, DEFAULT_ARRANGEMENT, {
        voiceInputEnabled: true,
      }),
    ).toBe("Shown");
  });

  it("is not dimmed in the order rows, and neither is its stack", () => {
    const row = railPanelOrderItem(
      "railBots",
      DEFAULT_ARRANGEMENT,
      SAVED_VALUES,
      null,
    );

    expect(row.dimmed).toBe(false);
  });

  it("is drawn in the preview as it is with Bots shown", () => {
    const drawn = (values: typeof SAVED_VALUES): string =>
      render(
        <AppFrameRailEntries
          values={values}
          arrangement={DEFAULT_ARRANGEMENT}
        />,
      ).container.innerHTML;

    const saved = drawn(SAVED_VALUES);
    cleanup();

    expect(saved).not.toBe("");
    expect(saved).toBe(drawn(SHIPPED_VALUES));
  });
});
