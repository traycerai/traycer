import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  createChatSessionStore,
  type ChatSessionStoreHandle,
} from "@/stores/chats/chat-session-store";
import { IMMEDIATE_STREAM_FLUSH_COORDINATOR } from "@/stores/chats/stream-flush-coordinator";
import type { ChatAccess } from "@traycer/protocol/host/agent/gui/subscribe";
import type { ManagedCommand } from "@traycer/protocol/host/managed-command/unary-schemas";

const EPIC_ID = "epic-1";
const CHAT_ID = "chat-1";
const TEST_ID = "chat-progress";
const RUNNING_TEST_ID = `${TEST_ID}-activity-${CHAT_ID}`;
const BACKGROUND_TEST_ID = `${TEST_ID}-background-activity-${CHAT_ID}`;
const TURN_RUNNING_LABEL = "Agent in progress";
const BACKGROUND_RUNNING_LABEL = "Background activity — agent idle";

const MONITOR_ITEM = {
  taskId: "task-1",
  kind: "monitor" as const,
  title: "Monitor",
  blockId: "block-1",
  parentTaskId: null,
  scheduledFor: null,
};

// A shell outlives the turn that started it, so the chat around it reads idle.
const RUNNING_SHELL: ManagedCommand = {
  id: "cmd-1",
  monitoring: false,
  description: "dev server",
  command: "tail -f deploy.log",
  cwd: "/work/repo",
  cadence: { debounceMs: 500, maxWaitMs: 15_000, throttleMs: 5_000 },
  status: { state: "running", pid: 4242, startedAtMs: 1 },
  chatId: CHAT_ID,
  relaunchOnHostRestart: false,
  createdAtMs: 1,
  updatedAtMs: 1,
};

// Awareness reports a TIER per working agent, not bare membership: a host that
// classifies its agents distinguishes an active turn from background-only work,
// and one that does not reports every working agent as "turn".
const mockSessionState = vi.hoisted<{
  readonly activityTiers: Map<string, "turn" | "background">;
  existingHandle: ChatSessionStoreHandle | null;
}>(() => ({
  activityTiers: new Map<string, "turn" | "background">(),
  existingHandle: null,
}));

vi.mock("@/lib/epic-selectors", () => ({
  useRegisteredEpicAgentActivityTiers: () => mockSessionState.activityTiers,
}));

vi.mock("@/lib/registries/chat-session-registry", () => ({
  useExistingChatSessionHandle: () => mockSessionState.existingHandle,
}));

import { ChatProgressIcon } from "@/components/chat/chat-progress-icon";

import { tooltipTextNear } from "@/components/ui/__tests__/tooltip-probe";
import { CHAT_STORE_TEST_ENVIRONMENT } from "@/stores/chats/test-support/chat-store-test-environment";
import { coolAllEpics } from "@/components/layout/tabs/side-strip/__tests__/warm-epic-fixture";
import {
  BOT_ID,
  MARK_HOST_ID,
  THREAD_ID,
  warmMarkTask,
  WORKER_ID,
} from "@/components/task-bots/__tests__/chat-mark-fixture";
import { MarkTask } from "@/components/task-bots/__tests__/mark-task";

const createdHandles: ChatSessionStoreHandle[] = [];

afterEach(() => {
  cleanup();
  coolAllEpics();
  mockSessionState.activityTiers.clear();
  mockSessionState.existingHandle = null;
  for (const handle of createdHandles.splice(0)) {
    handle.dispose();
  }
});

describe("<ChatProgressIcon />", () => {
  it("describes a previous run's retirement in the progress tooltip", () => {
    const handle = createHandle();
    handle.store.setState({
      runStatus: "running",
      retirementHold: { kind: "previous_run" },
    });
    mockSessionState.existingHandle = handle;
    renderIcon();
    expect(tooltipTextNear(screen.getByTestId(RUNNING_TEST_ID))).toBe(
      "Waiting for the previous run to stop.",
    );
  });

  it("shows a running spinner for an active chat without an opened session handle", () => {
    mockSessionState.activityTiers.set(CHAT_ID, "turn");

    renderIcon();

    expect(screen.queryByTestId(RUNNING_TEST_ID)).not.toBeNull();
    expect(tooltipTextNear(screen.getByTestId(RUNNING_TEST_ID))).toBe(
      "Agent in progress",
    );
  });

  it("shows the static chat icon when an unopened chat is not active", () => {
    renderIcon();

    expect(screen.queryByTestId(RUNNING_TEST_ID)).toBeNull();
    expect(screen.queryByTitle("Agent in progress")).toBeNull();
    expect(screen.queryByTitle("Waiting for your approval")).toBeNull();
  });

  it("uses resolved chat access for an Epic editor who is a chat viewer", () => {
    const handle = createHandle();
    setChatAccess(handle, "viewer");
    mockSessionState.existingHandle = handle;

    const { container } = renderIcon();

    expect(
      screen.getByRole("status", { name: "Read-only agent" }),
    ).toBeDefined();
    const icon = container.querySelector(".lucide-message-square-lock");
    expect(icon).not.toBeNull();
    expect(icon?.getAttribute("class")).not.toContain("text-red-");
    expect(icon?.getAttribute("class")).not.toContain("text-orange-");
    expect(icon?.getAttribute("class")).not.toContain("text-green-");
  });

  it.each([
    [BOT_ID, "bot"],
    [THREAD_ID, "thread"],
    [WORKER_ID, "worker"],
  ])("names the lock of a viewer's %s read-only", (chatId, noun) => {
    const handle = createHandle();
    setChatAccess(handle, "viewer");
    mockSessionState.existingHandle = handle;

    renderIconInTask(chatId);

    const lock = screen.getByRole("status", { name: `Read-only ${noun}` });
    expect(tooltipTextNear(lock)).toBe(`Read-only ${noun}`);
    expect(
      screen.queryByRole("status", { name: "Read-only agent" }),
    ).toBeNull();
  });

  it("does not show the unopened-chat fallback lock until session access is known", () => {
    const handle = createHandle();
    mockSessionState.existingHandle = handle;

    const { container } = renderIcon();

    expect(
      screen.queryByRole("status", { name: "Read-only agent" }),
    ).toBeNull();
    expect(container.querySelector(".lucide-message-square-lock")).toBeNull();
  });

  it("does not lock a known chat owner", () => {
    const handle = createHandle();
    setChatAccess(handle, "owner");
    mockSessionState.existingHandle = handle;

    const { container } = renderIcon();

    expect(
      screen.queryByRole("status", { name: "Read-only agent" }),
    ).toBeNull();
    expect(container.querySelector(".lucide-message-square-lock")).toBeNull();
  });

  // Every task role may write, so the task's role no longer stands in for a
  // chat's own access: an unopened row claims nothing until its session says
  // the chat is somebody else's.
  it("does not lock an unopened chat", () => {
    renderIcon();

    expect(
      screen.queryByRole("status", { name: "Read-only agent" }),
    ).toBeNull();
  });

  it("keeps the spinner visible from runStatus when awareness is missing", () => {
    const handle = createHandle();
    handle.store.setState({ runStatus: "running" });
    mockSessionState.existingHandle = handle;

    renderIcon();

    expect(screen.queryByTestId(RUNNING_TEST_ID)).not.toBeNull();
    expect(tooltipTextNear(screen.getByTestId(RUNNING_TEST_ID))).toBe(
      "Agent in progress",
    );
  });

  it("shows the muted background indicator instead of the turn spinner when only background work runs", () => {
    const handle = createHandle();
    handle.store.setState({
      runStatus: "running",
      turnInProgress: false,
      backgroundItems: [MONITOR_ITEM],
    });
    // Awareness reads active during background-only phases too; the session's
    // own tri-state must still win, since it sees the queue directly.
    mockSessionState.activityTiers.set(CHAT_ID, "turn");
    mockSessionState.existingHandle = handle;

    renderIcon();

    expect(
      screen.getByRole("status", { name: BACKGROUND_RUNNING_LABEL }),
    ).toBeDefined();
    expect(
      screen
        .getByTestId(BACKGROUND_TEST_ID)
        .closest("[data-status-glyph]")
        ?.getAttribute("data-status-glyph"),
    ).toBe("background");
    expect(
      screen.queryByRole("status", { name: TURN_RUNNING_LABEL }),
    ).toBeNull();
  });

  it("shows the background indicator for a running shell while the agent is idle", () => {
    const handle = createHandle();
    handle.store.setState({ managedCommands: [RUNNING_SHELL] });
    mockSessionState.existingHandle = handle;

    renderIcon();

    expect(
      screen.getByRole("status", { name: BACKGROUND_RUNNING_LABEL }),
    ).toBeDefined();
    expect(tooltipTextNear(screen.getByTestId(BACKGROUND_TEST_ID))).toBe(
      BACKGROUND_RUNNING_LABEL,
    );
    expect(
      screen.queryByRole("status", { name: TURN_RUNNING_LABEL }),
    ).toBeNull();
  });

  it("keeps the static chat icon once the chat's shell has exited", () => {
    const handle = createHandle();
    handle.store.setState({
      managedCommands: [
        {
          ...RUNNING_SHELL,
          status: {
            state: "exited",
            exitCode: 0,
            signal: null,
            exitedAtMs: 2,
          },
        },
      ],
    });
    mockSessionState.existingHandle = handle;

    renderIcon();

    expect(
      screen.queryByRole("status", { name: BACKGROUND_RUNNING_LABEL }),
    ).toBeNull();
    expect(
      screen.queryByRole("status", { name: TURN_RUNNING_LABEL }),
    ).toBeNull();
  });

  it("prioritizes the turn spinner when a turn and background work run simultaneously", () => {
    const handle = createHandle();
    handle.store.setState({
      runStatus: "running",
      turnInProgress: true,
      backgroundItems: [MONITOR_ITEM],
    });
    mockSessionState.existingHandle = handle;

    renderIcon();

    expect(
      screen.getByRole("status", { name: TURN_RUNNING_LABEL }),
    ).toBeDefined();
    expect(
      screen.queryByRole("status", { name: BACKGROUND_RUNNING_LABEL }),
    ).toBeNull();
  });

  it("keeps the running spinner for an active opened chat that needs approval", () => {
    const handle = createHandle();
    handle.store.setState({
      pendingInterviews: [{ blockId: "question-1", requestedAt: 1 }],
    });
    mockSessionState.activityTiers.set(CHAT_ID, "turn");
    mockSessionState.existingHandle = handle;

    renderIcon();

    expect(screen.queryByTestId(RUNNING_TEST_ID)).not.toBeNull();
    expect(screen.queryByTitle("Waiting for your approval")).toBeNull();
    expect(tooltipTextNear(screen.getByTestId(RUNNING_TEST_ID))).toBe(
      "Agent in progress",
    );
  });

  it("shows the background glyph for an UNOPENED chat the host reports as background-only", () => {
    // No session handle, so awareness is the only authority. Reading it as a
    // bare id set could not express this: every working chat got the turn
    // spinner, which put an unopened background-only chat at odds with the
    // calm glyph the sidebar's descendant rollup showed for that same chat.
    mockSessionState.activityTiers.set(CHAT_ID, "background");

    renderIcon();

    expect(
      screen.getByRole("status", { name: BACKGROUND_RUNNING_LABEL }),
    ).toBeDefined();
    expect(
      screen.queryByRole("status", { name: TURN_RUNNING_LABEL }),
    ).toBeNull();
  });

  it("still shows the turn spinner when the host has not classified its agents", () => {
    // A host that omits the turn field leaves every working agent at "turn" -
    // the conservative pre-tier reading - so this arm must not regress into
    // presenting unclassified work as background.
    mockSessionState.activityTiers.set(CHAT_ID, "turn");

    renderIcon();

    expect(
      screen.getByRole("status", { name: TURN_RUNNING_LABEL }),
    ).toBeDefined();
    expect(
      screen.queryByRole("status", { name: BACKGROUND_RUNNING_LABEL }),
    ).toBeNull();
  });
});

function renderIcon() {
  return render(
    <ChatProgressIcon
      chatId={CHAT_ID}
      className={undefined}
      epicId={EPIC_ID}
      hostId="host-1"
      mutedClassName="text-muted-foreground"
      testId={TEST_ID}
      defaultIcon={undefined}
    />,
  );
}

// A chat's kind is the open task's reading of it, so the icon of a bot, a
// thread and a worker is drawn inside the session of a task that holds them.
function renderIconInTask(chatId: string) {
  return render(
    <MarkTask handle={warmMarkTask(EPIC_ID, MARK_HOST_ID)}>
      <ChatProgressIcon
        chatId={chatId}
        className={undefined}
        epicId={EPIC_ID}
        hostId="host-1"
        mutedClassName="text-muted-foreground"
        testId={TEST_ID}
        defaultIcon={undefined}
      />
    </MarkTask>,
  );
}

function createHandle(): ChatSessionStoreHandle {
  const handle = createChatSessionStore({
    environment: CHAT_STORE_TEST_ENVIRONMENT,
    hostId: "host-a",
    epicId: EPIC_ID,
    chatId: CHAT_ID,
    userId: null,
    onAuthError: null,
    onProviderAuthError: null,
    wakeTransport: null,
    streamFlushCoordinator: IMMEDIATE_STREAM_FLUSH_COORDINATOR,
    streamClientFactory: () => ({
      sendAction: () => undefined,
      sameTurnSteeringProtocolSupported: () => true,
      draftBlobBridgeSupported: () => true,
      requestTranscriptRange: () => undefined,
      requestResnapshot: () => undefined,
      heldRecordsLine: () => null,
      close: () => undefined,
    }),
  });
  createdHandles.push(handle);
  return handle;
}

function setChatAccess(
  handle: ChatSessionStoreHandle,
  role: ChatAccess["role"],
): void {
  handle.store.setState({
    access: {
      role,
      ownerUserId: "chat-owner",
      canAct: role === "owner",
    },
  });
}
