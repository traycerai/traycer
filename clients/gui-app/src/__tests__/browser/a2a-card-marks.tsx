import type { ReactNode } from "react";
import { QueryClient } from "@tanstack/react-query";
import * as Y from "yjs";
import type { SnapshotMetaEpic } from "@traycer/protocol/host/epic/snapshot-meta";
import type { JsonContent } from "@traycer/protocol/common/registry";
import { ChatExpansionTestProviders } from "@/components/chat/__tests__/chat-expansion-test-providers";
import { makeMessageAt } from "@/components/chat/__tests__/chat-message-fixtures";
import { UserMessageBody } from "@/components/chat/chat-message-user-body";
import { ToolSegment } from "@/components/chat/segments/tool-segment";
import { TabHostContext } from "@/components/epic-canvas/hooks/use-tab-host-id";
import { EpicViewTabContext } from "@/components/epic-canvas/view-tab-context";
import { chatProjection } from "@/components/layout/tabs/side-strip/__tests__/warm-epic-fixture";
import {
  EpicSessionContext,
  handleHostIds,
} from "@/lib/registries/epic-session-registry";
import { useSettingsStore } from "@/stores/settings/settings-store";
import type { ChatMessage } from "@/stores/composer/chat-store";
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
 * THE MARKS ON THE DETAILED VIEW'S AGENT-TO-AGENT CARDS, in real Chrome.
 *
 * The real received card (`UserMessageBody`) and sent card (`ToolSegment`),
 * one per wrapper `[data-card="<name>"]`, in a desktop-width column under the
 * dark theme, inside an open task that holds a bot, a worker, a thread and a
 * bot with a very long name. The cards are:
 *
 * - `received-bot`, `received-worker`: a message from each;
 * - `sent-bot`, `sent-worker`, `sent-thread`: a message to each;
 * - `sent-bot-failed`: a message to the bot whose delivery failed;
 * - `received-unresolved`: a message from a chat the task does not hold;
 * - `received-long-name`: a message from the bot with the very long name.
 */

const EPIC_ID = "a2a-card-marks-epic";
const HOST_ID = "a2a-card-marks-host";
const VIEW_TAB_ID = "a2a-card-marks-tab";
const VIEWER_ID = "a2a-card-marks-viewer";

const BOT_ID = "peer-bot";
const WORKER_ID = "peer-worker";
const THREAD_ID = "peer-thread";
const LONG_BOT_ID = "peer-long-bot";
const UNRESOLVED_ID = "peer-unresolved";

const LONG_BOT_NAME =
  "The release readiness and changelog consistency bot for every package in the monorepo, including the ones nobody remembers";

const BODY: JsonContent = {
  type: "doc",
  content: [
    {
      type: "paragraph",
      content: [{ type: "text", text: "Please look at the failing test." }],
    },
  ],
};

function received(
  index: number,
  fromAgentId: string,
  title: string,
): ChatMessage {
  return {
    ...makeMessageAt(index, "user", index),
    content: "Please look at the failing test.",
    structuredContent: BODY,
    persistentMessageId: `received-${String(index)}`,
    senderLabel: title,
    agentSenderInfo: {
      agentId: fromAgentId,
      senderTitle: title,
      expectReply: false,
      responseId: null,
    },
    agentMessage: {
      kind: "agent",
      content: BODY,
      fromAgentId,
      senderTitle: title,
      senderHarnessId: "codex",
      reply: { expectsReply: false },
    },
  };
}

type Delivery = {
  readonly targetHostId: string;
  readonly eventId: string;
  readonly state: "queued" | "delivered" | "expired" | "failed";
  readonly targetHostOffline: boolean;
} | null;

function SentCard(props: {
  readonly id: string;
  readonly receiverAgentId: string;
  readonly delivery: Delivery;
}): ReactNode {
  return (
    <ToolSegment
      headerFindUnitId={null}
      id={props.id}
      toolName="traycer_a2a/traycer_send_message"
      inputSummary={null}
      inputDetail={null}
      imageResults={[]}
      artifact={null}
      mcpApp={null}
      feedbackDraft={null}
      sandbox={null}
      skillChange={null}
      error={null}
      agentMessageSend={{
        receiverAgentId: props.receiverAgentId,
        message: "Please look at the failing test.",
        responseId: null,
        expectReply: false,
      }}
      managedCommand={null}
      agentMessageReceipt={null}
      agentMessageDelivery={props.delivery}
      isStreaming={false}
      endState={null}
      stopped={false}
      progress={null}
      backgroundOutput={null}
      backgroundTask={false}
      startedAt={0}
      durationMs={null}
      variant="card"
    />
  );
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

function peerChat(
  id: string,
  title: string,
  chatKind: "bot" | "agent" | "thread",
) {
  return chatProjection(id, {
    title,
    hostId: HOST_ID,
    userId: VIEWER_ID,
    chatKind,
    createdAt: 1,
    updatedAt: 1,
  });
}

SESSION.store.setState({
  chats: {
    allIds: [BOT_ID, WORKER_ID, THREAD_ID, LONG_BOT_ID],
    byId: {
      [BOT_ID]: peerChat(BOT_ID, "Release helper", "bot"),
      [WORKER_ID]: peerChat(WORKER_ID, "Test fixer", "agent"),
      [THREAD_ID]: peerChat(THREAD_ID, "Changelog thread", "thread"),
      [LONG_BOT_ID]: peerChat(LONG_BOT_ID, LONG_BOT_NAME, "bot"),
    },
  },
});

const FAILED: Delivery = {
  targetHostId: HOST_ID,
  eventId: "event-failed",
  state: "failed",
  targetHostOffline: false,
};

const queryClient = new QueryClient({
  defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
});
const runnerHost = createFixtureRunnerHost();
const messengerFactory = createFixtureMessengerFactory({
  requestIdPrefix: "a2a-card-marks",
  extra: {},
});

function Card(props: {
  readonly name: string;
  readonly children: ReactNode;
}): ReactNode {
  return (
    <div data-card={props.name} className="w-full">
      {props.children}
    </div>
  );
}

useSettingsStore.getState().setTheme("dark");

export function A2ACardMarksFixture(): ReactNode {
  return (
    <FixtureProviders
      queryClient={queryClient}
      runnerHost={runnerHost}
      messengerFactory={messengerFactory}
    >
      <EpicSessionContext value={SESSION}>
        <EpicViewTabContext value={VIEW_TAB_ID}>
          <TabHostContext value={HOST_ID}>
            <ChatExpansionTestProviders tileInstanceId="a2a-card-marks-tile">
              <div className="min-h-safe-dvh w-full bg-canvas p-6 text-canvas-foreground">
                <div className="flex w-[720px] max-w-full flex-col gap-3">
                  <Card name="received-bot">
                    <UserMessageBody
                      actions={null}
                      message={received(1, BOT_ID, "Release helper")}
                    />
                  </Card>
                  <Card name="received-worker">
                    <UserMessageBody
                      actions={null}
                      message={received(2, WORKER_ID, "Test fixer")}
                    />
                  </Card>
                  <Card name="sent-bot">
                    <SentCard
                      id="sent-bot"
                      receiverAgentId={BOT_ID}
                      delivery={null}
                    />
                  </Card>
                  <Card name="sent-worker">
                    <SentCard
                      id="sent-worker"
                      receiverAgentId={WORKER_ID}
                      delivery={null}
                    />
                  </Card>
                  <Card name="sent-thread">
                    <SentCard
                      id="sent-thread"
                      receiverAgentId={THREAD_ID}
                      delivery={null}
                    />
                  </Card>
                  <Card name="sent-bot-failed">
                    <SentCard
                      id="sent-bot-failed"
                      receiverAgentId={BOT_ID}
                      delivery={FAILED}
                    />
                  </Card>
                  <Card name="received-unresolved">
                    <UserMessageBody
                      actions={null}
                      message={received(3, UNRESOLVED_ID, "Someone elsewhere")}
                    />
                  </Card>
                  <Card name="received-long-name">
                    <UserMessageBody
                      actions={null}
                      message={received(4, LONG_BOT_ID, LONG_BOT_NAME)}
                    />
                  </Card>
                </div>
              </div>
            </ChatExpansionTestProviders>
          </TabHostContext>
        </EpicViewTabContext>
      </EpicSessionContext>
    </FixtureProviders>
  );
}

mountFixturePage(() => <A2ACardMarksFixture />);
