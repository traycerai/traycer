import { act, cleanup, render, screen, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ModesTab } from "@/components/settings/panels/permissions/modes-tab";
import { useSettingsStore } from "@/stores/settings/settings-store";

type PermissionCardId = "auto" | "full_access";

const CARD_IDS: readonly PermissionCardId[] = ["auto", "full_access"];
const CARD_NAMES: Record<PermissionCardId, string> = {
  auto: "Auto",
  full_access: "Full access",
};
const ARROW_KEYS = ["ArrowRight", "ArrowLeft", "ArrowUp", "ArrowDown"];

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
  // Each card is found by its name, whatever control it is drawn with.
  function cardControl(id: PermissionCardId) {
    return within(
      screen.getByTestId(`permission-mode-card-${id}`),
    ).getByLabelText(CARD_NAMES[id]);
  }

  it.each(CARD_IDS)(
    "saves nothing when arrow keys move over the cards from %s",
    async (saved) => {
      const user = userEvent.setup();
      useSettingsStore.setState({ defaultPermission: saved });
      const writes: string[] = [];
      const unsubscribe = useSettingsStore.subscribe((state) => {
        writes.push(state.defaultPermission);
      });
      renderTab();

      for (const id of CARD_IDS) {
        for (const key of ARROW_KEYS) {
          act(() => cardControl(id).focus());
          // Held, as a real press is: a radio saves on the focus move that
          // lands while the key is still down.
          await user.keyboard(`{${key}>}`);
          await user.keyboard(`{/${key}}`);
        }
      }
      unsubscribe();

      expect(writes).toEqual([]);
      expect(useSettingsStore.getState().defaultPermission).toBe(saved);
    },
  );

  it.each(["{Enter}", " "])("saves the focused card on %j", async (key) => {
    const user = userEvent.setup();
    renderTab();

    act(() => cardControl("auto").focus());
    expect(useSettingsStore.getState().defaultPermission).toBe("full_access");
    await user.keyboard(key);

    expect(useSettingsStore.getState().defaultPermission).toBe("auto");
    expect(
      screen.getByRole("button", { name: "Auto", pressed: true }),
    ).not.toBeNull();
    expect(
      screen.getByRole("button", { name: "Full access", pressed: false }),
    ).not.toBeNull();
  });

  it("saves the card that is clicked", async () => {
    const user = userEvent.setup();
    renderTab();

    await user.click(cardControl("auto"));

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
      full_access: ["Reads, searches, edits", "Every command, with no review"],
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
