import "./chat-tile-queue-edit-stubs";
import { afterEach, beforeEach } from "vitest";
import { act, fireEvent, screen } from "@testing-library/react";
import { CHAT_SUBSCRIBE_PERSON_REACTION_HOST_MINOR } from "@traycer/protocol/host/agent/gui/chat-frame-compat";
import {
  recordNegotiatedStreamMethodVersions,
  resetNegotiatedStreamVersions,
} from "@traycer-clients/shared/host-transport/negotiated-stream-version-registry";
import { settleLegendList } from "@/components/chat/__tests__/legend-list-test-environment";
import { setCourierDetailedView } from "@/stores/courier/courier-detailed-view-store";
import {
  CHAT_ARTIFACT,
  cleanUpQueueEditTileTest,
  hostState,
  resetQueueEditTileTest,
} from "./chat-tile-queue-edit-harness";
import {
  emitMessages,
  laneHostId,
  openTile,
  PLAIN,
} from "./chat-tile-old-history-harness";
import { botSend, opening } from "./chat-tile-courier-reactions-fixtures";

export const REACTIONS_MINOR = CHAT_SUBSCRIBE_PERSON_REACTION_HOST_MINOR;

beforeEach(() => {
  resetQueueEditTileTest();
  hostState.turnRunning = false;
  setCourierDetailedView(CHAT_ARTIFACT.id, false);
});
afterEach(() => {
  resetNegotiatedStreamVersions();
  cleanUpQueueEditTileTest();
});

export function negotiate(minor: number): void {
  act(() => {
    recordNegotiatedStreamMethodVersions(
      laneHostId(),
      new Map([["chat.subscribe", { major: 1, minor }]]),
    );
  });
}

/** The bot's conversation with one bubble to the person, on `chat.subscribe` 1.`minor`. */
export async function botConversation(minor: number): Promise<void> {
  await openTile(undefined, PLAIN);
  negotiate(minor);
  emitMessages([opening(), botSend()]);
  await settleLegendList();
  await screen.findByText(
    "The release notes are consistent with the changelog.",
  );
}

export function reactButton(): HTMLElement | null {
  return screen.queryByRole("button", { name: "React" });
}

export function openPicker(): void {
  const button = reactButton();
  if (button === null) throw new Error("expected the React button");
  // Radix's DropdownMenuTrigger opens on pointerdown, not the click event.
  fireEvent.pointerDown(button, { button: 0, ctrlKey: false });
}
