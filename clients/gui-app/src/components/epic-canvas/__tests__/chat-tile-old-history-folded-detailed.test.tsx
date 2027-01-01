/**
 * The fold from `chat-tile-old-history-folded.test.tsx`, with the chat kept in
 * Detailed view. That choice stays on the chat for the rest of a file, so this
 * case has its own file: the per-file reset clears it before any other file.
 */
import "./chat-tile-queue-edit-stubs";
import { afterEach, beforeEach, expect, it } from "vitest";
import { screen } from "@testing-library/react";
import { setCourierDetailedView } from "@/stores/courier/courier-detailed-view-store";
import {
  installAnimationDouble,
  type AnimationDoubles,
} from "@/components/chat/__tests__/animation-double";
import { settleLegendList } from "@/components/chat/__tests__/legend-list-test-environment";
import {
  CHAT_ARTIFACT,
  cleanUpQueueEditTileTest,
  hostState,
  resetQueueEditTileTest,
} from "./chat-tile-queue-edit-harness";
import {
  herRow,
  hostQueuesAndFolds,
  openTile,
  PLAIN,
} from "./chat-tile-old-history-harness";
import { drawQueueAsRows } from "./queue-rows-test-support";

let animations: AnimationDoubles | null = null;

beforeEach(drawQueueAsRows);

beforeEach(() => {
  animations = installAnimationDouble();
  resetQueueEditTileTest();
  hostState.turnRunning = false;
});
afterEach(() => {
  animations?.restore();
  animations = null;
  cleanUpQueueEditTileTest();
});

it("in the Detailed view waits as a queue row, with nothing folded and no waiting row", async () => {
  setCourierDetailedView(CHAT_ARTIFACT.id, true);
  hostState.turnRunning = true;
  await openTile({ version: 1, state: "unfolded" }, PLAIN);
  await settleLegendList();

  hostQueuesAndFolds();
  await settleLegendList();

  // The fold is the conversation's alone: the Detailed view draws the whole
  // transcript, and her message is a row of the queue panel, as it was.
  expect(screen.queryByTestId("old-history-fold")).toBeNull();
  expect(screen.getByText("Host chat content")).not.toBeNull();
  expect(screen.getAllByTestId("queued-message-row")).toHaveLength(1);
  expect(screen.queryAllByText(/Sending/)).toHaveLength(0);
  expect(document.querySelectorAll(herRow())).toHaveLength(0);
});
