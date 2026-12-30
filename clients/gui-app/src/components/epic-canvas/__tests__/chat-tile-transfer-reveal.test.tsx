import {
  answer,
  checkFrames,
  destination,
  expectShown,
  firstHost,
  streams,
  transfer,
} from "./chat-tile-transfer-scene";
import { act, screen } from "@testing-library/react";
import { expect, it, onTestFinished, vi } from "vitest";
import * as openingRecord from "@/components/epic-canvas/surface-host/opening-record";
import { settleLegendList } from "@/components/chat/__tests__/legend-list-test-environment";
import { setCourierDetailedView } from "@/stores/courier/courier-detailed-view-store";
import {
  CHAT_ARTIFACT,
  renderChatTile,
  renderChatTileOverPrewarm,
} from "./chat-tile-queue-edit-harness";
import {
  setEvictedTileTabSelected,
  setEvictedTilePaneVisible,
} from "./chat-tile-evicted-send-pane-visibility-state";
import { emitPaged } from "./chat-tile-focused-jump-scene";
import { connect, listRows, loadingState } from "./chat-tile-paged-scene";

it("reveals an empty destination without waiting for a list to load", async () => {
  const transcript = vi.spyOn(openingRecord, "useLiveTranscript");
  onTestFinished(() => transcript.mockRestore());
  renderChatTile();
  const stream = await destination(2);
  transfer(true);
  connect(stream);
  emitPaged(
    stream,
    { messages: [], skeleton: [], epoch: 0, focused: true },
    0,
    [],
  );
  transfer(false);
  await settleLegendList();
  expect(loadingState()).toBeNull();
  expect(listRows()).toBe(0);
  // The opening must not wait for a mounted list that can never call onLoad.
  expect(transcript).toHaveLastReturnedWith(["none", expect.anything()]);
});

it.each(["pane", "tab", "prewarm"])(
  "releases the cover on reveal after a transfer measured out of sight (%s)",
  async (kind) => {
    const show =
      kind === "tab" ? setEvictedTileTabSelected : setEvictedTilePaneVisible;
    if (kind === "prewarm") {
      show(false);
      renderChatTileOverPrewarm();
    } else {
      renderChatTile();
    }
    const stream = await destination(2);
    if (kind !== "prewarm") show(false);
    transfer(true);
    answer(stream, true, true);
    await settleLegendList();
    await settleLegendList();
    transfer(false);
    expect(screen.queryByTestId("chat-tile-preparing")).not.toBeNull();
    show(true);
    await checkFrames(false);
  },
);

it("can switch views after returning to a hidden tab before the transfer ends", async () => {
  setEvictedTileTabSelected(false);
  renderChatTile();
  const stream = await destination(2);
  transfer(true);
  answer(stream, true, false);
  await settleLegendList();
  setEvictedTileTabSelected(true);
  await expectShown();
  transfer(false);
  await checkFrames(true);
  act(() => setCourierDetailedView(CHAT_ARTIFACT.id, true));
  await settleLegendList();
  const detailed = streams[1];
  expect(detailed).toBeDefined();
  answer(detailed, false, false);
  await expectShown();
  act(() => setCourierDetailedView(CHAT_ARTIFACT.id, false));
  await expectShown();
});

it("allows the new store its first layout but never covers its rows when moving back", async () => {
  const tile = renderChatTile();
  const first = await destination(2);
  transfer(true);
  answer(first, true, true);
  await expectShown();
  transfer(false);
  await expectShown();
  for (const [index, hostId] of ["host-other", firstHost].entries()) {
    const count = streams.length;
    CHAT_ARTIFACT.hostId = hostId;
    tile.rerender();
    await settleLegendList();
    const stream = await destination(3 + index);
    if (index === 0)
      expect(streams.indexOf(stream)).toBeGreaterThanOrEqual(count);
    if (index === 1) transfer(true);
    answer(stream, true, true);
    const cover = screen.queryByTestId("chat-tile-preparing");
    if (index === 0) expect(cover).not.toBeNull();
    else expect(cover).toBeNull();
    await expectShown();
    transfer(false);
    await expectShown();
  }
});
