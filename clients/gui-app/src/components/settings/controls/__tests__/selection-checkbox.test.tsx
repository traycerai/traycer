import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { SelectionCheckbox } from "@/components/settings/controls/selection-checkbox";

afterEach(cleanup);

describe("SelectionCheckbox before it is hovered or focused", () => {
  it.each([
    { atRest: "faint", opacity: "opacity-40" },
    { atRest: "hidden", opacity: "opacity-0" },
    { atRest: "shown", opacity: "opacity-100" },
  ] as const)(
    "draws a $atRest box at $opacity, and a ticked one in full",
    ({ atRest, opacity }) => {
      const box = (checked: boolean) => (
        <SelectionCheckbox
          label="Select API_KEY"
          description={null}
          testId="box"
          checked={checked}
          canSelect
          atRest={atRest}
          onToggle={() => undefined}
        />
      );
      const { rerender } = render(box(false));
      expect(screen.getByRole("checkbox").classList.contains(opacity)).toBe(
        true,
      );

      rerender(box(true));
      expect(
        screen.getByRole("checkbox").classList.contains("opacity-100"),
      ).toBe(true);
    },
  );
});
