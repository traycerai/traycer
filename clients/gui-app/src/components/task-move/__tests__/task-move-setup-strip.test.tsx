import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { TaskMove } from "@traycer/protocol/host/epic/task-move-cloud";
import type { ConfigurationConnectorServer } from "@traycer-clients/shared/environment/configuration-settings";
import type { TaskMoveRead } from "@/hooks/task-move/use-task-move-calls";
import type {
  CapturedMoveSetupSnapshot,
  DestinationConnectorsRead,
  DestinationSecretsRead,
  SetupBotRef,
  TaskMovePostMoveSetupModel,
} from "@/lib/task-move/task-move-dependencies";
import { useTaskMoveDialogStore } from "@/stores/task-move/task-move-dialog-store";
import {
  useTaskMoveSetupStore,
  type TaskMoveSetupRecord,
} from "@/stores/task-move/task-move-setup-store";

function makeServer(
  overrides: Partial<ConfigurationConnectorServer>,
): ConfigurationConnectorServer {
  return {
    serverId: "srv-1",
    name: "Custom MCP",
    transport: "http",
    url: "https://mcp.example/tools",
    command: null,
    args: [],
    env: [],
    credential: {
      kind: "none",
      secretId: null,
      secretName: null,
      owned: false,
    },
    item: {
      key: "mcp",
      revision: 1,
      toolToggles: {},
      offFor: [],
    },
    updatedAt: undefined,
    authType: "NO_AUTH",
    oauthConnected: false,
    oauthPresent: false,
    ...overrides,
  };
}

const harness = vi.hoisted(() => ({
  access: { canEdit: true, transportReadOnly: false },
  secrets: { status: "ok", names: new Set<string>() } as DestinationSecretsRead,
  connectors: {
    status: "ok",
    services: [],
    servers: [],
  } as DestinationConnectorsRead,
  liveMoveRead: undefined as TaskMoveRead | undefined,
  navigate: vi.fn(),
  openBotSettings: vi.fn(),
}));

vi.mock("@/hooks/chats/use-cloud-chat-queries", () => ({
  useCloudChatViewerId: () => "user-me",
}));
vi.mock("@/hooks/environment/use-environment-list-query", () => ({
  useEnvironmentListQuery: () => ({
    data: {
      environments: [
        {
          environmentId: "env-acme",
          ownerKind: "organization",
          label: "Acme",
        },
        {
          environmentId: "env-personal",
          ownerKind: "user",
          label: "Personal",
        },
      ],
    },
  }),
}));
vi.mock("@/hooks/task-move/use-task-move-destination-setup", () => ({
  useTaskMoveDestinationSetup: () => ({
    access: harness.access,
    secrets: harness.secrets,
    connectors: harness.connectors,
    refresh: vi.fn(),
  }),
}));
vi.mock("@/hooks/task-move/use-task-move-calls", () => ({
  useTaskMoveQuery: () => ({ data: harness.liveMoveRead }),
}));
vi.mock("@/hooks/task-move/use-task-move-progress", () => ({
  useTaskMoveFreeze: () => null,
}));
vi.mock("@/hooks/epic/use-epic-tile-navigation", () => ({
  useEpicTileNavigation: () => ({ openTile: vi.fn() }),
}));
vi.mock("@/hooks/use-epic-store", () => ({
  useMaybeEpicStore: () => null,
}));
vi.mock("@/lib/registries/epic-session-registry", () => ({
  getOpenEpicRegistry: () => ({ peek: () => null }),
}));
vi.mock("@/lib/settings-navigation", () => ({
  navigateToSettingsSection: harness.navigate,
}));
vi.mock(
  "@/components/task-bots/bot-settings-dialog-store",
  async (importOriginal) => {
    const actual =
      await importOriginal<
        typeof import("@/components/task-bots/bot-settings-dialog-store")
      >();
    return {
      ...actual,
      openUsageBotSettings: harness.openBotSettings,
    };
  },
);

const { TaskMoveSetupStrip, TaskMoveSetupStripView } =
  await import("../task-move-setup-strip");

const bot: SetupBotRef = {
  chatId: "chat-a",
  title: "Release helper",
  appearance: null,
};

function actions() {
  return {
    onOpenSecrets: vi.fn(),
    onOpenConnectors: vi.fn(),
    onOpenBot: vi.fn(),
    onOpenBotSettings: vi.fn(),
    onDismiss: vi.fn(),
  };
}

function model(
  items: TaskMovePostMoveSetupModel["items"],
): TaskMovePostMoveSetupModel {
  return {
    items,
    setupItemCount: items.length,
    pausedCount: 0,
    summaryText: `${String(items.length)} setup item`,
  };
}

let queryClient: QueryClient;

afterEach(cleanup);
beforeEach(() => {
  queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  window.localStorage.clear();
  useTaskMoveSetupStore.setState((state) => ({
    ...state,
    records: new Map(),
    dismissedKeys: new Set(),
  }));
  useTaskMoveDialogStore.setState((state) => ({
    ...state,
    requests: new Map(),
    completedMoves: new Map(),
  }));
  harness.access = { canEdit: true, transportReadOnly: false };
  harness.secrets = { status: "ok", names: new Set() };
  harness.connectors = { status: "ok", services: [], servers: [] };
  harness.liveMoveRead = undefined;
  harness.navigate.mockReset();
  harness.openBotSettings.mockReset();
});

const snapshot: CapturedMoveSetupSnapshot = {
  movingBots: [{ chatId: "chat-a", title: "Release helper" }],
  secrets: [{ key: "API_KEY", botIds: ["chat-a"] }],
  mcpServers: [
    {
      name: "Custom MCP",
      catalogueId: null,
      url: "https://mcp.example/tools",
      botIds: ["chat-a"],
    },
  ],
};

type SaveRecordInput = Omit<
  TaskMoveSetupRecord,
  "dismissed" | "landed" | "pausedThreads" | "updatedAt"
>;

function saveLandedSetup(overrides: Partial<SaveRecordInput>): void {
  const record = {
    userId: "user-me",
    taskId: "task-1",
    moveId: "move-1",
    destinationKind: "team" as const,
    destinationEnvironmentId: "env-acme",
    destinationLabel: "Acme",
    targetHostId: "host-box",
    targetHostLabel: "Build box",
    targetIsSandbox: true,
    snapshot,
    ...overrides,
  };
  useTaskMoveSetupStore.getState().saveRecord(record);
  useTaskMoveSetupStore.getState().markLanded({
    userId: record.userId,
    taskId: record.taskId,
    moveId: record.moveId,
    pausedThreads: [],
  });
}

function mountConnected() {
  return render(
    <QueryClientProvider client={queryClient}>
      <TaskMoveSetupStrip epicId="task-1" />
    </QueryClientProvider>,
  );
}

describe("task move setup strip", () => {
  it("routes a physical secret to Open bot and never offers a variable editor", async () => {
    const user = userEvent.setup();
    const handlers = actions();
    render(
      <TaskMoveSetupStripView
        destinationLabel="Acme"
        model={model([
          {
            kind: "physical-secret",
            id: "secret:API_KEY",
            key: "API_KEY",
            bots: [bot],
            hostLabel: "MacBook",
            primaryChatId: bot.chatId,
          },
        ])}
        defaultOpen={false}
        actions={handlers}
      />,
    );
    await user.click(screen.getByRole("button", { name: "Review setup" }));
    const row = await screen.findByTestId("task-move-setup-item");
    expect(within(row).getByText(/API_KEY/)).toBeTruthy();
    expect(row.textContent).toContain("MacBook");
    expect(screen.queryByText(/Open Variables|Add variable/i)).toBeNull();
    await user.click(screen.getByRole("button", { name: "Open bot" }));
    expect(handlers.onOpenBot).toHaveBeenCalledWith("chat-a");
  });

  it("shows the permission path for a read-only sandbox secret", async () => {
    const handlers = actions();
    render(
      <TaskMoveSetupStripView
        destinationLabel="Acme"
        model={model([
          {
            kind: "sandbox-secret",
            id: "secret:API_KEY",
            key: "API_KEY",
            bots: [bot],
            canEdit: false,
            readOnlyLine: "Ask an Acme admin or editor",
          },
        ])}
        defaultOpen={false}
        actions={handlers}
      />,
    );
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "Review setup" }));
    expect(await screen.findByText("Ask an Acme admin or editor")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Open Secrets ↗" })).toBeNull();
  });

  it("keeps the landed strip through Hide and remount, but omits a pending move", async () => {
    const user = userEvent.setup();
    saveLandedSetup({});
    const view = mountConnected();
    expect(await screen.findByTestId("task-move-setup-strip")).toBeTruthy();
    useTaskMoveDialogStore.getState().setMoveHidden("move-1", true);
    expect(screen.getByTestId("task-move-setup-strip")).toBeTruthy();
    view.unmount();
    mountConnected();
    expect(await screen.findByTestId("task-move-setup-strip")).toBeTruthy();
    await user.click(screen.getByTestId("task-move-setup-dismiss"));
    cleanup();
    mountConnected();
    expect(screen.queryByTestId("task-move-setup-strip")).toBeNull();

    cleanup();
    useTaskMoveSetupStore.setState((state) => ({
      ...state,
      records: new Map(),
      dismissedKeys: new Set(),
    }));
    saveLandedSetup({});
    const pendingRecord = useTaskMoveSetupStore
      .getState()
      .records.get("user-me\ntask-1\nmove-1");
    if (pendingRecord === undefined) {
      throw new Error("expected saved setup record");
    }
    useTaskMoveSetupStore.setState((state) => ({
      records: new Map([
        ["user-me\ntask-1\nmove-1", { ...pendingRecord, landed: false }],
      ]),
      dismissedKeys: state.dismissedKeys,
    }));
    mountConnected();
    expect(screen.queryByTestId("task-move-setup-strip")).toBeNull();
  });

  it("routes sandbox secrets, MCP servers, paused bindings, and personal read-only setup", async () => {
    const user = userEvent.setup();
    saveLandedSetup({});
    const view = mountConnected();
    await user.click(
      await screen.findByRole("button", { name: "Review setup" }),
    );
    await user.click(screen.getByRole("button", { name: "Open Secrets ↗" }));
    expect(harness.navigate).toHaveBeenCalledWith("secrets");
    view.unmount();

    mountConnected();
    await user.click(
      await screen.findByRole("button", { name: "Review setup" }),
    );
    await user.click(screen.getByRole("button", { name: "Open Connectors ↗" }));
    expect(harness.navigate).toHaveBeenCalledWith("mcp-servers");
    cleanup();

    useTaskMoveSetupStore.setState((state) => ({
      ...state,
      records: new Map(),
      dismissedKeys: new Set(),
    }));
    saveLandedSetup({
      snapshot: {
        movingBots: [{ chatId: "chat-a", title: "Release helper" }],
        secrets: [],
        mcpServers: [],
      },
    });
    useTaskMoveSetupStore.getState().markLanded({
      userId: "user-me",
      taskId: "task-1",
      moveId: "move-1",
      pausedThreads: [
        { chatId: "chat-a", provider: "slack", scopeLabel: "#ops" },
      ],
    });
    mountConnected();
    await user.click(
      await screen.findByRole("button", { name: "Review setup" }),
    );
    await user.click(screen.getByRole("button", { name: "Open bot settings" }));
    expect(harness.openBotSettings).toHaveBeenCalledWith(
      expect.objectContaining({ botChatId: "chat-a" }),
      "channels",
      expect.any(HTMLElement),
    );
    cleanup();

    useTaskMoveSetupStore.setState((state) => ({
      ...state,
      records: new Map(),
      dismissedKeys: new Set(),
    }));
    saveLandedSetup({
      destinationKind: "personal",
      destinationEnvironmentId: "env-personal",
    });
    harness.access = { canEdit: false, transportReadOnly: true };
    mountConnected();
    await user.click(
      await screen.findByRole("button", { name: "Review setup" }),
    );
    expect(
      await screen.findAllByText("Open on a Personal computer"),
    ).toHaveLength(2);
    expect(screen.queryByRole("button", { name: "Open Secrets ↗" })).toBeNull();
  });

  it("clears configured secrets, connectors, and repaired paused bindings live", async () => {
    saveLandedSetup({});
    useTaskMoveSetupStore.getState().markLanded({
      userId: "user-me",
      taskId: "task-1",
      moveId: "move-1",
      pausedThreads: [
        { chatId: "chat-a", provider: "gitlab", scopeLabel: "acme/web" },
      ],
    });
    const view = mountConnected();
    expect(await screen.findByTestId("task-move-setup-strip")).toBeTruthy();

    harness.secrets = { status: "ok", names: new Set(["API_KEY"]) };
    harness.connectors = {
      status: "ok",
      services: [],
      servers: [makeServer({})],
    };
    const doneMove: TaskMove = {
      moveId: "move-1",
      from: { kind: "personal", userId: "user-me" },
      to: { kind: "team", environmentId: "env-acme" },
      targetHostId: "host-box",
      state: "done",
      endReason: "moved",
      chats: [],
      requestedByUserId: null,
      expiresAt: null,
      pausedThreads: [],
    };
    harness.liveMoveRead = {
      kind: "move",
      move: doneMove,
      startsAllowed: true,
    };

    view.rerender(
      <QueryClientProvider client={queryClient}>
        <TaskMoveSetupStrip epicId="task-1" />
      </QueryClientProvider>,
    );
    expect(screen.queryByTestId("task-move-setup-strip")).toBeNull();
    expect(
      useTaskMoveSetupStore.getState().records.get("user-me\ntask-1\nmove-1")
        ?.pausedThreads,
    ).toEqual([]);
  });

  it("rehydrates gitlab, sentry, teams, pagerduty, and webhook paused records even beside a corrupt entry", async () => {
    saveLandedSetup({
      snapshot: {
        movingBots: [{ chatId: "chat-a", title: "Release helper" }],
        secrets: [],
        mcpServers: [],
      },
    });
    useTaskMoveSetupStore.getState().markLanded({
      userId: "user-me",
      taskId: "task-1",
      moveId: "move-1",
      pausedThreads: [
        { chatId: "chat-a", provider: "gitlab", scopeLabel: "acme/web" },
        { chatId: "chat-a", provider: "sentry", scopeLabel: "frontend" },
        { chatId: "chat-a", provider: "teams" },
        { chatId: "chat-a", provider: "pagerduty", scopeLabel: "ops" },
        { chatId: "chat-a", provider: "webhook" },
      ],
    });
    const stored = JSON.parse(
      window.localStorage.getItem("traycer.task-move-setup.v1") ?? "{}",
    ) as { records: unknown[]; dismissedKeys: string[] };
    window.localStorage.setItem(
      "traycer.task-move-setup.v1",
      JSON.stringify({
        records: [{ broken: true }, ...stored.records],
        dismissedKeys: stored.dismissedKeys,
      }),
    );

    vi.resetModules();
    const freshStore = await import("@/stores/task-move/task-move-setup-store");
    const restored = freshStore.useTaskMoveSetupStore
      .getState()
      .records.get("user-me\ntask-1\nmove-1");
    expect(restored?.pausedThreads.map((row) => row.provider)).toEqual([
      "gitlab",
      "sentry",
      "teams",
      "pagerduty",
      "webhook",
    ]);
  });
});
