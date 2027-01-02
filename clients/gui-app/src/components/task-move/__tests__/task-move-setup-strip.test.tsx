import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { TaskMove } from "@traycer/protocol/host/epic/task-move-cloud";
import { canonicalizeMcpEndpointUrl } from "@traycer/protocol/environment/connector-catalogue";
import type {
  DestinationConnectorsRead,
  DestinationSecretsRead,
  CapturedMoveSetupSnapshot,
} from "@/lib/task-move/task-move-dependencies";
import { useTaskMoveDialogStore } from "@/stores/task-move/task-move-dialog-store";
import { useTaskMoveSetupStore } from "@/stores/task-move/task-move-setup-store";
import { useSettingsEnvironmentPickStore } from "@/stores/settings/settings-environment-pick-store";
import {
  baseMove,
  makeServer,
} from "@/lib/task-move/__tests__/task-move-fixtures";

const harness = vi.hoisted(() => ({
  access: { canEdit: true, transportReadOnly: false },
  secrets: {
    status: "ok",
    names: new Set<string>(),
    computerNames: new Set<string>(),
  } as DestinationSecretsRead,
  secretsReachComputers: false,
  connectors: {
    services: { status: "ok", services: [] },
    servers: { status: "ok", servers: [] },
  } as DestinationConnectorsRead,
  liveMove: null as TaskMove | null,
  envListCalls: 0,
  destinationSetupCalls: 0,
  navigate: vi.fn(),
  openBotSettings: vi.fn(),
  openTile: vi.fn(),
}));

vi.mock("@/hooks/chats/use-cloud-chat-queries", () => ({
  useCloudChatViewerId: () => "user-me",
}));
vi.mock("@/hooks/environment/use-environment-list-query", () => ({
  useEnvironmentListQuery: () => {
    harness.envListCalls += 1;
    return {
      data: {
        environments: [
          {
            environmentId: "env-acme",
            ownerKind: "organization",
            kind: "team",
            label: "Acme",
            effectiveRole: "viewer",
          },
          {
            environmentId: "env-personal",
            ownerKind: "user",
            kind: "personal",
            label: "Personal",
            effectiveRole: "owner",
          },
        ],
      },
    };
  },
}));
vi.mock("@/hooks/task-move/use-task-move-destination-setup", () => ({
  useTaskMoveDestinationSetup: () => {
    harness.destinationSetupCalls += 1;
    return {
      access: harness.access,
      secrets: harness.secrets,
      secretsReachComputers: harness.secretsReachComputers,
      connectors: harness.connectors,
      refresh: vi.fn(),
    };
  },
}));
vi.mock("@/hooks/task-move/use-task-move-calls", () => ({
  useTaskMoveQuery: () => ({
    data:
      harness.liveMove === null
        ? undefined
        : { kind: "move", move: harness.liveMove, startsAllowed: true },
  }),
}));
vi.mock("@/hooks/task-move/use-task-move-progress", () => ({
  useTaskMoveFreeze: () => null,
}));
vi.mock("@/hooks/epic/use-epic-tile-navigation", () => ({
  useEpicTileNavigation: () => ({ openTile: harness.openTile }),
}));
vi.mock("@/hooks/use-epic-store", () => ({ useMaybeEpicStore: () => null }));
// The task's bot rows reach the session controller, which subscribes at load.
vi.mock("@/lib/registries/epic-session-registry", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/lib/registries/epic-session-registry")
  >()),
  getOpenEpicRegistry: () => ({
    peek: () => null,
    subscribe: () => () => undefined,
  }),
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
    return { ...actual, openUsageBotSettings: harness.openBotSettings };
  },
);

const { TaskMoveSetupStrip } = await import("../task-move-setup-strip");
const mcpFingerprint = canonicalizeMcpEndpointUrl(
  "https://mcp.example.com/tools",
);
if (mcpFingerprint === null) throw new Error("expected valid MCP URL");
const snapshot: CapturedMoveSetupSnapshot = {
  movingBots: [{ chatId: "chat-a", title: "Release helper" }],
  secrets: [{ key: "API_KEY", botIds: ["chat-a"] }],
  mcpServers: [
    {
      name: "Custom MCP",
      catalogueId: null,
      endpointHash: mcpFingerprint.endpointHash,
      hostname: mcpFingerprint.hostname,
      botIds: ["chat-a"],
    },
  ],
};

let queryClient: QueryClient;
function resetSetupStore(): void {
  const state = useTaskMoveSetupStore.getState();
  useTaskMoveSetupStore.setState({
    ...state,
    records: new Map(),
    dismissedKeys: new Set(),
  });
}
function saveSetup(moveId: string): void {
  useTaskMoveSetupStore.getState().saveRecord({
    userId: "user-me",
    taskId: "task-1",
    moveId,
    destinationKind: "team",
    destinationEnvironmentId: "env-acme",
    destinationLabel: "Acme",
    targetHostId: "host-box",
    targetHostLabel: "Build box",
    targetIsSandbox: true,
    snapshot,
  });
  useTaskMoveSetupStore.getState().markLanded({
    userId: "user-me",
    taskId: "task-1",
    moveId,
    pausedThreads: [],
  });
}
function mount() {
  return render(
    <QueryClientProvider client={queryClient}>
      <TaskMoveSetupStrip epicId="task-1" />
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  window.localStorage.clear();
  useTaskMoveDialogStore.getState().reset();
  resetSetupStore();
  useSettingsEnvironmentPickStore.getState().setPick(null);
  harness.access = { canEdit: true, transportReadOnly: false };
  harness.secrets = {
    status: "ok",
    names: new Set(),
    computerNames: new Set(),
  };
  harness.secretsReachComputers = false;
  harness.connectors = {
    services: { status: "ok", services: [] },
    servers: { status: "ok", servers: [] },
  };
  harness.liveMove = null;
  harness.envListCalls = 0;
  harness.destinationSetupCalls = 0;
  harness.navigate.mockReset();
  harness.openBotSettings.mockReset();
  harness.openTile.mockReset();
});
afterEach(() => {
  cleanup();
  queryClient.clear();
});

describe("TaskMoveSetupStrip", () => {
  it("keeps unfinished setup available when a later request ends", () => {
    saveSetup("move-1");
    useTaskMoveDialogStore.getState().setTaskRequest("task-1", {
      moveId: "move-2",
      action: "closed",
      sourceEnvironmentId: "env-acme",
      line: "The request expired.",
      teamName: "Acme",
    });
    mount();
    expect(screen.getByTestId("task-move-setup-strip")).toBeTruthy();
  });

  it("hides setup from a different team when a request ends", () => {
    saveSetup("move-1");
    useTaskMoveDialogStore.getState().setTaskRequest("task-1", {
      moveId: "move-2",
      action: "closed",
      sourceEnvironmentId: "env-other",
      line: "The request expired.",
      teamName: "Other",
    });
    mount();
    expect(screen.queryByTestId("task-move-setup-strip")).toBeNull();
  });

  it("ignores saved setup for a different computer than the one that received the move", () => {
    saveSetup("move-1");
    useTaskMoveDialogStore.getState().setCompletedMove("task-1", {
      moveId: "move-1",
      to: { kind: "team", environmentId: "env-acme" },
      toName: "Acme",
      targetHostId: "other",
      targetHostLabel: "Other",
      agentTitles: new Map(),
      agentAppearances: new Map(),
      pausedThreads: [],
      endReason: "moved",
    });
    mount();
    expect(screen.queryByTestId("task-move-setup-strip")).toBeNull();
  });

  it("keeps landed setup through Hide and remount, dismisses persistently, and omits a cancelled move", async () => {
    const user = userEvent.setup();
    saveSetup("move-1");
    const view = mount();
    expect(await screen.findByTestId("task-move-setup-strip")).toBeTruthy();
    useTaskMoveDialogStore.getState().setMoveHidden("task-1", "move-1", true);
    expect(screen.getByTestId("task-move-setup-strip")).toBeTruthy();
    view.unmount();
    mount();
    expect(await screen.findByTestId("task-move-setup-strip")).toBeTruthy();
    await user.click(screen.getByTestId("task-move-setup-dismiss"));
    cleanup();
    mount();
    expect(screen.queryByTestId("task-move-setup-strip")).toBeNull();
    cleanup();
    resetSetupStore();
    useTaskMoveSetupStore.getState().saveRecord({
      userId: "user-me",
      taskId: "task-1",
      moveId: "cancelled",
      destinationKind: "team",
      destinationEnvironmentId: "env-acme",
      destinationLabel: "Acme",
      targetHostId: "host-box",
      targetHostLabel: "Build box",
      targetIsSandbox: true,
      snapshot,
    });
    useTaskMoveSetupStore
      .getState()
      .discardPending("user-me", "task-1", "cancelled");
    mount();
    expect(screen.queryByTestId("task-move-setup-strip")).toBeNull();
  });

  it("routes secret and MCP setup to the selected destination settings", async () => {
    const user = userEvent.setup();
    saveSetup("move-1");
    const view = mount();
    await user.click(
      await screen.findByRole("button", { name: "Review setup" }),
    );
    await user.click(screen.getByRole("button", { name: "Open Secrets ↗" }));
    expect(harness.navigate).toHaveBeenCalledWith("secrets");
    expect(useSettingsEnvironmentPickStore.getState().pick).toEqual({
      kind: "team",
      environmentId: "env-acme",
    });
    view.unmount();
    mount();
    await user.click(
      await screen.findByRole("button", { name: "Review setup" }),
    );
    await user.click(screen.getByRole("button", { name: "Open Connectors ↗" }));
    expect(harness.navigate).toHaveBeenCalledWith("mcp-servers");
  });

  it("shows physical host checks, team viewer guidance, and Personal transport read-only guidance", async () => {
    const user = userEvent.setup();
    useTaskMoveSetupStore.getState().saveRecord({
      userId: "user-me",
      taskId: "task-1",
      moveId: "physical",
      destinationKind: "team",
      destinationEnvironmentId: "env-acme",
      destinationLabel: "Acme",
      targetHostId: "host-mac",
      targetHostLabel: "MacBook",
      targetIsSandbox: false,
      snapshot,
    });
    useTaskMoveSetupStore.getState().markLanded({
      userId: "user-me",
      taskId: "task-1",
      moveId: "physical",
      pausedThreads: [],
    });
    harness.access = { canEdit: false, transportReadOnly: false };
    mount();
    await user.click(
      await screen.findByRole("button", { name: "Review setup" }),
    );
    expect(document.body.textContent).toContain("Check API_KEY on MacBook");
    expect(screen.queryByText(/Open Variables|Add variable/i)).toBeNull();
    expect(screen.getByRole("button", { name: "Open bot" })).toBeTruthy();
    cleanup();
    resetSetupStore();
    saveSetup("viewer");
    harness.access = { canEdit: false, transportReadOnly: false };
    mount();
    await user.click(
      await screen.findByRole("button", { name: "Review setup" }),
    );
    expect(screen.getAllByText("Ask an admin or editor in Acme")).toHaveLength(
      2,
    );
    cleanup();
    resetSetupStore();
    saveSetup("personal");
    const key = "user-me\ntask-1\npersonal";
    const record = useTaskMoveSetupStore.getState().records.get(key);
    if (record === undefined) throw new Error("expected setup record");
    useTaskMoveSetupStore.getState().saveRecord({
      ...record,
      destinationKind: "personal",
      destinationEnvironmentId: "env-personal",
      destinationLabel: "Personal",
      targetIsSandbox: true,
      snapshot,
    });
    harness.access = { canEdit: false, transportReadOnly: true };
    mount();
    await user.click(
      await screen.findByRole("button", { name: "Review setup" }),
    );
    expect(screen.getAllByText("Open on a Personal computer")).toHaveLength(2);
    expect(screen.queryByRole("button", { name: "Open Secrets ↗" })).toBeNull();
  });

  it("follows the destination's secrets on a computer while the strip is open", async () => {
    const user = userEvent.setup();
    saveSetup("move-1");
    const record = useTaskMoveSetupStore
      .getState()
      .records.get("user-me\ntask-1\nmove-1");
    if (record === undefined) throw new Error("expected setup record");
    useTaskMoveSetupStore.getState().saveRecord({
      ...record,
      targetHostLabel: "MacBook",
      targetIsSandbox: false,
      snapshot: { ...snapshot, mcpServers: [] },
    });
    const view = mount();
    const reread = () =>
      view.rerender(
        <QueryClientProvider client={queryClient}>
          <TaskMoveSetupStrip epicId="task-1" />
        </QueryClientProvider>,
      );
    await user.click(
      await screen.findByRole("button", { name: "Review setup" }),
    );
    const item = () => screen.getByTestId("task-move-setup-item").textContent;
    const today =
      "Check API_KEY on MacBookRelease helper · Local computerOpen bot";
    expect(item()).toBe(today);

    // Secrets reach computers now, and the destination has none by this name.
    harness.secretsReachComputers = true;
    reread();
    expect(item()).toBe("API_KEYRelease helper · SecretOpen Secrets ↗");

    // Saved, but as one that stays on sandboxes.
    harness.secrets = {
      status: "ok",
      names: new Set(["API_KEY"]),
      computerNames: new Set(),
    };
    reread();
    expect(item()).toBe(today);
    const before = harness.secrets;
    harness.secrets = {
      status: "ok",
      names: new Set(["API_KEY"]),
      computerNames: new Set(["API_KEY"]),
    };
    reread();
    expect(screen.queryByTestId("task-move-setup-strip")).toBeNull();
    harness.secrets = before;
    reread();
    expect(
      screen
        .getByRole("button", { name: "Review setup" })
        .getAttribute("aria-expanded"),
    ).toBe("false");
  });

  it("opens Secrets for a computer's missing secret, and still says Sandbox secret for a sandbox", async () => {
    const user = userEvent.setup();
    harness.secretsReachComputers = true;
    saveSetup("move-1");
    const view = mount();
    await user.click(
      await screen.findByRole("button", { name: "Review setup" }),
    );
    expect(screen.getByText("Release helper · Sandbox secret")).toBeTruthy();
    view.unmount();
    const record = useTaskMoveSetupStore
      .getState()
      .records.get("user-me\ntask-1\nmove-1");
    if (record === undefined) throw new Error("expected setup record");
    useTaskMoveSetupStore
      .getState()
      .saveRecord({ ...record, targetIsSandbox: false });
    mount();
    await user.click(
      await screen.findByRole("button", { name: "Review setup" }),
    );
    expect(screen.getByText("Release helper · Secret")).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "Open Secrets ↗" }));
    expect(harness.navigate).toHaveBeenCalledWith("secrets");
  });

  it("keeps destination read failures neutral and live configuration clears setup", async () => {
    const user = userEvent.setup();
    saveSetup("move-1");
    harness.secrets = { status: "unavailable" };
    harness.connectors = {
      services: { status: "ok", services: [] },
      servers: { status: "unavailable" },
    };
    const view = mount();
    expect(
      (await screen.findByTestId("task-move-setup-strip")).textContent,
    ).toContain("Couldn’t check Acme setup");
    expect(screen.queryByTestId("task-move-review-setup")).toBeNull();
    view.unmount();
    resetSetupStore();
    useTaskMoveSetupStore.getState().saveRecord({
      userId: "user-me",
      taskId: "task-1",
      moveId: "physical-unavailable",
      destinationKind: "team",
      destinationEnvironmentId: "env-acme",
      destinationLabel: "Acme",
      targetHostId: "host-mac",
      targetHostLabel: "MacBook",
      targetIsSandbox: false,
      snapshot,
    });
    useTaskMoveSetupStore.getState().markLanded({
      userId: "user-me",
      taskId: "task-1",
      moveId: "physical-unavailable",
      pausedThreads: [],
    });
    const physicalView = mount();
    await user.click(
      await screen.findByRole("button", { name: "Review setup" }),
    );
    expect(screen.getByTestId("task-move-setup-unavailable").textContent).toBe(
      "Couldn’t check Acme setup",
    );
    physicalView.unmount();
    resetSetupStore();
    harness.secrets = {
      status: "ok",
      names: new Set(),
      computerNames: new Set(),
    };
    harness.connectors = {
      services: { status: "ok", services: [] },
      servers: { status: "ok", servers: [] },
    };
    saveSetup("auto-clear");
    const autoClearView = mount();
    harness.secrets = {
      status: "ok",
      names: new Set(["API_KEY"]),
      computerNames: new Set(["API_KEY"]),
    };
    harness.connectors = {
      services: { status: "ok", services: [] },
      servers: {
        status: "ok",
        servers: [
          makeServer({
            name: "Custom MCP",
            url: "https://mcp.example.com/tools",
            itemKey: "mcp",
            overrides: {},
          }),
        ],
      },
    };
    autoClearView.rerender(
      <QueryClientProvider client={queryClient}>
        <TaskMoveSetupStrip epicId="task-1" />
      </QueryClientProvider>,
    );
    expect(screen.queryByTestId("task-move-setup-strip")).toBeNull();
  });

  it("opens paused binding settings using the persisted Personal owner after reload", async () => {
    const user = userEvent.setup();
    harness.liveMove = baseMove({
      state: "done",
      endReason: "moved",
      to: { kind: "personal", userId: "user-me" },
      pausedThreads: [
        { chatId: "chat-a", provider: "slack", scopeLabel: "#ops" },
      ],
    });
    useTaskMoveSetupStore.getState().saveRecord({
      userId: "user-me",
      taskId: "task-1",
      moveId: "personal",
      destinationKind: "personal",
      destinationEnvironmentId: "env-personal",
      destinationLabel: "Personal",
      targetHostId: "host-mac",
      targetHostLabel: "MacBook",
      targetIsSandbox: false,
      snapshot: {
        movingBots: [{ chatId: "chat-a", title: "Release helper" }],
        secrets: [],
        mcpServers: [],
      },
    });
    useTaskMoveSetupStore.getState().markLanded({
      userId: "user-me",
      taskId: "task-1",
      moveId: "personal",
      pausedThreads: [
        { chatId: "chat-a", provider: "slack", scopeLabel: "#ops" },
      ],
    });
    mount();
    await user.click(
      await screen.findByRole("button", { name: "Review setup" }),
    );
    await user.click(screen.getByRole("button", { name: "Open bot settings" }));
    expect(harness.openBotSettings).toHaveBeenCalledWith(
      expect.objectContaining({ botOwnerKey: "user-me", botChatId: "chat-a" }),
      "channels",
      expect.any(HTMLElement),
    );
  });

  it("mounts no environment or destination setup reads when no landed setup candidate exists", () => {
    mount();
    expect(screen.queryByTestId("task-move-setup-strip")).toBeNull();
    expect(harness.envListCalls).toBe(0);
    expect(harness.destinationSetupCalls).toBe(0);
  });
});
