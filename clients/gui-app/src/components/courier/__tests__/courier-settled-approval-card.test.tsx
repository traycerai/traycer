import { afterEach, describe, expect, it } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { deriveToolInputDetail } from "@traycer/protocol/host/agent/gui/tool-input-detail";
import { CourierSettledApprovalCard } from "@/components/courier/courier-cards";
import type { ApprovalSegment } from "@/stores/composer/chat-store";

afterEach(() => {
  cleanup();
});

function segment(input: {
  readonly approved: boolean;
  readonly description: string | null;
  readonly toolName: string | null;
  readonly command: string | null;
}): ApprovalSegment {
  return {
    id: "approval-1",
    kind: "approval",
    toolName: input.toolName,
    description: input.description,
    inputSummary: input.command,
    inputDetail:
      input.command === null
        ? null
        : deriveToolInputDetail("bash", { command: input.command }),
    decision: { approved: input.approved, reason: null },
  };
}

describe("CourierSettledApprovalCard", () => {
  it("reads Approved for an approved command, titled by its description", () => {
    render(
      <CourierSettledApprovalCard
        segment={segment({
          approved: true,
          description: "Install the dependencies",
          toolName: "bash",
          command: "bun install",
        })}
      />,
    );
    const card = screen.getByTestId("courier-settled-approval");
    expect(card.textContent).toContain("Install the dependencies");
    expect(card.textContent).toContain("Approved");
    expect(card.textContent).toContain("bun install");
    expect(card.textContent).not.toContain("Allowed once");
    expect(card.textContent).not.toContain("Ran a command");
  });

  it("reads Denied for a denied tool call, titled by its tool name with no description", () => {
    render(
      <CourierSettledApprovalCard
        segment={segment({
          approved: false,
          description: null,
          toolName: "web_fetch",
          command: null,
        })}
      />,
    );
    const card = screen.getByTestId("courier-settled-approval");
    expect(card.textContent).toContain("web_fetch");
    expect(card.textContent).toContain("Denied");
    expect(card.textContent).not.toContain("Didn't run a command");
  });
});
