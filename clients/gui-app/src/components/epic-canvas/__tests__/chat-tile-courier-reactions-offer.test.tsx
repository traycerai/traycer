import {
  REACTIONS_MINOR,
  negotiate,
  botConversation,
  reactButton,
  openPicker,
} from "./chat-tile-courier-reactions-harness";
import { describe, expect, it } from "vitest";
import { act, fireEvent, screen, waitFor } from "@testing-library/react";
import { recordNegotiatedStreamMethodVersions } from "@traycer-clients/shared/host-transport/negotiated-stream-version-registry";
import { settleLegendList } from "@/components/chat/__tests__/legend-list-test-environment";
import { chatHarness } from "./chat-tile-queue-edit-harness";
import {
  emitMessages,
  laneHostId,
  openTile,
  PLAIN,
} from "./chat-tile-old-history-harness";
import { botSend, opening } from "./chat-tile-courier-reactions-fixtures";

const BELOW_MINOR = REACTIONS_MINOR - 1;

describe("React on a bot's bubble, through the chat tile", () => {
  it("is offered on a host that handles reactions, and not on the line below it", async () => {
    await botConversation(REACTIONS_MINOR);
    expect(reactButton()).not.toBeNull();

    negotiate(BELOW_MINOR);

    await waitFor(() => {
      expect(reactButton()).toBeNull();
    });
  });

  it("is not offered before the host's line is negotiated", async () => {
    await openTile({ version: 1, state: "new" }, PLAIN);
    emitMessages([opening(), botSend()]);
    await settleLegendList();
    await screen.findByText(
      "The release notes are consistent with the changelog.",
    );

    expect(screen.queryAllByRole("button", { name: "Reply" })).not.toHaveLength(
      0,
    );
    expect(reactButton()).toBeNull();
  });

  it.each(["reconnecting", "closed"] as const)(
    "is taken away while the stream is %s, and offered again once it is open",
    async (status) => {
      await botConversation(REACTIONS_MINOR);

      act(() => {
        chatHarness.callbacks().onConnectionStatus(status, null, null, null);
      });
      await waitFor(() => {
        expect(reactButton()).toBeNull();
      });

      act(() => {
        chatHarness.callbacks().onConnectionStatus("open", null, null, null);
      });
      emitMessages([opening(), botSend()]);
      await waitFor(() => {
        expect(reactButton()).not.toBeNull();
      });
    },
  );

  it("sends nothing when the host's line dropped to the one below between the offer and the pick", async () => {
    await botConversation(REACTIONS_MINOR);
    openPicker();
    const heart = await screen.findByRole("button", { name: "Heart" });
    const before = chatHarness.sent.length;

    // No render in between: the pick in hand reaches the send with the offer
    // still on the screen.
    recordNegotiatedStreamMethodVersions(
      laneHostId(),
      new Map([["chat.subscribe", { major: 1, minor: BELOW_MINOR }]]),
    );
    fireEvent.click(heart);

    expect(chatHarness.sent).toHaveLength(before);
  });
});
