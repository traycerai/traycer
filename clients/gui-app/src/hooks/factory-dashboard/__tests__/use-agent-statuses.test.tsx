import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, renderHook } from "@testing-library/react";
import type { ReactNode } from "react";
import { useAgentStatuses } from "@/hooks/factory-dashboard/use-agent-statuses";
import { RunnerHostContext } from "@/providers/runner-host-context";
import {
  BUYING_CASES,
  enterBuyingCase,
  leaveBuyingCase,
} from "../../../../__tests__/buying-cases";
import { createFakeRunnerHost } from "../../../../__tests__/create-fake-runner-host";

// What the task's page knows of its chats is a live read of the task.
vi.mock("@/components/task-bots/task-panel/use-task-bots", () => {
  const chats: never[] = [];
  const reasons = new Map([["chat-1", "credits"]]);
  return {
    useOpenTaskChatRows: () => chats,
    useTaskNeedsYou: () => reasons,
  };
});
vi.mock("@/lib/epic-selectors", () => ({
  useEpicPermissionRole: () => "owner",
}));

const AGENTS = ["chat-1"];

describe("what a dashboard agent out of credits asks of the person", () => {
  afterEach(() => {
    cleanup();
    leaveBuyingCase();
  });

  it.each(BUYING_CASES)("asks on $name", (buyingCase) => {
    const runnerHost = createFakeRunnerHost({
      appStorefront: enterBuyingCase(buyingCase),
    });
    const { result } = renderHook(() => useAgentStatuses("epic-1", AGENTS), {
      wrapper: ({ children }: { readonly children: ReactNode }) => (
        <RunnerHostContext value={runnerHost}>{children}</RunnerHostContext>
      ),
    });

    expect(result.current.get("chat-1")?.needsYou?.ask).toBe(
      buyingCase.offer === "link" ? "add credits" : "out of credits",
    );
  });
});
