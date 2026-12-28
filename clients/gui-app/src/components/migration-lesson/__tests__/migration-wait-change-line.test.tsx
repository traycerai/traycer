import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  act,
  cleanup,
  fireEvent,
  screen,
  waitFor,
} from "@testing-library/react";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import { mockLocalHostEntry } from "@traycer-clients/shared/host-client/mock/mock-host-directory";
import type { HostRpcRegistry } from "@traycer/protocol/host";
import { resetNegotiatedManifests } from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import type { EpicMigrationStatus } from "@traycer/protocol/host/epic/status-subscribe";
import {
  defaultTask,
  HOST_ID,
  openTask,
  type OpenedTask,
} from "@/components/migration-lesson/test-support/lesson-task-rig";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useWhatsNewStore } from "@/stores/onboarding/whats-new-store";
import { readHostMethodSupport } from "@/hooks/host/use-host-supports-method";
import { parsed } from "@/stores/epics/open-epic/test-support/migration-lesson-stream-rig";
import type { PreviewChatRoleChangeResponse } from "@traycer/protocol/host/epic/chat-role-change";

interface RoleChangeAvailability {
  readonly client: {
    readonly subscribeAvailabilityRecovered: (
      listener: (kind: "reconnect") => void,
    ) => () => void;
  };
  readonly pin: () => void;
  readonly unpin: () => void;
}

interface RoleChangeBinding {
  readonly binding: {
    readonly hostId: string | null;
    readonly hostClient: HostClient<HostRpcRegistry>;
  };
  readonly hostClients: ReadonlyMap<string, HostClient<HostRpcRegistry>>;
}

const roleChangeMocks = vi.hoisted(() => ({
  navigate: vi.fn(),
  availability: new Map<string, RoleChangeAvailability>(),
  binding: null as RoleChangeBinding | null,
}));

vi.mock("@/hooks/host/use-host-stream-client-for", () => ({
  useHostStreamClientBindingFor: (entry: { readonly hostId: string }) =>
    roleChangeMocks.availability.get(entry.hostId) ?? null,
}));
vi.mock("@/lib/host/stream-auth-revalidator", () => ({
  useStreamAuthRevalidator: () => null,
}));
vi.mock("@/hooks/host/use-host-client-for-host-id", () => ({
  useHostClientForHostId: (hostId: string) =>
    roleChangeMocks.binding?.hostClients.get(hostId) ?? null,
}));
vi.mock("@/lib/host", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/host")>()),
  useHostBinding: () => roleChangeMocks.binding?.binding ?? null,
}));
vi.mock("@/hooks/host/use-host-directory-entry", () => ({
  useHostDirectoryEntry: (hostId: string) => ({
    ...mockLocalHostEntry,
    hostId,
    label: "Studio Mac",
  }),
}));

const EPOCH = "wait-change-epoch-1";
const NEXT_EPOCH = "wait-change-epoch-2";

vi.mock("@tanstack/react-router", () => ({
  useNavigate: () => roleChangeMocks.navigate,
  useRouter: () => null,
}));

const PROGRESS: EpicMigrationStatus = {
  state: "running",
  progress: { phase: "upload", chunksDone: 1, chunksTotal: 3 },
};
const METHODS = ["epic.previewChatRoleChange", "epic.changeChatRole"] as const;

function installAvailability(task: OpenedTask): () => void {
  const listeners = new Set<(kind: "reconnect") => void>();
  roleChangeMocks.availability = new Map([
    [
      HOST_ID,
      {
        client: {
          subscribeAvailabilityRecovered: (
            listener: (kind: "reconnect") => void,
          ) => {
            listeners.add(listener);
            return () => listeners.delete(listener);
          },
        },
        pin: () => undefined,
        unpin: () => undefined,
      },
    ],
  ]);
  roleChangeMocks.binding = {
    binding: { hostId: null, hostClient: task.hostClient },
    hostClients: new Map([[HOST_ID, task.hostClient]]),
  };
  return () => {
    for (const listener of listeners) listener("reconnect");
  };
}

function supported(
  changes: Readonly<
    Extract<PreviewChatRoleChangeResponse, { kind: "supported" }>["changes"]
  >,
): Extract<PreviewChatRoleChangeResponse, { kind: "supported" }> {
  return { kind: "supported", changes: [...changes], undo: true };
}

function currentAnswer(
  task: OpenedTask,
): Extract<PreviewChatRoleChangeResponse, { kind: "supported" }> | null {
  return (
    task.queryClient
      .getQueriesData<PreviewChatRoleChangeResponse>({})
      .map(([, answer]) => answer)
      .find((answer) => answer?.kind === "supported") ?? null
  );
}

async function waitingTask() {
  const task = await openTask({
    ...defaultTask(),
    firstFrameIsMigration: true,
  });
  await task.saySnapshot({ state: "expected" }, EPOCH, PROGRESS);
  return task;
}

beforeEach(() => {
  useWhatsNewStore.getState().close();
});

afterEach(() => {
  cleanup();
  window.localStorage.clear();
  roleChangeMocks.navigate.mockReset();
  vi.restoreAllMocks();
  useAuthStore.setState(useAuthStore.getInitialState(), true);
  useWhatsNewStore.getState().close();
  resetNegotiatedManifests();
  roleChangeMocks.availability.clear();
  roleChangeMocks.binding = null;
});

describe("change information during migration", () => {
  it("shows the line in the wait after the computer answers what it can change", async () => {
    const task = await waitingTask();
    installAvailability(task);
    task.setRoleChangeSupport(METHODS, () =>
      supported([{ from: "agent", to: "bot" }]),
    );

    await waitFor(() => expect(task.roleChangeSupportCalls()).toBe(1));
    await screen.findByText("You can change chats when this finishes");
    expect(screen.queryByRole("button", { name: /Change to/ })).toBeNull();
  });

  it.each([
    {
      label: "the computer has only the asking method",
      methods: ["epic.previewChatRoleChange"] as const,
      changes: [{ from: "agent", to: "bot" }] as const,
      hasAnswer: false,
    },
    {
      label: "the computer answers with no changes",
      methods: METHODS,
      changes: [] as const,
      hasAnswer: true,
    },
    {
      label: "the computer names only changes this app does not offer",
      methods: METHODS,
      changes: [
        { from: "bot", to: "agent" },
        { from: "agent", to: "agent" },
        { from: "thread", to: "agent" },
      ] as const,
      hasAnswer: true,
    },
  ])("has no line when $label", async ({ methods, changes, hasAnswer }) => {
    const task = await waitingTask();
    installAvailability(task);
    task.setRoleChangeSupport(methods, () => supported(changes));

    if (hasAnswer) {
      await waitFor(() => expect(task.roleChangeSupportCalls()).toBe(1));
      await waitFor(() =>
        expect(currentAnswer(task)?.changes).toEqual(changes),
      );
    } else
      await waitFor(() =>
        expect(readHostMethodSupport(HOST_ID, "epic.changeChatRole")).toBe(
          false,
        ),
      );
    expect(
      screen.queryByText("You can change chats when this finishes"),
    ).toBeNull();
  });

  it.each([
    {
      label: "only worker to thread",
      changes: [{ from: "agent", to: "thread" }] as const,
    },
    {
      label: "only thread to bot",
      changes: [{ from: "thread", to: "bot" }] as const,
    },
  ])("shows the line for $label", async ({ changes }) => {
    const task = await waitingTask();
    installAvailability(task);
    task.setRoleChangeSupport(METHODS, () => supported(changes));

    await waitFor(() => expect(task.roleChangeSupportCalls()).toBe(1));
    await screen.findByText("You can change chats when this finishes");
  });

  it("drops the old answer and asks again after a new connection", async () => {
    const task = await waitingTask();
    const reconnect = installAvailability(task);
    let answer = supported([{ from: "agent", to: "bot" }]);
    task.setRoleChangeSupport(METHODS, () => answer);
    await waitFor(() => expect(task.roleChangeSupportCalls()).toBe(1));
    await screen.findByText("You can change chats when this finishes");

    answer = supported([]);
    act(reconnect);
    await waitFor(() => expect(task.roleChangeSupportCalls()).toBe(2));
    await waitFor(() => expect(currentAnswer(task)?.changes).toEqual([]));
    expect(
      screen.queryByText("You can change chats when this finishes"),
    ).toBeNull();
  });

  it("removes the line on failure and restores it after Retry", async () => {
    const task = await waitingTask();
    installAvailability(task);
    task.setRoleChangeSupport(METHODS, () =>
      supported([{ from: "agent", to: "bot" }]),
    );
    await waitFor(() => expect(task.roleChangeSupportCalls()).toBe(1));
    await screen.findByText("You can change chats when this finishes");

    await task.sendFrame(
      parsed({
        kind: "migrationFailed",
        authorityEpoch: EPOCH,
        epicId: task.epicId,
        reason: "SOURCE",
      }),
    );
    expect(
      screen.queryByText("You can change chats when this finishes"),
    ).toBeNull();
    await task.drop();
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    await act(async () => {
      task.transport.open();
      await task.rig.handle.flush();
    });
    await screen.findByRole("heading", { name: "Migrating your task" });
    await waitFor(() => expect(task.roleChangeSupportCalls()).toBe(2));
    await waitFor(() =>
      expect(currentAnswer(task)?.changes).toEqual([
        { from: "agent", to: "bot" },
      ]),
    );
    await screen.findByText("You can change chats when this finishes");
  });

  it("removes the line when the wait becomes the lesson", async () => {
    const task = await waitingTask();
    installAvailability(task);
    task.setRoleChangeSupport(METHODS, () =>
      supported([{ from: "agent", to: "bot" }]),
    );
    await waitFor(() => expect(task.roleChangeSupportCalls()).toBe(1));
    await screen.findByText("You can change chats when this finishes");

    await task.saySnapshot(
      { state: "due", migratedAt: 43, hideForOtherTasks: "off" },
      NEXT_EPOCH,
      null,
    );
    await task.deliverStateSnapshot(NEXT_EPOCH, "cold", 1);
    await task.refreshList();
    await waitFor(() =>
      expect(screen.getByRole("heading", { name: "Now" })).not.toBeNull(),
    );
    expect(
      screen.queryByText("You can change chats when this finishes"),
    ).toBeNull();
  });
});
