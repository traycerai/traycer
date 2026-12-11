import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import type { ToolInputDetail } from "@traycer/protocol/host/agent/gui/tool-input-detail";
import { TooltipProvider } from "@/components/ui/tooltip";
import { DecidedApprovalLine } from "../approval-segment";

afterEach(cleanup);

function renderLine(inputDetail: ToolInputDetail | null): void {
  render(
    <TooltipProvider>
      <DecidedApprovalLine
        toolName="Grep"
        description={null}
        inputSummary="TODO"
        inputDetail={inputDetail}
        decision={{ approved: true, reason: null }}
        initiallyOpen
        findUnitId="unit-1"
      />
    </TooltipProvider>,
  );
}

describe("DecidedApprovalLine input", () => {
  it("opens to the tool input panel for a call that is not a command", () => {
    renderLine({
      kind: "fields",
      entries: [
        { key: "pattern", label: "Pattern", value: "needle-in-haystack" },
        { key: "output_mode", label: "Output mode", value: "content" },
      ],
    });

    expect(screen.getByText("Pattern")).toBeDefined();
    expect(screen.getByText("needle-in-haystack")).toBeDefined();
    expect(screen.getByText("Output mode")).toBeDefined();
    expect(screen.getByText("content")).toBeDefined();
  });

  it("opens to the whole command for a command call", () => {
    renderLine({ kind: "command", command: "bun test --watch=false" });

    expect(screen.getByText("bun test --watch=false")).toBeDefined();
    expect(screen.queryByText("Pattern")).toBeNull();
  });
});
