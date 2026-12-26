import { useState, type ReactNode } from "react";
import type { EarlyMetaEpic } from "@traycer/protocol/host/epic/snapshot-meta";
import { CommGraphCanvas } from "@/components/epic-canvas/comm-graph/comm-graph-canvas";
import { CommGraphTileLayout } from "@/components/epic-canvas/comm-graph/comm-graph-layout";
import { CommGraphNotice } from "@/components/epic-canvas/comm-graph/comm-graph-notice";
import { CommGraphTransportBar } from "@/components/epic-canvas/comm-graph/comm-graph-transport-bar";
import { CommGraphViewModeToggle } from "@/components/epic-canvas/comm-graph/comm-graph-view-mode-toggle";
import { CommGraphOfficeCanvas } from "@/components/epic-canvas/comm-graph/office/comm-graph-office-canvas";
import { OfficeViewPicker } from "@/components/epic-canvas/comm-graph/office/office-view-picker";
import { readDesktopHorizontalWheelOwnership } from "@/components/layout/shell/desktop-history-gesture-ownership";
import { TabHostContext } from "@/components/epic-canvas/hooks/use-tab-host-id";
import { SnapshotLoadingProvider } from "@/components/epic-canvas/snapshots/snapshot-loading-context";
import { EpicViewTabContext } from "@/components/epic-canvas/view-tab-context";
import { heldFeedOf } from "@/lib/comm-graph/__tests__/held-feed-fixture";
import {
  numberedMessage,
  numberedMessages,
} from "@/lib/comm-graph/__tests__/numbered-message-fixture";
import type { CommGraphEvent } from "@/lib/comm-graph/comm-graph-events";
import type { CommGraphHeldState } from "@/lib/comm-graph/held-feed";
import type { CommGraphAgentNode } from "@/lib/comm-graph/comm-graph-model";
import { OFFICE_VIEWS } from "@/lib/comm-graph/office/views/office-view";
import {
  EpicSessionContext,
  handleHostIds,
} from "@/lib/registries/epic-session-registry";
import { ThemeProvider } from "@/providers/theme-provider";
import { DEFAULT_COMM_GRAPH_VIEW } from "@/stores/epics/canvas/tile-schema/comm-graph-tile";
import type { CommGraphTileCamera } from "@/stores/epics/canvas/types";
import { useCommGraphTimelineStore } from "@/stores/epics/comm-graph-timeline-store";
import { useSettingsStore } from "@/stores/settings/settings-store";
import { FixtureProviders } from "./chat-tree-fixture-providers";
import {
  createFixtureMessengerFactory,
  createFixtureRunnerHost,
  mountFixturePage,
  openFixtureSession,
} from "./chat-tree-fixture-session";
import { createPageQueryClient } from "./page-query-client";
import "@/lib/theme-applier";
import "@/index.css";

/**
 * THE NOTICE ON BOTH CANVASES, in real Chrome: the real `CommGraphNotice` of a
 * feed that failed, on the real office or, with `?mode=graph`, the real graph.
 * `?width=` and `?height=` set the size of the tile in pixels, `?font=` the
 * interface font size, and `?bar` adds the transport bar below the canvas.
 * `?view=mission-control` puts the office in that view, and `?messages` gives
 * the two agents messages to read, the newest a long one, and `?long-names`
 * gives the two names too long for a narrow row. A button outside the
 * tile takes Bot a off the canvas, the task keeping it; two more take the
 * position to before Bot a was there and back; and a text box is there. More
 * buttons ask for the messages around a time, and set the feed loading, failed
 * or held. `?retry-loads` has Try again set it loading. Two buttons set the
 * interface font size.
 *
 * `?names=pair` names a with 60 letters and b `Sam`, has the messages of
 * `?messages` go both ways, with a sender to scroll to in every other one, and
 * adds one whose receiver the task has no name for. `?names=long-pair` is that
 * with b's name long too, and the seventh message a long request that expects a
 * reply; `?names=wide-pair` is that with both names starting in the widest
 * letters. `?family=mono` sets a wide monospaced interface font of the
 * machine's.
 *
 * It also shows the camera the canvas last asked to keep, and which directions
 * the desktop shell would leave to the content at the last wheel.
 */

const EPIC_ID = "comm-graph-notice-epic";
const HOST_ID = "comm-graph-notice-host";

const META: EarlyMetaEpic = {
  epicLight: {
    id: EPIC_ID,
    title: "Notice Task",
    initialUserPrompt: "",
    ticketCount: 0,
    specCount: 0,
    storyCount: 0,
    reviewCount: 0,
    status: "open",
    createdAt: 0,
    updatedAt: 0,
    createdBy: "u",
    version: "1",
  },
  permissionRole: "editor",
  repos: [],
  workspaces: [],
  repoMapping: [],
  workspaceFolders: [],
  unresolvedRepos: [],
};

const session = openFixtureSession({
  epicId: EPIC_ID,
  userId: null,
  context: META,
});
handleHostIds.set(session, HOST_ID);

const query = new URLSearchParams(window.location.search);

// Two long names, and among the messages a request that expects a reply.
const isWidePair = query.get("names") === "wide-pair";
const isLongPair = query.get("names") === "long-pair" || isWidePair;
const isPair = query.get("names") === "pair" || isLongPair;

const B_OF_THE_PAIR = isLongPair
  ? "Infrastructure reviewer for the overnight settlement reconciliation"
  : "Sam";

function agentName(id: string): string {
  if (isWidePair) return `WWWW ${id === "a" ? "release" : "review"} WWWWWWWWWW`;
  if (isPair) {
    return id === "a"
      ? "Release coordinator for the quarterly ledger migration rolls"
      : B_OF_THE_PAIR;
  }
  // `?long-names` gives them names too long for a narrow row.
  if (query.has("long-names")) {
    return `Release ${id === "a" ? "coordinator" : "reviewer"}`;
  }
  return `Bot ${id}`;
}

const AGENTS: ReadonlyArray<CommGraphAgentNode> = ["a", "b"].map((id) => ({
  id,
  kind: "chat",
  name: agentName(id),
  hostId: HOST_ID,
  parentId: null,
  harnessId: null,
  model: null,
  archived: false,
  archivedAt: null,
  createdAt: 1,
}));
const AGENT_IDS: ReadonlySet<string> = new Set(AGENTS.map(({ id }) => id));

const mode = query.get("mode") === "graph" ? "graph" : "office";
const width = Number(query.get("width") ?? "800");
const height = Number(query.get("height") ?? "384");
const hasBar = query.has("bar");
const view =
  query.get("view") === "mission-control" ? "mission-control" : "floor";
const font = query.get("font");
if (font !== null) {
  useSettingsStore.getState().setUiFontSize(Number(font));
  // Set before the tile mounts, as the app has it by then: Chrome does not
  // measure a container again for a `rem` that changed before it was first
  // laid out.
  document.documentElement.style.fontSize = `${font}px`;
}

const LINES = Array.from(
  { length: 12 },
  (_unused, index) => `Line ${String(index + 1)} of the newest message.`,
);
function messagesOfThePair(): CommGraphEvent[] {
  const numbered = numberedMessages(1, 8).map((message) =>
    message.id === 8
      ? { ...message, messageText: LINES.join("\n\n") }
      : message,
  );
  if (!isPair) return numbered;
  const bothWays = numbered.map((message) =>
    message.id % 2 === 0
      ? { ...message, senderAgentId: "b", receiverAgentId: "a" }
      : message,
  );
  const messages = isLongPair
    ? bothWays.map((message) =>
        message.id === 7
          ? { ...message, expectReply: true, messageText: LINES.join("\n\n") }
          : message,
      )
    : bothWays;
  return [...messages, { ...numberedMessage(9), receiverAgentId: null }];
}

const MESSAGES = query.has("messages") ? messagesOfThePair() : [];

// The app ships no monospaced face, so one of the machine's stands for a wide
// interface font. The page fails to mount where it has none.
if (query.get("family") === "mono") {
  const face = new FontFace(
    "Wide Mono",
    'local("Menlo"), local("Menlo-Regular"), local("DejaVu Sans Mono"), local("Liberation Mono"), local("Courier New")',
  );
  document.fonts.add(await face.load());
  useSettingsStore.getState().setUiFontFamily("Wide Mono");
}

const queryClient = createPageQueryClient();
const runnerHost = createFixtureRunnerHost();
const messengerFactory = createFixtureMessengerFactory({
  requestIdPrefix: "comm-graph-notice",
  extra: {},
});
const noop = (): void => undefined;

function NoticeOnCanvas(): ReactNode {
  const [retries, setRetries] = useState(0);
  const [camera, setCamera] = useState<CommGraphTileCamera | null>(null);
  const [swipe, setSwipe] = useState("");
  const [hasLeft, setHasLeft] = useState(false);
  const [isBefore, setIsBefore] = useState(false);
  const [feedState, setFeedState] = useState<CommGraphHeldState>("failed");
  const held = heldFeedOf({
    events: numberedMessages(1, 8),
    older: "more",
    newer: "more",
    state: feedState,
    retry: () => {
      setRetries((count) => count + 1);
      if (query.has("retry-loads")) setFeedState("loading");
    },
  });
  const canvasProps = {
    epicId: EPIC_ID,
    tileInstanceId: "comm-graph-notice-tile",
    agents: hasLeft ? AGENTS.filter(({ id }) => id !== "a") : AGENTS,
    epicAgents: AGENTS,
    // Before Bot a was there, it is not shown and has sent nothing.
    agentIds: isBefore ? new Set(["b"]) : AGENT_IDS,
    placedEvents: MESSAGES,
    asOfEvents: isBefore ? [] : MESSAGES,
    events: isBefore ? [] : MESSAGES,
    hosts: [],
    initialHistoryCaughtUp: true,
    position: isBefore ? { timestamp: 0, hostId: HOST_ID, id: 0 } : null,
    playing: false,
    pulse: null,
    pulseKey: null,
    modeToggle: <CommGraphViewModeToggle mode={mode} onModeChange={noop} />,
    notice: <CommGraphNotice epicId={EPIC_ID} held={held} />,
    view: { ...DEFAULT_COMM_GRAPH_VIEW, mode },
    onCameraChange: setCamera,
    canOpenAgentForEvent: () => true,
    canJump: () => false,
    onJump: noop,
    // Every other message of the pair has its sender's link scroll to it.
    canJumpToSender: (event: CommGraphEvent) => isPair && event.id % 2 === 1,
    onJumpToSender: noop,
    canJumpToCreated: () => false,
    onJumpToCreated: noop,
    onOpenAgent: noop,
  } as const;
  return (
    <>
      <div
        data-testid="tile"
        style={{ height, width }}
        // What the desktop shell reads of a swipe where it starts.
        onWheelCapture={(event) =>
          setSwipe(
            JSON.stringify(readDesktopHorizontalWheelOwnership(event.target)),
          )
        }
      >
        <CommGraphTileLayout
          bar={
            hasBar ? (
              <CommGraphTransportBar epicId={EPIC_ID} held={held} />
            ) : null
          }
        >
          {mode === "graph" ? (
            <CommGraphCanvas {...canvasProps} />
          ) : (
            <CommGraphOfficeCanvas
              {...canvasProps}
              officeView={OFFICE_VIEWS[view]}
              ready
              onRegisterFlush={noop}
              viewPicker={<OfficeViewPicker choice={view} onChoose={noop} />}
            />
          )}
        </CommGraphTileLayout>
      </div>
      {[16, 20].map((size) => (
        <button
          key={size}
          type="button"
          onClick={() => useSettingsStore.getState().setUiFontSize(size)}
        >
          Use a {size}px font
        </button>
      ))}
      <button type="button" onClick={() => setHasLeft(true)}>
        Take Bot a off the canvas
      </button>
      <button type="button" onClick={() => setIsBefore(true)}>
        Go to before Bot a
      </button>
      <button type="button" onClick={() => setIsBefore(false)}>
        Return to live
      </button>
      <input aria-label="Outside the tile" />
      <button
        type="button"
        onClick={() =>
          useCommGraphTimelineStore
            .getState()
            .setCursor(EPIC_ID, { timestamp: 0, hostId: HOST_ID, id: 0 })
        }
      >
        Ask for messages around a time
      </button>
      <button type="button" onClick={() => setFeedState("loading")}>
        Start loading
      </button>
      <button type="button" onClick={() => setFeedState("failed")}>
        Fail to load
      </button>
      <button
        type="button"
        onClick={() => {
          useCommGraphTimelineStore.getState().setCursor(EPIC_ID, null);
          setFeedState("ready");
        }}
      >
        Hold the messages
      </button>
      <output aria-label="Retries">{retries}</output>
      <output aria-label="Camera">{JSON.stringify(camera)}</output>
      <output aria-label="Swipe ownership">{swipe}</output>
    </>
  );
}

export function CommGraphNoticeFixture(): ReactNode {
  return (
    <FixtureProviders
      queryClient={queryClient}
      runnerHost={runnerHost}
      messengerFactory={messengerFactory}
    >
      <ThemeProvider>
        <EpicSessionContext value={session}>
          <SnapshotLoadingProvider
            value={{ snapshotLoaded: true, snapshotFetchError: null }}
          >
            <EpicViewTabContext value="comm-graph-notice-tab">
              <TabHostContext value={HOST_ID}>
                <NoticeOnCanvas />
              </TabHostContext>
            </EpicViewTabContext>
          </SnapshotLoadingProvider>
        </EpicSessionContext>
      </ThemeProvider>
    </FixtureProviders>
  );
}

mountFixturePage(() => <CommGraphNoticeFixture />);
