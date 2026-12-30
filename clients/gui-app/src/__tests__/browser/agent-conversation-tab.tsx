import {
  publishEnvironmentArmScope,
  useEnvironmentGraphFeeds,
} from "@/hooks/environment/use-environment-arms";
import { useAgentConversationFocus } from "@/components/agent-conversation/agent-conversation-focus";
import {
  useEffect,
  useLayoutEffect,
  useMemo,
  useReducer,
  useState,
  type Dispatch,
  type ReactNode,
} from "react";
import type { EarlyMetaEpic } from "@traycer/protocol/host/epic/snapshot-meta";
import { useHostBinding, type HostRpcRegistry } from "@/lib/host";
import { createRendererContextFixture } from "@traycer-clients/shared/test-fixtures/request-context";
import { useTabsStore } from "@/stores/tabs/store";
import type {
  RequestOfMethod,
  ResponseOfMethod,
} from "@traycer-clients/shared/host-transport/host-messenger";
import { agentConversation } from "@/components/agent-conversation/agent-conversation-rows";
import {
  AgentConversationTile,
  AgentConversationView,
  PairConversationView,
} from "@/components/agent-conversation/agent-conversation-tile";
import { CourierChatScopeContext } from "@/components/courier/courier-chat-scope";
import { CourierBotExchangeLine } from "@/components/courier/courier-bot-exchange-line";
import { __setCommGraphCloudSubscriptionOpenerForTests } from "@/lib/comm-graph/comm-graph-opener-override";
import { flushChatTabViewportHandoff } from "@/stores/chats/chat-tab-viewport-handoff";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { isAgentConversationTileRef } from "@/stores/epics/canvas/types";
import { TabHostContext } from "@/components/epic-canvas/hooks/use-tab-host-id";
import { EpicViewTabContext } from "@/components/epic-canvas/view-tab-context";
import { TileMinimapScope } from "@/components/epic-canvas/tile-minimap/tile-minimap-scope";
import { chatProjection } from "@/components/layout/tabs/side-strip/__tests__/warm-epic-fixture";
import type { CommGraphEvent } from "@/lib/comm-graph/comm-graph-events";
import { personFeedReads } from "@/lib/comm-graph/comm-graph-feed-reads";
import {
  EpicSessionContext,
  handleHostIds,
} from "@/lib/registries/epic-session-registry";
import { makeAgentConversationTileRef } from "@/stores/epics/canvas/tile-schema/agent-conversation-tile";
import { cn } from "@/lib/utils";
import { useSettingsStore } from "@/stores/settings/settings-store";
import { FixtureProviders } from "./chat-tree-fixture-providers";
import {
  createFixtureSessionHostClient,
  createFixtureMessengerFactory,
  createFixtureRunnerHost,
  mountFixturePage,
  openFixtureSession,
} from "./chat-tree-fixture-session";
import {
  conversationFeeds,
  conversationList,
  openedFeeds,
  type ConversationTeams,
} from "@/components/agent-conversation/conversation-feeds";
import {
  usePairConversation,
  type PairReaders,
} from "@/components/agent-conversation/use-pair-conversation";
import {
  conversationSource,
  openedConversation,
  type ConversationAction,
  type PairState,
} from "@/components/agent-conversation/conversation-source";
import "@/lib/theme-applier";
import "@/index.css";
import "@/components/layout/shell/mobile-shell-touch-targets.css";
import { createPageQueryClient } from "./page-query-client";

declare global {
  interface Window {
    __pairPageReleaseOlder?: () => void;
    __pairPageRequests?: ReadonlyArray<PairRequest["before"]>;
    __pairPageSelect?: (selected: boolean) => void;
    __pairPageTeamJoins?: () => void;
    __linkedPairRequests?: ReadonlyArray<PairRequest>;
    __releaseLinkedPairPage?: () => void;
    __appendLinkedPairMessage?: () => void;
    __resumeLinkedDirectory?: () => void;
    __releaseLinkedRestore?: () => void;
  }
}

/**
 * THE TAB OF A CONVERSATION BETWEEN TWO BOTS, in real Chrome: the real
 * `AgentConversationView` over messages two bots of an open task sent each
 * other, as the task's communication log holds them, yesterday and today, one
 * with a code block and one from a thread of the other bot. `?theme=light` or
 * `dark`; `?pair` draws the tab's real paged view, whose older reads wait to be
 * released, can put the tab behind another one, which hides it as
 * `TabGroupView` does, and can have a team's messages come in.
 */

const EPIC_ID = "agent-conversation-epic";
const HOST_ID = "agent-conversation-host";
const PARAMS = new URLSearchParams(window.location.search);
const LINK = PARAMS.has("link");
const RECEIVED_LINK = PARAMS.get("link") === "received";
const VIEW_TAB_ID = LINK
  ? useEpicCanvasStore.getState().openEpicTab(EPIC_ID, "Task")
  : "agent-conversation-tab";

const LEAD_ID = "conversation-lead";
const CHANGELOG_ID = "conversation-changelog";
const CHANGELOG_THREAD_ID = "conversation-changelog-thread";

const TODAY = new Date().setHours(10, 0, 0, 0);
const YESTERDAY = TODAY - 24 * 60 * 60_000;
const MINUTE = 60_000;

let nextEventId = 1;

function message(
  from: string,
  to: string,
  at: number,
  text: string,
): CommGraphEvent {
  const id = nextEventId;
  nextEventId += 1;
  return {
    hostId: HOST_ID,
    id,
    kind: "a2a_message",
    timestamp: at,
    senderAgentId: from,
    receiverAgentId: to,
    responseId: null,
    inReplyTo: null,
    expectReply: false,
    messageText: text,
    noticeReason: null,
    originKind: "gui_message",
    originChatId: to,
    originRefId: `received-${String(id)}`,
    peerEpicId: null,
  };
}

const EVENTS: ReadonlyArray<CommGraphEvent> = [
  message(
    LEAD_ID,
    CHANGELOG_ID,
    YESTERDAY + 12 * 60 * MINUTE,
    "Please collect every change merged since the last release, grouped by package, and leave out the ones that only touch tests.",
  ),
  message(
    CHANGELOG_ID,
    LEAD_ID,
    YESTERDAY + 12 * 60 * MINUTE + 4 * MINUTE,
    "Done. Twelve changes across three packages; two only touch tests.",
  ),
  message(
    LEAD_ID,
    CHANGELOG_ID,
    TODAY,
    "Mark these entries as breaking:\n\n```\napi 2.0.0\ncli 1.4.0\n```\n\nKeep the others as they are.",
  ),
  message(
    CHANGELOG_THREAD_ID,
    LEAD_ID,
    TODAY + 3 * MINUTE,
    "Marked. The notes say what changes for each.",
  ),
];

function makeMeta(): EarlyMetaEpic {
  return {
    epicLight: {
      id: EPIC_ID,
      title: "Task",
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
}

const SESSION = openFixtureSession({
  epicId: EPIC_ID,
  userId: null,
  context: makeMeta(),
});
handleHostIds.set(SESSION, HOST_ID);

const CHATS = [
  chatProjection(LEAD_ID, {
    title: "Launch lead",
    hostId: HOST_ID,
    chatKind: "bot",
    createdAt: 1,
    updatedAt: 1,
  }),
  chatProjection(CHANGELOG_ID, {
    title: "Changelog bot",
    hostId: HOST_ID,
    chatKind: "bot",
    createdAt: 1,
    updatedAt: 1,
  }),
  chatProjection(CHANGELOG_THREAD_ID, {
    title: "Feed history",
    hostId: HOST_ID,
    chatKind: "thread",
    threadOf: CHANGELOG_ID,
    createdAt: 1,
    updatedAt: 1,
  }),
];

SESSION.store.setState({
  chats: {
    allIds: CHATS.map((chat) => chat.id),
    byId: Object.fromEntries(CHATS.map((chat) => [chat.id, chat])),
  },
  snapshotLoaded: true,
  chatRetractions: {},
});

useSettingsStore
  .getState()
  .setTheme(PARAMS.get("theme") === "light" ? "light" : "dark");

const NODE = makeAgentConversationTileRef({
  epicId: EPIC_ID,
  fromChatId: LEAD_ID,
  toChatId: CHANGELOG_ID,
  name: "Launch lead ⇄ Changelog bot",
});

const CONVERSATION = agentConversation(
  EVENTS,
  {
    a: new Set([LEAD_ID]),
    b: new Set([CHANGELOG_ID, CHANGELOG_THREAD_ID]),
  },
  null,
);

const LANDING = {
  request: null,
  pending: false,
  settled: () => undefined,
  readerMoved: () => undefined,
};
const ALL_READ = {
  loading: false,
  onTopMessageChange: () => undefined,
};
const SIDES = {
  a: new Set([LEAD_ID]),
  b: new Set([CHANGELOG_ID, CHANGELOG_THREAD_ID]),
};
const queryClient = createPageQueryClient();
const PAIR_METHOD = "host.communicationGraph.readPairPage";
type PairRequest = RequestOfMethod<HostRpcRegistry, typeof PAIR_METHOD>;
type PairResponse = ResponseOfMethod<HostRpcRegistry, typeof PAIR_METHOD>;
type PairEvent = Extract<PairResponse, { result: "page" }>["events"][number];
const pairPageRequests: Array<PairRequest["before"]> = [];

function pairWireEvent(index: number): PairEvent {
  const fromThread = RECEIVED_LINK && index === 32;
  let from = index % 2 === 0 ? LEAD_ID : CHANGELOG_ID;
  if (fromThread) from = CHANGELOG_THREAD_ID;
  const to = fromThread || index % 2 !== 0 ? LEAD_ID : CHANGELOG_ID;
  return {
    eventId: `018f2e34-1234-7abc-8def-${String(index).padStart(12, "0")}`,
    originHostId: HOST_ID,
    originSequence: index,
    ingestVersion: index,
    kind: "a2a_message",
    capturedAt: TODAY + index * 1_000,
    senderAgentId: from,
    receiverAgentId: to,
    responseId: null,
    inReplyTo: null,
    expectReply: false,
    messageText: `Pair browser row ${String(index)}`,
    noticeReason: null,
    originKind: "gui_message",
    originChatId: to,
    originRefId: `pair-receipt-${String(index)}`,
    peerEpicId: null,
    historicalUpload: false,
  };
}

const pairBrowserClient = createFixtureSessionHostClient({
  queryClient,
  requestId: (() => {
    let requestId = 0;
    return () => `pair-browser-${String(++requestId)}`;
  })(),
  bearerToken: "pair-browser",
  handlers: {
    [PAIR_METHOD]: (request: PairRequest): Promise<PairResponse> => {
      pairPageRequests.push(request.before);
      if (request.before === null) {
        return Promise.resolve({
          result: "page",
          events: Array.from({ length: 50 }, (_, index) =>
            pairWireEvent(51 + index),
          ),
          next: {
            capturedAt: TODAY + 51 * 1_000,
            eventId: "018f2e34-1234-7abc-8def-000000000051",
          },
          newer: null,
          anchor: null,
          resumeCursor: {
            ingestVersion: 100,
            eventId: "018f2e34-1234-7abc-8def-000000000100",
          },
        });
      }
      return new Promise<PairResponse>((resolve) => {
        window.__pairPageReleaseOlder = () => {
          resolve({
            result: "page",
            events: Array.from({ length: 50 }, (_, index) =>
              pairWireEvent(index + 1),
            ),
            next: null,
            newer: null,
            anchor: null,
            resumeCursor: null,
          });
        };
      });
    },
  },
});
const runnerHost = createFixtureRunnerHost();
const linkedPairRequests: PairRequest[] = [];
let holdLinkedHead = PARAMS.has("hold-head");
if (LINK) {
  publishEnvironmentArmScope(null, "ready", false);
  window.__linkedPairRequests = linkedPairRequests;
  useTabsStore.getState().ensurePresent({ kind: "epic", id: VIEW_TAB_ID });
  const userId = "conversation-fixture-viewer";
  useAuthStore
    .getState()
    .setSignedIn(
      { userId, userName: "Viewer", email: "viewer@example.com" },
      { userId, username: "Viewer" },
      [],
    );
  runnerHost.setLocalHost({
    hostId: HOST_ID,
    websocketUrl: "ws://127.0.0.1:9/local",
    version: "2.0.0",
    pid: 1,
    systemHostName: "fixture",
    displayName: "fixture",
    availability: "available",
  });
  __setCommGraphCloudSubscriptionOpenerForTests((request) => {
    window.__appendLinkedPairMessage = () =>
      request.handlers.onEvent({
        ...pairWireEvent(110),
        ingestVersion: 501,
      });
    return {
      close: () => {
        delete window.__appendLinkedPairMessage;
      },
    };
  });
}

function browserPosition(index: number): NonNullable<PairRequest["before"]> {
  const { capturedAt, eventId } = pairWireEvent(index);
  return { capturedAt, eventId };
}

function linkedPairPage(
  request: PairRequest,
): PairResponse | Promise<PairResponse> {
  linkedPairRequests.push(request);
  const look = request.around;
  if (look?.kind === "receipt" && look.messageId !== "pair-receipt-32") {
    return { result: "not-found" };
  }
  const live = Boolean(request.after);
  const before =
    request.before === null ? null : Number(request.before.eventId.slice(-12));
  const page = linkedPage(look ?? null, before);
  return live ? linkedNewerPage(page) : linkedHistoryPage(page, look, before);
}

function linkedHistoryPage(
  page: Extract<PairResponse, { result: "page" }>,
  look: PairRequest["around"],
  before: number | null,
): PairResponse | Promise<PairResponse> {
  if (before === 10 && PARAMS.has("fail-older-edge"))
    return Promise.reject(new Error("The fixture's older edge read failed"));
  const heldHead = holdLinkedHead && !look && before === null;
  const heldOlder = before === 60 && PARAMS.has("hold-older");
  const heldRestore = look?.kind === "position" && PARAMS.has("hold-restore");
  if (heldRestore) return holdLinkedPage(page, "__releaseLinkedRestore");
  if (!heldHead && !heldOlder) return page;
  if (heldHead) holdLinkedHead = false;
  return holdLinkedPage(page, "__releaseLinkedPairPage");
}

function linkedNewerPage(
  page: Extract<PairResponse, { result: "page" }>,
): PairResponse | Promise<PairResponse> {
  if (PARAMS.has("fail-edge"))
    return Promise.reject(new Error("The fixture's edge read failed"));
  if (PARAMS.has("unserved-edge"))
    return { result: "unavailable", reason: "server-unsupported" };
  return holdLinkedPage({ ...page, next: null }, "__releaseLinkedPairPage");
}

function holdLinkedPage(
  result: PairResponse,
  release: "__releaseLinkedRestore" | "__releaseLinkedPairPage",
): Promise<PairResponse> {
  return new Promise((resolve) => {
    window[release] = () => {
      delete window[release];
      resolve(result);
    };
  });
}

function linkedPage(
  look: NonNullable<PairRequest["around"]> | null,
  before: number | null,
): Extract<PairResponse, { result: "page" }> {
  const anchorIndex =
    look?.kind === "position"
      ? Number(look.eventId.slice(-12))
      : Number(look?.messageId.slice(13) ?? 32);
  const anchored = look !== null && anchorIndex < 60;
  const openingStart = anchored ? 10 : 60;
  const start = before === null ? openingStart : Math.max(1, before - 50);
  return {
    result: "page",
    events: Array.from(
      { length: before === null ? 50 : before - start },
      (_, index) => pairWireEvent(start + index),
    ),
    anchor: look ? browserPosition(anchorIndex) : null,
    newer: anchored ? browserPosition(59) : null,
    next: start === 1 ? null : browserPosition(start),
    resumeCursor: { ingestVersion: 500, eventId: browserPosition(500).eventId },
  };
}

const messengerFactory = createFixtureMessengerFactory({
  requestIdPrefix: "agent-conversation-tab",
  extra: LINK ? { [PAIR_METHOD]: linkedPairPage } : {},
});

export function AgentConversationTabFixture(): ReactNode {
  return (
    <FixtureProviders
      queryClient={queryClient}
      runnerHost={runnerHost}
      messengerFactory={messengerFactory}
    >
      <EpicSessionContext value={SESSION}>
        <EpicViewTabContext value={VIEW_TAB_ID}>
          <TabHostContext value={HOST_ID}>
            <div className="flex h-safe-dvh w-full flex-col">
              <TileMinimapScope tileInstanceId={NODE.instanceId}>
                {fixtureContent()}
              </TileMinimapScope>
            </div>
          </TabHostContext>
        </EpicViewTabContext>
      </EpicSessionContext>
    </FixtureProviders>
  );
}

function fixtureContent(): ReactNode {
  if (LINK) return <LinkedConversationFixture />;
  if (PARAMS.has("pair")) return <PairConversationBrowserFixture />;
  return (
    <AgentConversationView
      node={NODE}
      tileId={NODE.instanceId}
      active
      visible
      conversation={CONVERSATION}
      history="complete"
      landing={LANDING}
      older={ALL_READ}
      retry={null}
    />
  );
}

function LinkedConversationFixture(): ReactNode {
  const [mount, setMount] = useState(0);
  const binding = useHostBinding();
  useLayoutEffect(() => {
    binding?.hostClient.setRequestContext(
      createRendererContextFixture({
        bearerToken: "conversation-fixture-token",
      }),
    );
  }, [binding]);
  const canvas = useEpicCanvasStore(
    (state) => state.canvasByTabId[VIEW_TAB_ID],
  );
  const tile = Object.values(canvas?.tilesByInstanceId ?? {}).find(
    (candidate) =>
      candidate !== undefined && isAgentConversationTileRef(candidate),
  );
  if (tile !== undefined && isAgentConversationTileRef(tile)) {
    return (
      <>
        <button
          type="button"
          onClick={() => {
            flushChatTabViewportHandoff([tile.instanceId]);
            if (PARAMS.has("hold-directory")) {
              publishEnvironmentArmScope(null, "ready", true);
              window.__resumeLinkedDirectory = () =>
                publishEnvironmentArmScope(null, "ready", false);
            }
            setMount((id) => id + 1);
          }}
        >
          Reopen conversation
        </button>
        {PARAMS.has("hold-head") ? (
          <button type="button" onClick={addFixtureThread}>
            Add a conversation thread
          </button>
        ) : null}
        {PARAMS.has("second-link") ? (
          <button
            type="button"
            onClick={() =>
              useAgentConversationFocus.getState().focus(
                tile.id,
                PARAMS.has("legacy-link")
                  ? "pair-receipt-70"
                  : {
                      kind: "receipt",
                      senderAgentId: LEAD_ID,
                      receiverAgentId: CHANGELOG_ID,
                      messageId: "pair-receipt-70",
                    },
              )
            }
          >
            Open another old message
          </button>
        ) : null}
        <AgentConversationTile
          key={mount}
          node={tile}
          paneId="fixture"
          isActive
          viewTabId={VIEW_TAB_ID}
        />
        {PARAMS.has("hold-directory") && mount > 0 ? (
          <LinkedDirectoryStatus key={mount} />
        ) : null}
      </>
    );
  }
  return (
    <CourierChatScopeContext
      value={{
        taskId: EPIC_ID,
        chatId: LEAD_ID,
        hostId: HOST_ID,
        botChatId: LEAD_ID,
        botName: "Launch lead",
        botTitle: "Launch lead",
        canCreateThread: false,
      }}
    >
      <CourierBotExchangeLine
        findUnitId="old-message"
        exchange={{
          direction: RECEIVED_LINK ? "received" : "sent",
          peers: [CHANGELOG_ID],
          messages: 1,
          failed: 0,
          failedPeers: [],
          messageId: "pair-receipt-32",
          receiptPeer: RECEIVED_LINK
            ? { agentId: CHANGELOG_THREAD_ID, direction: "received" }
            : { agentId: CHANGELOG_ID, direction: "sent" },
        }}
      />
    </CourierChatScopeContext>
  );
}

function LinkedDirectoryStatus(): ReactNode {
  const { pending } = useEnvironmentGraphFeeds();
  return (
    <output
      hidden
      data-testid="linked-conversation-directory"
      data-pending={String(pending)}
    />
  );
}

function addFixtureThread(): void {
  const thread = chatProjection("new-conversation-thread", {
    title: "New thread",
    hostId: HOST_ID,
    chatKind: "thread",
    threadOf: CHANGELOG_ID,
    createdAt: 2,
    updatedAt: 2,
  });
  const { chats } = SESSION.store.getState();
  SESSION.store.setState({
    chats: {
      allIds: [...chats.allIds, thread.id],
      byId: { ...chats.byId, [thread.id]: thread },
    },
  });
}

/** One turn for the life of the page: a new object would be a new turn. */
const PAIR_RELAY = {
  turn: {
    hostId: HOST_ID,
    feed: "person",
    isCurrent: () => true,
    report: () => undefined,
    ended: new AbortController().signal,
  },
  reads: personFeedReads(pairBrowserClient, EPIC_ID),
};
const NO_TEAMS: ConversationTeams = new Map();
const TEAM_ID = "agent-conversation-team";
/** A team's messages, each half a second after one of the person's. */
const TEAM_PAGE: PairResponse = {
  result: "page",
  events: Array.from({ length: 21 }, (_, index) => {
    const event = pairWireEvent(55 + index);
    return {
      ...event,
      eventId: event.eventId.replace("018f2e34", "018f2e35"),
      originHostId: "agent-conversation-team-host",
      capturedAt: event.capturedAt + 500,
      messageText: `Team browser row ${String(55 + index)}`,
      originRefId: `team-receipt-${String(55 + index)}`,
    };
  }),
  next: null,
  newer: null,
  anchor: null,
  resumeCursor: null,
};
const CONVERSATION_CHATS = { sidesKey: "browser-sides", sides: SIDES };
const TEAM_THAT_JOINS: ConversationTeams = [
  {
    type: "teams" as const,
    environmentIds: [TEAM_ID],
    chats: CONVERSATION_CHATS,
  },
  {
    type: "team" as const,
    environmentId: TEAM_ID,
    action: {
      type: "read" as const,
      readId: 0,
      step: { type: "newest" as const, pages: [TEAM_PAGE] },
      keptFrom: null,
    },
  },
].reduce(conversationFeeds, openedFeeds(CONVERSATION_CHATS)).teams;
const PAIR_FEED = () => ({ close: () => undefined });

function PairConversationBrowserFixture(): ReactNode {
  const [source, dispatch] = useReducer(conversationSource, null, () =>
    openedConversation({
      read: {
        readId: 0,
        ...CONVERSATION_CHATS,
        feed: PAIR_RELAY.turn.feed,
      },
      onScreen: null,
      waits: false,
      refused: new Set(),
    }),
  );
  if (source.kind !== "pair") return null;
  return <PairBrowserBody read={source.read} dispatch={dispatch} />;
}

function pairReaders(dispatch: Dispatch<ConversationAction>): PairReaders {
  return {
    onStep: (step) => {
      dispatch({ type: "read", readId: 0, step });
    },
    onUnserved: () => {
      dispatch({ type: "leave", readId: 0 });
    },
    onDenied: (feed) => {
      dispatch({ type: "denied", feed });
    },
  };
}

function PairBrowserBody(props: {
  readonly read: PairState;
  readonly dispatch: Dispatch<ConversationAction>;
}): ReactNode {
  const { read, dispatch } = props;
  const [selected, setSelected] = useState(true);
  const [teams, setTeams] = useState(NO_TEAMS);
  const [readers] = useState(() => pairReaders(dispatch));
  const pair = usePairConversation({
    epicId: EPIC_ID,
    from: "pair",
    read,
    relay: PAIR_RELAY,
    askedOf: PAIR_RELAY,
    opener: PAIR_FEED,
    visible: selected,
    readers,
  });
  const list = useMemo(
    () => conversationList(pair, teams, { pool: null, askOlder: null }),
    [pair, teams],
  );
  useEffect(() => {
    window.__pairPageRequests = pairPageRequests;
    window.__pairPageSelect = setSelected;
    window.__pairPageTeamJoins = () => setTeams(TEAM_THAT_JOINS);
    return () => {
      delete window.__pairPageRequests;
      delete window.__pairPageSelect;
      delete window.__pairPageTeamJoins;
      delete window.__pairPageReleaseOlder;
    };
  }, []);
  return (
    <>
      <output data-testid="pair-fixture-row-count">
        {String(list.drawn.events.length)} rows
      </output>
      <div
        className={cn("flex min-h-0 flex-1 flex-col", !selected && "hidden")}
      >
        <PairConversationView
          node={NODE}
          active={selected}
          visible={selected}
          list={list}
          onListed={ignoreListed}
          undeliverable={false}
          retry={null}
        />
      </div>
    </>
  );
}

function ignoreListed(): void {}

mountFixturePage(() => <AgentConversationTabFixture />);
