import { useEffect, useState, type ReactNode } from "react";
import type { DeferredTriggerProposalStamp } from "@traycer/protocol/persistence/epic/connector-proposal";
import { DeferredTriggerProposal } from "@/components/chat/segments/deferred-trigger-proposal";
import { ProposalRequestShell } from "@/components/chat/segments/request-shell";
import {
  ProposalEditContext,
  TriggerProposalContext,
} from "@/components/chat/segments/trigger-proposal-context";
import type { ChatStreamClientHandle } from "@/stores/chats/chat-session-store";
import { WaitingTriggers } from "@/stores/chats/waiting-triggers";
import type {
  DeferredScenario,
  RecordedFrame,
} from "../../../browser-tests/support/deferred-trigger-probe";

const HOST_ID = "host-1";
const EPIC_ID = "epic-1";
const CHAT_ID = "chat-1";
const OWNER_ID = "owner-1";
const TILE_ID = "tile-1";
const BLOCK_ID = "block-1";
const ASKED_AT = new Date().setHours(0, 1, 0, 0);

const STAMP: DeferredTriggerProposalStamp = {
  catalogueId: "sentry",
  scopeKey: "project:checkout-web",
  eventKind: "issue.created",
  filters: { levels: ["fatal"] },
  reason: "Find fatal checkout errors.",
  state: "waiting",
};

function record(frame: object): RecordedFrame {
  const fields: Record<string, string | boolean> = {};
  for (const [key, value] of Object.entries(frame)) {
    fields[key] =
      typeof value === "string" || typeof value === "boolean"
        ? value
        : `<${typeof value}>`;
  }
  return fields;
}

interface Run {
  readonly scenario: DeferredScenario;
  readonly waiting: WaitingTriggers;
}

// An approver attending a bot chat on a stream that carries deferred triggers.
function begin(scenario: DeferredScenario, sent: RecordedFrame[]): Run {
  const client: ChatStreamClientHandle = {
    sendAction: (frame) => {
      sent.push(record(frame));
    },
    close: () => undefined,
    sameTurnSteeringProtocolSupported: () => true,
    draftBlobBridgeSupported: () => false,
    requestTranscriptRange: () => undefined,
    requestResnapshot: () => undefined,
    heldRecordsLine: () => null,
    deferredTriggerProtocolSupported: () => true,
  };
  const waiting = new WaitingTriggers(
    { hostId: HOST_ID, epicId: EPIC_ID, chatId: CHAT_ID },
    new Set([TILE_ID]),
    () => client,
  );
  waiting.setEditor(TILE_ID, {
    hostId: HOST_ID,
    epicId: EPIC_ID,
    chatId: CHAT_ID,
    ownerUserId: OWNER_ID,
  });
  waiting.accept(OWNER_ID, []);
  if (scenario.status !== null) {
    waiting.status({
      kind: "waitingTriggerStatus",
      epicId: EPIC_ID,
      chatId: CHAT_ID,
      blockId: BLOCK_ID,
      status: scenario.status,
      hasBinaryPayload: false,
    });
  }
  return { scenario, waiting };
}

/** One transcript column holding one waiting-trigger block. */
export function DeferredTriggerScene({
  column,
}: {
  readonly column: string;
}): ReactNode {
  const [sent] = useState<RecordedFrame[]>([]);
  const [run, setRun] = useState<Run>(() =>
    begin({ view: "detailed", status: null }, sent),
  );
  useEffect(() => {
    window.__deferredTrigger = {
      ready: true,
      show: (scenario) => {
        sent.length = 0;
        setRun(begin(scenario, sent));
      },
      frames: () => [...sent],
    };
    return () => {
      window.__deferredTrigger = undefined;
    };
  }, [sent]);
  return (
    <main className={column} data-testid="deferred-column">
      <TriggerProposalContext
        value={{
          bot: {
            taskId: EPIC_ID,
            botOwnerKey: OWNER_ID,
            botChatId: CHAT_ID,
          },
          hostId: HOST_ID,
          canEdit: true,
          publishedCopy: false,
          waitingTriggers: run.waiting,
          connecting: false,
          connect: () => undefined,
          confirmation: () => null,
        }}
      >
        <ProposalEditContext value>
          <DeferredTriggerProposal
            blockId={BLOCK_ID}
            proposal={STAMP}
            renderRequest={
              run.scenario.view === "focused"
                ? (request) => (
                    <ProposalRequestShell
                      blockId="proposal-block"
                      request={request}
                      askedAt={ASKED_AT}
                    />
                  )
                : undefined
            }
          />
        </ProposalEditContext>
      </TriggerProposalContext>
    </main>
  );
}
