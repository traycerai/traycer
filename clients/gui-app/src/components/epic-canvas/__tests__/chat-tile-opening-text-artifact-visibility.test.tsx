import "./chat-tile-queue-edit-stubs";
import "./chat-tile-opening-text-stubs";
import { act } from "@testing-library/react";
import { beforeEach, afterEach, it } from "vitest";
import { settleLegendList } from "@/components/chat/__tests__/legend-list-test-environment";
import { emitOpeningState } from "@/stores/chats/__tests__/opening-text-frames";
import { useLeftPanelStore } from "@/stores/epics/left-panel-store";
import { usePanelHeaderSearchStore } from "@/stores/epics/panel-header-search-store";
import { ADDRESS, resetOpeningTile } from "./chat-tile-opening-text-scene";
import {
  TAB_ID,
  cleanUpArtifactTile,
  openSection,
  send,
  withheld,
  visible,
} from "./chat-tile-opening-text-artifacts-scene";

beforeEach(resetOpeningTile);
afterEach(cleanUpArtifactTile);

it.each(["questioned", "ended"] as const)(
  "a late page cannot reveal an opening after %s",
  async (state) => {
    const { stream, lane } = await openSection(true, true);
    await send(stream);
    withheld();
    act(() => emitOpeningState(stream.callbacks, ADDRESS, state));
    act(() => lane.flush());
    await settleLegendList();
    withheld();
  },
);

it("leaves an unengaged split independent of the page", async () => {
  const { stream } = await openSection(true, false);
  await send(stream);
  visible();
});

it("releases the opening if the person hides the section while its page is pending", async () => {
  const { stream, section } = await openSection(true, true);
  await send(stream);
  withheld();
  section.unmount();
  await settleLegendList();
  visible();
});

it.each(["collapse", "search"] as const)(
  "drops the first page wait on %s",
  async (action) => {
    const { stream } = await openSection(true, true);
    await send(stream);
    withheld();
    act(() => {
      if (action === "collapse")
        useLeftPanelStore.getState().setMainCollapsed(TAB_ID, true);
      else
        usePanelHeaderSearchStore
          .getState()
          .openSearch(TAB_ID, "artifacts", "plan");
    });
    await settleLegendList();
    visible();
  },
);
