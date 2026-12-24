import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { EpicsSortMenu } from "@/components/epics/epics-sort-menu";
import type { HistorySortOption } from "@/components/home/data/home-page.data";

function renderMenu(args: {
  value: HistorySortOption;
  createdSortAvailable: boolean;
  searching: boolean;
}) {
  const onChange = vi.fn<(next: HistorySortOption) => void>();
  render(<EpicsSortMenu {...args} onChange={onChange} />);
  return onChange;
}

describe("EpicsSortMenu", () => {
  afterEach(cleanup);

  it("offers Newest in place of Oldest", async () => {
    const user = userEvent.setup();
    renderMenu({
      value: "recent",
      createdSortAvailable: true,
      searching: false,
    });

    await user.click(screen.getByRole("button", { name: /last updated/i }));

    expect(
      screen.getByRole("menuitemradio", { name: "Newest created" }),
    ).toBeTruthy();
    expect(screen.queryByRole("menuitemradio", { name: "Oldest" })).toBeNull();
  });

  it("hides Newest on a host that cannot order by creation", async () => {
    const user = userEvent.setup();
    renderMenu({
      value: "recent",
      createdSortAvailable: false,
      searching: false,
    });

    await user.click(screen.getByRole("button", { name: /last updated/i }));

    expect(
      screen.queryByRole("menuitemradio", { name: "Newest created" }),
    ).toBeNull();
    expect(
      screen.getByRole("menuitemradio", { name: "Title A → Z" }),
    ).toBeTruthy();
  });

  it.each([
    { searching: false, value: "recent" as const, offered: false },
    { searching: true, value: "recent" as const, offered: true },
    { searching: false, value: "relevance" as const, offered: true },
  ])(
    "offers Relevance: $offered, searching $searching on $value",
    async ({ searching, value, offered }) => {
      const user = userEvent.setup();
      renderMenu({ value, createdSortAvailable: true, searching });

      await user.click(screen.getByRole("button"));

      expect(
        screen.queryByRole("menuitemradio", { name: "Relevance" }) !== null,
      ).toBe(offered);
    },
  );

  it("keeps naming a saved oldest sort on the trigger", () => {
    renderMenu({
      value: "oldest",
      createdSortAvailable: true,
      searching: false,
    });

    expect(screen.getByRole("button", { name: "Oldest" })).toBeTruthy();
  });

  it("reports created-desc when Newest is picked", async () => {
    const user = userEvent.setup();
    const onChange = renderMenu({
      value: "recent",
      createdSortAvailable: true,
      searching: false,
    });

    await user.click(screen.getByRole("button", { name: /last updated/i }));
    await user.click(
      screen.getByRole("menuitemradio", { name: "Newest created" }),
    );

    expect(onChange).toHaveBeenCalledExactlyOnceWith("created-desc");
  });
});
