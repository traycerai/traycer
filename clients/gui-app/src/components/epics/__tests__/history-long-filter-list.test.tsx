import { useState, type ReactNode } from "react";
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it } from "vitest";
import { FilterOption } from "@/components/epics/history-filter-section";
import { LongFilterList } from "@/components/epics/history-long-filter-list";

afterEach(cleanup);

/** The list as the filter menu draws it, over real checkbox rows. */
function Repositories(props: {
  readonly count: number;
  readonly checked: ReadonlyArray<number>;
}): ReactNode {
  const [checked, setChecked] = useState(props.checked);
  return (
    <LongFilterList
      things="repositories"
      folded={null}
      choices={Array.from({ length: props.count }, (_, index) => ({
        key: String(index),
        text: `repo ${String(index)}`,
        checked: checked.includes(index),
        node: (
          <FilterOption
            key={index}
            label={`repo ${String(index)}`}
            truncateLabel="end"
            fullLabel={undefined}
            count={undefined}
            leadingIcon={undefined}
            trailing={undefined}
            checked={checked.includes(index)}
            disabled={undefined}
            onToggle={() =>
              setChecked((current) =>
                current.includes(index)
                  ? current.filter((value) => value !== index)
                  : [...current, index],
              )
            }
          />
        ),
      }))}
    />
  );
}

function shown(): ReadonlyArray<string | null> {
  return screen.queryAllByRole("checkbox").map((row) => row.textContent);
}

function row(index: number): HTMLElement {
  return screen.getByRole("checkbox", { name: `repo ${String(index)}` });
}

describe("LongFilterList", () => {
  it("lists a short section whole, with no search", () => {
    render(<Repositories count={6} checked={[]} />);
    expect(shown()).toHaveLength(6);
    expect(screen.queryByRole("textbox")).toBeNull();
  });

  it("folds a long one, searches all of it, and never hides a checked choice", async () => {
    const user = userEvent.setup();
    render(<Repositories count={12} checked={[9]} />);
    expect(shown()).toHaveLength(7);
    expect(row(9).getAttribute("aria-checked")).toBe("true");

    const box = screen.getByLabelText("Search repositories");
    await user.type(box, "11");
    expect(shown()).toEqual(["repo 9", "repo 11"]);

    await user.clear(box);
    await user.click(screen.getByRole("button", { name: "Show all 12" }));
    expect(shown()).toHaveLength(12);
  });

  it.each(["[Space]", "{Enter}"])(
    "keeps a folded choice, and the focus on it, when %s unchecks it",
    async (key) => {
      const user = userEvent.setup();
      render(<Repositories count={12} checked={[9]} />);
      row(9).focus();

      await user.keyboard(key);

      expect(row(9).getAttribute("aria-checked")).toBe("false");
      expect(document.activeElement).toBe(row(9));
    },
  );

  it("keeps the search box, and the focus in it, when the list grows short", () => {
    const { rerender } = render(<Repositories count={7} checked={[]} />);
    const box = screen.getByLabelText("Search repositories");
    box.focus();

    rerender(<Repositories count={5} checked={[]} />);

    expect(document.activeElement).toBe(box);
    expect(shown()).toHaveLength(5);
  });
});
