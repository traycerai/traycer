import { useEpicSidebarExpansionStore } from "@/stores/epics/epic-sidebar-expansion-store";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, render, screen, waitFor } from "@testing-library/react";
import { expect, vi } from "vitest";
import {
  entryOf,
  indexStreamClientFactory,
} from "@traycer-clients/shared/epic-lanes/__testing__/epic-index-fixtures";
import { FakeEpicIndexLane } from "@traycer-clients/shared/epic-lanes/__testing__/fake-epic-index-lane";
import { TooltipProvider } from "@/components/ui/tooltip";
import { EpicSessionContext } from "@/lib/registries/epic-session-registry";
import { createArtifactIndexSession } from "@/stores/epics/artifact-index/artifact-index-stream-session";
import type { ArtifactIndexSession } from "@/stores/epics/artifact-index/artifact-index-session";
import {
  ArtifactIndexAcquiringContext,
  ArtifactIndexSessionContext,
} from "@/stores/epics/artifact-index/artifact-index-session-context";
import { settleLegendList } from "@/components/chat/__tests__/legend-list-test-environment";
import {
  chatRowAhead,
  listedChatRecord,
} from "@/stores/epics/open-epic/test-support/lane-session-fixture";
import {
  FirstChatScope,
  FirstChatPane,
  FirstChatSurface,
} from "../first-chat-wait";
import { EpicLeftPanelLoneSection } from "../sidebar/epic-sidebar";
import { SnapshotLoadingProvider } from "../snapshots/snapshot-loading-context";
import { CHAT_ARTIFACT, EPIC_ID } from "./chat-tile-queue-edit-harness";
import { paintFrame } from "./tile-paint-support";
import {
  cleanUpPagedTileTest,
  openWrappedTile,
  NEWEST,
  rowId,
  rowsOnScreen,
  botChat,
  emitTextAhead,
  type TileStream,
} from "./chat-tile-paged-scene";
import { useLeftPanelStore } from "@/stores/epics/left-panel-store";
import { usePanelHeaderSearchStore } from "@/stores/epics/panel-header-search-store";
import { box, task } from "./chat-tile-opening-text-scene";

export const TAB_ID = "tab-queue-edit-steer";
let index: ArtifactIndexSession | null = null;

export function cleanUpArtifactTile() {
  cleanUpPagedTileTest();
  index?.dispose();
  index = null;
  useEpicSidebarExpansionStore.setState(
    useEpicSidebarExpansionStore.getInitialState(),
    true,
  );
  useLeftPanelStore.setState(useLeftPanelStore.getInitialState(), true);
  usePanelHeaderSearchStore.setState(
    usePanelHeaderSearchStore.getInitialState(),
    true,
  );
  vi.restoreAllMocks();
}

export function startIndex(lane: FakeEpicIndexLane) {
  const session = createArtifactIndexSession({
    epicId: EPIC_ID,
    streamClientFactory: indexStreamClientFactory(lane),
    schedule: queueMicrotask,
    now: () => 0,
  });
  index = session;
  return session;
}

export async function openSection(nonempty: boolean, engaged: boolean) {
  const scene = await beginSection(nonempty, engaged);
  scene.select();
  await scene.stand();
  return scene;
}

export async function beginSection(nonempty: boolean, engaged: boolean) {
  const lane = new FakeEpicIndexLane({ autoConnect: true, mode: "queued" });
  if (nonempty) lane.upsert([entryOf("plan", { title: "Indexed plan" })]);
  const session = startIndex(lane);
  const stream = await openWrappedTile((tile) => (
    <FirstChatSurface instanceId={CHAT_ARTIFACT.instanceId}>
      {tile}
    </FirstChatSurface>
  ));
  const handle = task();
  const mode = {
    pair: "state2Index1" as const,
    authorityEpoch: "epoch",
    replicaGeneration: 1,
    cycle: 1,
  };
  act(() =>
    handle.store.setState({
      snapshotLoaded: false,
      hostTransportStatus: "open",
      recordsTransportStatus: "connecting",
      controlTransportStatus: "open",
      artifactRecordMode: null,
      artifactRecordDisplayMode: null,
    }),
  );
  const client = new QueryClient();
  const body = (phase: "unknown" | "acquiring" | "ready" | "unavailable") => (
    <QueryClientProvider client={client}>
      <TooltipProvider>
        <EpicSessionContext value={handle}>
          <ArtifactIndexAcquiringContext value={phase === "acquiring"}>
            <ArtifactIndexSessionContext
              value={phase === "ready" ? session : null}
            >
              <SnapshotLoadingProvider
                value={{
                  snapshotLoaded: phase !== "unknown",
                  snapshotFetchError: null,
                }}
              >
                <FirstChatScope epicId={EPIC_ID} tabId={TAB_ID} enabled>
                  <FirstChatPane
                    tile={CHAT_ARTIFACT}
                    paneId="pane-queue-edit-steer"
                    engaged={engaged}
                  />
                </FirstChatScope>
                <EpicLeftPanelLoneSection
                  epicId={EPIC_ID}
                  tabId={TAB_ID}
                  panelId="artifacts"
                />
              </SnapshotLoadingProvider>
            </ArtifactIndexSessionContext>
          </ArtifactIndexAcquiringContext>
        </EpicSessionContext>
      </TooltipProvider>
    </QueryClientProvider>
  );
  const section = render(body("unknown"));
  function select() {
    act(() => {
      handle.store.setState({
        snapshotLoaded: true,
        recordsTransportStatus: "open",
        artifactRecordMode: mode,
        artifactRecordDisplayMode: mode,
      });
      section.rerender(body("acquiring"));
    });
  }
  async function stand() {
    section.rerender(body("ready"));
    await waitFor(() =>
      expect(
        lane.session.sentFrames.some(
          (frame) =>
            frame.kind === "watch" &&
            frame.levels.some((level) => level.ranges.length > 0),
        ),
      ).toBe(true),
    );
    expect(screen.getByTestId("artifacts-panel-skeleton")).toBeTruthy();
    expect(screen.queryByText("No artifacts yet.")).toBeNull();
  }
  return {
    stream,
    lane,
    section,
    select,
    stand,
    unavailable: () => section.rerender(body("unavailable")),
  };
}

export const chat = botChat(true);
export async function send(stream: TileStream) {
  const row = chatRowAhead(
    listedChatRecord({
      chatId: CHAT_ARTIFACT.id,
      title: CHAT_ARTIFACT.name,
      parentChatId: null,
      ownerUserId: "owner-1",
      originHostId: CHAT_ARTIFACT.hostId,
      docResident: false,
    }),
    {},
  );
  emitTextAhead(stream, chat, NEWEST - 19, [row]);
  await settleLegendList();
  paintFrame();
}
export function withheld() {
  expect
    .soft(document.querySelector(`[data-row-key="${rowId(NEWEST)}"]`) !== null)
    .toBe(false);
  expect.soft(screen.queryByTestId("composer-editor") !== null).toBe(false);
  expect.soft(task().store.getState().chatsAhead ?? []).toHaveLength(0);
}
export function visible() {
  expect(rowsOnScreen()).toContain(rowId(NEWEST));
  expect(box()).toBeTruthy();
}
