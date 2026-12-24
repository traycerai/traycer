import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactNode } from "react";
import { afterEach, describe, expect, it } from "vitest";
import { CourierUnsentReplyContext } from "@/components/courier/courier-unsent-reply-context";
import { CourierUnsentReplyNote } from "@/components/courier/courier-unsent-reply-note";
import {
  setCourierDetailedView,
  useCourierDetailedView,
} from "@/stores/courier/courier-detailed-view-store";

const CHAT = "bot-1";
const UNSENT = { chatId: CHAT, showItNext: () => undefined };

/** The chat's own switch, which stays through a change of view. */
function Tile(props: {
  readonly eye: "drawn" | "no-room" | "none";
}): ReactNode {
  const detailed = useCourierDetailedView(CHAT);
  return (
    <div data-testid="chat-tile">
      {props.eye === "none" ? null : (
        <button
          type="button"
          data-testid="courier-detailed-view-toggle"
          ref={(eye) => {
            // A browser gives no focus to what is not drawn; jsdom does.
            if (eye !== null && props.eye === "no-room") {
              eye.focus = () => undefined;
            }
          }}
          onClick={() => setCourierDetailedView(CHAT, !detailed)}
        >
          Detailed view
        </button>
      )}
      {detailed ? null : <CourierUnsentReplyNote />}
    </div>
  );
}

afterEach(() => {
  cleanup();
  setCourierDetailedView(CHAT, false);
});

describe("CourierUnsentReplyNote", () => {
  it("switches the view as the chat's own switch does, and leaves the focus on it", async () => {
    const user = userEvent.setup();
    render(
      <CourierUnsentReplyContext value={UNSENT}>
        <Tile eye="drawn" />
      </CourierUnsentReplyContext>,
    );
    screen.getByRole("button", { name: "Show reply" }).focus();

    await user.keyboard("{Enter}");

    expect(screen.queryByTestId("courier-unsent-reply-note")).toBeNull();
    expect(document.activeElement).toBe(
      screen.getByTestId("courier-detailed-view-toggle"),
    );
  });

  it.each(["no-room", "none"] as const)(
    "leaves the focus on the chat where its own switch is not drawn (%s)",
    async (eye) => {
      const user = userEvent.setup();
      render(
        <CourierUnsentReplyContext value={UNSENT}>
          <Tile eye={eye} />
        </CourierUnsentReplyContext>,
      );
      screen.getByRole("button", { name: "Show reply" }).focus();

      await user.keyboard("{Enter}");

      expect(screen.queryByTestId("courier-unsent-reply-note")).toBeNull();
      const tile = screen.getByTestId("chat-tile");
      expect(document.activeElement).toBe(tile);
      tile.blur();
      expect(tile.hasAttribute("tabindex")).toBe(false);
    },
  );

  it("draws nothing where the conversation leaves nothing out", () => {
    render(<CourierUnsentReplyNote />);
    expect(screen.queryByTestId("courier-unsent-reply-note")).toBeNull();
  });
});
