import { useMemo, useState, type ReactNode } from "react";
import { MockRunnerHost } from "@traycer-clients/shared/host-client/mock/mock-runner-host";
import { recordNegotiatedHostMethods } from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import type { EarlyMetaEpic } from "@traycer/protocol/host/epic/snapshot-meta";
import { CommGraphCanvas } from "@/components/epic-canvas/comm-graph/comm-graph-canvas";
import { CommGraphOfficeCanvas } from "@/components/epic-canvas/comm-graph/office/comm-graph-office-canvas";
import {
  useCommGraphAgents,
  useCommGraphKnownAgents,
} from "@/components/epic-canvas/comm-graph/use-comm-graph-agents";
import { useCommGraphJump } from "@/components/epic-canvas/comm-graph/use-comm-graph-jump";
import {
  useCommGraphPictureRows,
  useCommGraphTimelineProjection,
} from "@/components/epic-canvas/comm-graph/use-comm-graph-timeline";
import { TabHostContext } from "@/components/epic-canvas/hooks/use-tab-host-id";
import { SnapshotLoadingProvider } from "@/components/epic-canvas/snapshots/snapshot-loading-context";
import { EpicViewTabContext } from "@/components/epic-canvas/view-tab-context";
import { chatProjection } from "@/components/layout/tabs/side-strip/__tests__/warm-epic-fixture";
import type { CommGraphEvent } from "@/lib/comm-graph/comm-graph-events";
import {
  commGraphMessageOf,
  heldChatsOf,
  heldFeedOf,
  stretchCardOf,
} from "@/lib/comm-graph/__tests__/held-feed-fixture";
import { OFFICE_VIEWS } from "@/lib/comm-graph/office/views/office-view";
import {
  EpicSessionContext,
  handleHostIds,
} from "@/lib/registries/epic-session-registry";
import { ThemeProvider } from "@/providers/theme-provider";
import { useAuthStore } from "@/stores/auth/auth-store";
import { DEFAULT_COMM_GRAPH_VIEW } from "@/stores/epics/canvas/tile-schema/comm-graph-tile";
import type { OpenedStoreForTest } from "@/stores/epics/open-epic/test-support/open-store-for-test";
import { FixtureProviders } from "./chat-tree-fixture-providers";
import {
  createFixtureMessengerFactory,
  mountFixturePage,
  openFixtureSession,
} from "./chat-tree-fixture-session";
import { FIXTURE_ORGANIZATION_OWNER_ID } from "./organization-seed";
import { createPageQueryClient } from "./page-query-client";
import { ViewerContext } from "./viewer-context";
import "@/lib/theme-applier";
import "@/index.css";

/**
 * AGENTS KNOWN ONLY BY THEIR CARDS, in real Chrome: the graph and the office,
 * composed as the comm graph tile composes them, over a hand-made held feed of
 * a task whose chat list holds the bots "Lead" and "Reviewer".
 *
 * `?feed=` picks the messages: `worker` (a worker known only by its card),
 * `peer` (messages to another task), `long` (a long history), `strangers`
 * (messages between nobody of this task) or `none`. `?older=more` says older
 * messages exist. `?view=office` draws the office, in the view `?office=`
 * names. `?list=none` empties the chat list. One button takes the worker's
 * messages out of the feed, the other brings new ones.
 */

const EPIC_ID = "comm-graph-card-agents-epic";
const HOST_ID = "comm-graph-card-agents-host";
// The person `ViewerContext` signs in, who chats are asked about as.
const VIEWER_ID = FIXTURE_ORGANIZATION_OWNER_ID;
const LEAD_ID = "lead";
const REVIEWER_ID = "reviewer";
const WORKER_ID = "card-worker";
const LONG_ROWS = 130;

const META: EarlyMetaEpic = {
  epicLight: {
    id: EPIC_ID,
    title: "Card Agents Task",
    initialUserPrompt: "",
    ticketCount: 0,
    specCount: 0,
    storyCount: 0,
    reviewCount: 0,
    status: "open",
    createdAt: 0,
    updatedAt: 0,
    createdBy: VIEWER_ID,
    version: "1",
  },
  permissionRole: "editor",
  repos: [],
  workspaces: [],
  repoMapping: [],
  workspaceFolders: [],
  unresolvedRepos: [],
};

const SESSION: OpenedStoreForTest = openFixtureSession({
  epicId: EPIC_ID,
  userId: VIEWER_ID,
  context: META,
});
handleHostIds.set(SESSION, HOST_ID);

const QUERY = new URLSearchParams(window.location.search);

const LISTED = [
  chatProjection(LEAD_ID, {
    title: "Lead",
    hostId: HOST_ID,
    userId: VIEWER_ID,
    chatKind: "bot",
    createdAt: 1,
  }),
  chatProjection(REVIEWER_ID, {
    title: "Reviewer",
    hostId: HOST_ID,
    userId: VIEWER_ID,
    chatKind: "bot",
    createdAt: 2,
  }),
];
const CHATS = QUERY.get("list") === "none" ? [] : LISTED;

SESSION.store.setState({
  hostTransportStatus: "open",
  snapshotLoaded: true,
  chats: {
    allIds: CHATS.map((chat) => chat.id),
    byId: Object.fromEntries(CHATS.map((chat) => [chat.id, chat])),
  },
});

const HELD_CHATS = heldChatsOf(
  EPIC_ID,
  [
    stretchCardOf({
      chatId: WORKER_ID,
      taskId: EPIC_ID,
      title: "Card worker",
      kind: "agent",
      parentChatId: LEAD_ID,
      hostId: HOST_ID,
      ownerUserId: VIEWER_ID,
      createdAt: 3,
    }),
  ],
  // No message says which of its ends is in the other task.
  () => null,
);

function message(
  id: number,
  senderAgentId: string,
  receiverAgentId: string,
  peerEpicId: string | null,
): CommGraphEvent {
  return commGraphMessageOf({
    id,
    hostId: HOST_ID,
    senderAgentId,
    receiverAgentId,
    peerEpicId,
    messageText: `Row ${String(id)}. The notes say what changes.`,
  });
}

const FEEDS: ReadonlyMap<string, ReadonlyArray<CommGraphEvent>> = new Map([
  // No message names "Reviewer".
  [
    "worker",
    [
      message(1, LEAD_ID, WORKER_ID, null),
      message(2, WORKER_ID, LEAD_ID, null),
    ],
  ],
  [
    "peer",
    [
      message(1, LEAD_ID, WORKER_ID, null),
      // Neither other end is a chat this task knows.
      message(2, LEAD_ID, "far-agent", "aaaaaaaa-other-task"),
      message(3, WORKER_ID, "far-helper", "bbbbbbbb-other-task"),
    ],
  ],
  [
    "long",
    Array.from({ length: LONG_ROWS }, (_unused, index) =>
      message(index + 1, LEAD_ID, REVIEWER_ID, null),
    ),
  ],
  ["strangers", [message(1, "stranger", "another-stranger", null)]],
  ["none", []],
]);

const OFFICE = QUERY.get("view") === "office";
const OFFICE_VIEW =
  Object.values(OFFICE_VIEWS).find((view) => view.id === QUERY.get("office")) ??
  OFFICE_VIEWS.floor;
const OLDER = QUERY.get("older") === "more" ? "more" : "end";

const runnerHost = new MockRunnerHost({
  signInUrl: "http://127.0.0.1:9/sign-in",
  authnBaseUrl: "http://127.0.0.1:9",
  localHost: {
    hostId: HOST_ID,
    websocketUrl: "ws://127.0.0.1:9/rpc",
    version: "2.0.0",
    pid: 4343,
    systemHostName: "comm-graph-card-agents",
    displayName: "comm-graph-card-agents",
    availability: "available",
  },
  hosts: [],
  workspaceFolderPickerPaths: undefined,
  hasLocalHost: undefined,
  traycerCli: undefined,
});

const messengerFactory = createFixtureMessengerFactory({
  requestIdPrefix: "comm-graph-card-agents",
  extra: {
    "epic.getChatRunSettingsBatch": (params) => ({
      entries: params.chatIds.map((chatId) => ({
        chatId,
        settings: {
          ultracode: false,
          harnessId: "claude",
          model: "claude-haiku-4-5",
          permissionMode: "full_access",
          reasoningEffort: null,
          serviceTier: null,
          agentMode: "regular",
          profileId: null,
        },
      })),
    }),
  },
});

useAuthStore.setState({
  contextMetadata: { userId: VIEWER_ID, username: VIEWER_ID },
});
recordNegotiatedHostMethods(HOST_ID, [
  "epic.getChatRunSettings",
  "epic.getChatRunSettingsBatch",
]);
const queryClient = createPageQueryClient();
const noop = (): void => undefined;

function Graph(props: {
  readonly events: ReadonlyArray<CommGraphEvent>;
}): ReactNode {
  const { events } = props;
  const held = useMemo(
    () => heldFeedOf({ ...HELD_CHATS, events, older: OLDER }),
    [events],
  );
  const listed = useCommGraphAgents();
  const rows = useCommGraphPictureRows(held);
  const known = useCommGraphKnownAgents(listed, held, {
    placedEvents: rows.placedEvents,
    readsModels: OFFICE,
  });
  const projection = useCommGraphTimelineProjection(EPIC_ID, held, rows, {
    nodes: known.placeableNodes,
    namedOnlyIds: known.namedOnlyIds,
    foreignEndOf: known.foreignEndOf,
  });
  const jump = useCommGraphJump(EPIC_ID, known.nodes, rows.asOfEvents);
  const canvasProps = {
    epicId: EPIC_ID,
    tileInstanceId: "comm-graph-card-agents-tile",
    epicAgents: known.nodes,
    agents: projection.placedAgents,
    agentIds: projection.visibleAgentIds,
    events: rows.drawnEvents,
    placedEvents: rows.placedEvents,
    asOfEvents: rows.asOfEvents,
    foreignEndOf: known.foreignEndOf,
    held,
    hosts: held.hosts,
    position: held.position,
    initialHistoryCaughtUp: held.opened,
    playing: projection.playing,
    pulse: projection.pulse,
    pulseKey: projection.pulseEventKey,
    modeToggle: null,
    notice: null,
    view: DEFAULT_COMM_GRAPH_VIEW,
    onCameraChange: noop,
    canOpenAgentForEvent: jump.canOpenAgentForEvent,
    canJump: jump.canJump,
    onJump: jump.jump,
    canJumpToSender: jump.canJumpToSender,
    onJumpToSender: jump.jumpToSender,
    canJumpToCreated: jump.canJumpToCreated,
    onJumpToCreated: jump.jumpToCreated,
    onOpenAgent: jump.openAgent,
  };
  return OFFICE ? (
    <CommGraphOfficeCanvas
      {...canvasProps}
      view={{ ...DEFAULT_COMM_GRAPH_VIEW, mode: "office" }}
      officeView={OFFICE_VIEW}
      ready={projection.placedAgents.length > 0}
      onRegisterFlush={noop}
      viewPicker={null}
    />
  ) : (
    <CommGraphCanvas {...canvasProps} />
  );
}

export function CommGraphCardAgentsFixture(): ReactNode {
  const [events, setEvents] = useState(
    () => FEEDS.get(QUERY.get("feed") ?? "worker") ?? [],
  );
  return (
    <FixtureProviders
      queryClient={queryClient}
      runnerHost={runnerHost}
      messengerFactory={messengerFactory}
    >
      <ViewerContext>
        <ThemeProvider>
          <EpicSessionContext value={SESSION}>
            <SnapshotLoadingProvider
              value={{ snapshotLoaded: true, snapshotFetchError: null }}
            >
              <EpicViewTabContext value="comm-graph-card-agents-tab">
                <TabHostContext value={HOST_ID}>
                  <div className="flex h-safe-dvh w-full flex-col bg-background text-foreground">
                    <button
                      type="button"
                      className="self-start px-2"
                      onClick={() =>
                        setEvents((now) =>
                          now.filter(
                            (event) =>
                              event.senderAgentId !== WORKER_ID &&
                              event.receiverAgentId !== WORKER_ID,
                          ),
                        )
                      }
                    >
                      Drop the worker's messages
                    </button>
                    <button
                      type="button"
                      className="self-start px-2"
                      onClick={() =>
                        setEvents((now) => [
                          ...now,
                          message(now.length + 1, LEAD_ID, WORKER_ID, null),
                        ])
                      }
                    >
                      Bring the worker's messages
                    </button>
                    <div className="min-h-0 min-w-0 flex-1">
                      <Graph events={events} />
                    </div>
                  </div>
                </TabHostContext>
              </EpicViewTabContext>
            </SnapshotLoadingProvider>
          </EpicSessionContext>
        </ThemeProvider>
      </ViewerContext>
    </FixtureProviders>
  );
}

mountFixturePage(() => <CommGraphCardAgentsFixture />);
