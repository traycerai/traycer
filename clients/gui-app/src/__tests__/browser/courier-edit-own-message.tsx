import { useCallback, useLayoutEffect, useState } from "react";
import type { ReactNode } from "react";
import { QueryClient } from "@tanstack/react-query";
import * as Y from "yjs";
import type { JsonContent } from "@traycer/protocol/common/registry";
import type { SnapshotMetaEpic } from "@traycer/protocol/host/epic/snapshot-meta";
import { ChatMessages } from "@/components/chat/chat-messages";
import { makeMessageAt } from "@/components/chat/__tests__/chat-message-fixtures";
import type { ChatMessageActions } from "@/components/chat/chat-message";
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
 * A PERSON EDITING THEIR OWN BUBBLE IN A BOT'S CHAT, in real Chrome.
 *
 * The real `ChatMessages` list under the bubble view's skin, in a bot's
 * conversation, over forty of the person's own messages. Each one's Edit
 * opens the real inline editor in place of its bubble and its Cancel closes
 * it, as the tile's message actions do; the fixture holds only which message
 * is being edited.
 */
const EPIC_ID = "edit-own-message-epic";
const CHAT_ID = "edit-own-message-chat";
const HOST_ID = "edit-own-message-host";
const VIEW_TAB_ID = "edit-own-message-tab";
const INSTANCE_ID = "edit-own-message-instance";
const VIEWER_ID = "edit-own-message-viewer";
const BOT_NAME = "Release helper";
const MESSAGE_COUNT = 40;

function contentOf(text: string): JsonContent {
  return {
    type: "doc",
    content: [{ type: "paragraph", content: [{ type: "text", text }] }],
  };
}

function conversation(): ChatMessage[] {
  return Array.from({ length: MESSAGE_COUNT }, (_unused, index) => {
    const text = `Message ${String(index)}: check the rollout plan for the billing service and tell me what could go wrong on the first day.`;
    return {
      ...makeMessageAt(index, "user", 1_000 + index * 100),
      content: text,
      structuredContent: contentOf(text),
      persistentMessageId: `record-${String(index)}`,
      senderUserId: VIEWER_ID,
    };
  });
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
    allIds: [CHAT_ID],
    byId: {
      [CHAT_ID]: chatProjection(CHAT_ID, {
        title: BOT_NAME,
        hostId: HOST_ID,
        userId: VIEWER_ID,
        chatKind: "bot",
        createdAt: 1,
        updatedAt: 1,
      }),
    },
  },
});

const queryClient = new QueryClient({
  defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
});
const runnerHost = createFixtureRunnerHost();
const messengerFactory = createFixtureMessengerFactory({
  requestIdPrefix: "edit-own-message",
  extra: {},
});

function Conversation(): ReactNode {
  const [messages] = useState<ChatMessage[]>(conversation);
  const [editingId, setEditingId] = useState<string | null>(null);
  const subagentDrillIn = useSubagentDrillIn(true);
  useLayoutEffect(() => {
    setInstanceLive(INSTANCE_ID, true);
  }, []);

  const getMessageActions = useCallback(
    (message: ChatMessage): ChatMessageActions | null => {
      if (message.role !== "user" || message.persistentMessageId === null) {
        return null;
      }
      const id = message.persistentMessageId;
      const content = contentOf(message.content);
      return {
        type: "user",
        deliveryPhase: null,
        enabled: true,
        confirmingDelete: false,
        editing:
          editingId === id
            ? {
                isActive: true,
                initialContent: content,
                currentContent: content,
                pending: false,
                canSubmit: true,
                slashProviderId: "claude",
                slashProfileId: null,
                mentionRoots: [],
                fallbackToGlobalMentionRoots: true,
                currentEpicId: EPIC_ID,
                currentChatId: CHAT_ID,
                clearsLaterMessages: true,
                onSnapshot: () => undefined,
                onSubmit: () => setEditingId(null),
                onCancel: () => setEditingId(null),
              }
            : null,
        onEdit: () => setEditingId(id),
        onDeleteRequest: () => undefined,
        onDeleteConfirm: () => undefined,
        onDeleteCancel: () => undefined,
      };
    },
    [editingId],
  );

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
              getMessageActions={getMessageActions}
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

useAuthStore.setState({
  status: "signed-in",
  profile: {
    userId: VIEWER_ID,
    userName: "Vera Viewer",
    email: "viewer@example.com",
  },
});

export function EditOwnMessageFixture(): ReactNode {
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

mountFixturePage(() => <EditOwnMessageFixture />);
