import "./chat-tile-queue-edit-stubs";
import "./chat-tile-opening-text-stubs";
import { useEpicSidebarExpansionStore } from "@/stores/epics/epic-sidebar-expansion-store";
import { act, screen, waitFor } from "@testing-library/react";
import { beforeEach, afterEach, expect, it } from "vitest";
import { entryOf } from "@traycer-clients/shared/epic-lanes/__testing__/epic-index-fixtures";
import { FakeEpicIndexLane } from "@traycer-clients/shared/epic-lanes/__testing__/fake-epic-index-lane";
import { settleLegendList } from "@/components/chat/__tests__/legend-list-test-environment";
import { box, resetOpeningTile, task } from "./chat-tile-opening-text-scene";
import {
  TAB_ID,
  cleanUpArtifactTile,
  openSection,
  beginSection,
  send,
  withheld,
  visible,
} from "./chat-tile-opening-text-artifacts-scene";

beforeEach(resetOpeningTile);
afterEach(cleanUpArtifactTile);

it.each(["disconnected", "failed"] as const)(
  "does not hold a chat for a %s index",
  async (reason) => {
    const { stream, lane } = await openSection(true, true);
    await send(stream);
    withheld();
    act(() => {
      if (reason === "disconnected") lane.session.drop();
      else lane.session.closeFatally();
    });
    await settleLegendList();
    visible();
    expect(screen.queryByText("No artifacts yet.")).toBeNull();
  },
);

it("keeps the first frame together across task selection, index standing and the first answer", async () => {
  const { stream, lane, select, stand } = await beginSection(true, true);
  await send(stream);
  withheld();
  select();
  await settleLegendList();
  withheld();
  await stand();
  await settleLegendList();
  withheld();
  act(() => lane.flush());
  await settleLegendList();
  visible();
  expect(screen.getByText("Indexed plan").closest("[inert]")).toBeNull();
  expect(screen.queryByTestId("artifacts-panel-skeleton")).toBeNull();
});

it("releases the early chat when the selected index is unavailable", async () => {
  const { stream, select, unavailable } = await beginSection(false, true);
  select();
  await send(stream);
  withheld();
  unavailable();
  await settleLegendList();
  visible();
  expect(screen.queryByText("No artifacts yet.")).toBeNull();
});

it("does not treat an unavailable task source as a pending first page", async () => {
  const { stream } = await beginSection(true, true);
  act(() => task().store.setState({ recordsTransportStatus: "closed" }));
  await send(stream);
  visible();
  expect(screen.queryByText("No artifacts yet.")).toBeNull();
});

it("never withdraws an already drawn chat when an index appears", async () => {
  const { stream, select, stand, unavailable } = await beginSection(true, true);
  select();
  unavailable();
  await send(stream);
  visible();
  const editor = box();
  await stand();
  await settleLegendList();
  expect(box()).toBe(editor);
  visible();
});

function refuseLatestWatch(lane: FakeEpicIndexLane) {
  const watches = lane.session.sentOfKind("watch");
  const watch = watches[watches.length - 1];
  lane.session.deliver({
    kind: "refused",
    hasBinaryPayload: false,
    authorityEpoch: lane.authorityEpoch,
    refusal: {
      target: "coverage",
      frame: "watch",
      generation: watch.generation,
    },
    reason: { reason: "budget", budget: "levels" },
  });
}

it("releases the chat when the first visible child page exhausts its retry", async () => {
  useEpicSidebarExpansionStore.getState().expand(TAB_ID, "artifacts", "plan");
  const { stream, lane, select, stand } = await beginSection(true, true);
  lane.upsert([entryOf("child", { parentId: "plan", title: "Child" })]);
  select();
  await stand();
  await send(stream);
  act(() => lane.flush());
  await waitFor(() =>
    expect(lane.session.sentOfKind("watch").length).toBeGreaterThan(1),
  );
  const watches = lane.session.sentOfKind("watch");
  const childWatch = watches[watches.length - 1];
  expect(
    childWatch.levels.some((level) => level.key.position.kind === "artifact"),
  ).toBe(true);
  withheld();
  act(() => refuseLatestWatch(lane));
  await waitFor(() =>
    expect(lane.session.sentOfKind("watch").length).toBeGreaterThan(
      watches.length,
    ),
  );
  withheld();
  act(() => refuseLatestWatch(lane));
  await settleLegendList();
  expect(screen.queryByTestId("artifacts-panel-skeleton")).toBeNull();
  expect(screen.queryByText("No artifacts yet.")).toBeNull();
  visible();
});

it("ends the first page wait on access loss even before the index disconnects", async () => {
  const { stream } = await openSection(true, true);
  await send(stream);
  withheld();
  expect(screen.getByTestId("artifacts-panel-skeleton")).toBeTruthy();
  act(() => task().store.setState({ accessLost: true }));
  await settleLegendList();
  expect(screen.queryByTestId("artifacts-panel-skeleton")).toBeNull();
});
