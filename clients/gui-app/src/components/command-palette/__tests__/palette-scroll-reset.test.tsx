import { afterEach, describe, expect, it, vi } from "vitest";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import {
  paletteRowOnePageAway,
  usePaletteScrollReset,
} from "@/components/command-palette/palette-cmdk-controller";

function Harness({ setQuery }: { readonly setQuery: (value: string) => void }) {
  const { listRef, handleQueryChange } = usePaletteScrollReset(setQuery);
  return (
    <>
      <div data-testid="list" ref={listRef} />
      <button type="button" onClick={() => handleQueryChange("next")}>
        change
      </button>
    </>
  );
}

afterEach(cleanup);

it("pages past a disabled command in both directions", () => {
  const list = document.createElement("div");
  Object.defineProperty(list, "clientHeight", { value: 144 });
  const rows = Array.from({ length: 6 }, () => {
    const row = document.createElement("div");
    row.dataset.slot = "command-item";
    Object.defineProperty(row, "offsetHeight", { value: 36 });
    list.append(row);
    return row;
  });
  rows[3].setAttribute("aria-disabled", "true");
  rows[0].dataset.selected = "true";
  expect(paletteRowOnePageAway(list, "down")).toBe(rows[4]);
  rows[0].dataset.selected = "false";
  rows[4].dataset.selected = "true";
  expect(paletteRowOnePageAway(list, "up")).toBe(rows[0]);
});

describe("usePaletteScrollReset", () => {
  it("forwards the query and snaps the bound list back to the top on the next frame", async () => {
    const setQuery = vi.fn();
    render(<Harness setQuery={setQuery} />);
    const list = screen.getByTestId("list");
    // jsdom has no layout, so back scrollTop with a real read/write property.
    let scrollTop = 240;
    Object.defineProperty(list, "scrollTop", {
      configurable: true,
      get: () => scrollTop,
      set: (value: number) => {
        scrollTop = value;
      },
    });

    fireEvent.click(screen.getByText("change"));

    expect(setQuery).toHaveBeenCalledWith("next");
    await waitFor(() => expect(scrollTop).toBe(0));
  });
});
