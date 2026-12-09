import { useLayoutEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import type { OpenMessage } from "@traycer/protocol/host/agent/gui/open-harness-wire";
import { ChatMessages } from "@/components/chat/chat-messages";
import { useSubagentDrillIn } from "@/components/chat/segments/subagent-open-as-chat";
import type { ChatMessage } from "@/stores/composer/chat-store";
import {
  emptyTranscriptWindow,
  type TranscriptWindow,
} from "@/stores/chats/transcript-window";
import { makeMessage } from "@/components/chat/__tests__/chat-message-fixtures";
import "@/index.css";

type Phase =
  | "unnamed"
  | "named-past-row-count"
  | "persisted-launch"
  | "persisted-remapped"
  | "persisted-voided"
  | "persisted-reindexed";

const SPAN_ROWS = 3;
const WORKING_ROW_ID = "assistant:turn-x";
const LAUNCH_TURN = "turn:launch-1";
const PROVIDER_TURN = "provider-turn-1";
const LAUNCH_ROW_ID = `assistant:${LAUNCH_TURN}`;
const PROVIDER_ROW_ID = `assistant:${PROVIDER_TURN}`;
const PERSISTED_ASSISTANT_MESSAGE_ID = "m-asst-persisted";

const SPAN_MESSAGES: ReadonlyArray<ChatMessage> = Array.from(
  { length: SPAN_ROWS },
  (_unused, index) => {
    const id = `message-${index}`;
    return {
      ...makeMessage(index, "user"),
      persistentMessageId: id,
    };
  },
);
const WORKING_ROW: ChatMessage = {
  ...makeMessage(SPAN_ROWS, "assistant"),
  id: WORKING_ROW_ID,
  statusLabel: "Streaming",
  runState: "running",
};
const STREAMING_MESSAGES: ReadonlyArray<ChatMessage> = [
  ...SPAN_MESSAGES,
  WORKING_ROW,
];

function persistedWorkingRow(rowId: string): ChatMessage {
  return {
    ...makeMessage(SPAN_ROWS, "assistant"),
    id: rowId,
    persistentMessageId: PERSISTED_ASSISTANT_MESSAGE_ID,
    content: "",
    segments: [],
    statusLabel: null,
    runState: "running",
  };
}

const PERSISTED_LAUNCH_MESSAGES: ReadonlyArray<ChatMessage> = [
  ...SPAN_MESSAGES,
  persistedWorkingRow(LAUNCH_ROW_ID),
];
const PERSISTED_PROVIDER_MESSAGES: ReadonlyArray<ChatMessage> = [
  ...SPAN_MESSAGES,
  persistedWorkingRow(PROVIDER_ROW_ID),
];

function assistantLedgerRecord(turnId: string): OpenMessage {
  return {
    role: "assistant",
    messageId: PERSISTED_ASSISTANT_MESSAGE_ID,
    sender: {
      type: "agent",
      harnessId: "claude",
      agentId: "claude-sonnet-4",
      displayName: "Claude Sonnet 4",
      reply: { expectsReply: false },
      inReplyTo: null,
    },
    blocks: [],
    startedAt: SPAN_ROWS,
    timestamp: SPAN_ROWS,
    turnId,
    usage: null,
    reasoningEffort: null,
    serviceTier: null,
    envCredentialVar: null,
    imageResolutions: [],
  };
}

function skeletonEntry(rowId: string, index: number) {
  return {
    rowId,
    role: rowId.startsWith("assistant:")
      ? ("assistant" as const)
      : ("user" as const),
    createdAt: index,
    byteLength: 100,
    bodyDigest: `digest-${index}`,
  };
}

function ledgerWithAssistant(turnId: string): TranscriptWindow["records"] {
  return {
    messages: new Map([
      [
        PERSISTED_ASSISTANT_MESSAGE_ID,
        {
          record: assistantLedgerRecord(turnId),
          servedAt: 1,
          touchedAt: 1,
          bytes: 120,
        },
      ],
    ]),
    events: new Map(),
    revision: 1,
  };
}

function windowFor(phase: Phase): TranscriptWindow {
  const userRowIds = SPAN_MESSAGES.map((message) => message.id);
  if (phase === "unnamed" || phase === "named-past-row-count") {
    const skeletonIds =
      phase === "unnamed" ? userRowIds : [...userRowIds, WORKING_ROW_ID];
    return {
      ...emptyTranscriptWindow(),
      rowCount: SPAN_ROWS,
      skeleton: skeletonIds.map(skeletonEntry),
      skeletonComplete: false,
      skeletonStreamCoveredThrough: 0,
      spans: [
        {
          fromOrdinal: 0,
          rowIds: userRowIds,
          rowContext: {},
          messageIds: [],
          eventIds: [],
          contextBytes: 0,
        },
      ],
      staleSpans: [],
      invalidated: false,
    };
  }

  const launchRowIds = [...userRowIds, LAUNCH_ROW_ID];
  const providerRowIds = [...userRowIds, PROVIDER_ROW_ID];
  const launchSpan = {
    fromOrdinal: 0,
    rowIds: launchRowIds,
    rowContext: {},
    messageIds: [PERSISTED_ASSISTANT_MESSAGE_ID],
    eventIds: [],
    contextBytes: 0,
  };
  const narrowerFreshLaunchSpan = {
    fromOrdinal: SPAN_ROWS - 1,
    rowIds: [userRowIds[SPAN_ROWS - 1], LAUNCH_ROW_ID],
    rowContext: {},
    messageIds: [PERSISTED_ASSISTANT_MESSAGE_ID],
    eventIds: [],
    contextBytes: 0,
  };

  if (phase === "persisted-launch") {
    return {
      ...emptyTranscriptWindow(),
      epoch: 1,
      rowCount: SPAN_ROWS + 1,
      skeleton: launchRowIds.map(skeletonEntry),
      skeletonComplete: true,
      skeletonStreamCoveredThrough: SPAN_ROWS + 1,
      records: ledgerWithAssistant(LAUNCH_TURN),
      spans: [narrowerFreshLaunchSpan],
      staleSpans: [launchSpan],
      invalidated: false,
    };
  }
  if (phase === "persisted-remapped") {
    return {
      ...emptyTranscriptWindow(),
      epoch: 1,
      rowCount: SPAN_ROWS + 1,
      skeleton: launchRowIds.map(skeletonEntry),
      skeletonComplete: true,
      skeletonStreamCoveredThrough: SPAN_ROWS + 1,
      records: ledgerWithAssistant(PROVIDER_TURN),
      spans: [narrowerFreshLaunchSpan],
      staleSpans: [launchSpan],
      invalidated: false,
    };
  }
  if (phase === "persisted-voided") {
    return {
      ...emptyTranscriptWindow(),
      epoch: 2,
      rowCount: SPAN_ROWS + 1,
      skeleton: [],
      carriedSkeleton: launchRowIds.map(skeletonEntry),
      skeletonComplete: false,
      skeletonStreamCoveredThrough: 0,
      records: ledgerWithAssistant(PROVIDER_TURN),
      spans: [],
      staleSpans: [launchSpan],
      invalidated: true,
    };
  }
  return {
    ...emptyTranscriptWindow(),
    epoch: 2,
    rowCount: SPAN_ROWS + 1,
    skeleton: providerRowIds.map(skeletonEntry),
    skeletonComplete: true,
    skeletonStreamCoveredThrough: SPAN_ROWS + 1,
    records: ledgerWithAssistant(PROVIDER_TURN),
    spans: [
      {
        fromOrdinal: 0,
        rowIds: providerRowIds,
        rowContext: {},
        messageIds: [PERSISTED_ASSISTANT_MESSAGE_ID],
        eventIds: [],
        contextBytes: 0,
      },
    ],
    staleSpans: [],
    invalidated: false,
  };
}

const WINDOWS: Record<Phase, TranscriptWindow> = {
  unnamed: windowFor("unnamed"),
  "named-past-row-count": windowFor("named-past-row-count"),
  "persisted-launch": windowFor("persisted-launch"),
  "persisted-remapped": windowFor("persisted-remapped"),
  "persisted-voided": windowFor("persisted-voided"),
  "persisted-reindexed": windowFor("persisted-reindexed"),
};

const MESSAGES_BY_PHASE: Record<Phase, ReadonlyArray<ChatMessage>> = {
  unnamed: STREAMING_MESSAGES,
  "named-past-row-count": STREAMING_MESSAGES,
  "persisted-launch": PERSISTED_LAUNCH_MESSAGES,
  "persisted-remapped": PERSISTED_PROVIDER_MESSAGES,
  "persisted-voided": PERSISTED_PROVIDER_MESSAGES,
  "persisted-reindexed": PERSISTED_PROVIDER_MESSAGES,
};

export function Fixture() {
  const [phase, setPhase] = useState<Phase>("unnamed");
  const subagentDrillIn = useSubagentDrillIn(true);
  useLayoutEffect(() => {
    window.__workingRowTailProbe = { setPhase };
  }, []);
  return (
    <div className="flex h-full w-full flex-col">
      <div>Phase: {phase}</div>
      <div className="min-h-0 flex-1">
        <ChatMessages
          taskTitle="Working row tail probe"
          taskId="windowed-working-row-tail"
          epicId="windowed-working-row-tail"
          hostId={null}
          payerHostId={null}
          messages={MESSAGES_BY_PHASE[phase]}
          transcriptWindow={WINDOWS[phase]}
          onVisibleOrdinalRangeChange={() => undefined}
          onFindReadOrdinalChange={() => undefined}
          baselineEpoch={0}
          hydrationSequence={0}
          coldRewrittenMessageIds={new Set()}
          backgroundItems={undefined}
          getMessageActions={() => null}
          nextStepActions={null}
          instanceId="windowed-working-row-tail"
          visible
          systemOverlayActive={false}
          scrollRequest={null}
          onScrollRequestSettled={null}
          onReaderMoved={null}
          layoutHandleRef={null}
          composerOverlayHeight={0}
          subagentDrillIn={subagentDrillIn}
        />
      </div>
    </div>
  );
}

declare global {
  interface Window {
    __workingRowTailProbe: {
      setPhase: (phase: Phase) => void;
    };
  }
}

const container = document.querySelector("#root");
if (container === null) throw new Error("probe root missing");
createRoot(container).render(<Fixture />);
