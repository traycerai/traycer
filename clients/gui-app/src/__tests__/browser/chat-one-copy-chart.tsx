import { QueryClientProvider } from "@tanstack/react-query";
import { useEffect, type ReactElement } from "react";
import { createRoot } from "react-dom/client";
import { useStore } from "zustand";
import type { Chat } from "@traycer/protocol/persistence/epic/schemas";
import type { ChatStreamCallbacks } from "@traycer-clients/shared/host-transport/chat-stream-client";
import { ChatMessages } from "@/components/chat/chat-messages";
import { useSubagentDrillIn } from "@/components/chat/segments/subagent-open-as-chat";
import { TooltipProvider } from "@/components/ui/tooltip";
import { createChatSessionStore } from "@/stores/chats/chat-session-store";
import { useRenderedMessages } from "@/stores/chats/rendered-messages";
import { CHAT_STORE_TEST_ENVIRONMENT } from "@/stores/chats/test-support/chat-store-test-environment";
import { IMMEDIATE_STREAM_FLUSH_COORDINATOR } from "@/stores/chats/stream-flush-coordinator";
import { savedTurn } from "./saved-conversation-messages";
import { createPageQueryClient } from "./page-query-client";
import "@/lib/theme-applier";
import "@/index.css";

const EPIC_ID = "one-copy-epic";
const CHAT_ID = "one-copy-chat";
const OWNER_ID = "one-copy-owner";
const HOST_ID = "one-copy-host";
const PNG =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";
let callbacks: ChatStreamCallbacks | null = null;

const handle = createChatSessionStore({
  environment: CHAT_STORE_TEST_ENVIRONMENT,
  hostId: HOST_ID,
  epicId: EPIC_ID,
  chatId: CHAT_ID,
  userId: OWNER_ID,
  onAuthError: null,
  onProviderAuthError: null,
  wakeTransport: null,
  streamFlushCoordinator: IMMEDIATE_STREAM_FLUSH_COORDINATOR,
  streamClientFactory: (_epicId, _chatId, next) => {
    callbacks = next;
    return {
      sendAction: () => undefined,
      sameTurnSteeringProtocolSupported: () => true,
      draftBlobBridgeSupported: () => false,
      requestTranscriptRange: () => undefined,
      requestResnapshot: () => undefined,
      heldRecordsLine: () => null,
      close: () => undefined,
    };
  },
});

function seedChat(): Chat {
  const chartPath = "/shared/chart.png";
  return {
    id: CHAT_ID,
    parentId: null,
    userId: OWNER_ID,
    hostId: HOST_ID,
    title: "Chart ownership",
    createdAt: 1,
    updatedAt: 1,
    isTitleEditedByUser: false,
    settings: null,
    activeSessionChain: null,
    claudePendingWakes: [],
    messages: [
      {
        ...savedTurn("chart-first", "Claude", [
          {
            type: "text",
            blockId: "chart-first-text",
            status: "completed",
            timestamp: 10,
            text: `First chart note. ${chartPath}`,
            providerNotice: null,
          },
        ]),
        turnId: "chart-turn",
      },
      {
        ...savedTurn("chart-second", "Claude", [
          {
            type: "text",
            blockId: "chart-second-text",
            status: "completed",
            timestamp: 12,
            text: `Second chart note. ${chartPath} ![shared chart](data:image/png;base64,${PNG})`,
            providerNotice: null,
          },
        ]),
        turnId: "chart-turn",
      },
    ],
    events: [],
    archivedAt: null,
    pinnedUserProviderHandle: null,
  };
}

interface Probe {
  readonly ready: boolean;
  open(): void;
  streamSecondCopy(): void;
}

declare global {
  interface Window {
    __oneCopy?: Probe;
  }
}

export function Harness(): ReactElement {
  const state = useStore(handle.store);
  const subagentDrillIn = useSubagentDrillIn(state.snapshotLoaded);
  const rendered = useRenderedMessages(
    {
      messages: state.messages,
      events: state.events,
      rowContext: state.transcriptRowContext,
      setupCardWindows: state.transcriptDerived?.setupCardWindows ?? [],
      pendingUserMessages: state.pendingUserMessages,
      pendingTurn: state.pendingTurn,
      turnObservedAt: state.turnObservedAt,
      queuedPromptMessageIds: new Set(),
      withdrawnMessageId: null,
      liveAssistantMessage: state.liveAssistantMessage,
      activeTurn: state.activeTurn,
      pendingApprovals: state.pendingApprovals,
      pendingFileEditApprovals: state.pendingFileEditApprovals,
      pendingInterviews: state.pendingInterviews,
      runStatus: state.runStatus,
      chatWorking: state.runStatus !== "idle",
      epicId: EPIC_ID,
      ownerId: CHAT_ID,
      ownerKind: "chat",
      viewTabId: "one-copy-view",
    },
    {
      resolveUserSenderLabel: () => "You",
      resolveUserSenderAvatarUrl: () => null,
      resolveAgentSenderDisplay: () => ({
        senderLabel: "Claude",
        providerLabel: "Claude Code",
        modelLabel: "Sonnet",
      }),
      resolveAgentReasoningLabel: () => null,
      resolveAgentServiceTierLabel: () => null,
      contentBlocksPreview: () => "",
    },
  );
  useEffect(() => {
    window.__oneCopy = {
      ready: true,
      open: () => {
        if (callbacks === null) throw new Error("chat stream is not attached");
        callbacks.onConnectionStatus("open", null, null, null);
        callbacks.onSnapshot({
          kind: "snapshot",
          hasBinaryPayload: false,
          epicId: EPIC_ID,
          chatId: CHAT_ID,
          snapshot: {
            chat: seedChat(),
            access: { role: "owner", ownerUserId: OWNER_ID, canAct: true },
            chatRole: { kind: "bot" },
            accessVerdict: { kind: "allowed" },
            publication: { kind: "published" },
            queue: { status: "idle", items: [] },
            runStatus: "running",
            turnInProgress: true,
            sendWouldQueue: false,
            activeTurn: {
              agentMode: "regular",
              sameTurnSteeringSupported: false,
              turnId: "chart-turn",
              status: "running",
              harnessId: "claude",
              model: "claude-sonnet-4-5",
              profileId: null,
              userMessageId: "chart-first",
              startedAt: 10,
              updatedAt: 12,
              reasoningEffort: null,
              serviceTier: null,
            },
            pendingApprovals: [],
            pendingInterviews: [],
            pendingRequests: [],
            worktreeBinding: null,
            missingWorktreePaths: [],
            pendingFileEditApprovals: [],
            accumulatedFileChanges: [],
            managedCommands: [],
            heldUpdates: [],
            portForwards: [],
          },
        });
      },
      streamSecondCopy: () => {
        if (callbacks === null) throw new Error("chat stream is not attached");
        callbacks.onBlockDelta({
          kind: "blockDelta",
          hasBinaryPayload: false,
          epicId: EPIC_ID,
          chatId: CHAT_ID,
          event: {
            type: "text.delta",
            blockId: "chart-second-text",
            timestamp: 13,
            delta: " Second chart note while the joined turn is live.",
          },
        });
      },
    };
    return () => {
      delete window.__oneCopy;
      handle.dispose();
    };
  }, []);

  return (
    <TooltipProvider>
      <div className="flex h-full min-h-0 w-full flex-col">
        <ChatMessages
          taskTitle="One-copy chart"
          taskId={CHAT_ID}
          epicId={EPIC_ID}
          hostId={HOST_ID}
          payerHostId={null}
          messages={rendered}
          transcriptWindow={null}
          onVisibleOrdinalRangeChange={() => undefined}
          onFindReadOrdinalChange={() => undefined}
          baselineEpoch={state.transcriptBaselineEpoch}
          hydrationSequence={state.transcriptHydrationSequence}
          coldRewrittenMessageIds={new Set()}
          backgroundItems={[]}
          getMessageActions={() => null}
          nextStepActions={null}
          instanceId="one-copy-instance"
          visible
          systemOverlayActive={false}
          scrollRequest={null}
          onScrollRequestSettled={() => undefined}
          onReaderMoved={null}
          layoutHandleRef={null}
          composerOverlayHeight={0}
          subagentDrillIn={subagentDrillIn}
        />
      </div>
    </TooltipProvider>
  );
}

const root = document.getElementById("root");
if (root !== null)
  createRoot(root).render(
    <QueryClientProvider client={createPageQueryClient()}>
      <Harness />
    </QueryClientProvider>,
  );
