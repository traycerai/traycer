import {
  answer,
  checkFrames,
  destination,
  expectShown,
  streams,
  transfer,
} from "./chat-tile-transfer-scene";
import { act, screen, waitFor } from "@testing-library/react";
import { expect, it } from "vitest";
import { advanceLegendListTime } from "@/components/chat/__tests__/legend-list-test-environment";
import { __getChatSessionRegistryForTests } from "@/lib/registries/chat-session-registry";
import { setCourierDetailedView } from "@/stores/courier/courier-detailed-view-store";
import {
  CHAT_ARTIFACT,
  EPIC_ID,
  renderChatTile,
} from "./chat-tile-queue-edit-harness";

it("keeps every frame covered or drawn when the transfer ends before the list loads", async () => {
  renderChatTile();
  const stream = await destination(2);
  transfer(true);
  answer(stream, true, true);
  transfer(false);
  await checkFrames(false);
});

// Vary the handoff across the two views and wire formats. Once the list
// has measured its rows, a longer delay takes the same path.
it("keeps Detailed 1.83 visible when the transfer ends a second after layout", async () => {
  setCourierDetailedView(CHAT_ARTIFACT.id, true);
  renderChatTile();
  const stream = await destination(2);
  transfer(true);
  answer(stream, false, true);
  await expectShown();
  await advanceLegendListTime(1000);
  transfer(false);
  await checkFrames(true);
});

it("keeps Focused 1.83 visible across a late handoff and a repeated one", async () => {
  renderChatTile();
  const stream = await destination(2);
  transfer(true);
  answer(stream, true, true);
  await expectShown();
  await advanceLegendListTime(8000);
  transfer(false);
  await checkFrames(true);
  transfer(true);
  await expectShown();
  transfer(false);
  await checkFrames(true);
});

it("keeps Detailed 1.82 visible when the move starts during measurement", async () => {
  setCourierDetailedView(CHAT_ARTIFACT.id, true);
  renderChatTile();
  answer(await destination(2), false, false);
  transfer(true);
  await expectShown();
  transfer(false);
  await checkFrames(true);
});

it("keeps Focused 1.82 visible if the stream goes offline before handoff", async () => {
  renderChatTile();
  const stream = await destination(2);
  transfer(true);
  answer(stream, true, false);
  await expectShown();
  act(() =>
    stream.callbacks.onConnectionStatus("reconnecting", null, null, null),
  );
  transfer(false);
  await checkFrames(true);
});

it("waits for first layout again on a fresh mount after a move", async () => {
  const tile = renderChatTile();
  const stream = await destination(2);
  transfer(true);
  answer(stream, true, false);
  await expectShown();
  transfer(false);
  await expectShown();
  tile.unmount();
  __getChatSessionRegistryForTests().forceReleaseWhere(EPIC_ID, () => true);
  renderChatTile();
  await waitFor(() => expect(streams.length).toBeGreaterThan(1));
  const next = await destination(3);
  expect(next).not.toBe(stream);
  answer(next, true, false);

  expect(screen.queryByTestId("chat-tile-preparing")).not.toBeNull();
  await checkFrames(false);
});
