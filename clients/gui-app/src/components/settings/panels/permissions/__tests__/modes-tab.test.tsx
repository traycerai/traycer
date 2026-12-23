import {
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ModesTab } from "@/components/settings/panels/permissions/modes-tab";
import { useSettingsStore } from "@/stores/settings/settings-store";

function renderTab() {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: 0 } },
  });
  return render(
    <QueryClientProvider client={queryClient}>
      <ModesTab />
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  useSettingsStore.setState({ defaultPermission: "full_access" });
});

afterEach(cleanup);

describe("ModesTab", () => {
  it("writes 'auto' when the Auto radio is picked", () => {
    renderTab();

    const group = screen.getByRole("radiogroup", {
      name: "New conversations start in",
    });
    expect(
      within(group).getByRole("radio", { name: "Full access", checked: true }),
    ).not.toBeNull();
    fireEvent.click(within(group).getByRole("radio", { name: "Auto" }));

    expect(useSettingsStore.getState().defaultPermission).toBe("auto");
  });

  it("says the default applies to this app only", () => {
    renderTab();

    expect(screen.getByText(/Applies to this app only\./)).not.toBeNull();
  });

  it("renders one card per mode, each listing what it runs without asking", () => {
    renderTab();

    const expected = {
      auto: ["Reads, searches, edits", "Commands the judge approves"],
      full_access: ["Everything, unreviewed"],
    };
    for (const [id, items] of Object.entries(expected)) {
      const card = screen.getByTestId(`permission-mode-card-${id}`);
      const list = within(card).getByRole("list", {
        name: /runs without asking/,
      });
      for (const item of items) {
        expect(within(list).getByText(item, { exact: false })).not.toBeNull();
      }
    }
    expect(screen.getAllByTestId(/^permission-mode-card-/)).toHaveLength(2);
  });

  it("badges only the Auto card as Experimental, with its explanatory note", () => {
    renderTab();

    const autoCard = screen.getByTestId("permission-mode-card-auto");
    expect(within(autoCard).getByText("Experimental")).not.toBeNull();
    expect(
      within(autoCard).getByText(/Auto mode is experimental/),
    ).not.toBeNull();

    for (const id of ["full_access"]) {
      const card = screen.getByTestId(`permission-mode-card-${id}`);
      expect(within(card).queryByText("Experimental")).toBeNull();
      expect(within(card).queryByText(/Auto mode is experimental/)).toBeNull();
    }
  });
});
