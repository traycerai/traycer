import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ChatExpansionTestProviders } from "@/components/chat/__tests__/chat-expansion-test-providers";
import { ToolSegment } from "@/components/chat/segments/tool-segment";
import { useToolOpenStore } from "@/stores/chats/tool-open-store";
import type { MessageSegment } from "@/stores/composer/chat-store";
// Decodes any persisted block through the live schema and the real mapper.
import { renderedCompactionMessages } from "@/stores/chats/__tests__/rendered-compaction-fixture";

vi.mock("@/lib/epic-selectors", () => ({
  useEpicArtifact: () => null,
  useOpenEpicId: () => "epic-1",
}));

vi.mock("@/hooks/host/use-addressable-host-id", () => ({
  useAddressableHostId: () => "host-1",
}));

const TILE = "tool-segment-skill-call-tile";
const SKILL_ID = "traycer__bot__08b340fc1f5faf0c9820c2e6__changelog-keeper";
const SKILL_NAME = "changelog-keeper";
const FROZEN = "This skill is frozen.";

/** A refused call of a Traycer skill by its catalog id, projected as the chat shows it. */
function refusedSkillCall() {
  const segment = renderedCompactionMessages({
    type: "tool_call",
    blockId: "tool-skill-row",
    status: "errored",
    timestamp: 3000,
    startedAt: 2000,
    endedAt: 3000,
    toolName: "skill",
    inputSummary: null,
    inputDetail: {
      kind: "fields",
      entries: [{ key: "id", label: "Id", value: SKILL_ID }],
    },
    error: FROZEN,
  })
    .flatMap((message) => message.segments)
    .find(
      (each): each is Extract<MessageSegment, { kind: "tool" }> =>
        each.kind === "tool",
    );
  if (segment === undefined) throw new Error("the call was not projected");
  return segment;
}

function renderRow() {
  const segment = refusedSkillCall();
  return render(
    <QueryClientProvider client={new QueryClient()}>
      <ChatExpansionTestProviders tileInstanceId={TILE}>
        <ToolSegment
          headerFindUnitId={null}
          id={segment.id}
          toolName={segment.toolName}
          inputSummary={segment.inputSummary}
          inputDetail={segment.inputDetail}
          imageResults={[]}
          artifact={null}
          mcpApp={null}
          feedbackDraft={null}
          sandbox={null}
          skillChange={null}
          error={segment.error}
          agentMessageSend={null}
          managedCommand={null}
          agentMessageReceipt={null}
          agentMessageDelivery={null}
          isStreaming={false}
          endState={null}
          stopped={false}
          progress={null}
          backgroundOutput={null}
          backgroundTask={false}
          startedAt={0}
          durationMs={null}
          variant="row"
        />
      </ChatExpansionTestProviders>
    </QueryClientProvider>,
  );
}

afterEach(() => {
  useToolOpenStore.getState().reset(TILE);
  cleanup();
});

describe("<ToolSegment /> on a refused call of a Traycer skill", () => {
  it("paints the skill's plain name on the row, and shows the error alone when it opens, with no Id field repeating the name", () => {
    renderRow();

    const header = screen.getByRole("button", { name: /changelog-keeper/ });
    expect(header.textContent).toContain(SKILL_NAME);
    expect(screen.queryByText(/traycer__bot__/)).toBeNull();

    fireEvent.click(header);

    expect(screen.getByText(FROZEN)).toBeTruthy();
    expect(screen.queryByText("Id")).toBeNull();
  });
});
