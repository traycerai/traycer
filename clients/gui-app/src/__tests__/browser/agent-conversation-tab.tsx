import {
  useEffect,
  useReducer,
  useRef,
  useState,
  type Dispatch,
  type ReactNode,
} from "react";
import type { EarlyMetaEpic } from "@traycer/protocol/host/epic/snapshot-meta";
import type { HostCommunicationGraphCloudFeedCursor } from "@traycer/protocol/host/epic/communication-graph";
import type { HostRpcRegistry } from "@/lib/host";
import type {
  RequestOfMethod,
  ResponseOfMethod,
} from "@traycer-clients/shared/host-transport/host-messenger";
import { agentConversation } from "@/components/agent-conversation/agent-conversation-rows";
import { AgentConversationView } from "@/components/agent-conversation/agent-conversation-tile";
import { TabHostContext } from "@/components/epic-canvas/hooks/use-tab-host-id";
import { EpicViewTabContext } from "@/components/epic-canvas/view-tab-context";
import { TileMinimapScope } from "@/components/epic-canvas/tile-minimap/tile-minimap-scope";
import { chatProjection } from "@/components/layout/tabs/side-strip/__tests__/warm-epic-fixture";
import type { CommGraphEvent } from "@/lib/comm-graph/comm-graph-events";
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
    __pairPageLoadOlder?: () => void;
    __pairPageReleaseOlder?: () => void;
    __pairPageRequests?: ReadonlyArray<HostCommunicationGraphCloudFeedCursor | null>;
    __pairPageSelect?: (selected: boolean) => void;
  }
}

/**
 * THE TAB OF A CONVERSATION BETWEEN TWO BOTS, in real Chrome: the real
 * `AgentConversationView` over messages two bots of an open task sent each
 * other, as the task's communication log holds them, yesterday and today, one
 * with a code block and one from a thread of the other bot. `?theme=light` or
 * `dark`; `?pair` drives the real pair paging hook with deferred older reads,
 * and can put the tab behind another one, which hides it as `TabGroupView` does.
 */

const EPIC_ID = "agent-conversation-epic";
const HOST_ID = "agent-conversation-host";
const VIEW_TAB_ID = "agent-conversation-tab";
const PARAMS = new URLSearchParams(window.location.search);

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
  onStartVisibleChange: () => undefined,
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
const pairPageRequests: Array<HostCommunicationGraphCloudFeedCursor | null> =
  [];

function pairWireEvent(index: number): PairEvent {
  const from = index % 2 === 0 ? LEAD_ID : CHANGELOG_ID;
  const to = index % 2 === 0 ? CHANGELOG_ID : LEAD_ID;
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
          before: {
            ingestVersion: 50,
            eventId: "018f2e34-1234-7abc-8def-000000000050",
          },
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
            before: null,
            resumeCursor: null,
          });
        };
      });
    },
  },
});
const runnerHost = createFixtureRunnerHost();
const messengerFactory = createFixtureMessengerFactory({
  requestIdPrefix: "agent-conversation-tab",
  extra: {},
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
    />
  );
}

/** One turn for the life of the page: a new object would be a new turn. */
const PAIR_RELAY = {
  turn: {
    hostId: HOST_ID,
    isCurrent: () => true,
    report: () => undefined,
    ended: new AbortController().signal,
  },
  feed: "person",
  client: pairBrowserClient,
};
const PAIR_FEED = () => ({ close: () => undefined });
const SIDES_KEY = "browser-sides";

function PairConversationBrowserFixture(): ReactNode {
  const [source, dispatch] = useReducer(conversationSource, null, () =>
    openedConversation(SIDES, SIDES_KEY, new Map()),
  );
  if (source.kind !== "pair") return null;
  return <PairBrowserBody read={source.read} dispatch={dispatch} />;
}

function pairReaders(dispatch: Dispatch<ConversationAction>): PairReaders {
  return {
    onStep: (step) => {
      dispatch({ type: "read", key: SIDES_KEY, step });
    },
    onUnserved: () => {
      dispatch({ type: "leave", key: SIDES_KEY });
    },
    onDenied: () => {
      dispatch({ type: "denied" });
    },
  };
}

function PairBrowserBody(props: {
  readonly read: PairState;
  readonly dispatch: Dispatch<ConversationAction>;
}): ReactNode {
  const { read, dispatch } = props;
  const [selected, setSelected] = useState(true);
  const [readers] = useState(() => pairReaders(dispatch));
  const pair = usePairConversation({
    epicId: EPIC_ID,
    sides: SIDES,
    read,
    relay: PAIR_RELAY,
    opener: PAIR_FEED,
    visible: selected,
    readers,
  });
  const conversation = agentConversation(pair.events, SIDES, null);
  const loadOlderRef = useRef(pair.loadOlder);
  useEffect(() => {
    loadOlderRef.current = pair.loadOlder;
  }, [pair.loadOlder]);
  useEffect(() => {
    window.__pairPageRequests = pairPageRequests;
    window.__pairPageLoadOlder = () => loadOlderRef.current?.();
    window.__pairPageSelect = setSelected;
    return () => {
      delete window.__pairPageRequests;
      delete window.__pairPageLoadOlder;
      delete window.__pairPageSelect;
      delete window.__pairPageReleaseOlder;
    };
  }, []);
  return (
    <>
      <output data-testid="pair-fixture-row-count">
        {String(pair.events.length)} rows
      </output>
      <div
        className={cn("flex min-h-0 flex-1 flex-col", !selected && "hidden")}
      >
        <AgentConversationView
          node={NODE}
          tileId={NODE.instanceId}
          active={selected}
          visible={selected}
          conversation={conversation}
          history={read.feeds.size > 0 ? "complete" : "loading"}
          landing={LANDING}
          older={{
            loading: pair.loadingOlder,
            onStartVisibleChange: () => undefined,
          }}
        />
      </div>
    </>
  );
}

mountFixturePage(() => <AgentConversationTabFixture />);
