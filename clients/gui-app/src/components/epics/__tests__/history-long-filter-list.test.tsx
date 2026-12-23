import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import {
  LongFilterList,
  type LongFilterChoice,
} from "@/components/epics/history-long-filter-list";

afterEach(cleanup);

function choices(
  count: number,
  checked: ReadonlyArray<number>,
): ReadonlyArray<LongFilterChoice> {
  return Array.from({ length: count }, (_, index) => ({
    key: String(index),
    text: `repo ${String(index)}`,
    checked: checked.includes(index),
    node: <p key={index}>{`repo ${String(index)}`}</p>,
  }));
}

function shown(): ReadonlyArray<string | null> {
  return screen.queryAllByText(/^repo/).map((row) => row.textContent);
}

describe("LongFilterList", () => {
  it("lists a short section whole, with no search", () => {
    render(<LongFilterList things="repositories" choices={choices(6, [])} />);
    expect(shown()).toHaveLength(6);
    expect(screen.queryByRole("textbox")).toBeNull();
  });

  it("folds a long one but keeps a checked choice, and searches all of them", () => {
    render(<LongFilterList things="repositories" choices={choices(12, [9])} />);
    expect(shown()).toHaveLength(7);
    expect(shown()).toContain("repo 9");

    fireEvent.change(screen.getByLabelText("Search repositories"), {
      target: { value: "11" },
    });
    expect(shown()).toEqual(["repo 11"]);

    fireEvent.change(screen.getByLabelText("Search repositories"), {
      target: { value: "" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Show all 12" }));
    expect(shown()).toHaveLength(12);
  });
});
