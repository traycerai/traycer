import { within } from "@testing-library/react";

export function reviewCells(body: HTMLElement) {
  return within(body)
    .getAllByTestId(/^one-plan-move-section-/u)
    .map((section) => {
      const content = within(section);
      const heading = content.getByRole("heading").textContent;
      const rows = content
        .queryAllByRole("row")
        .map((row) => Array.from(row.children, (cell) => cell.textContent));
      const groups = content.queryAllByTestId(/^move-group-/u).map((group) => [
        group.children[1].textContent,
        ...within(group)
          .getAllByRole("listitem")
          .map((item) => item.textContent),
      ]);
      const choices = content.queryAllByRole("radiogroup").map((group) => [
        document.getElementById(group.getAttribute("aria-labelledby") ?? "")
          ?.textContent,
        ...within(group)
          .getAllByRole("radio")
          .map(
            (radio) =>
              radio.closest("label")?.querySelector("span span")?.textContent,
          ),
      ]);
      if (section.dataset.testid === "one-plan-move-section-remote-access")
        return [heading, section.lastElementChild?.textContent];
      return [heading, ...rows, ...groups, ...choices];
    });
}
