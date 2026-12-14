import * as fixture from "./task-panel-bots-list-fixtures";
import { screen, waitFor } from "@testing-library/react";
import { userEvent, type UserEvent } from "@testing-library/user-event";
import { describe, expect, it } from "vitest";

describe("closing Bot settings opened from a row's gear", () => {
  const CLOSES = [
    {
      how: "Cancel",
      close: async (user: UserEvent) =>
        user.click(screen.getByRole("button", { name: "Cancel" })),
    },
    {
      how: "Escape",
      close: async (user: UserEvent) => user.keyboard("{Escape}"),
    },
  ] as const;

  describe.each([
    { surface: "dialog", phone: false },
    { surface: "bottom sheet on a phone", phone: true },
  ])("as a $surface", ({ phone }) => {
    it.each(CLOSES)(
      "returns focus to the gear that was pressed without focus on $how",
      async ({ close }) => {
        fixture.testMocks.viewport.phone = phone;
        fixture.mount(fixture.settingsBots());
        const gear = fixture.pressGearUnfocused(
          screen.getAllByTestId("task-panel-bot-row")[0],
        );
        await screen.findByRole("dialog");
        const focusReturn = fixture.listenForFocus(gear);
        try {
          await close(userEvent.setup());
          await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
          await focusReturn.whenFocused;
          expect(document.activeElement).toBe(gear);
        } finally {
          focusReturn.dispose();
        }
      },
    );
  });
});
