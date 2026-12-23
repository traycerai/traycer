import "../../../../../../__tests__/test-browser-apis";
import { cleanup, render, screen } from "@testing-library/react";
import userEvent, { type UserEvent } from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { OpenEpicInNewWindowDialog } from "@/components/layout/dialogs/desktop/open-epic-in-new-window-dialog";

const list = vi.hoisted(() => ({
  isPlaceholderData: false,
  refetch: vi.fn(),
  fetchNextPage: vi.fn(),
}));

vi.mock("@/hooks/epics/use-cloud-epic-tasks-query", () => {
  const tasks = [
    {
      pinned: false,
      epic: {
        light: {
          id: "e-a",
          title: "Alpha",
          initialUserPrompt: "",
          updatedAt: 1,
        },
      },
    },
  ];
  return {
    useCloudEpicTasksQuery: () => ({
      hostId: "host-1",
      tasks,
      query: {
        data: { pages: [] },
        isLoading: false,
        isFetching: false,
        isError: false,
        isPlaceholderData: list.isPlaceholderData,
        refetch: list.refetch,
      },
      fetchNextPage: list.fetchNextPage,
      hasNextPage: true,
      isFetchingNextPage: false,
      initialLegRefused: false,
    }),
  };
});

const requestOpenInNewWindow = vi.fn();
const close = vi.fn();

function renderDialog(): void {
  render(
    <OpenEpicInNewWindowDialog
      open
      onOpenChange={() => undefined}
      close={close}
      flow={{
        isAvailable: true,
        pendingMove: null,
        requestOpenInNewWindow,
        waitForSync: () => undefined,
        cancelMove: () => undefined,
        discardAndMove: () => undefined,
      }}
    />,
  );
}

async function tabTo(user: UserEvent, target: HTMLElement): Promise<void> {
  for (let presses = 0; presses < 6; presses += 1) {
    if (document.activeElement === target) return;
    await user.tab();
  }
  expect(document.activeElement).toBe(target);
}

beforeEach(() => {
  list.isPlaceholderData = false;
  list.refetch.mockResolvedValue(undefined);
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("<OpenEpicInNewWindowDialog /> keyboard", () => {
  it.each([
    ["Refresh tasks", list.refetch],
    ["Show more", list.fetchNextPage],
  ])("leaves Enter on %s to that button", async (name, job) => {
    const user = userEvent.setup();
    renderDialog();

    await tabTo(user, screen.getByRole("button", { name }));
    await user.keyboard("{Enter}");

    expect(job).toHaveBeenCalledTimes(1);
    expect(requestOpenInNewWindow).not.toHaveBeenCalled();
    expect(close).not.toHaveBeenCalled();
  });

  it("opens nothing until the typed text has been answered", async () => {
    const user = userEvent.setup();
    renderDialog();
    const search = screen.getByRole("combobox", { name: "Search tasks" });

    await user.type(search, "al{Enter}");
    expect(requestOpenInNewWindow).not.toHaveBeenCalled();

    // Once the debounce has run the same key picks the row.
    await screen.findByRole("option", { name: /Alpha/ });
    await user.keyboard("{Enter}");
    expect(requestOpenInNewWindow).toHaveBeenCalledTimes(1);
  });

  it("offers no row while the last search's rows stand in", async () => {
    list.isPlaceholderData = true;
    const user = userEvent.setup();
    renderDialog();

    await user.type(
      screen.getByRole("combobox", { name: "Search tasks" }),
      "{Enter}",
    );

    expect(screen.queryByRole("option")).toBeNull();
    expect(requestOpenInNewWindow).not.toHaveBeenCalled();
  });
});
