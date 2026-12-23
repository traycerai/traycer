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

/** The chat's own switch, which stays through a change of view. */
function Tile(): ReactNode {
  const detailed = useCourierDetailedView(CHAT);
  return (
    <div data-testid="chat-tile">
      <button
        type="button"
        data-testid="courier-detailed-view-toggle"
        onClick={() => setCourierDetailedView(CHAT, !detailed)}
      >
        Detailed view
      </button>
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
      <CourierUnsentReplyContext value={CHAT}>
        <Tile />
      </CourierUnsentReplyContext>,
    );
    screen.getByRole("button", { name: "Switch to Detailed view" }).focus();

    await user.keyboard("{Enter}");

    expect(screen.queryByTestId("courier-unsent-reply-note")).toBeNull();
    expect(document.activeElement).toBe(
      screen.getByTestId("courier-detailed-view-toggle"),
    );
  });

  it("draws nothing where the conversation leaves nothing out", () => {
    render(<CourierUnsentReplyNote />);
    expect(screen.queryByTestId("courier-unsent-reply-note")).toBeNull();
  });
});
