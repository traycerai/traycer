import type { ReactNode } from "react";
import { useCallback, useLayoutEffect } from "react";
import { QueryClient } from "@tanstack/react-query";
import * as Y from "yjs";
import type { SnapshotMetaEpic } from "@traycer/protocol/host/epic/snapshot-meta";
import { ChatMessages } from "@/components/chat/chat-messages";
import { useSubagentDrillIn } from "@/components/chat/segments/subagent-open-as-chat";
import { CourierConversationScope } from "@/components/courier/courier-conversation-scope";
import { CourierSkinContext } from "@/components/courier/courier-skin-context";
import { chatProjection } from "@/components/layout/tabs/side-strip/__tests__/warm-epic-fixture";
import { TabHostContext } from "@/components/epic-canvas/hooks/use-tab-host-id";
import { EpicViewTabContext } from "@/components/epic-canvas/view-tab-context";
import { TileMinimapScope } from "@/components/epic-canvas/tile-minimap/tile-minimap-scope";
import {
  EpicSessionContext,
  handleHostIds,
} from "@/lib/registries/epic-session-registry";
import { FixtureProviders } from "./chat-tree-fixture-providers";
import {
  createFixtureMessengerFactory,
  createFixtureRunnerHost,
  mountFixturePage,
  openFixtureSession,
} from "./chat-tree-fixture-session";
import { setInstanceLive } from "./chat-scroll-model-support";
import "@/lib/theme-applier";
import "@/index.css";
import "@/components/layout/shell/mobile-shell-touch-targets.css";

/**
 * AN EMPTY BOT, AND A NEW THREAD, IN THEIR BOTS-VIEW CHAT, in real Chrome.
 *
 * The real list in the courier skin over a transcript with no row, as the chat
 * tile feeds it, with a stand-in for the message box at the bottom of the
 * tile. `?chat=bot` is a top-level bot with no title yet, `?chat=named` one
 * with a title, `?chat=long` one titled with a 64-character word, `?chat=thread` a new thread of a bot.
 */
const EPIC_ID = "courier-empty-start-epic";
const BOT_ID = "courier-empty-start-bot";
const NAMED_ID = "courier-empty-start-named";
const LONG_ID = "courier-empty-start-long";
const THREAD_ID = "courier-empty-start-thread";
/** One 64-character word, which has nowhere to break. */
const LONG_TITLE = "Longbotname".repeat(6).slice(0, 64);
const HOST_ID = "courier-empty-start-host";
const VIEW_TAB_ID = "courier-empty-start-tab";
const INSTANCE_ID = "courier-empty-start-instance";
const VIEWER_ID = "courier-empty-start-viewer";
const CHATS = {
  bot: BOT_ID,
  named: NAMED_ID,
  long: LONG_ID,
  thread: THREAD_ID,
} as const;

function readChatId(): string {
  const value = new URLSearchParams(window.location.search).get("chat");
  const chat = Object.entries(CHATS).find(([name]) => name === value);
  if (chat === undefined) throw new Error(`unknown chat: ${String(value)}`);
  return chat[1];
}

function encodeBase64(bytes: Uint8Array): string {
  return btoa(String.fromCharCode(...bytes));
}

function makeMeta(): SnapshotMetaEpic {
  return {
    schemaVersion: "1.0",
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
    hostStateVectorBase64: encodeBase64(Y.encodeStateVector(new Y.Doc())),
  };
}

const SESSION = openFixtureSession({
  epicId: EPIC_ID,
  userId: null,
  meta: makeMeta(),
  seedDoc: Y.encodeStateAsUpdate(new Y.Doc()),
});
handleHostIds.set(SESSION, HOST_ID);

const OWNED = {
  hostId: HOST_ID,
  userId: VIEWER_ID,
  createdAt: 1,
  updatedAt: 1,
} as const;
SESSION.store.setState({
  chats: {
    allIds: [BOT_ID, NAMED_ID, LONG_ID, THREAD_ID],
    byId: {
      [BOT_ID]: chatProjection(BOT_ID, {
        ...OWNED,
        title: "",
        chatKind: "bot",
      }),
      [NAMED_ID]: chatProjection(NAMED_ID, {
        ...OWNED,
        title: "Release helper",
        chatKind: "bot",
      }),
      [LONG_ID]: chatProjection(LONG_ID, {
        ...OWNED,
        title: LONG_TITLE,
        chatKind: "bot",
      }),
      [THREAD_ID]: chatProjection(THREAD_ID, {
        ...OWNED,
        title: "",
        chatKind: "thread",
        threadOf: BOT_ID,
      }),
    },
  },
});

const queryClient = new QueryClient({
  defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
});
const runnerHost = createFixtureRunnerHost();
const messengerFactory = createFixtureMessengerFactory({
  requestIdPrefix: "courier-empty-start",
  extra: {},
});

function Conversation(props: { readonly chatId: string }): ReactNode {
  const subagentDrillIn = useSubagentDrillIn(true);
  useLayoutEffect(() => {
    setInstanceLive(INSTANCE_ID, true);
  }, []);
  const noop = useCallback(() => undefined, []);
  return (
    <CourierSkinContext value>
      <div
        className="flex min-h-0 flex-1 flex-col"
        data-chat-keyboard-scroll-scope=""
        data-active="true"
      >
        <TileMinimapScope tileInstanceId={INSTANCE_ID}>
          <CourierConversationScope
            taskId={EPIC_ID}
            chatId={props.chatId}
            sessionHostId={HOST_ID}
            messageInput
            loaded
            messages={[]}
            transcriptWindow={null}
          >
            <ChatMessages
              taskTitle="Bot"
              taskId={props.chatId}
              epicId={EPIC_ID}
              hostId={null}
              payerHostId={null}
              messages={[]}
              transcriptWindow={null}
              onVisibleOrdinalRangeChange={noop}
              onFindReadOrdinalChange={noop}
              baselineEpoch={0}
              hydrationSequence={0}
              coldRewrittenMessageIds={new Set()}
              backgroundItems={undefined}
              getMessageActions={() => null}
              nextStepActions={null}
              instanceId={INSTANCE_ID}
              visible
              systemOverlayActive={false}
              scrollRequest={null}
              onScrollRequestSettled={null}
              onReaderMoved={null}
              layoutHandleRef={null}
              composerOverlayHeight={0}
              subagentDrillIn={subagentDrillIn}
            />
          </CourierConversationScope>
        </TileMinimapScope>
      </div>
    </CourierSkinContext>
  );
}

export function CourierEmptyStartFixture(): ReactNode {
  return (
    <FixtureProviders
      queryClient={queryClient}
      runnerHost={runnerHost}
      messengerFactory={messengerFactory}
    >
      <EpicSessionContext value={SESSION}>
        <EpicViewTabContext value={VIEW_TAB_ID}>
          <TabHostContext value={HOST_ID}>
            <div
              data-testid="tile"
              className="flex h-safe-dvh w-full flex-col bg-canvas text-canvas-foreground"
            >
              <Conversation chatId={readChatId()} />
              <div className="p-3">
                <textarea
                  data-testid="message-box"
                  aria-label="Message"
                  className="w-full rounded border p-2"
                  rows={2}
                />
              </div>
            </div>
          </TabHostContext>
        </EpicViewTabContext>
      </EpicSessionContext>
    </FixtureProviders>
  );
}

mountFixturePage(() => <CourierEmptyStartFixture />);
