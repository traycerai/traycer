import { notificationMenuEntry } from "../notification-menu-entry";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import type { ReactNode } from "react";
import userEvent from "@testing-library/user-event";
import { afterEach, expect, it, onTestFinished } from "vitest";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { HostClient } from "@traycer-clients/shared/host-client/host-client";
import {
  mockLocalHostEntry,
  mockRemoteHostEntry,
} from "@traycer-clients/shared/host-client/mock/mock-host-directory";
import { MockHostMessenger } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import {
  recordNegotiatedHostMethods,
  resetNegotiatedManifests,
} from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import { createRequestContextFixture } from "@traycer-clients/shared/test-fixtures/request-context";
import { hostRpcRegistry, type HostRpcRegistry } from "@traycer/protocol/host";
import type { NotificationWatchMode } from "@traycer/protocol/host/notifications/contracts";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { SidebarDropdownMenuItems } from "@/components/epic-canvas/sidebar/sidebar-row-menu-items";
import { createHostQueryInvalidator } from "@/lib/host/query-invalidator";
import { HostRuntimeContext } from "@/lib/host/runtime";
import { hostRpcSchedulingPolicy } from "@/lib/host-rpc-policy/host-method-policy-table";
import { EpicSessionContext } from "@/lib/registries/epic-session-registry";
import type { HostRuntimeBinding } from "@/providers/host-runtime-provider";
import {
  OpenChatRowsContext,
  type OpenChatRows,
} from "@/providers/open-chat-rows-context";
import { newEmptyEpicSession } from "@/stores/epics/open-epic/test-support/empty-epic-session";
import { NotificationWatch } from "../notification-watch-menu";

afterEach(cleanup);

const taskHost = mockLocalHostEntry;
const threadHost = mockRemoteHostEntry;
const method = "host.notifications.watch";
const thread = {
  epicId: "task-id",
  chatId: "thread",
  hostId: threadHost.hostId,
};

/** Two hosts that keep what is asked of them, a mute once `mute` resolves. */
function openTaskOnTwoHosts() {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  const modes = new Map<string | null, NotificationWatchMode>();
  const mute = Promise.withResolvers<void>();
  let requestId = 0;
  const messenger = new MockHostMessenger<HostRpcRegistry>({
    registry: hostRpcRegistry,
    requestId: () => String(++requestId),
    handlers: {
      [method]: async (request) => {
        if (request.mode === "mute") await mute.promise;
        if (request.mode !== undefined) modes.set(request.chatId, request.mode);
        return { mode: modes.get(request.chatId) ?? "automatic" };
      },
    },
  });
  const hosts = [taskHost, threadHost];
  const client = new HostClient<HostRpcRegistry>({
    registry: hostRpcRegistry,
    schedulingPolicy: hostRpcSchedulingPolicy,
    invalidator: createHostQueryInvalidator(queryClient),
    findHostById: (id) => hosts.find((host) => host.hostId === id) ?? null,
    messenger,
  });
  client.setRequestContext(
    createRequestContextFixture({
      origin: "renderer",
      bearerToken: "settings-test",
    }),
  );
  for (const host of hosts) recordNegotiatedHostMethods(host.hostId, [method]);
  onTestFinished(resetNegotiatedManifests);
  const binding = Object.assign(Object.create(null), {
    hostClient: client.createRequester(taskHost),
    hostId: taskHost.hostId,
  }) as HostRuntimeBinding<HostRpcRegistry>;
  const epic = newEmptyEpicSession("task-id", taskHost.hostId).handle;
  const saves = () =>
    messenger.calls.filter(
      (call) =>
        call.method === method &&
        typeof call.params === "object" &&
        call.params !== null &&
        "mode" in call.params &&
        call.params.mode !== undefined,
    );
  const inTask = (children: ReactNode) => (
    <HostRuntimeContext.Provider value={binding}>
      <QueryClientProvider client={queryClient}>
        <EpicSessionContext value={epic}>{children}</EpicSessionContext>
      </QueryClientProvider>
    </HostRuntimeContext.Provider>
  );
  return { inTask, saves, mute };
}

function ThreadMenu() {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger>Thread</DropdownMenuTrigger>
      <DropdownMenuContent>
        <SidebarDropdownMenuItems entries={[notificationMenuEntry(thread)]} />
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

it("saves task and thread overrides on their respective hosts", async () => {
  const { inTask, saves, mute } = openTaskOnTwoHosts();
  const user = userEvent.setup();
  render(
    inTask(
      <>
        <NotificationWatch surface="indicator" {...thread} />
        <DropdownMenu>
          <DropdownMenuTrigger>Task</DropdownMenuTrigger>
          <DropdownMenuContent>
            <NotificationWatch
              surface="dropdown"
              epicId="task-id"
              chatId={null}
              hostId={null}
            />
          </DropdownMenuContent>
        </DropdownMenu>
        <ThreadMenu />
      </>,
    ),
  );
  async function choose(target: string, level: string) {
    await user.click(screen.getByRole("button", { name: target }));
    const trigger = await screen.findByRole("menuitem", {
      name: "Notifications",
    });
    trigger.focus();
    await user.keyboard("{ArrowRight}");
    await user.click(await screen.findByRole("menuitemradio", { name: level }));
  }
  await choose("Task", "Watch");
  await choose("Thread", "Mute");
  await screen.findByRole("status", { name: "Saving notification settings" });
  mute.resolve();
  await screen.findByRole("img", { name: "Notifications muted" });
  await choose("Thread", "Automatic");
  await waitFor(() =>
    expect(
      screen.queryByRole("img", { name: "Notifications muted" }),
    ).toBeNull(),
  );
  expect(saves()).toMatchObject([
    {
      authority: { endpoint: { hostId: taskHost.hostId } },
      params: { epicId: "task-id", chatId: null, mode: "watch" },
    },
    {
      authority: { endpoint: { hostId: threadHost.hostId } },
      params: { epicId: "task-id", chatId: "thread", mode: "mute" },
    },
    { params: { epicId: "task-id", chatId: "thread", mode: "automatic" } },
  ]);
});

it("shows a chat's setting and takes no choice while its row is drawn ahead of the task's list", async () => {
  const { inTask, saves } = openTaskOnTwoHosts();
  const AHEAD: OpenChatRows = { aheadOfList: true, read: (state) => state };
  const menu = (rows: OpenChatRows | null) =>
    inTask(
      <OpenChatRowsContext value={rows}>
        <ThreadMenu />
      </OpenChatRowsContext>,
    );
  const user = userEvent.setup();
  const { rerender } = render(menu(AHEAD));
  await user.click(screen.getByRole("button", { name: "Thread" }));
  screen.getByRole("menuitem", { name: "Notifications" }).focus();
  await user.keyboard("{ArrowRight}");
  const automatic = await screen.findByRole("menuitemradio", {
    name: "Automatic",
  });
  const muted = screen.getByRole("menuitemradio", { name: "Mute" });
  expect(automatic.getAttribute("aria-checked")).toBe("true");
  expect(muted.getAttribute("aria-disabled")).toBe("true");
  fireEvent.click(muted);
  expect(saves()).toEqual([]);

  rerender(menu(null));

  expect(muted.getAttribute("aria-disabled")).toBeNull();
  fireEvent.click(muted);
  await waitFor(() => expect(saves()).toHaveLength(1));
});
