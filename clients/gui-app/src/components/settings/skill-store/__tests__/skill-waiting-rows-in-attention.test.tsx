import "../../../../../__tests__/test-browser-apis";
import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
  type MockInstance,
} from "vitest";
import { DEFAULT_NOTIFICATION_NOTIFY } from "@/lib/notifications/notification-notify";
import { __resetHostNotificationsStoreForTests } from "@/stores/notifications/host-notifications-store";
import { useSettingsStore } from "@/stores/settings/settings-store";
import {
  ENVIRONMENT_ROW,
  ENVIRONMENT_TICK,
  REQUEST_ROW,
  REQUEST_TICK,
  mountWaitingWorld,
  rowAround,
  seenUpTo,
  waitingWorld,
} from "./skill-bell-surface";
import {
  PERSONAL_ENVIRONMENT_ID,
  unmountSkillsPage,
} from "./skill-store-test-support";

// The switch is a constant of the store, shipped on: a file of its own holds
// it off, so the other state stays tested for as long as the code keeps it.
vi.mock(
  "@/stores/notifications/skill-review-requests-store",
  async (importActual) => ({
    ...(await importActual<
      typeof import("@/stores/notifications/skill-review-requests-store")
    >()),
    WAITING_ROWS_IN_RECENT: false,
  }),
);

let hasFocus: MockInstance<typeof document.hasFocus> | null = null;

beforeEach(() => {
  hasFocus = vi.spyOn(document, "hasFocus").mockReturnValue(true);
});

afterEach(() => {
  unmountSkillsPage();
  hasFocus?.mockRestore();
  hasFocus = null;
  __resetHostNotificationsStoreForTests();
  useSettingsStore.setState({
    notificationNotify: DEFAULT_NOTIFICATION_NOTIFY,
  });
});

/** The bodies of the waiting rows `testId` names in the section the bell labels `heading`; none while it is not drawn. */
function rowsUnder(heading: string, testId: string): HTMLElement[] {
  const section = screen.queryByText(heading)?.closest("section");
  return section instanceof HTMLElement
    ? within(section).queryAllByTestId(testId)
    : [];
}

describe("the bell's waiting rows while they wait in Needs attention", () => {
  it("draws an unread row among Needs attention's with its tick, and none in Recent activity", async () => {
    mountWaitingWorld(waitingWorld());

    await waitFor(() => {
      expect(rowsUnder("Needs attention", ENVIRONMENT_ROW)).toHaveLength(1);
      expect(rowsUnder("Needs attention", REQUEST_ROW)).toHaveLength(1);
    });
    const [team] = rowsUnder("Needs attention", ENVIRONMENT_ROW);
    expect(within(rowAround(team)).getByTestId(ENVIRONMENT_TICK)).toBeTruthy();
    expect(rowsUnder("Recent activity", ENVIRONMENT_ROW)).toEqual([]);
    expect(rowsUnder("Recent activity", REQUEST_ROW)).toEqual([]);
  });

  it("counts each unread row once in the red number, and says it in the bell's name", async () => {
    mountWaitingWorld(waitingWorld());

    // The team's two skills are one row, and Personal's journal another.
    const bell = await screen.findByRole("button", {
      name: "Notifications, 2 notifications need attention",
    });
    expect(
      within(bell).getByTestId("mobile-notifications-attention-badge")
        .textContent,
    ).toBe("2");
    expect(
      within(bell).queryByTestId("mobile-notifications-quiet-dot"),
    ).toBeNull();
  });

  it("leaves the red number out of them while Needs action is switched off, and still lists them", async () => {
    useSettingsStore.setState({
      notificationNotify: {
        ...DEFAULT_NOTIFICATION_NOTIFY,
        needs_action: false,
      },
    });
    mountWaitingWorld(waitingWorld());

    await waitFor(() =>
      expect(rowsUnder("Needs attention", REQUEST_ROW)).toHaveLength(1),
    );
    expect(screen.getByRole("button", { name: "Notifications" })).toBeTruthy();
    expect(
      screen.queryByTestId("mobile-notifications-attention-badge"),
    ).toBeNull();
  });

  it("moves a row to Recent activity as read, and off the red number, once its tick reads it", async () => {
    const world = waitingWorld();
    mountWaitingWorld(world);
    const user = userEvent.setup();
    await waitFor(() =>
      expect(rowsUnder("Needs attention", REQUEST_ROW)).toHaveLength(1),
    );
    const [journal] = rowsUnder("Needs attention", REQUEST_ROW);

    await user.click(within(rowAround(journal)).getByTestId(REQUEST_TICK));

    await waitFor(() => {
      expect(rowsUnder("Needs attention", REQUEST_ROW)).toEqual([]);
      expect(rowsUnder("Recent activity", REQUEST_ROW)).toHaveLength(1);
    });
    const [read] = rowsUnder("Recent activity", REQUEST_ROW);
    expect(within(rowAround(read)).queryByTestId(REQUEST_TICK)).toBeNull();
    expect(seenUpTo(world.shell, PERSONAL_ENVIRONMENT_ID)).toEqual([
      world.at(20),
    ]);
    expect(
      await screen.findByRole("button", {
        name: "Notifications, 1 notification needs attention",
      }),
    ).toBeTruthy();
  });
});
