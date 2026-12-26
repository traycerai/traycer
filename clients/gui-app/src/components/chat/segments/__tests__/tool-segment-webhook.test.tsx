import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { ChatExpansionTestProviders } from "@/components/chat/__tests__/chat-expansion-test-providers";
import {
  WEBHOOK_STAMP,
  webhookCall,
} from "@/components/chat/__tests__/webhook-chat-fixtures";
import { AssistantMessageBody } from "@/components/chat/chat-message-assistant-body";
import type { MessageSegment } from "@/stores/composer/chat-store";
import { renderedCompactionMessages } from "@/stores/chats/__tests__/rendered-compaction-fixture";

function card(): MessageSegment {
  return renderedCompactionMessages(
    webhookCall("mcp__traycer_a2a__traycer_set_webhook", WEBHOOK_STAMP),
  )[0].segments[0];
}

function draw(segments: ReadonlyArray<MessageSegment>) {
  return render(
    <ChatExpansionTestProviders tileInstanceId="tool-segment-webhook-tile">
      <AssistantMessageBody
        turnId={null}
        segments={[...segments]}
        backgroundToolBlockIds={new Set<string>()}
        runState={null}
        messageId="assistant:webhook"
        elapsedStartedAt={0}
        turnHasOnlyAutonomousResumeSegments={false}
        autonomousResumeOwed={false}
        foldedBackgroundEvents={undefined}
        showCompletionFooter={false}
        pausedDurationMs={0}
        pausedSinceMs={null}
        completedAt={null}
        stopped={null}
        meta={null}
        manualRungAnchorId={null}
        routingSettledNoticeId={null}
        nextStepActions={null}
        forkAction={null}
        interviewDeliveryRetry={null}
      />
    </ChatExpansionTestProviders>,
  );
}

const CARD_NAME = { name: "Add webhook: Alerts" };

afterEach(cleanup);

describe("a webhook's card in a bot's turn", () => {
  it("is drawn for its tool call", () => {
    draw([card()]);

    expect(screen.getByRole("region", CARD_NAME)).toBeTruthy();
    expect(screen.getByText("Investigate each alert.")).toBeTruthy();
  });

  it("is drawn inside a subagent's card once that is opened", () => {
    const child = card();
    if (child.kind !== "tool") throw new Error("expected a tool segment");
    draw([
      {
        id: "scout",
        kind: "subagent",
        name: "scout",
        agentType: null,
        task: "Set up the webhook.",
        progressUpdates: [],
        result: null,
        isStreaming: false,
        endState: null,
        stopped: false,
        startedAt: null,
        durationMs: null,
        spawnToolCallId: null,
        parentId: null,
        workflowMeta: null,
        toolImageResults: [],
        children: [{ ...child, parentId: "scout" }],
      },
    ]);

    fireEvent.click(screen.getByRole("button", { name: "Subagent" }));

    expect(screen.getByRole("region", CARD_NAME)).toBeTruthy();
  });
});
