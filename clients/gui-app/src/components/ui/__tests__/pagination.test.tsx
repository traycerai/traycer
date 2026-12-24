import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState, type ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Pagination } from "@/components/ui/pagination";

function renderPagination(
  page: number,
  total: number,
  onPageChange: (page: number) => void,
) {
  return render(
    <Pagination
      page={page}
      pageSize={10}
      total={total}
      noun="sandboxes"
      onPageChange={onPageChange}
    />,
  );
}

/** The list's foot with its page held, as a list holds it. */
function HeldPagination(props: { readonly firstPage: number }): ReactNode {
  const [page, setPage] = useState(props.firstPage);
  return (
    <Pagination
      page={page}
      pageSize={10}
      total={43}
      noun="sandboxes"
      onPageChange={setPage}
    />
  );
}

/** A line whose figures are elements of their own, read as one. */
function line(text: string): HTMLElement {
  return screen.getByText((_, element) => element?.textContent === text);
}

function button(name: string): HTMLButtonElement {
  return screen.getByRole<HTMLButtonElement>("button", { name });
}

/** The numbers and gaps offered, in order. */
function slots(): string[] {
  const numbers = button("Page 1").parentElement;
  if (numbers === null) throw new Error("no page numbers");
  return Array.from(numbers.children, (slot) => slot.textContent);
}

describe("<Pagination />", () => {
  afterEach(cleanup);

  it("says which items are shown, and marks the current page", () => {
    renderPagination(2, 43, () => undefined);

    expect(line("Showing 11 to 20 of 43 sandboxes")).toBeTruthy();
    expect(line("11–20 of 43")).toBeTruthy();
    expect(line("Page 2 of 5")).toBeTruthy();
    expect(button("Page 2").getAttribute("aria-current")).toBe("page");
    expect(button("Page 1").getAttribute("aria-current")).toBeNull();
  });

  it("ends the last page's range at the total, with no next page", () => {
    renderPagination(5, 43, () => undefined);

    expect(line("Showing 41 to 43 of 43 sandboxes")).toBeTruthy();
    expect(button("Go to next page").getAttribute("aria-disabled")).toBe(
      "true",
    );
    expect(
      button("Go to previous page").getAttribute("aria-disabled"),
    ).toBeNull();
  });

  it("offers no previous page on the first one", () => {
    renderPagination(1, 43, () => undefined);

    expect(button("Go to previous page").getAttribute("aria-disabled")).toBe(
      "true",
    );
    expect(button("Go to next page").getAttribute("aria-disabled")).toBeNull();
  });

  it.each([
    { name: "Go to next page", from: 4, end: "Page 5 of 5" },
    { name: "Go to previous page", from: 2, end: "Page 1 of 5" },
  ])(
    "keeps focus on $name when a key press reaches that end",
    async ({ name, from, end }) => {
      render(<HeldPagination firstPage={from} />);
      const step = button(name);
      step.focus();

      await userEvent.keyboard("{Enter}");
      expect(line(end)).toBeTruthy();
      expect(document.activeElement).toBe(step);
      // A browser takes the focus of a button that becomes disabled; jsdom
      // leaves it.
      expect(step.disabled).toBe(false);

      await userEvent.keyboard("{Enter}");
      expect(line(end)).toBeTruthy();
    },
  );

  it("goes to the previous, next or numbered page that is pressed", () => {
    const onPageChange = vi.fn<(page: number) => void>();
    renderPagination(3, 43, onPageChange);

    fireEvent.click(button("Go to previous page"));
    fireEvent.click(button("Go to next page"));
    fireEvent.click(button("Page 5"));

    expect(onPageChange.mock.calls).toEqual([[2], [4], [5]]);
  });

  it.each([
    { where: "first", page: 1, shown: ["1", "2", "3", "4", "5", "…", "10"] },
    { where: "middle", page: 5, shown: ["1", "…", "4", "5", "6", "…", "10"] },
    { where: "last", page: 10, shown: ["1", "…", "6", "7", "8", "9", "10"] },
  ])(
    "keeps the first and last numbers around a gap on the $where page of many",
    ({ page, shown }) => {
      renderPagination(page, 100, () => undefined);

      expect(slots()).toEqual(shown);
    },
  );

  it("draws nothing for a list that fits on one page", () => {
    const { container } = renderPagination(1, 10, () => undefined);

    expect(container.innerHTML).toBe("");
  });
});
