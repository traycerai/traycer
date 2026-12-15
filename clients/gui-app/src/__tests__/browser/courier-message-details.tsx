import type { ReactNode } from "react";
import { makeMessageAt } from "@/components/chat/__tests__/chat-message-fixtures";
import { AssistantMessageBody } from "@/components/chat/chat-message-assistant-body";
import { UserMessageBody } from "@/components/chat/chat-message-user-body";
import { TabHostProvider } from "@/components/epic-canvas/tab-host-provider";
import { ChatScrollToBlockContext } from "@/components/chat/chat-scroll-to-block";
import {
  CourierChatScopeContext,
  type CourierChatScope,
} from "@/components/courier/courier-chat-scope";
import { CourierTouchLayer } from "@/components/courier/courier-touch-actions";
import { CourierSkinContext } from "@/components/courier/courier-skin-context";
import { A2AOpenStoreProvider } from "@/stores/chats/a2a-open-store";
import { ActivityGroupOpenStoreProvider } from "@/stores/chats/activity-group-open-store";
import { ChatFindForceStoreProvider } from "@/stores/chats/chat-find-force-store";
import { ChatOpenStoreScopeProvider } from "@/stores/chats/open-store-scope";
import { QueryClient } from "@tanstack/react-query";
import * as Y from "yjs";
import type { SnapshotMetaEpic } from "@traycer/protocol/host/epic/snapshot-meta";
import { chatProjection } from "@/components/layout/tabs/side-strip/__tests__/warm-epic-fixture";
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
import type {
  AssistantTurnMeta,
  ChatMessage,
  MessageSegment,
} from "@/stores/composer/chat-store";
import "@/lib/theme-applier";
import "@/index.css";

/** The conversation's view needs no holding here: nothing follows its end. */
function noHold(): () => void {
  return () => undefined;
}

/**
 * A BOT'S BUBBLE WITH ITS MESSAGE DETAILS, in real Chrome.
 *
 * The real `AssistantMessageBody` under the Courier skin, drawing one bubble
 * of a bot's conversation with a full turn record behind it, so the line
 * under it carries the "Message details" button. `?bubble=person` draws the
 * person's own bubble instead, on the right edge, through the real
 * `UserMessageBody`. `?long=1` gives the bot's turn a profile label of sixty
 * characters with no spaces.
 */
const EPIC_ID = "message-details-epic";
const HOST_ID = "message-details-host";
const OWNER_ID = "message-details-owner";
const NOW = Date.now();

const queryClient = new QueryClient({
  defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
});
const runnerHost = createFixtureRunnerHost();
const messengerFactory = createFixtureMessengerFactory({
  requestIdPrefix: "courier-message-details",
  extra: {},
});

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

const BOT_ID = "message-details-bot";
const TILE_INSTANCE_ID = "message-details-fixture";

SESSION.store.setState({
  chats: {
    allIds: [BOT_ID],
    byId: {
      [BOT_ID]: chatProjection(BOT_ID, {
        title: "Release helper",
        hostId: HOST_ID,
        userId: OWNER_ID,
        chatKind: "bot",
        createdAt: NOW - 120_000,
        updatedAt: NOW - 60_000,
      }),
    },
  },
});

const SCOPE: CourierChatScope = {
  taskId: EPIC_ID,
  chatId: BOT_ID,
  hostId: HOST_ID,
  botChatId: BOT_ID,
  botName: "Release helper",
  botTitle: "Release helper",
  canCreateThread: true,
};

const SEGMENTS: ReadonlyArray<MessageSegment> = [
  {
    id: "message-details-send",
    kind: "text",
    markdown: "The deploy is done and every check passed.",
    isStreaming: false,
  },
];

/** `?long=1` gives the turn a profile label too long for the card's row, with no spaces to wrap at. */
const LONG_PROFILE_LABEL = "abcdefghij".repeat(6);
const PROFILE_LABEL =
  new URLSearchParams(window.location.search).get("long") === "1"
    ? LONG_PROFILE_LABEL
    : "Work profile";

const META: AssistantTurnMeta = {
  provider: "claude",
  providerLabel: "Claude Code",
  profileLabel: PROFILE_LABEL,
  envCredentialVar: null,
  modelLabel: "Opus 5",
  reasoningEffort: "high",
  reasoningEffortLabel: "High",
  serviceTier: "fast",
  serviceTierLabel: "Fast",
  costUsd: 0.42,
};

const PERSON_TEXT = "Please check the deploy and tell me when it is done.";

const PERSON_MESSAGE: ChatMessage = {
  ...makeMessageAt(2, "user", NOW - 100_000),
  content: PERSON_TEXT,
  structuredContent: {
    type: "doc",
    content: [
      { type: "paragraph", content: [{ type: "text", text: PERSON_TEXT }] },
    ],
  },
  persistentMessageId: "message-2",
  senderLabel: "You",
  sentAt: NOW - 100_000,
};

const PERSON_BUBBLE =
  new URLSearchParams(window.location.search).get("bubble") === "person";

function Bubble(): ReactNode {
  if (PERSON_BUBBLE) {
    return <UserMessageBody actions={null} message={PERSON_MESSAGE} />;
  }
  return (
    <AssistantMessageBody
      turnId={null}
      segments={SEGMENTS}
      backgroundToolBlockIds={new Set<string>()}
      runState={null}
      messageId="assistant:message-details"
      elapsedStartedAt={NOW - 90_000}
      turnHasOnlyAutonomousResumeSegments={false}
      autonomousResumeOwed={false}
      foldedBackgroundEvents={undefined}
      showCompletionFooter={false}
      pausedDurationMs={0}
      pausedSinceMs={null}
      completedAt={NOW - 60_000}
      stopped={null}
      meta={META}
      manualRungAnchorId={null}
      nextStepActions={null}
      forkAction={null}
      interviewDeliveryRetry={null}
      routingSettledNoticeId={null}
    />
  );
}

export function DetailsFixture(): ReactNode {
  return (
    <FixtureProviders
      queryClient={queryClient}
      runnerHost={runnerHost}
      messengerFactory={messengerFactory}
    >
      <EpicSessionContext value={SESSION}>
        <CourierSkinContext value>
          <CourierChatScopeContext value={SCOPE}>
            <ChatScrollToBlockContext value={() => undefined}>
              <ChatOpenStoreScopeProvider value={TILE_INSTANCE_ID}>
                <ActivityGroupOpenStoreProvider store={null}>
                  <A2AOpenStoreProvider store={null}>
                    <ChatFindForceStoreProvider
                      tileInstanceId={TILE_INSTANCE_ID}
                    >
                      <div className="relative flex h-safe-dvh w-full flex-col justify-center bg-background p-4 text-foreground">
                        <CourierTouchLayer holdView={noHold}>
                          <TabHostProvider hostId={HOST_ID}>
                            <Bubble />
                          </TabHostProvider>
                        </CourierTouchLayer>
                      </div>
                    </ChatFindForceStoreProvider>
                  </A2AOpenStoreProvider>
                </ActivityGroupOpenStoreProvider>
              </ChatOpenStoreScopeProvider>
            </ChatScrollToBlockContext>
          </CourierChatScopeContext>
        </CourierSkinContext>
      </EpicSessionContext>
    </FixtureProviders>
  );
}

mountFixturePage(() => <DetailsFixture />);
