import "../../../../../__tests__/test-browser-apis";
import { cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, expect, it } from "vitest";
import { TableFilter, TableFilterChips } from "../table-filter";
import { plainValue, type FilterColumn } from "../table-values";

afterEach(() => {
  cleanup();
});

const BOTS = Array.from({ length: 11 }, (_, at) =>
  plainValue({
    key: `bot-${String(at)}`,
    label: `Bot ${String(at)}`,
    mark: null,
  }),
);

/** Who gets it: one task with more bots than a list goes without a search for. */
const PLACES: FilterColumn<string> = {
  id: "places",
  label: "Who gets it",
  values: [
    {
      key: "task",
      label: "Release 2.1",
      mark: null,
      keys: ["task", ...BOTS.map(({ key }) => key)],
      bots: BOTS,
    },
  ],
  ticked: new Set(),
  countOf: () => 1,
  onTicks: () => undefined,
};

it("counts for a task with a bot unticked what its other ticks stand for, as its chip does", async () => {
  const user = userEvent.setup();
  const others = PLACES.values[0].keys.filter((key) => key !== "bot-7");
  const column: FilterColumn<string> = {
    ...PLACES,
    ticked: new Set(others),
    countOf: ({ keys }) => keys.length,
  };
  render(
    <>
      <TableFilter columns={[column]} />
      <TableFilterChips
        columns={[column]}
        onClear={() => undefined}
        onFocusSearch={() => undefined}
      />
    </>,
  );

  expect(screen.getByText("Release 2.1 without Bot 7")).toBeTruthy();
  await user.click(screen.getByRole("button", { name: "Filter, 1 on" }));
  const filter = await screen.findByRole("dialog", { name: "Filter" });

  const task = within(filter).getByRole("checkbox", {
    name: /^Release 2\.1/,
  });
  expect(task.getAttribute("aria-checked")).toBe("mixed");
  expect(task.textContent).toContain(String(others.length));
});

it("opens a task for a bot the search finds, and closes it again on a press", async () => {
  const user = userEvent.setup();
  render(<TableFilter columns={[PLACES]} />);
  await user.click(screen.getByRole("button", { name: "Filter" }));
  const filter = await screen.findByRole("dialog", { name: "Filter" });
  const itsBots = within(filter).getByRole("button", { name: "Its bots" });
  expect(itsBots.getAttribute("aria-expanded")).toBe("false");

  await user.type(within(filter).getByRole("searchbox"), "bot 7");
  expect(within(filter).getByText("Bot 7")).toBeTruthy();

  await user.click(itsBots);
  expect(itsBots.getAttribute("aria-expanded")).toBe("false");
  expect(within(filter).queryByText("Bot 7")).toBeNull();
});

it("keeps its search, what was typed and the keyboard there when a read leaves ten values of eleven", async () => {
  const user = userEvent.setup();
  const column: FilterColumn<string> = { ...PLACES, id: "who", label: "Who" };
  const { rerender } = render(
    <TableFilter columns={[{ ...column, values: BOTS }]} />,
  );
  await user.click(screen.getByRole("button", { name: "Filter" }));
  const search = await screen.findByRole("searchbox", { name: "Search Who" });
  await user.type(search, "bot 1");

  rerender(
    <TableFilter columns={[{ ...column, values: BOTS.slice(0, 10) }]} />,
  );

  expect(screen.getByRole("searchbox", { name: "Search Who" })).toBe(search);
  expect(search).toHaveProperty("value", "bot 1");
  expect(document.activeElement).toBe(search);
});
