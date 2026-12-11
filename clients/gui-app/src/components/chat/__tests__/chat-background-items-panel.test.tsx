import {
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { TooltipProvider } from "@/components/ui/tooltip";
import {
  disposeManagedCommandChatSessions,
  installManagedCommandChatSession,
} from "@/stores/managed-commands/test-support/managed-command-chat-session";
import type { BackgroundItem } from "@traycer/protocol/host/agent/gui/subscribe";
import type { ChatPortForward } from "@traycer/protocol/host/port-forward";
import type { ManagedCommand } from "@traycer/protocol/host/managed-command/unary-schemas";

// The one faked boundary: the host RPCs behind the managed-command rows. This
// suite is about how background items nest and read; the managed-command
// surfaces have their own suite.
vi.mock(
  "@/hooks/managed-command/use-managed-command-lifecycle-mutations",
  () => ({
    useManagedCommandStart: () => ({ mutate: vi.fn(), isPending: false }),
    useManagedCommandStop: () => ({ mutate: vi.fn(), isPending: false }),
    useManagedCommandStopAll: () => ({ mutate: vi.fn(), isPending: false }),
    useManagedCommandStopAllIsPending: () => false,
    useManagedCommandDelete: () => ({ mutate: vi.fn(), isPending: false }),
    useManagedCommandConfigureIsPending: () => false,
    useManagedCommandRelaunchOnHostRestart: (
      _target: unknown,
      streamed: { relaunchOnHostRestart: boolean },
    ) => streamed.relaunchOnHostRestart,
    useManagedCommandConfigure: () => ({ mutate: vi.fn(), isPending: false }),
    useManagedCommandDeliverHeld: () => ({ mutate: vi.fn(), isPending: false }),
    useManagedCommandDeliverHeldIsPending: () => false,
  }),
);

// A port-forward row reaches out to the tab's real host client and the host
// directory; neither is this suite's concern (the row's own behavior has its
// coverage in `port-forward-row.test.tsx`), so both are faked the same way
// that file fakes them.
const portForwardStopRequestSpy = vi.fn();
vi.mock("@/hooks/host/use-tab-host-client", () => ({
  useTabHostClient: () => ({
    request: portForwardStopRequestSpy,
    getActiveHostId: () => "host-1",
  }),
}));
vi.mock("@/hooks/host/use-host-directory-list-query", () => ({
  useHostDirectoryList: () => ({ data: [] }),
}));
vi.mock("@/lib/links/open-link", () => ({
  useOpenLink: () => vi.fn(),
}));

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { BackgroundItemsPanel } from "@/components/chat/chat-background-items-panel";
import { ChatStatusReadOnlyContext } from "@/components/chat/chat-status-capabilities";
import { TabHostProvider } from "@/components/epic-canvas/tab-host-provider";

// A port-forward row's Stop control is wired through a real `useMutation`,
// which needs a QueryClient above it even though no test here actually
// dispatches it.
const queryClient = new QueryClient({
  defaultOptions: { mutations: { retry: false } },
});

describe("<BackgroundItemsPanel />", () => {
  afterEach(() => {
    cleanup();
    vi.clearAllMocks();
    disposeManagedCommandChatSessions();
  });

  it("renders nested background items under their parents and keeps nested stops per row", () => {
    const onItemClick = vi.fn();
    const onStopItem = vi.fn(() => null);
    const parent = backgroundItem({
      taskId: "parent-agent",
      kind: "subagent",
      title: "Parent agent",
      blockId: "parent-agent",
      parentTaskId: null,
      scheduledFor: null,
    });
    const child = backgroundItem({
      taskId: "child-command",
      kind: "command",
      title: "Child command",
      blockId: "child-command-tool",
      parentTaskId: "parent-agent",
      scheduledFor: null,
      individualStopUnavailable: null,
    });
    const grandchild = backgroundItem({
      taskId: "grandchild-monitor",
      kind: "monitor",
      title: "Grandchild monitor",
      blockId: "grandchild-monitor-tool",
      parentTaskId: "child-command",
      scheduledFor: null,
    });

    renderPanel({
      items: [parent, child, grandchild],
      onItemClick,
      onStopItem,
      onStopAll: () => null,
    });

    fireEvent.click(
      screen.getByRole("button", { name: /Background.*1 running/ }),
    );

    const parentButton = screen.getByRole("button", {
      name: /Parent agent.*Sub-agent/,
    });
    const childButton = screen.getByRole("button", {
      name: /Child command.*Command/,
    });
    const grandchildButton = screen.getByRole("button", {
      name: /Grandchild monitor.*Monitor/,
    });

    expect(
      parentButton.compareDocumentPosition(childButton) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(
      childButton.compareDocumentPosition(grandchildButton) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(screen.getAllByRole("group")).toHaveLength(2);

    fireEvent.click(childButton);
    expect(onItemClick).toHaveBeenCalledWith(child);

    fireEvent.click(screen.getByRole("button", { name: "Stop Command" }));
    expect(onStopItem).toHaveBeenCalledWith("child-command");
  });

  it("keeps nested child rows in current item order after reordering", () => {
    const parent = backgroundItem({
      taskId: "parent-agent",
      kind: "subagent",
      title: "Parent agent",
      blockId: "parent-agent",
      parentTaskId: null,
      scheduledFor: null,
    });
    const firstChild = backgroundItem({
      taskId: "first-child-command",
      kind: "command",
      title: "First child",
      blockId: "first-child-command-tool",
      parentTaskId: "parent-agent",
      scheduledFor: null,
      individualStopUnavailable: null,
    });
    const secondChild = backgroundItem({
      taskId: "second-child-command",
      kind: "command",
      title: "Second child",
      blockId: "second-child-command-tool",
      parentTaskId: "parent-agent",
      scheduledFor: null,
      individualStopUnavailable: null,
    });
    const firstGrandchild = backgroundItem({
      taskId: "first-grandchild-monitor",
      kind: "monitor",
      title: "First grandchild",
      blockId: "first-grandchild-monitor-tool",
      parentTaskId: "first-child-command",
      scheduledFor: null,
    });
    const secondGrandchild = backgroundItem({
      taskId: "second-grandchild-monitor",
      kind: "monitor",
      title: "Second grandchild",
      blockId: "second-grandchild-monitor-tool",
      parentTaskId: "first-child-command",
      scheduledFor: null,
    });

    const { rerender } = renderPanel({
      items: [
        parent,
        firstChild,
        secondChild,
        firstGrandchild,
        secondGrandchild,
      ],
      onItemClick: () => undefined,
      onStopItem: () => null,
      onStopAll: () => null,
    });

    fireEvent.click(
      screen.getByRole("button", { name: /Background.*1 running/ }),
    );

    rerender(
      panelElement({
        items: [
          parent,
          secondChild,
          firstChild,
          secondGrandchild,
          firstGrandchild,
        ],
        onItemClick: () => undefined,
        onStopItem: () => null,
        onStopAll: () => null,
      }),
    );

    const secondChildButton = screen.getByRole("button", {
      name: /Second child.*Command/,
    });
    const firstChildButton = screen.getByRole("button", {
      name: /First child.*Command/,
    });
    const secondGrandchildButton = screen.getByRole("button", {
      name: /Second grandchild.*Monitor/,
    });
    const firstGrandchildButton = screen.getByRole("button", {
      name: /First grandchild.*Monitor/,
    });

    expect(
      secondChildButton.compareDocumentPosition(firstChildButton) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(
      secondGrandchildButton.compareDocumentPosition(firstGrandchildButton) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
  });

  it("keeps an orphaned child under the remembered parent title", () => {
    const parent = backgroundItem({
      taskId: "parent-agent",
      kind: "subagent",
      title: "Remembered parent",
      blockId: "parent-agent",
      parentTaskId: null,
      scheduledFor: null,
    });
    const child = backgroundItem({
      taskId: "child-command",
      kind: "command",
      title: "Still running child",
      blockId: "child-command-tool",
      parentTaskId: "parent-agent",
      scheduledFor: null,
      individualStopUnavailable: null,
    });

    const { rerender } = renderPanel({
      items: [parent, child],
      onItemClick: () => undefined,
      onStopItem: () => null,
      onStopAll: () => null,
    });

    fireEvent.click(
      screen.getByRole("button", { name: /Background.*1 running/ }),
    );

    rerender(
      panelElement({
        items: [child],
        onItemClick: () => undefined,
        onStopItem: () => null,
        onStopAll: () => null,
      }),
    );

    const rememberedParent = screen.getByText("Remembered parent");
    const childButton = screen.getByRole("button", {
      name: /Still running child.*Command/,
    });

    expect(
      rememberedParent.compareDocumentPosition(childButton) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(
      screen.queryByRole("button", { name: /Remembered parent.*Sub-agent/ }),
    ).toBeNull();
    expect(screen.getByRole("button", { name: "Stop Command" })).toBeTruthy();
  });

  it("keeps a cold orphaned child under a synthetic parent row", () => {
    const child = backgroundItem({
      taskId: "child-command",
      kind: "command",
      title: "Cold orphan child",
      blockId: "child-command-tool",
      parentTaskId: "parent-agent",
      scheduledFor: null,
      individualStopUnavailable: null,
    });

    renderPanel({
      items: [child],
      onItemClick: () => undefined,
      onStopItem: () => null,
      onStopAll: () => null,
    });

    fireEvent.click(
      screen.getByRole("button", { name: /Background.*1 running/ }),
    );

    const syntheticParent = screen.getByText("parent-agent");
    const childButton = screen.getByRole("button", {
      name: /Cold orphan child.*Command/,
    });

    expect(
      syntheticParent.compareDocumentPosition(childButton) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
  });

  it("prunes remembered parent rows once no current item references them", () => {
    const parent = backgroundItem({
      taskId: "parent-agent",
      kind: "subagent",
      title: "Remembered parent",
      blockId: "parent-agent",
      parentTaskId: null,
      scheduledFor: null,
    });
    const child = backgroundItem({
      taskId: "child-command",
      kind: "command",
      title: "Still running child",
      blockId: "child-command-tool",
      parentTaskId: "parent-agent",
      scheduledFor: null,
      individualStopUnavailable: null,
    });
    const laterChild = backgroundItem({
      taskId: "later-child-command",
      kind: "command",
      title: "Later child",
      blockId: "later-child-command-tool",
      parentTaskId: "parent-agent",
      scheduledFor: null,
      individualStopUnavailable: null,
    });

    const { rerender } = renderPanel({
      items: [parent, child],
      onItemClick: () => undefined,
      onStopItem: () => null,
      onStopAll: () => null,
    });

    fireEvent.click(
      screen.getByRole("button", { name: /Background.*1 running/ }),
    );

    rerender(
      panelElement({
        items: [],
        onItemClick: () => undefined,
        onStopItem: () => null,
        onStopAll: () => null,
      }),
    );
    rerender(
      panelElement({
        items: [laterChild],
        onItemClick: () => undefined,
        onStopItem: () => null,
        onStopAll: () => null,
      }),
    );

    expect(screen.queryByText("Remembered parent")).toBeNull();
    expect(screen.getByText("parent-agent")).toBeTruthy();
  });

  describe("header dot", () => {
    const pulseInput = {
      onItemClick: () => undefined,
      onStopItem: () => null,
      onStopAll: () => null,
    };

    it("rings while a task is running", () => {
      const { container } = renderPanel({
        ...pulseInput,
        items: [
          backgroundItem({
            taskId: "agent-1",
            kind: "subagent",
            title: "Researcher",
            blockId: "agent-1",
            parentTaskId: null,
            scheduledFor: null,
          }),
        ],
      });
      expect(screen.getByLabelText("Background activity")).not.toBeNull();
      expect(container.querySelector(".status-ping")).not.toBeNull();
    });

    it("rings while a managed shell is running", () => {
      const session = installManagedCommandChatSession({
        epicId: "epic-1",
        chatId: "chat-1",
        hostId: "host-1",
      });
      session.setCommands([
        managedCommand({
          id: "cmd-1",
          monitoring: false,
          description: "dev server",
        }),
      ]);
      try {
        const { container } = renderPanel({ ...pulseInput, items: [] });
        expect(container.querySelector(".status-ping")).not.toBeNull();
      } finally {
        session.dispose();
        disposeManagedCommandChatSessions();
      }
    });

    it("holds still for a wake alone", () => {
      const { container } = renderPanel({
        ...pulseInput,
        items: [
          backgroundItem({
            taskId: "wake-1",
            kind: "wakeup",
            title: "Review status",
            blockId: "wake-1",
            parentTaskId: null,
            scheduledFor: new Date(2026, 0, 2, 9, 30).getTime(),
          }),
        ],
      });
      expect(screen.getByLabelText("Background activity")).not.toBeNull();
      expect(container.querySelector(".status-ping")).toBeNull();
    });

    it("holds still for a port forward alone", () => {
      const session = installManagedCommandChatSession({
        epicId: "epic-1",
        chatId: "chat-1",
        hostId: "host-1",
      });
      session.setCommands([]);
      session.setPortForwards([forward({ forwardId: "forward-1" })]);
      try {
        const { container } = renderPanel({ ...pulseInput, items: [] });
        expect(screen.getByLabelText("Background activity")).not.toBeNull();
        expect(container.querySelector(".status-ping")).toBeNull();
      } finally {
        session.dispose();
        disposeManagedCommandChatSessions();
      }
    });

    it("holds still for a held shell alone", () => {
      const session = installManagedCommandChatSession({
        epicId: "epic-1",
        chatId: "chat-1",
        hostId: "host-1",
      });
      const held = managedCommand({
        id: "cmd-held",
        monitoring: true,
        description: "deploy watcher",
      });
      session.setCommands([held]);
      session.setHeldUpdates([
        { commandId: held.id, description: held.description, heldAtMs: 10 },
      ]);
      try {
        const { container } = renderPanel({ ...pulseInput, items: [] });
        expect(screen.getByLabelText("Background activity")).not.toBeNull();
        expect(container.querySelector(".status-ping")).toBeNull();
      } finally {
        session.dispose();
        disposeManagedCommandChatSessions();
      }
    });
  });

  it("renders wakeup rows with scheduled time and cancel affordance", () => {
    const onStopItem = vi.fn(() => null);
    const scheduledFor = new Date(2026, 0, 2, 9, 30).getTime();
    const wakeup = backgroundItem({
      taskId: "wake-tool",
      kind: "wakeup",
      title: "Review status",
      blockId: "wake-tool",
      parentTaskId: null,
      scheduledFor,
    });

    renderPanel({
      items: [wakeup],
      onItemClick: () => undefined,
      onStopItem,
      onStopAll: () => null,
    });

    fireEvent.click(
      screen.getByRole("button", { name: /Background.*1 waiting/ }),
    );

    expect(
      screen.getByRole("button", {
        name: /Waiting until 09:30 · Review status.*Wake/,
      }),
    ).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Cancel wake" }));
    expect(onStopItem).toHaveBeenCalledWith("wake-tool");
  });

  it("renders an mcp row with structured identity, live elapsed, and its stop affordance", () => {
    const onStopItem = vi.fn(() => null);
    const mcp = backgroundItem({
      taskId: "mcp-task",
      kind: "mcp",
      title: "probe/slow_op",
      blockId: "tool-9",
      parentTaskId: null,
      serverName: "probe",
      toolName: "slow_op",
      startedAt: Date.now() - 65_000,
    });

    renderPanel({
      items: [mcp],
      onItemClick: () => undefined,
      onStopItem,
      onStopAll: () => null,
    });

    fireEvent.click(
      screen.getByRole("button", { name: /Background.*1 running/ }),
    );

    const row = screen.getByRole("button", {
      name: /probe · slow_op.*1m 5s.*MCP tool/,
    });
    expect(row).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Stop MCP tool" }));
    expect(onStopItem).toHaveBeenCalledWith("mcp-task");
  });

  it("hides the mcp elapsed counter when the host predates startedAt", () => {
    const mcp = backgroundItem({
      taskId: "mcp-task",
      kind: "mcp",
      title: "probe/slow_op",
      blockId: "tool-9",
      parentTaskId: null,
      serverName: "probe",
      toolName: "slow_op",
      startedAt: null,
    });

    renderPanel({
      items: [mcp],
      onItemClick: () => undefined,
      onStopItem: () => null,
      onStopAll: () => null,
    });

    fireEvent.click(
      screen.getByRole("button", { name: /Background.*1 running/ }),
    );

    const row = screen.getByRole("button", { name: /probe · slow_op/ });
    expect(row.textContent).toBe("probe · slow_opMCP tool");
  });

  it("renders a workflow row with its phase/active-label/counts summary and Workflow chip", () => {
    const onItemClick = vi.fn();
    const workflow = backgroundItem({
      taskId: "workflow-1",
      kind: "workflow",
      title: "max-effort-review",
      blockId: "workflow-1",
      parentTaskId: null,
      phase: "Verify",
      activeLabel: "verify:chat-loss",
      agentsStarted: 47,
      agentsFinished: 31,
    });

    renderPanel({
      items: [workflow],
      onItemClick,
      onStopItem: () => null,
      onStopAll: () => null,
    });

    fireEvent.click(
      screen.getByRole("button", { name: /Background.*1 running/ }),
    );

    const row = screen.getByRole("button", {
      name: /max-effort-review — Verify · verify:chat-loss · 31\/47 done.*Workflow/,
    });
    expect(row).toBeTruthy();

    fireEvent.click(row);
    expect(onItemClick).toHaveBeenCalledWith(workflow);
  });

  it("falls back to the plain title when a workflow row has no progress yet", () => {
    const workflow = backgroundItem({
      taskId: "workflow-2",
      kind: "workflow",
      title: "fresh-workflow",
      blockId: "workflow-2",
      parentTaskId: null,
      phase: null,
      activeLabel: null,
      agentsStarted: null,
      agentsFinished: null,
    });

    renderPanel({
      items: [workflow],
      onItemClick: () => undefined,
      onStopItem: () => null,
      onStopAll: () => null,
    });

    fireEvent.click(
      screen.getByRole("button", { name: /Background.*1 running/ }),
    );

    expect(
      screen.getByRole("button", { name: /^fresh-workflow.*Workflow/ }),
    ).toBeTruthy();
  });

  it("stops a workflow row via its own stop affordance", () => {
    const onStopItem = vi.fn(() => null);
    const workflow = backgroundItem({
      taskId: "workflow-3",
      kind: "workflow",
      title: "review-fleet",
      blockId: "workflow-3",
      parentTaskId: null,
      phase: "Find",
      activeLabel: "find:host-core",
      agentsStarted: 10,
      agentsFinished: 2,
    });

    renderPanel({
      items: [workflow],
      onItemClick: () => undefined,
      onStopItem,
      onStopAll: () => null,
    });

    fireEvent.click(
      screen.getByRole("button", { name: /Background.*1 running/ }),
    );
    fireEvent.click(screen.getByRole("button", { name: "Stop Workflow" }));
    expect(onStopItem).toHaveBeenCalledWith("workflow-3");
  });

  it("nests a fleet-attributed command under its owning workflow row", () => {
    const workflow = backgroundItem({
      taskId: "workflow-4",
      kind: "workflow",
      title: "review-fleet",
      blockId: "workflow-4",
      parentTaskId: null,
      phase: "Find",
      activeLabel: "find:host-core",
      agentsStarted: 10,
      agentsFinished: 2,
    });
    const fleetCommand = backgroundItem({
      taskId: "fleet-command",
      kind: "command",
      title: "bun run compile",
      blockId: "fleet-command-tool",
      parentTaskId: "workflow-4",
      scheduledFor: null,
      individualStopUnavailable: null,
    });

    renderPanel({
      items: [workflow, fleetCommand],
      onItemClick: () => undefined,
      onStopItem: () => null,
      onStopAll: () => null,
    });

    fireEvent.click(
      screen.getByRole("button", { name: /Background.*1 running/ }),
    );

    const workflowRow = screen.getByRole("button", {
      name: /review-fleet.*Workflow/,
    });
    const commandRow = screen.getByRole("button", {
      name: /bun run compile.*Command/,
    });
    expect(
      workflowRow.compareDocumentPosition(commandRow) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(screen.getAllByRole("group")).toHaveLength(1);
  });

  it("disables a gated command's own stop button while a sibling row's stop stays enabled", () => {
    const gatedCommand = backgroundItem({
      taskId: "gated-command",
      kind: "command",
      title: "Codex command",
      blockId: "gated-command-tool",
      parentTaskId: null,
      scheduledFor: null,
      individualStopUnavailable: {
        providerLabel: "Codex",
        minVersion: "0.146.0",
      },
    });
    const subagent = backgroundItem({
      taskId: "sub-agent",
      kind: "subagent",
      title: "Sub agent",
      blockId: "sub-agent",
      parentTaskId: null,
      scheduledFor: null,
    });

    renderPanel({
      items: [gatedCommand, subagent],
      onItemClick: () => undefined,
      onStopItem: () => null,
      onStopAll: () => null,
    });

    fireEvent.click(
      screen.getByRole("button", { name: /Background.*2 running/ }),
    );

    const gatedStopButton = screen.getByRole<HTMLButtonElement>("button", {
      name: "Stopping this command needs Codex 0.146.0 or newer. Use Stop all to stop the Codex session.",
    });
    expect(gatedStopButton.disabled).toBe(true);

    const subagentStopButton = screen.getByRole<HTMLButtonElement>("button", {
      name: "Stop Sub-agent",
    });
    expect(subagentStopButton.disabled).toBe(false);
  });

  it("escalates Stop all to a confirm dialog when a gated command is present, firing the session stop only on confirm", () => {
    const onStopAll = vi.fn(() => null);
    const onStopSession = vi.fn(() => "action-1");
    const gatedCommand = backgroundItem({
      taskId: "gated-command",
      kind: "command",
      title: "Codex command",
      blockId: "gated-command-tool",
      parentTaskId: null,
      scheduledFor: null,
      individualStopUnavailable: {
        providerLabel: "Codex",
        minVersion: "0.146.0",
      },
    });

    renderPanel({
      items: [gatedCommand],
      onItemClick: () => undefined,
      onStopItem: () => null,
      onStopAll,
      onStopSession,
    });

    fireEvent.click(screen.getByTestId("background-stop-all"));
    expect(screen.getByTestId("confirm-destructive-dialog")).toBeTruthy();
    expect(onStopAll).not.toHaveBeenCalled();

    fireEvent.click(screen.getByTestId("confirm-cancel"));
    expect(onStopSession).not.toHaveBeenCalled();
    expect(screen.queryByTestId("confirm-destructive-dialog")).toBeNull();

    fireEvent.click(screen.getByTestId("background-stop-all"));
    fireEvent.click(screen.getByTestId("confirm-action"));
    expect(onStopSession).toHaveBeenCalledTimes(1);
    expect(onStopAll).not.toHaveBeenCalled();
  });

  it("keeps Stop all's plain behavior when no command needs the session escalation", () => {
    const onStopAll = vi.fn(() => null);
    const onStopSession = vi.fn(() => null);
    const command = backgroundItem({
      taskId: "plain-command",
      kind: "command",
      title: "Plain command",
      blockId: "plain-command-tool",
      parentTaskId: null,
      scheduledFor: null,
      individualStopUnavailable: null,
    });

    renderPanel({
      items: [command],
      onItemClick: () => undefined,
      onStopItem: () => null,
      onStopAll,
      onStopSession,
    });

    fireEvent.click(screen.getByTestId("background-stop-all"));

    expect(onStopAll).toHaveBeenCalledTimes(1);
    expect(onStopSession).not.toHaveBeenCalled();
    expect(screen.queryByTestId("confirm-destructive-dialog")).toBeNull();
  });

  it("mentions the active turn in the confirm dialog only when a turn is active", () => {
    const gatedCommand = backgroundItem({
      taskId: "gated-command",
      kind: "command",
      title: "Codex command",
      blockId: "gated-command-tool",
      parentTaskId: null,
      scheduledFor: null,
      individualStopUnavailable: {
        providerLabel: "Codex",
        minVersion: "0.146.0",
      },
    });

    const { rerender } = renderPanel({
      items: [gatedCommand],
      onItemClick: () => undefined,
      onStopItem: () => null,
      onStopAll: () => null,
      turnActive: false,
    });

    fireEvent.click(screen.getByTestId("background-stop-all"));
    expect(
      screen.getByTestId("confirm-destructive-dialog").textContent,
    ).not.toContain("The active turn will also be stopped.");

    rerender(
      panelElement({
        items: [gatedCommand],
        onItemClick: () => undefined,
        onStopItem: () => null,
        onStopAll: () => null,
        turnActive: true,
      }),
    );

    expect(
      screen.getByTestId("confirm-destructive-dialog").textContent,
    ).toContain("The active turn will also be stopped.");
  });

  it("counts every affected row, not just root groups, in the session-stop confirm dialog", () => {
    const gatedCommand = backgroundItem({
      taskId: "gated-command",
      kind: "command",
      title: "Codex command",
      blockId: "gated-command-tool",
      parentTaskId: null,
      scheduledFor: null,
      individualStopUnavailable: {
        providerLabel: "Codex",
        minVersion: "0.146.0",
      },
    });
    const firstChild = backgroundItem({
      taskId: "child-one",
      kind: "subagent",
      title: "Child one",
      blockId: "child-one",
      parentTaskId: "gated-command",
      scheduledFor: null,
    });
    const secondChild = backgroundItem({
      taskId: "child-two",
      kind: "subagent",
      title: "Child two",
      blockId: "child-two",
      parentTaskId: "gated-command",
      scheduledFor: null,
    });

    renderPanel({
      items: [gatedCommand, firstChild, secondChild],
      onItemClick: () => undefined,
      onStopItem: () => null,
      onStopAll: () => null,
      onStopSession: () => "action-1",
    });

    fireEvent.click(screen.getByTestId("background-stop-all"));

    expect(
      screen.getByTestId("confirm-destructive-dialog").textContent,
    ).toContain("Stopping the session ends all 3 background items.");
  });

  it("excludes wakeups from the session-stop confirm dialog's count - a session stop can't end a host-owned wake", () => {
    const gatedCommand = backgroundItem({
      taskId: "gated-command",
      kind: "command",
      title: "Codex command",
      blockId: "gated-command-tool",
      parentTaskId: null,
      scheduledFor: null,
      individualStopUnavailable: {
        providerLabel: "Codex",
        minVersion: "0.146.0",
      },
    });
    const child = backgroundItem({
      taskId: "child-command",
      kind: "command",
      title: "Child command",
      blockId: "child-command-tool",
      parentTaskId: "gated-command",
      scheduledFor: null,
      individualStopUnavailable: null,
    });
    const wakeup = backgroundItem({
      taskId: "wake-task",
      kind: "wakeup",
      title: "Review status",
      blockId: "wake-tool",
      parentTaskId: null,
      scheduledFor: 1_769_000_000_000,
    });

    renderPanel({
      items: [gatedCommand, child, wakeup],
      onItemClick: () => undefined,
      onStopItem: () => null,
      onStopAll: () => null,
      onStopSession: () => "action-1",
    });

    fireEvent.click(screen.getByTestId("background-stop-all"));

    expect(
      screen.getByTestId("confirm-destructive-dialog").textContent,
    ).toContain("Stopping the session ends all 2 background items.");
  });

  it("titles a fallback-wait row with the provider display name and a 12-hour resume time", () => {
    const at = new Date(2026, 5, 15, 15, 0, 0).getTime();
    const wait = backgroundItem({
      kind: "fallback-wait",
      taskId: "wait-1",
      title: "raw title should not win",
      blockId: "wait-1",
      parentTaskId: null,
      scheduledFor: at,
      providerId: "claude-code",
      profileLabel: "work-account",
    });
    const ambient = backgroundItem({
      kind: "fallback-wait",
      taskId: "wait-ambient",
      title: "ambient wait",
      blockId: "wait-ambient",
      parentTaskId: null,
      scheduledFor: at,
      providerId: "claude-code",
      profileLabel: null,
    });
    const wakeup = backgroundItem({
      kind: "wakeup",
      taskId: "wake-1",
      title: "Review status",
      blockId: "wake-1",
      parentTaskId: null,
      scheduledFor: at,
    });

    renderPanel({
      items: [wait, wakeup],
      onItemClick: () => undefined,
      onStopItem: () => null,
      onStopAll: () => null,
    });
    fireEvent.click(screen.getByRole("button", { name: /Background/ }));

    // Derived from the SAME formatter `formatClockTime` uses, rather than a
    // hard-coded Latin "AM"/"PM": `toLocaleTimeString(undefined, …)` resolves
    // the runner's own ICU locale, and ja-JP renders "午後3:00" - the
    // designator leads and is never "AM"/"PM". A literal `[AP]M` regex asserts
    // English specifically and goes red on a formatter doing exactly what it
    // is documented to do. Same style of anchor this file already uses for
    // the weekday form below, and `relative-time.test.ts` uses for
    // `formatClockTime` itself.
    const dayPeriod = new Intl.DateTimeFormat(undefined, {
      hour: "numeric",
      minute: "2-digit",
      hour12: true,
    })
      .formatToParts(new Date(at))
      .find((part) => part.type === "dayPeriod")?.value;
    if (dayPeriod === undefined) {
      throw new Error("the format produced no dayPeriod part to anchor on");
    }
    const waitTitle = screen.getByText(
      /Waiting for Claude Code · work-account's limit/,
    ).textContent;
    expect(waitTitle).toContain("resumes ");
    expect(waitTitle).toContain(dayPeriod);
    // Falsification: use item.providerId directly instead of fallbackProviderLabelFor and THIS assertion must go red.
    expect(waitTitle).toContain("Claude Code");
    expect(waitTitle).not.toContain("claude-code");
    // Falsification: swap formatClockTime for formatWakeupTime in that branch and THIS assertion must go red.
    expect(waitTitle).not.toMatch(/\b\d{2}:\d{2}\b/);

    const wakeupTitle = screen.getByText(/Waiting until/).textContent;
    expect(wakeupTitle).toMatch(/^Waiting until \d{2}:\d{2} · Review status$/);

    cleanup();
    renderPanel({
      items: [ambient],
      onItemClick: () => undefined,
      onStopItem: () => null,
      onStopAll: () => null,
    });
    fireEvent.click(screen.getByRole("button", { name: /Background/ }));
    const ambientTitle = screen.getByText(
      /Waiting for Claude Code's limit/,
    ).textContent;
    expect(ambientTitle).toMatch(/^Waiting for Claude Code's limit · resumes /);
    expect(ambientTitle).not.toMatch(/Claude Code · /);
  });

  // The policy's wait cap reaches seven days, so this row's resume time
  // needs its weekday once it is that far out - the bare clock time alone
  // would name the wrong day.
  it("lists port forwards from the chat session store, counts them in the header, and keeps them out of Stop all's reach", () => {
    const onStopAll = vi.fn(() => null);
    const session = installManagedCommandChatSession({
      epicId: "epic-1",
      chatId: "chat-1",
      hostId: "host-1",
    });
    session.setCommands([]);
    session.setPortForwards([
      forward({ forwardId: "forward-1", description: "dev server" }),
    ]);

    renderPanel({
      items: [],
      onItemClick: () => undefined,
      onStopItem: () => null,
      onStopAll,
    });

    expect(
      screen.getByRole("button", { name: /Background.*1 port forward/ }),
    ).toBeTruthy();

    fireEvent.click(
      screen.getByRole("button", { name: /Background.*1 port forward/ }),
    );
    expect(screen.getByText("dev server")).toBeTruthy();

    fireEvent.click(screen.getByTestId("background-stop-all"));
    // "Stop all" ends work the agent is doing - the harness-level callback
    // still fires for whatever it does reach - but a forward has its OWN
    // Stop and is deliberately not reached by this button: no
    // `portForward.stop` RPC follows from this click.
    expect(portForwardStopRequestSpy).not.toHaveBeenCalled();
  });

  it("titles a fallback-wait row with its weekday once the resume time is a day or more away", () => {
    const at = Date.now() + 4 * 24 * 60 * 60_000;
    const wait = backgroundItem({
      kind: "fallback-wait",
      taskId: "wait-far",
      title: "raw title should not win",
      blockId: "wait-far",
      parentTaskId: null,
      scheduledFor: at,
      providerId: "claude-code",
      profileLabel: "work-account",
    });
    renderPanel({
      items: [wait],
      onItemClick: () => undefined,
      onStopItem: () => null,
      onStopAll: () => null,
    });
    fireEvent.click(screen.getByRole("button", { name: /Background/ }));
    const waitTitle = screen.getByText(
      /Waiting for Claude Code · work-account's limit/,
    ).textContent;
    // Falsification: `formatWaitTime` always returning `formatClockTime` -
    // this reads the bare clock time instead of the weekday-qualified form.
    const weekday = new Date(at).toLocaleDateString(undefined, {
      weekday: "short",
    });
    expect(waitTitle).toContain(weekday);
  });

  it("held-output tooltip names no actor", () => {
    const session = installManagedCommandChatSession({
      epicId: "epic-1",
      chatId: "chat-1",
      hostId: "host-1",
    });
    session.setHeldUpdates([
      {
        commandId: "cmd-held",
        description: "deploy watcher",
        heldAtMs: 10,
      },
    ]);
    try {
      render(
        <TooltipProvider delayDuration={0}>
          {panelElement({
            items: [],
            onItemClick: () => undefined,
            onStopItem: () => null,
            onStopAll: () => null,
          })}
        </TooltipProvider>,
      );
      fireEvent.click(screen.getByRole("button", { name: /Background/ }));
      const row = screen.getByTestId("held-managed-command-row-cmd-held");
      fireEvent.pointerEnter(row);
      fireEvent.focus(row);
      const tooltip = screen.getByText(
        /output that arrived as this agent was stopped is held back/,
      );
      expect(tooltip.textContent).toContain(
        "output that arrived as this agent was stopped is held back",
      );
      expect(tooltip.textContent).not.toContain("as you stopped this chat");
    } finally {
      session.dispose();
      disposeManagedCommandChatSessions();
    }
  });

  it("a read-only held row shows the live glyph while its shell is still running, never the stopped glyph", () => {
    const session = installManagedCommandChatSession({
      epicId: "epic-1",
      chatId: "chat-1",
      hostId: "host-1",
    });
    const running = managedCommand({
      id: "cmd-held-running",
      monitoring: true,
      description: "deploy watcher",
    });
    session.setCommands([running]);
    session.setHeldUpdates([
      {
        commandId: running.id,
        description: running.description,
        heldAtMs: 10,
      },
    ]);
    try {
      renderPanel({
        items: [],
        onItemClick: () => undefined,
        onStopItem: () => null,
        onStopAll: () => null,
        readOnly: true,
        canAct: false,
      });
      fireEvent.click(screen.getByRole("button", { name: /Background/ }));
      const row = screen.getByText("deploy watcher").closest("li");
      if (row === null) throw new Error("held row not found");
      // The live monitor glyph (`data-monitor-icon`), not the pause glyph a
      // held-but-stopped shell gets - the bug was the readOnly row always
      // rendering the pause glyph, ignoring that this command is still
      // running.
      expect(row.querySelector("[data-monitor-icon]")).toBeTruthy();
      expect(within(row).getByText("Held")).toBeTruthy();
    } finally {
      session.dispose();
      disposeManagedCommandChatSessions();
    }
  });

  it("a read-only running shell/monitor row matches the live row's grammar - no 'Running' text, no duplicate kind pill", () => {
    const session = installManagedCommandChatSession({
      epicId: "epic-1",
      chatId: "chat-1",
      hostId: "host-1",
    });
    const shell = managedCommand({
      id: "cmd-shell",
      monitoring: false,
      description: "db migration",
    });
    const monitor = managedCommand({
      id: "cmd-monitor",
      monitoring: true,
      description: "deploy watcher",
    });
    session.setCommands([shell, monitor]);
    try {
      renderPanel({
        items: [],
        onItemClick: () => undefined,
        onStopItem: () => null,
        onStopAll: () => null,
        readOnly: true,
        canAct: false,
      });
      fireEvent.click(screen.getByRole("button", { name: /Background/ }));
      const shellRow = screen.getByText("Shell · db migration").closest("li");
      const monitorRow = screen
        .getByText("Monitor · deploy watcher")
        .closest("li");
      if (shellRow === null || monitorRow === null) {
        throw new Error("shell/monitor row not found");
      }
      // The regular (non-readOnly) row carries neither a "Running" label nor
      // a kind pill - the noun is already in the title ("Shell ·" / "Monitor
      // ·"). The readOnly row used to duplicate both; it must not any more.
      expect(screen.queryByText("Running")).toBeNull();
      expect(screen.queryByText("Shell")).toBeNull();
      expect(screen.queryByText("Monitor")).toBeNull();
      // Parity still carries the live elapsed timer.
      expect(shellRow.querySelector(".tabular-nums")).toBeTruthy();
      expect(monitorRow.querySelector(".tabular-nums")).toBeTruthy();
    } finally {
      session.dispose();
      disposeManagedCommandChatSessions();
    }
  });

  it("hides the Deliver held-output action while read-only, even with genuinely held output on a still-running shell", () => {
    const session = installManagedCommandChatSession({
      epicId: "epic-1",
      chatId: "chat-1",
      hostId: "host-1",
    });
    const running = managedCommand({
      id: "cmd-held-running",
      monitoring: true,
      description: "deploy watcher",
    });
    session.setCommands([running]);
    session.setHeldUpdates([
      {
        commandId: running.id,
        description: running.description,
        heldAtMs: 10,
      },
    ]);
    try {
      renderPanel({
        items: [],
        onItemClick: () => undefined,
        onStopItem: () => null,
        onStopAll: () => null,
        readOnly: true,
        canAct: false,
      });
      fireEvent.click(screen.getByRole("button", { name: /Background/ }));
      // Held output is genuinely present (the row itself still renders), so
      // the absence of the action below can only be the read-only guard.
      expect(screen.getByText("deploy watcher")).toBeTruthy();
      expect(screen.queryByTestId("background-deliver-held")).toBeNull();
    } finally {
      session.dispose();
      disposeManagedCommandChatSessions();
    }
  });

  it("hides the Stop all action while read-only, even with a running managed command present", () => {
    const session = installManagedCommandChatSession({
      epicId: "epic-1",
      chatId: "chat-1",
      hostId: "host-1",
    });
    const running = managedCommand({
      id: "cmd-shell",
      monitoring: false,
      description: "db migration",
    });
    session.setCommands([running]);
    try {
      renderPanel({
        items: [],
        onItemClick: () => undefined,
        onStopItem: () => null,
        onStopAll: () => null,
        readOnly: true,
        canAct: false,
      });
      fireEvent.click(screen.getByRole("button", { name: /Background/ }));
      // The command is genuinely present (the row itself still renders), so
      // the absence of the action below can only be the read-only guard.
      expect(screen.getByText("Shell · db migration")).toBeTruthy();
      expect(screen.queryByTestId("background-stop-all")).toBeNull();
    } finally {
      session.dispose();
      disposeManagedCommandChatSessions();
    }
  });
});

function managedCommand(fields: {
  readonly id: string;
  readonly monitoring: boolean;
  readonly description: string;
}): ManagedCommand {
  return {
    id: fields.id,
    monitoring: fields.monitoring,
    description: fields.description,
    command: null,
    cwd: null,
    cadence: null,
    status: { state: "running", pid: 1, startedAtMs: 0 },
    relaunchOnHostRestart: true,
    chatId: "chat-1",
    createdAtMs: 0,
    updatedAtMs: 0,
  };
}

interface PanelInput {
  readonly items: ReadonlyArray<BackgroundItem>;
  readonly onItemClick: (item: BackgroundItem) => void;
  readonly onStopItem: (taskId: string) => string | null;
  readonly onStopAll: () => string | null;
  readonly sessionStopPending?: boolean;
  readonly turnActive?: boolean;
  readonly onStopSession?: () => string | null;
  readonly readOnly?: boolean;
  readonly canAct?: boolean;
}

function renderPanel(input: PanelInput) {
  return render(panelElement(input));
}

function panelElement(input: PanelInput) {
  // The panel only ever mounts inside a chat tile, and its managed-command
  // rows act on that tile's host - so the provider is part of its contract,
  // not test scaffolding.
  const panel = (
    <QueryClientProvider client={queryClient}>
      <TabHostProvider hostId="host-1">
        <BackgroundItemsPanel
          items={input.items}
          epicId="epic-1"
          chatId="chat-1"
          viewTabId="tab-1"
          canAct={input.canAct ?? true}
          readOnly={input.readOnly ?? false}
          pendingStopTaskIds={new Set()}
          stopAllPending={false}
          sessionStopPending={input.sessionStopPending ?? false}
          turnActive={input.turnActive ?? false}
          scrollRegionMaxHeightClass="max-h-96"
          separated={false}
          onItemClick={input.onItemClick}
          onStopItem={input.onStopItem}
          onStopAll={input.onStopAll}
          onStopSession={input.onStopSession ?? (() => null)}
        />
      </TabHostProvider>
    </QueryClientProvider>
  );
  // Real consumers (`BotSessionStatus`) set the panel's own `readOnly` prop
  // and the row-level `ChatStatusReadOnlyContext` together - the row
  // components (`HeldManagedCommandRow`, `ManagedCommandRow`) read the
  // CONTEXT, not the prop, for their own readOnly branch.
  return input.readOnly === true ? (
    <ChatStatusReadOnlyContext value>{panel}</ChatStatusReadOnlyContext>
  ) : (
    panel
  );
}

function backgroundItem(input: BackgroundItem): BackgroundItem {
  return input;
}

function forward(over: Partial<ChatPortForward>): ChatPortForward {
  return {
    forwardId: "forward-1",
    description: "dev server",
    target: { hostId: "host-target", port: 3000 },
    listen: { hostId: "host-listen", requestedPort: 8080, boundPort: null },
    state: "active",
    stateReason: null,
    createdAtMs: 1,
    recentEvents: [],
    ...over,
  };
}
