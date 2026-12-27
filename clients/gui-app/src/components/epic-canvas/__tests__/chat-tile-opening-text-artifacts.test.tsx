import "./chat-tile-queue-edit-stubs";
import "./chat-tile-opening-text-stubs";
import { useEpicSidebarExpansionStore } from "@/stores/epics/epic-sidebar-expansion-store";
import { createStore, useStore } from "zustand";
import type { ReactNode } from "react";
import * as opening from "@/stores/chats/opening-transcript";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, afterEach, expect, it, vi } from "vitest";
import {
  entryOf,
  indexStreamClientFactory,
} from "@traycer-clients/shared/epic-lanes/__testing__/epic-index-fixtures";
import { FakeEpicIndexLane } from "@traycer-clients/shared/epic-lanes/__testing__/fake-epic-index-lane";
import { TooltipProvider } from "@/components/ui/tooltip";
import {
  EpicSessionContext,
  __getOpenEpicRegistryForTests,
} from "@/lib/registries/epic-session-registry";
import {
  createArtifactIndexSession,
  type ArtifactIndexSession,
} from "@/stores/epics/artifact-index/artifact-index-session";
import {
  ArtifactIndexAcquiringContext,
  ArtifactIndexSessionContext,
} from "@/stores/epics/artifact-index/artifact-index-session-context";
import { settleLegendList } from "@/components/chat/__tests__/legend-list-test-environment";
import { emitOpeningState } from "@/stores/chats/__tests__/opening-text-frames";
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
import { BOX_LISTS, watchHostCalls } from "./chat-tile-box-lists";
import { installTilePaint, paintFrame } from "./tile-paint-support";
import {
  cleanUpPagedTileTest,
  resetPagedTileTest,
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
import { ADDRESS, box, sayYes } from "./chat-tile-opening-text-scene";

const TAB_ID = "tab-queue-edit-steer";
let index: ArtifactIndexSession | null = null;

beforeEach(() => {
  resetPagedTileTest();
  watchHostCalls(BOX_LISTS, Promise.resolve());
  installTilePaint();
});
afterEach(() => {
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
});

function task() {
  const handle = __getOpenEpicRegistryForTests().get(EPIC_ID);
  if (!handle) throw new Error("expected the open task");
  return handle;
}

async function openSection(nonempty: boolean, engaged: boolean) {
  const scene = await beginSection(nonempty, engaged);
  scene.select();
  await scene.stand();
  return scene;
}

async function beginSection(nonempty: boolean, engaged: boolean) {
  const lane = new FakeEpicIndexLane({ autoConnect: true, mode: "queued" });
  if (nonempty) lane.upsert([entryOf("plan", { title: "Indexed plan" })]);
  const session = createArtifactIndexSession({
    epicId: EPIC_ID,
    streamClientFactory: indexStreamClientFactory(lane),
    schedule: queueMicrotask,
    now: () => 0,
  });
  index = session;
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

const chat = botChat(true);
async function send(stream: TileStream) {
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
function withheld() {
  expect
    .soft(document.querySelector(`[data-row-key="${rowId(NEWEST)}"]`) !== null)
    .toBe(false);
  expect.soft(screen.queryByTestId("composer-editor") !== null).toBe(false);
  expect.soft(task().store.getState().chatsAhead ?? []).toHaveLength(0);
}
function visible() {
  expect(rowsOnScreen()).toContain(rowId(NEWEST));
  expect(box()).toBeTruthy();
}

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

it("never holds the ordinary snapshot for Artifacts", async () => {
  const { stream } = await openSection(true, true);
  await send(stream);
  withheld();
  sayYes(stream, chat);
  await settleLegendList();
  visible();
});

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

it("releases the opening if the person hides the section while its page is pending", async () => {
  const { stream, section } = await openSection(true, true);
  await send(stream);
  withheld();
  section.unmount();
  await settleLegendList();
  visible();
});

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

it.each(["panel first", "tile first"] as const)(
  "does not accept a buffered opening on mount, %s",
  async (order) => {
    const lane = new FakeEpicIndexLane({ autoConnect: true, mode: "queued" });
    lane.upsert([entryOf("plan", { title: "Buffered plan" })]);
    const session = createArtifactIndexSession({
      epicId: EPIC_ID,
      streamClientFactory: indexStreamClientFactory(lane),
      schedule: queueMicrotask,
      now: () => 0,
    });
    index = session;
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
  expect(screen.getByTestId("artifacts-panel-skeleton")).toBeTruthy();
  expect(screen.queryByText("No artifacts yet.")).toBeNull();
  visible();
});
