import "./chat-tile-queue-edit-stubs";
import {
  giveReason,
  openTile,
  REASONS,
  resetMigrationReadOnlyTile,
} from "./chat-tile-migration-read-only-test-support";
import { emitHostVerdict } from "./chat-tile-migration-reason-harness";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import type { ChatSubscribeClientFrame } from "@traycer/protocol/host/agent/gui/subscribe";
import { setCourierDetailedView } from "@/stores/courier/courier-detailed-view-store";
import { submitCapture } from "./chat-tile-queue-edit-captures";
import {
  BOUND_TO_A,
  CHAT_ARTIFACT,
  chatHarness,
  cleanUpQueueEditTileTest,
  hostState,
  renderPausedRowInBotChat,
  renderWaitingRowInBotChat,
  saveEdit,
} from "./chat-tile-queue-edit-harness";

// A chat that carries a reason while the task's chats are updated takes no
// person's message from any surface still holding one.

/** The frames the host refuses for a chat with a transient reason. */
const PERSON_WRITES: ReadonlyArray<ChatSubscribeClientFrame["kind"]> = [
  "send",
  "editUserMessage",
  "deleteMessageSuffix",
  "queueEdit",
  "queueSteerNow",
];

beforeEach(resetMigrationReadOnlyTile);
afterEach(cleanUpQueueEditTileTest);

function personWritesSent() {
  return chatHarness.sent.filter((frame) => PERSON_WRITES.includes(frame.kind));
}

async function openMessageMenu(): Promise<void> {
  const trigger = await waitFor(() => {
    const found = Array.from(
      document.querySelectorAll<HTMLElement>('[data-message-id="message-1"]'),
    )
      .flatMap((element) =>
        within(element).queryAllByRole("button", { name: "Message actions" }),
      )
      .at(0);
    if (found === undefined) throw new Error("expected the message menu");
    return found;
  });
  // Radix's DropdownMenuTrigger opens on pointerdown, not the click event.
  fireEvent.pointerDown(trigger, { button: 0 });
}

describe("what a chat with a reason refuses", () => {
  it.each(REASONS)(
    "closes an edit open in the Detailed view when a chat %s gets its reason, and sends nothing",
    async (_name, result) => {
      setCourierDetailedView(CHAT_ARTIFACT.id, true);
      await openTile();
      await openMessageMenu();
      fireEvent.keyDown(screen.getByRole("menuitem", { name: "Edit" }), {
        key: "Enter",
      });
      expect(screen.getByRole("button", { name: "Send edit" })).not.toBeNull();

      giveReason(result);

      await waitFor(() => {
        expect(screen.queryByRole("button", { name: "Send edit" })).toBeNull();
      });
      expect(personWritesSent()).toEqual([]);
    },
  );

  it.each(REASONS)(
    "sends nothing through a send handler taken before a chat %s got its reason, and sends again once its kind is stated",
    async (_name, result) => {
      await openTile();
      const sendBefore = submitCapture.onSubmitMessage;

      giveReason(result);

      expect(await saveEdit(sendBefore)).toBe(false);
      expect(personWritesSent()).toEqual([]);

      emitHostVerdict({ kind: "bot" }, { kind: "allowed" });

      expect(await saveEdit(submitCapture.onSubmitMessage)).toBe(true);
      expect(personWritesSent().map((frame) => frame.kind)).toEqual(["send"]);
    },
  );
});

describe("a bot's chat, a message of the person's waiting for its turn", () => {
  it.each(REASONS)(
    "takes Edit and Steer off a message parked in a bot's chat once the chat is %s, and still cancels it",
    async (_name, result) => {
      hostState.turnRunning = true;
      await renderPausedRowInBotChat(BOUND_TO_A, null, []);
      expect(
        screen.getByRole("button", { name: "Edit queued message" }),
      ).not.toBeNull();

      giveReason(result);

      expect(
        screen.queryByRole("button", { name: "Edit queued message" }),
      ).toBeNull();
      expect(
        screen.queryByRole("button", { name: "Steer queued message now" }),
      ).toBeNull();
      fireEvent.click(
        screen.getByRole("button", { name: "Delete queued message" }),
      );
      expect(chatHarness.sent.map((frame) => frame.kind)).toEqual([
        "queueCancel",
      ]);
    },
  );

  it("draws a waiting message of a bot's chat as a sent message that offers Copy and no Edit, no Steer and no Cancel", async () => {
    hostState.turnRunning = true;
    await renderWaitingRowInBotChat();

    expect(screen.queryByTestId("queued-message-rows")).toBeNull();
    for (const name of [
      "Edit queued message",
      "Steer queued message now",
      "Delete queued message",
    ]) {
      expect(screen.queryByRole("button", { name })).toBeNull();
    }
    const row = screen
      .getByText("edited queue item")
      .closest("[data-message-id]");
    if (!(row instanceof HTMLElement)) throw new Error("expected the row");
    within(row).getByRole("button", { name: "Copy text" });
    expect(within(row).queryByRole("button", { name: "More" })).toBeNull();
    expect(personWritesSent()).toEqual([]);
  });
});
