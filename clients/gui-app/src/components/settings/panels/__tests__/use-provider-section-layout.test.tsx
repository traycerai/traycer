import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import { useOneRowFit } from "@/components/settings/panels/use-provider-section-layout";

afterEach(cleanup);

/** A one-section view: a menu while the pane is narrow, and nothing with room. */
function OneSection(props: { readonly narrow: boolean }) {
  const { pickerProps } = useOneRowFit();
  return (
    <>
      <div data-testid="picker" {...pickerProps}>
        {props.narrow ? (
          <button type="button" data-slot="select-trigger">
            Section
          </button>
        ) : null}
      </div>
      <button type="button">Add a skill</button>
    </>
  );
}

it("keeps the keyboard's place where neither the tabs nor the menu is left", () => {
  const { rerender } = render(<OneSection narrow />);
  screen.getByRole("button", { name: "Section" }).focus();

  rerender(<OneSection narrow={false} />);

  const picker = screen.getByTestId("picker");
  expect(document.activeElement).toBe(picker);

  rerender(<OneSection narrow />);
  expect(document.activeElement).toBe(
    screen.getByRole("button", { name: "Section" }),
  );
  expect(picker.hasAttribute("tabindex")).toBe(false);
});
