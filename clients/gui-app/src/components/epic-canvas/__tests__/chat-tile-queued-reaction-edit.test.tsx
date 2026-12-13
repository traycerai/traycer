/**
 * The edit dialog's count of queued messages that stay queued: a person's
 * queued reaction is no message, so it adds nothing to it.
 */
import "./chat-tile-queue-edit-stubs";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { act, screen } from "@testing-library/react";
import { personReactionContent } from "@traycer/protocol/host/courier/person-reaction";
import { setCourierDetailedView } from "@/stores/courier/courier-detailed-view-store";
import { settleLegendList } from "@/components/chat/__tests__/legend-list-test-environment";
import {
  CHAT_ARTIFACT,
  cleanUpQueueEditTileTest,
  hostState,
  QUEUED_CONTENT,
  queuedPromptItem,
  renderChatTile,
  resetQueueEditTileTest,
} from "./chat-tile-queue-edit-harness";
import {
  editMessageAndSend,
  openTile,
  PLAIN,
  snapshotWithEdits,
} from "./chat-tile-old-history-harness";

beforeEach(() => {
  resetQueueEditTileTest();
  hostState.turnRunning = false;
  // Edited in the Detailed view, whose rows are the classic ones.
  setCourierDetailedView(CHAT_ARTIFACT.id, true);
});
afterEach(() => {
  cleanUpQueueEditTileTest();
});

const REACTION = queuedPromptItem(
  "queued-reaction",
  personReactionContent({
    onMessageId: "record-1",
    onBlockId: "block-1",
    emoji: "👍",
  }),
);
const CLEAR = queuedPromptItem(
  "queued-clear",
  personReactionContent({
    onMessageId: "record-1",
    onBlockId: "block-1",
    emoji: null,
  }),
);
const TYPED = queuedPromptItem("queued-typed", QUEUED_CONTENT);

/** The dialog an edit of the first message asks, with `queue` waiting. */
async function dialogTextWithQueue(
  queue: Parameters<typeof snapshotWithEdits>[1],
): Promise<string> {
  await openTile(undefined, PLAIN);
  await settleLegendList();
  act(() => {
    snapshotWithEdits(false, queue);
  });
  await settleLegendList();
  await editMessageAndSend("message-1");
  const dialog = await screen.findByTestId("revert-on-edit-dialog");
  return dialog.textContent;
}

describe("the edit dialog's count of queued messages", () => {
  it("counts a queued typed message and not the queued reaction beside it", async () => {
    expect(await dialogTextWithQueue([TYPED, REACTION])).toContain(
      "1 queued message stays queued",
    );
  });

  it.each([
    ["a reaction", REACTION],
    ["a clear", CLEAR],
  ] as const)("says nothing of the queue when only %s is queued", async (_name, item) => {
    expect(await dialogTextWithQueue([item])).not.toContain("queued");
  });
});
