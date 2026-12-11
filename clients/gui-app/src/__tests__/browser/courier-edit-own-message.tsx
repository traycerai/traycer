import type { ReactNode } from "react";
import { QueryClient } from "@tanstack/react-query";
import * as Y from "yjs";
import type { SnapshotMetaEpic } from "@traycer/protocol/host/epic/snapshot-meta";
import type { JsonContent } from "@traycer/protocol/common/registry";
import { makeMessage } from "@/components/chat/__tests__/chat-message-fixtures";
import { ChatExpansionTestProviders } from "@/components/chat/__tests__/chat-expansion-test-providers";
import { UserMessageBody } from "@/components/chat/chat-message-user-body";
import type { ChatMessageUserActions } from "@/components/chat/chat-message";
import { CourierChatScopeContext } from "@/components/courier/courier-chat-scope";
import { CourierSkinContext } from "@/components/courier/courier-skin-context";
import { TabHostProvider } from "@/components/epic-canvas/tab-host-provider";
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
import "@/lib/theme-applier";
import "@/index.css";

/**
 * A PERSON'S BUBBLE BEING EDITED IN A BOT'S CHAT, in real Chrome.
 *
 * The real user message body in the bubble view with its inline editor open,
 * in a conversation column like the bot chat's. `?after=` is how many messages
 * after it sending clears (`unknown` for not known).
 */
const EPIC_ID = "edit-own-message-epic";
const HOST_ID = "edit-own-message-host";
const queryClient = new QueryClient({
  defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
});
const runnerHost = createFixtureRunnerHost();
const messengerFactory = createFixtureMessengerFactory({
  requestIdPrefix: "courier-edit-own-message",
  extra: {},
});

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
    hostStateVectorBase64: btoa(
      String.fromCharCode(...Y.encodeStateVector(new Y.Doc())),
    ),
  };
}

const SESSION = openFixtureSession({
  epicId: EPIC_ID,
  userId: null,
  meta: makeMeta(),
  seedDoc: Y.encodeStateAsUpdate(new Y.Doc()),
});
handleHostIds.set(SESSION, HOST_ID);

const CONTENT: JsonContent = {
  type: "doc",
  content: [
    {
      type: "paragraph",
      content: [
        {
          type: "text",
          text: "Check the rollout plan for the billing service and tell me what could go wrong on the first day.",
        },
      ],
    },
  ],
};

const AFTER = new URLSearchParams(window.location.search).get("after");
const CLEARED_COUNT =
  AFTER === "unknown" || AFTER === null ? null : Number(AFTER);

const ACTIONS: ChatMessageUserActions = {
  type: "user",
  deliveryPhase: null,
  enabled: true,
  confirmingDelete: false,
  editing: {
    isActive: true,
    initialContent: CONTENT,
    currentContent: CONTENT,
    pending: false,
    canSubmit: true,
    slashProviderId: "claude",
    slashProfileId: null,
    mentionRoots: [],
    fallbackToGlobalMentionRoots: true,
    currentEpicId: EPIC_ID,
    currentChatId: "edit-own-message-bot",
    clearedCount: CLEARED_COUNT,
    onSnapshot: () => undefined,
    onSubmit: () => undefined,
    onCancel: () => undefined,
  },
  onEdit: () => undefined,
  onDeleteRequest: () => undefined,
  onDeleteConfirm: () => undefined,
  onDeleteCancel: () => undefined,
};

const MESSAGE = {
  ...makeMessage(0, "user"),
  content: "Check the rollout plan",
  senderLabel: "You",
  structuredContent: CONTENT,
  persistentMessageId: "edit-own-message-1",
};

export function EditOwnMessageFixture(): ReactNode {
  return (
    <FixtureProviders
      queryClient={queryClient}
      runnerHost={runnerHost}
      messengerFactory={messengerFactory}
    >
      <EpicSessionContext value={SESSION}>
        <ChatExpansionTestProviders tileInstanceId="edit-own-message-tile">
          <TabHostProvider hostId={HOST_ID}>
            <CourierSkinContext value>
              <CourierChatScopeContext
                value={{
                  taskId: EPIC_ID,
                  chatId: "edit-own-message-bot",
                  hostId: HOST_ID,
                  botChatId: "edit-own-message-bot",
                  botName: "Release helper",
                  canCreateThread: false,
                }}
              >
                <div className="h-safe-dvh w-full bg-background p-4 text-foreground">
                  <div
                    className="mx-auto w-full max-w-3xl"
                    data-testid="conversation-column"
                  >
                    <UserMessageBody actions={ACTIONS} message={MESSAGE} />
                  </div>
                </div>
              </CourierChatScopeContext>
            </CourierSkinContext>
          </TabHostProvider>
        </ChatExpansionTestProviders>
      </EpicSessionContext>
    </FixtureProviders>
  );
}

mountFixturePage(() => <EditOwnMessageFixture />);
