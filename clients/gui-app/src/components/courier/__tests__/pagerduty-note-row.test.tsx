import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { contentBlockSchema } from "@traycer/protocol/persistence/epic/content-blocks";
import {
  accumulateTurnContent,
  createTurnContentState,
} from "@traycer/protocol/host/agent/gui/agent-runtime-accumulator";
import { runtimeEventSchema } from "@traycer/protocol/host/agent/gui/agent-runtime";
import { ChatExpansionTestProviders } from "@/components/chat/__tests__/chat-expansion-test-providers";
import { PLAIN_FIND_RENDERING } from "@/components/chat/__tests__/chat-find-rendering-fixture";
import { buildChatFindRows } from "@/components/chat/chat-find";
import { AssistantMessageBody } from "@/components/chat/chat-message-assistant-body";
import { courierConnectorLineOf } from "@/components/courier/courier-connector-lines";
import { projectCourierTranscript } from "@/components/courier/courier-transcript-projection";
import { renderedCompactionMessages } from "@/stores/chats/__tests__/rendered-compaction-fixture";

vi.mock("@/lib/links/open-link", () => ({ useOpenLink: () => vi.fn() }));

/** The block the computer writes, and writes again as more notes follow. */
function noteRow(...lines: ReadonlyArray<string>) {
  const { blocks } = lines.reduce(
    (state, line, at) =>
      accumulateTurnContent(
        state,
        runtimeEventSchema.parse({
          type: "tool_call.completed",
          blockId:
            "traycer_pagerduty_note:00000000-0000-4000-8000-000000000001",
          timestamp: 2000 + at,
          toolName: "traycer_pagerduty_note",
          agentMessageSend: null,
          imageResults: [],
          connectorLine: {
            kind: "changed",
            provider: "pagerduty",
            outcome: "done",
            line,
            url: "https://acme.pagerduty.com/incidents/P1",
            always: null,
          },
        }),
      ),
    createTurnContentState(),
  );
  expect(blocks).toHaveLength(1);
  return renderedCompactionMessages(contentBlockSchema.parse(blocks[0]));
}

afterEach(cleanup);

describe("the row of the notes a bot added in PagerDuty", () => {
  it("is all the Detailed view draws of its block, in its last words", () => {
    const [message] = noteRow(
      "Added a note on the incident",
      "Added a note on 2 incidents",
    );
    const { container } = render(
      <ChatExpansionTestProviders tileInstanceId="pagerduty-note-tile">
        <AssistantMessageBody
          turnId={null}
          segments={[...message.segments]}
          backgroundToolBlockIds={new Set<string>()}
          runState={null}
          messageId="assistant:note"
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

    const row = "Added a note on 2 incidents · Open in PagerDuty";
    expect(screen.getByRole("button", { name: row })).toBeDefined();
    expect(container.textContent).toBe(row);
  });

  it("is a line in the Focused view, and find counts it once in Detailed", () => {
    const messages = noteRow("Added a note on the incident");

    const focused = projectCourierTranscript({
      messages,
      judgingApprovalIds: new Set(),
      exchangePeers: new Map(),
    }).flatMap((row) => row.segments);
    expect(focused.map((segment) => courierConnectorLineOf(segment))).toEqual([
      expect.objectContaining({ line: "Added a note on the incident" }),
    ]);

    const found = buildChatFindRows(
      messages,
      "pagerduty-note-tile",
      new Set(),
      PLAIN_FIND_RENDERING,
    ).flatMap((row) => row.units.map(({ text }) => text));
    expect(found.filter((text) => text !== "")).toEqual([
      "Added a note on the incident",
    ]);
  });
});
