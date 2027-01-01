import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { HostClient } from "@traycer-clients/shared/host-client/host-client";
import { MockHostMessenger } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import { mockRemoteHostEntry } from "@traycer-clients/shared/host-client/mock/mock-host-directory";
import { createRequestContextFixture } from "@traycer-clients/shared/test-fixtures/request-context";
import {
  recordNegotiatedHostManifest,
  resetNegotiatedManifests,
} from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import { hostRpcRegistry, type HostRpcRegistry } from "@/lib/host";
import { createHostQueryInvalidator } from "@/lib/host/query-invalidator";
import type { ChatAppearance } from "@traycer/protocol/host/epic/chat-appearance";
import { BotAvatarSheetPicker } from "@/components/task-bots/bot-avatar-sheet-picker";

const sheet = "cats.avatars-2x2.png";
const state = vi.hoisted(() => ({
  empty: false,
  client: null as HostClient<HostRpcRegistry> | null,
  requests: [] as string[],
  success: true,
  hostId: null as string | null,
  required: false,
  restoreWorkspace: true,
  start: vi.fn(),
}));

vi.mock("@/hooks/host/use-start-host-landing-draft", () => ({
  useStartHostLandingDraft: (
    hostId: string | null,
    required: boolean,
    options: { restoreWorkspace: boolean },
  ) => {
    state.hostId = hostId;
    state.required = required;
    state.restoreWorkspace = options.restoreWorkspace;
    return state.start;
  },
}));

vi.mock(
  "@/components/task-bots/use-task-sprite-sheet-source",
  async (original) => ({
    ...(await original<
      typeof import("@/components/task-bots/use-task-sprite-sheet-source")
    >()),
    useTaskSpriteSheet: () => ({ columns: 2, rows: 2, url: "blob:cats" }),
  }),
);
vi.mock("@/hooks/epics/use-task-session-host-id", () => ({
  useTaskSessionHostId: (taskId: string) =>
    taskId === "task-1" ? mockRemoteHostEntry.hostId : null,
}));
vi.mock("@/hooks/host/use-host-client-for-host-id", () => ({
  useHostClientForHostId: (hostId: string | null) =>
    hostId === mockRemoteHostEntry.hostId ? state.client : null,
}));
vi.mock("@/components/layout/tabs/side-strip/task-list-tab-rows", () => ({
  useTaskListing: () => ({
    listHostId: mockRemoteHostEntry.hostId,
    cloudHomedIds: new Set(),
    listed: new Map([["task-1", { ownerEnvironmentId: "personal-1" }]]),
    viewerId: "user-1",
  }),
}));
vi.mock(
  "@/components/layout/tabs/side-strip/use-task-list-environments",
  () => ({
    useTaskListEnvironmentsRead: () => ({ environments: [], answered: true }),
  }),
);
vi.mock("@/hooks/epic/use-epic-get-task-contexts-query", () => ({
  useEpicGetTaskContextsForClient: () => ({
    resolutionsById: new Set(),
    tasksById: new Map(),
  }),
}));

const LIST = "environment.configuration.spriteSheets.list";
function renderPicker(
  mascot: ChatAppearance,
  onChange: (value: ChatAppearance) => void,
  supported: boolean,
): void {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  const messenger = new MockHostMessenger<HostRpcRegistry>({
    registry: hostRpcRegistry,
    requestId: () => "picker",
    handlers: {
      [LIST]: (request) => {
        state.requests.push(request.environmentId);
        return Promise.resolve({
          outcome: "listed",
          sheets: state.empty
            ? []
            : [
                {
                  fileName: sheet,
                  columns: 2,
                  rows: 2,
                  sha256: "a".repeat(64),
                  byteLength: 10,
                },
              ],
          defaults: { environment: null, tasks: {} },
        });
      },
    },
  });
  const client = new HostClient<HostRpcRegistry>({
    registry: hostRpcRegistry,
    invalidator: createHostQueryInvalidator(queryClient),
    findHostById: (id) =>
      id === mockRemoteHostEntry.hostId ? mockRemoteHostEntry : null,
    messenger,
  });
  client.setRequestContext(
    createRequestContextFixture({ origin: "renderer", bearerToken: "tok-1" }),
  );
  state.client = client.createRequester(mockRemoteHostEntry);
  recordNegotiatedHostManifest(
    mockRemoteHostEntry.hostId,
    supported ? { [LIST]: { major: 1, minor: 0 } } : {},
  );
  render(
    <QueryClientProvider client={queryClient}>
      <BotAvatarSheetPicker
        taskId="task-1"
        mascot={mascot}
        disabled={false}
        onChange={onChange}
      />
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  state.empty = false;
  state.requests = [];
  state.success = true;
  state.hostId = null;
  state.start.mockReset();
  state.start.mockImplementation(() => state.success);
});
afterEach(() => {
  cleanup();
  resetNegotiatedManifests();
  state.client = null;
});

it.each([true, false])(
  "starts creation from the task host with empty list=%s",
  async (empty) => {
    state.empty = empty;
    renderPicker({ mark: null, color: null }, vi.fn(), true);
    fireEvent.click(
      screen.getByRole("button", { name: "Choose from avatar sheet" }),
    );
    if (!empty)
      expect(
        await screen.findByRole("button", { name: "cats 2" }),
      ).toBeTruthy();
    fireEvent.click(
      await screen.findByRole("button", { name: "Create avatar sheet" }),
    );
    expect(state.hostId).toBe(mockRemoteHostEntry.hostId);
    expect(state.requests).toEqual(["personal-1"]);
    expect(state.required).toBe(true);
    expect(state.restoreWorkspace).toBe(false);
    expect(state.start).toHaveBeenCalledOnce();
    await waitFor(() =>
      expect(
        screen.queryByRole("button", { name: "Create avatar sheet" }),
      ).toBeNull(),
    );
  },
);

it("keeps the picker open when starting a task fails", async () => {
  state.success = false;
  renderPicker({ mark: null, color: null }, vi.fn(), true);
  fireEvent.click(
    screen.getByRole("button", { name: "Choose from avatar sheet" }),
  );
  fireEvent.click(
    await screen.findByRole("button", { name: "Create avatar sheet" }),
  );
  expect(state.start).toHaveBeenCalledOnce();
  expect(
    screen.getByRole("button", { name: "Create avatar sheet" }),
  ).toBeTruthy();
  expect(screen.getByRole("button", { name: "cats 2" })).toBeTruthy();
});

it("chooses a sheet cell while retaining the bot's mascot", async () => {
  const mascot: ChatAppearance = {
    mark: { kind: "mascot", shape: "cat" },
    color: "#e5484d",
    eyewear: "glasses",
    accessory: "hat",
    createdColor: "#123456",
  };
  const onChange = vi.fn();
  renderPicker(mascot, onChange, true);

  fireEvent.click(
    screen.getByRole("button", { name: "Choose from avatar sheet" }),
  );
  fireEvent.click(await screen.findByRole("button", { name: "cats 2" }));

  expect(onChange).toHaveBeenCalledOnce();
  expect(onChange).toHaveBeenCalledWith({
    ...mascot,
    sprite: { sheet, cell: 1 },
  });
});

it("does not request sheets when the task host does not support listing", async () => {
  renderPicker({ mark: null, color: null }, vi.fn(), false);
  fireEvent.click(
    screen.getByRole("button", { name: "Choose from avatar sheet" }),
  );
  expect(
    await screen.findByText("Avatar sheets are unavailable on this computer."),
  ).toBeTruthy();
  expect(state.requests).toEqual([]);
});
