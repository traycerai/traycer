import "./chat-tile-queue-edit-stubs";
import "./chat-tile-opening-text-stubs";
import { createStore, useStore } from "zustand";
import type { ReactNode } from "react";
import * as opening from "@/stores/chats/opening-transcript";
import { act, screen } from "@testing-library/react";
import { beforeEach, afterEach, expect, it, onTestFinished, vi } from "vitest";
import { setWebApp } from "@/lib/mobile-app";
import { entryOf } from "@traycer-clients/shared/epic-lanes/__testing__/epic-index-fixtures";
import { FakeEpicIndexLane } from "@traycer-clients/shared/epic-lanes/__testing__/fake-epic-index-lane";
import { ArtifactIndexSessionContext } from "@/stores/epics/artifact-index/artifact-index-session-context";
import { settleLegendList } from "@/components/chat/__tests__/legend-list-test-environment";
import {
  FirstChatScope,
  FirstChatPane,
  FirstChatSurface,
} from "../first-chat-wait";
import { EpicLeftPanelLoneSection } from "../sidebar/epic-sidebar";
import { SnapshotLoadingProvider } from "../snapshots/snapshot-loading-context";
import { CHAT_ARTIFACT, EPIC_ID } from "./chat-tile-queue-edit-harness";
import { paintFrame } from "./tile-paint-support";
import { openWrappedTile } from "./chat-tile-paged-scene";
import { sayYes, resetOpeningTile, task } from "./chat-tile-opening-text-scene";
import {
  TAB_ID,
  cleanUpArtifactTile,
  startIndex,
  openSection,
  chat,
  send,
  withheld,
  visible,
} from "./chat-tile-opening-text-artifacts-scene";

beforeEach(resetOpeningTile);
afterEach(cleanUpArtifactTile);

it.each([true, false])(
  "waits for the covered first page before showing the early chat, nonempty %s",
  async (nonempty) => {
    const { stream, lane } = await openSection(nonempty, true);
    await send(stream);
    withheld();
    act(() => lane.flush());
    await settleLegendList();
    visible();
    expect(task().store.getState().chatsAhead).toHaveLength(1);
    expect(screen.queryByTestId("first-chat-cover")).toBeNull();
    expect(screen.queryByTestId("artifacts-panel-skeleton")).toBeNull();
    expect(
      screen.getByText(nonempty ? "Indexed plan" : "No artifacts yet."),
    ).toBeTruthy();
  },
);

it.each([true, false])(
  "keeps the first snapshot covered until the visible page answers, nonempty %s",
  async (nonempty) => {
    const { stream, lane } = await openSection(nonempty, true);
    await send(stream);
    withheld();
    sayYes(stream, chat);
    await settleLegendList();
    visible();
    expect(screen.getByTestId("first-chat-cover")).toBeTruthy();
    expect(screen.getByTestId("artifacts-panel-skeleton")).toBeTruthy();
    act(() => lane.flush());
    await settleLegendList();
    visible();
    expect(screen.queryByTestId("first-chat-cover")).toBeNull();
    expect(screen.queryByTestId("artifacts-panel-skeleton")).toBeNull();
    expect(
      screen
        .getByText(nonempty ? "Indexed plan" : "No artifacts yet.")
        .closest("[inert]"),
    ).toBeNull();
  },
);

it("shows the chat on the website while its page is on the way", async () => {
  setWebApp(true);
  onTestFinished(() => setWebApp(false));
  const { stream, lane } = await openSection(true, true);
  expect(screen.getByTestId("first-chat-cover")).toBeTruthy();

  await send(stream);
  await settleLegendList();
  visible();
  sayYes(stream, chat);
  await settleLegendList();
  visible();

  expect(screen.queryByTestId("first-chat-cover")).toBeNull();
  expect(screen.queryByText("Indexed plan")).toBeNull();
  act(() => lane.flush());
  await settleLegendList();
  visible();
  expect(screen.getByText("Indexed plan").closest("[inert]")).toBeNull();
});

it.each([true, false])(
  "reveals an already answered page with the first chat, nonempty %s",
  async (nonempty) => {
    const { stream, lane } = await openSection(nonempty, true);
    act(() => lane.flush());
    const label = nonempty ? "Indexed plan" : "No artifacts yet.";
    expect(await screen.findByText(label)).toBeTruthy();
    expect(screen.getByTestId("first-chat-cover")).toBeTruthy();
    expect(screen.getByTestId("artifacts-panel-skeleton")).toBeTruthy();
    await send(stream);
    visible();
    expect(screen.queryByTestId("first-chat-cover")).toBeNull();
    expect(screen.queryByTestId("artifacts-panel-skeleton")).toBeNull();
    expect(screen.getByText(label).closest("[inert]")).toBeNull();
  },
);

it.each(["panel first", "tile first"] as const)(
  "does not accept a buffered opening on mount, %s",
  async (order) => {
    const lane = new FakeEpicIndexLane({ autoConnect: true, mode: "queued" });
    lane.upsert([entryOf("plan", { title: "Buffered plan" })]);
    const session = startIndex(lane);
    const show = createStore<boolean>(() => false);
    function Shell({ children }: { children: ReactNode }) {
      if (!useStore(show)) return null;
      const panel = (
        <FirstChatScope epicId={EPIC_ID} tabId={TAB_ID} enabled>
          <FirstChatPane
            tile={CHAT_ARTIFACT}
            paneId="pane-queue-edit-steer"
            engaged
          />
          <EpicLeftPanelLoneSection
            epicId={EPIC_ID}
            tabId={TAB_ID}
            panelId="artifacts"
          />
        </FirstChatScope>
      );
      return (
        <ArtifactIndexSessionContext value={session}>
          <SnapshotLoadingProvider
            value={{ snapshotLoaded: true, snapshotFetchError: null }}
          >
            {order === "panel first" && panel}
            <FirstChatSurface instanceId={CHAT_ARTIFACT.instanceId}>
              {children}
            </FirstChatSurface>
            {order === "tile first" && panel}
          </SnapshotLoadingProvider>
        </ArtifactIndexSessionContext>
      );
    }
    const stream = await openWrappedTile((tile) => <Shell>{tile}</Shell>);
    await send(stream);
    withheld();
    const painted = vi.spyOn(opening, "noteOpeningPainted");
    act(() => show.setState(true));
    await settleLegendList();
    paintFrame();
    expect(screen.getByTestId("artifacts-panel-skeleton")).toBeTruthy();
    withheld();
    expect.soft(painted).not.toHaveBeenCalled();
    act(() => lane.flush());
    await settleLegendList();
    paintFrame();
    visible();
    expect(screen.getByText("Buffered plan")).toBeTruthy();
    expect(painted).toHaveBeenCalled();
  },
);
