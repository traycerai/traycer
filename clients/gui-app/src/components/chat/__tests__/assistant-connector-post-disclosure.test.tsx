import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ConnectorPostStamp } from "@traycer/protocol/persistence/epic/outside-conversation";
import { AssistantSegment } from "@/components/chat/chat-message-assistant-body";
import type { ToolSegment } from "@/stores/composer/chat-store";

vi.mock("@/lib/links/open-link", () => ({
  useOpenLink: () => () => undefined,
}));

afterEach(cleanup);

const POST: ConnectorPostStamp = {
  sendId: "send-1",
  provider: "slack",
  place: { id: "C-eng", name: "#eng", kind: "public" },
  thread: null,
  status: "posted",
  cause: null,
  reason: null,
  text: "The deployment completed successfully.\n\nI have posted the release notes.",
  files: [],
  url: null,
  dismissed: false,
};

function postedTool(connectorPost: ConnectorPostStamp): ToolSegment {
  return {
    id: "post-1",
    kind: "tool",
    toolName: "traycer_post",
    inputSummary: null,
    inputDetail: null,
    taskTodoItems: null,
    error: null,
    agentMessageSend: null,
    managedCommand: null,
    agentMessageReceipt: null,
    agentMessageDelivery: null,
    botSendReceipt: null,
    status: "completed",
    isStreaming: false,
    endState: null,
    stopped: false,
    progress: null,
    backgroundOutput: null,
    backgroundTask: null,
    startedAt: 0,
    durationMs: null,
    parentId: null,
    imageResults: [],
    artifact: null,
    mcpApp: null,
    feedbackDraft: null,
    connectorPost,
  };
}

function renderPost(connectorPost: ConnectorPostStamp) {
  return render(
    <AssistantSegment
      id="post-1"
      segment={postedTool(connectorPost)}
      backgroundToolBlockIds={new Set()}
      nextStepActions={null}
      interviewDeliveryRetry={null}
      harnessId={null}
      turnId={null}
      settledNotice={null}
      settledNoticeFindUnitId={null}
      backgroundCard={null}
    />,
  );
}

describe("a connector post in Detailed view", () => {
  it.each<{
    readonly status: ConnectorPostStamp["status"];
    readonly dismissed: boolean;
    readonly label: string;
  }>([
    { status: "posted", dismissed: false, label: "Sent to #eng" },
    { status: "checking", dismissed: false, label: "Checking #eng" },
    { status: "failed", dismissed: false, label: "Not sent to #eng" },
    { status: "failed", dismissed: true, label: "Dismissed #eng" },
  ])(
    "shows $label and the first words, then opens the full post",
    ({ status, dismissed, label }) => {
      renderPost({ ...POST, status, dismissed });

      const disclosure = screen.getByRole("button", {
        name: new RegExp(label),
      });
      expect(disclosure.getAttribute("aria-expanded")).toBe("false");
      expect(disclosure.textContent).toContain(
        "The deployment completed successfully.",
      );
      expect(screen.queryByText(/release notes/)).toBeNull();

      fireEvent.click(disclosure);

      expect(disclosure.getAttribute("aria-expanded")).toBe("true");
      expect(
        document.querySelector('[data-chat-find-unit="segment:post-1"]')
          ?.textContent,
      ).toContain("I have posted the release notes.");
    },
  );

  it.each([
    ["## **Getting rid of aphids**\nSpray them.", "Getting rid of aphids"],
    ["**Deploy\npaused** today", "Deploy"],
    ["![](a.png) ![](b.png)", "![](a.png) ![](b.png)"],
  ])("previews %j as %s", (text, shown) => {
    renderPost({ ...POST, text });

    expect(
      screen.getByRole("button", { name: /Sent to #eng/ }).textContent,
    ).toBe(`Sent to #eng${shown}`);
  });
});
