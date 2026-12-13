import { useCallback, useLayoutEffect, useState } from "react";
import type { ReactNode } from "react";
import { QueryClient } from "@tanstack/react-query";
import * as Y from "yjs";
import type { JsonContent } from "@traycer/protocol/common/registry";
import type { SnapshotMetaEpic } from "@traycer/protocol/host/epic/snapshot-meta";
import { ChatMessages } from "@/components/chat/chat-messages";
import { makeMessageAt } from "@/components/chat/__tests__/chat-message-fixtures";
import { useSubagentDrillIn } from "@/components/chat/segments/subagent-open-as-chat";
import { CourierConversationScope } from "@/components/courier/courier-conversation-scope";
import { CourierSkinContext } from "@/components/courier/courier-skin-context";
import { chatProjection } from "@/components/layout/tabs/side-strip/__tests__/warm-epic-fixture";
import { TabHostContext } from "@/components/epic-canvas/hooks/use-tab-host-id";
import { EpicViewTabContext } from "@/components/epic-canvas/view-tab-context";
import { TileMinimapScope } from "@/components/epic-canvas/tile-minimap/tile-minimap-scope";
import { getChatSessionRegistry } from "@/lib/registries/chat-session-registry";
import {
  EpicSessionContext,
  handleHostIds,
} from "@/lib/registries/epic-session-registry";
import { createChatSessionStore } from "@/stores/chats/chat-session-store";
import { IMMEDIATE_STREAM_FLUSH_COORDINATOR } from "@/stores/chats/stream-flush-coordinator";
import { CHAT_STORE_TEST_ENVIRONMENT } from "@/stores/chats/test-support/chat-store-test-environment";
import { useSettingsStore } from "@/stores/settings/settings-store";
import { useAuthStore } from "@/stores/auth/auth-store";
import type { ChatMessage } from "@/stores/composer/chat-store";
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
 * A THREAD WHOSE START WAS DELETED, in real Chrome, in the dark theme.
 *
 * The real `ChatMessages` list under the bubble view's skin, in a thread whose
 * chat record carries `anchorRemovedAt`, over one message of the person's. The
 * line at the top of the thread says it started from a deleted message. The
 * fact is the record's, so it does not depend on the bot's own chat: the page
 * runs both with that chat open and loaded in this window and, with
 * `?window=cold`, with that chat never opened, so no bot session exists.
 */
const EPIC_ID = "deleted-start-epic";
const BOT_CHAT_ID = "deleted-start-bot";
const CHAT_ID = "deleted-start-thread";
const HOST_ID = "deleted-start-host";
const VIEW_TAB_ID = "deleted-start-tab";
const INSTANCE_ID = "deleted-start-instance";
const VIEWER_ID = "deleted-start-viewer";
const BOT_NAME = "Release helper";
const ANCHOR_MESSAGE_ID = "deleted-start-anchor";
/** 13 Dec 2026, 10:40 UTC. */
const MESSAGE_AT = 1_797_158_400_000;
/** When the thread's start was deleted, 13 Dec 2026, 10:50 UTC. */
const REMOVED_AT = 1_797_159_000_000;
/** A window that never opened the bot's chat. */
const COLD =
  new URLSearchParams(window.location.search).get("window") === "cold";

function contentOf(text: string): JsonContent {
  return {
    type: "doc",
    content: [{ type: "paragraph", content: [{ type: "text", text }] }],
  };
}

const PERSON_TEXT = "Which services does this rollout touch?";
/** The viewer's own message, on 13 Dec 2026 at 10:40 UTC. */
function conversation(): ChatMessage[] {
  return [
    {
      ...makeMessageAt(0, "user", MESSAGE_AT),
      content: PERSON_TEXT,
      structuredContent: contentOf(PERSON_TEXT),
      persistentMessageId: "record-0",
    },
  ];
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
SESSION.store.setState({
  chats: {
    allIds: [BOT_CHAT_ID, CHAT_ID],
    byId: {
      [BOT_CHAT_ID]: chatProjection(BOT_CHAT_ID, {
        title: BOT_NAME,
        hostId: HOST_ID,
        userId: VIEWER_ID,
        chatKind: "bot",
        createdAt: 1,
        updatedAt: 1,
      }),
      [CHAT_ID]: chatProjection(CHAT_ID, {
        title: "Thread",
        hostId: HOST_ID,
        userId: VIEWER_ID,
        chatKind: "thread",
        threadOf: BOT_CHAT_ID,
        anchorMessageId: ANCHOR_MESSAGE_ID,
        anchorAt: MESSAGE_AT,
        anchorRemovedAt: REMOVED_AT,
        createdAt: MESSAGE_AT,
        updatedAt: MESSAGE_AT,
      }),
    },
  },
});

// The bot's own chat as a warm window holds it: loaded. A cold window never
// opened it, and the line reads the same.
if (!COLD) {
  getChatSessionRegistry()
    .acquire(
      {
        epicId: EPIC_ID,
        chatId: BOT_CHAT_ID,
        hostId: HOST_ID,
        scopeKey: "deleted-start-scope",
      },
      (epicId, chatId) =>
        createChatSessionStore({
          environment: CHAT_STORE_TEST_ENVIRONMENT,
          hostId: HOST_ID,
          epicId,
          chatId,
          userId: VIEWER_ID,
          onAuthError: null,
          onProviderAuthError: null,
          wakeTransport: null,
          streamFlushCoordinator: IMMEDIATE_STREAM_FLUSH_COORDINATOR,
          streamClientFactory: () => ({
            sendAction: () => undefined,
            sameTurnSteeringProtocolSupported: () => true,
            draftBlobBridgeSupported: () => true,
            requestTranscriptRange: () => undefined,
            requestResnapshot: () => undefined,
            close: () => undefined,
          }),
        }),
    )
    .store.setState({ snapshotLoaded: true });
}

const queryClient = new QueryClient({
  defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
});
const runnerHost = createFixtureRunnerHost();
const messengerFactory = createFixtureMessengerFactory({
  requestIdPrefix: "deleted-start",
  extra: {},
});

function Conversation(): ReactNode {
  const [messages] = useState<ChatMessage[]>(conversation);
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
            chatId={CHAT_ID}
            sessionHostId={HOST_ID}
            messageInput
            loaded
            messages={messages}
            transcriptWindow={null}
          >
            <ChatMessages
              taskTitle={BOT_NAME}
              taskId={CHAT_ID}
              epicId={EPIC_ID}
              hostId={null}
              payerHostId={null}
              messages={messages}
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

useSettingsStore.getState().setTheme("dark");
useAuthStore.setState({
  status: "signed-in",
  profile: {
    userId: VIEWER_ID,
    userName: "Vera Viewer",
    email: "viewer@example.com",
  },
});

export function DeletedStartFixture(): ReactNode {
  return (
    <FixtureProviders
      queryClient={queryClient}
      runnerHost={runnerHost}
      messengerFactory={messengerFactory}
    >
      <EpicSessionContext value={SESSION}>
        <EpicViewTabContext value={VIEW_TAB_ID}>
          <TabHostContext value={HOST_ID}>
            <div className="flex h-safe-dvh w-full flex-col bg-canvas text-canvas-foreground">
              <Conversation />
            </div>
          </TabHostContext>
        </EpicViewTabContext>
      </EpicSessionContext>
    </FixtureProviders>
  );
}

mountFixturePage(() => <DeletedStartFixture />);
