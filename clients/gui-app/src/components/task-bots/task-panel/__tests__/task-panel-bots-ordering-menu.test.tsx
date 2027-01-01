import { act, cleanup, render, screen, within } from "@testing-library/react";
import { userEvent, type UserEvent } from "@testing-library/user-event";
import { afterEach, describe, expect, it } from "vitest";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { TooltipProvider } from "@/components/ui/tooltip";
import {
  BotOrderEditsContext,
  createBotOrderEdits,
} from "@/hooks/organization/organization-bot-order-edits";
import { useLeftPanelStore } from "@/stores/epics/left-panel-store";
import { BotsRailFilter } from "../task-panel-bots-filter";
import { TaskBotsSearchingContext } from "../task-rail-context";

const TAB_ID = "bots-ordering-menu-tab";
const edits = createBotOrderEdits();

/** The column header's real filter, over a list that is searched or not. */
function mountFilter(epicId: string, searching: boolean): UserEvent {
  render(
    <QueryClientProvider client={new QueryClient()}>
      <TooltipProvider>
        <BotOrderEditsContext value={{ edits, save: () => null }}>
          <TaskBotsSearchingContext
            value={{ searching, setSearching: () => undefined }}
          >
            <BotsRailFilter epicId={epicId} tabId={TAB_ID} />
          </TaskBotsSearchingContext>
        </BotOrderEditsContext>
      </TooltipProvider>
    </QueryClientProvider>,
  );
  return userEvent.setup();
}

async function openMenu(user: UserEvent): Promise<HTMLElement> {
  await user.click(screen.getByTestId("task-panel-bots-filter"));
  return screen.findByRole("menu");
}

/** Opens "Order by" from the menu's first row. */
async function openOrdering(user: UserEvent): Promise<void> {
  const menu = await openMenu(user);
  within(menu)
    .getByRole("menuitem", { name: /^Ordering/ })
    .focus();
  await user.keyboard("{ArrowRight}");
  await screen.findByRole("menuitemradio", { name: "Custom" });
}

function radio(name: string): HTMLElement {
  return screen.getByRole("menuitemradio", { name });
}

afterEach(() => {
  cleanup();
  edits.reset();
  useLeftPanelStore.setState(useLeftPanelStore.getInitialState(), true);
});

describe("Bots filter menu ordering", () => {
  it("leads with Ordering, on Custom, with both directions disabled", async () => {
    const user = mountFilter("ordering-menu-default", false);
    expect(
      screen.getByTestId("task-panel-bots-filter").getAttribute("aria-label"),
    ).toBe("Filter bots");
    const menu = await openMenu(user);
    const first = menu.querySelector<HTMLElement>('[role^="menuitem"]');
    if (first === null) throw new Error("the menu has no rows");
    expect(first.textContent).toBe("OrderingCustom");
    first.focus();
    await user.keyboard("{ArrowRight}");
    expect(
      (
        await screen.findByRole("menuitemradio", { name: "Custom" })
      ).getAttribute("aria-checked"),
    ).toBe("true");
    const submenu = radio("Custom").closest('[role="menu"]');
    if (!(submenu instanceof HTMLElement)) throw new Error("no submenu");
    expect(
      within(submenu)
        .getAllByRole("menuitemradio")
        .map((item) => item.textContent),
    ).toEqual([
      "Custom",
      "Last updated",
      "Date created",
      "Name",
      "Descending",
      "Ascending",
    ]);
    for (const name of ["Descending", "Ascending"]) {
      expect(radio(name).getAttribute("aria-disabled")).toBe("true");
      expect(radio(name).getAttribute("aria-checked")).toBe("false");
    }
  });

  it("says a picked sort in the row and the button, and counts it in no badge", async () => {
    const user = mountFilter("ordering-menu-name", false);
    const button = screen.getByTestId("task-panel-bots-filter");
    await openOrdering(user);
    await user.click(radio("Name"));
    expect(radio("Name").getAttribute("aria-checked")).toBe("true");
    for (const name of ["Descending", "Ascending"])
      expect(radio(name).getAttribute("aria-disabled")).toBeNull();
    expect(
      screen.getByRole("menuitem", { name: /^Ordering/, hidden: true })
        .textContent,
    ).toBe("OrderingName ↑");
    expect(button.getAttribute("aria-label")).toBe(
      "Filter bots, ordered by Name ascending",
    );
    // The ordering is not one of the filters the badge counts.
    expect(button.textContent).toBe("");
    await user.click(radio("Custom"));
    expect(
      screen.getByRole("menuitem", { name: /^Ordering/, hidden: true })
        .textContent,
    ).toBe("OrderingCustom");
    expect(button.getAttribute("aria-label")).toBe("Filter bots");
  });

  it.each([
    ["updated", "desc", "Last updated descending"],
    ["updated", "asc", "Last updated ascending"],
    ["created", "desc", "Date created descending"],
    ["created", "asc", "Date created ascending"],
    ["name", "desc", "Name descending"],
    ["name", "asc", "Name ascending"],
  ] as const)(
    "says a sort by %s %s in the button's name and tooltip",
    async (field, direction, said) => {
      const epicId = `ordering-menu-said-${field}-${direction}`;
      useLeftPanelStore
        .getState()
        .setBotsOrdering(epicId, { field, direction });
      const user = mountFilter(epicId, false);
      const button = screen.getByRole("button", {
        name: `Filter bots, ordered by ${said}`,
      });
      await user.hover(button);
      expect((await screen.findByRole("tooltip")).textContent).toBe(
        `Filter bots, ordered by ${said}`,
      );
    },
  );

  it("reads Relevance, disabled, while the list is searched", async () => {
    useLeftPanelStore.getState().setBotsOrdering("ordering-menu-searching", {
      field: "name",
      direction: "asc",
    });
    const user = mountFilter("ordering-menu-searching", true);
    const menu = await openMenu(user);
    const row = within(menu).getByRole("menuitem", { name: /^Ordering/ });
    expect(row.textContent).toBe("OrderingRelevance");
    expect(row.getAttribute("aria-disabled")).toBe("true");
    // The results are not in the sort's order, so the button does not say it.
    expect(
      screen.getByTestId("task-panel-bots-filter").getAttribute("aria-label"),
    ).toBe("Filter bots");
  });

  it("reads Custom while a drop on the sorted list is being saved, until a sort is picked", async () => {
    const epicId = "ordering-menu-dropped";
    useLeftPanelStore
      .getState()
      .setBotsOrdering(epicId, { field: "name", direction: "desc" });
    const user = mountFilter(epicId, false);
    const button = screen.getByTestId("task-panel-bots-filter");
    act(() => {
      edits.shown([epicId]);
      edits.begin({
        taskId: epicId,
        version: "1",
        entries: ["me:b", "me:a"],
        shownBefore: ["me:a", "me:b"],
        commandId: "drop",
        sorted: true,
        orderingAtDrop: { field: "name", direction: "desc" },
      });
    });
    expect(button.getAttribute("aria-label")).toBe("Filter bots");
    await openOrdering(user);
    expect(radio("Custom").getAttribute("aria-checked")).toBe("true");
    expect(radio("Descending").getAttribute("aria-disabled")).toBe("true");
    await user.click(radio("Name"));
    expect(radio("Name").getAttribute("aria-checked")).toBe("true");
    expect(button.getAttribute("aria-label")).toBe(
      "Filter bots, ordered by Name ascending",
    );
  });
});
