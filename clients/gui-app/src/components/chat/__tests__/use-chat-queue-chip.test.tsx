import type { ReactNode } from "react";
import { renderHook } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import type {
  ChatQueuedPromptItem,
  OpenChatQueuedPromptItem,
} from "@traycer/protocol/host/agent/gui/subscribe";
import {
  NO_QUEUED_MESSAGE_STAGES,
  QueuedMessageStagesContext,
} from "@/components/chat/queued-message-stages";
import { useChatQueueChip } from "@/components/chat/use-chat-queue-chip";
import type { ChatSessionState } from "@/stores/chats/chat-session-store";
import { optimisticQueuedItemId } from "@/stores/chats/optimistic-queue";

type Queue = ChatSessionState["queue"];

function fromPerson(queueItemId: string): ChatQueuedPromptItem {
  return {
    kind: "prompt",
    queueItemId,
    messageId: `${queueItemId}-message`,
    message: {
      kind: "user",
      content: { type: "doc", content: [] },
      browserAnnotations: [],
    },
    sender: { type: "user", userId: "owner-1" },
    settings: {
      ultracode: false,
      harnessId: "codex",
      model: "codex-test",
      permissionMode: "supervised",
      reasoningEffort: "medium",
      serviceTier: null,
      agentMode: "epic",
      profileId: null,
    },
    accountContext: { type: "PERSONAL" },
    sentFromHostId: null,
    delivery: "next_turn",
    status: "pending",
    targetTurnId: null,
    steerRequest: null,
    fallbackReason: null,
    createdAt: 1,
    updatedAt: 1,
  };
}

function fromAgent(queueItemId: string): ChatQueuedPromptItem {
  return {
    ...fromPerson(queueItemId),
    sender: {
      type: "agent",
      harnessId: "claude",
      agentId: "agent-1",
      displayName: "Reviewer",
      reply: { expectsReply: false },
      inReplyTo: null,
    },
  };
}

function queueOf(
  status: Queue["status"],
  items: ReadonlyArray<OpenChatQueuedPromptItem>,
): Queue {
  return { status, items: [...items] };
}

function renderChip(first: Queue, unconfirmed: ReadonlyArray<string>) {
  const stages = {
    ...NO_QUEUED_MESSAGE_STAGES,
    unconfirmedSendActionIds: new Set(unconfirmed),
  };
  return renderHook(
    ({ queue }) => useChatQueueChip({ queue, hotspotRef: null }),
    {
      initialProps: { queue: first },
      wrapper: (props: { readonly children: ReactNode }) => (
        <QueuedMessageStagesContext value={stages}>
          {props.children}
        </QueuedMessageStagesContext>
      ),
    },
  );
}

describe("useChatQueueChip", () => {
  it("draws no chip for an empty queue", () => {
    expect(renderChip(queueOf("idle", []), []).result.current).toBeNull();
  });

  it("counts every waiting message and says how many come from agents", () => {
    const { result } = renderChip(
      queueOf("running", [fromPerson("a"), fromPerson("b"), fromAgent("c")]),
      [],
    );

    expect(result.current).toMatchObject({
      text: "3",
      tone: "default",
      label: "Message queue. 2 messages · 1 from an agent.",
    });
  });

  it("asks for attention while the queue is paused", () => {
    const { result } = renderChip(queueOf("paused", [fromPerson("a")]), []);

    expect(result.current).toMatchObject({
      tone: "attention",
      label: "Message queue. 1 message, paused.",
      detail: "1 message · paused",
    });
  });

  it("asks for attention while a message may not have been sent", () => {
    const { result } = renderChip(
      queueOf("running", [fromPerson(optimisticQueuedItemId("send-1"))]),
      ["send-1"],
    );

    expect(result.current).toMatchObject({
      tone: "attention",
      label: "Message queue. 1 message, couldn't check whether one was sent.",
    });
  });

  it("rings for each message a person queues, and for nothing else", () => {
    const { result, rerender } = renderChip(
      queueOf("running", [fromPerson("a")]),
      [],
    );
    const pulses: Array<string | null | undefined> = [
      result.current?.pulseToken,
    ];
    for (const items of [
      [fromPerson("a"), fromAgent("b")],
      [fromPerson("a"), fromAgent("b"), fromPerson("c")],
      [fromPerson("c")],
      [fromPerson("c"), fromPerson("d")],
    ]) {
      rerender({ queue: queueOf("running", items) });
      pulses.push(result.current?.pulseToken);
    }

    const [first, agent, second, sent, third] = pulses;
    expect(agent).toBe(first);
    expect(second).not.toBe(agent);
    expect(sent).toBe(second);
    expect(third).not.toBe(sent);
  });
});
