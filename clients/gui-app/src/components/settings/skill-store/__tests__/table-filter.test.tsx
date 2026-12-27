import "../../../../../__tests__/test-browser-apis";
import { cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, expect, it } from "vitest";
import { TableFilter } from "../table-filter";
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
