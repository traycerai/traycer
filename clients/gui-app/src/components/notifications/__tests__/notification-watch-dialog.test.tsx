import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, it, onTestFinished } from "vitest";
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
import { chatProjection } from "@/components/layout/tabs/side-strip/__tests__/warm-epic-fixture";
import { createHostQueryInvalidator } from "@/lib/host/query-invalidator";
import { HostRuntimeContext } from "@/lib/host/runtime";
import { hostRpcSchedulingPolicy } from "@/lib/host-rpc-policy/host-method-policy-table";
import { EpicSessionContext } from "@/lib/registries/epic-session-registry";
import type { HostRuntimeBinding } from "@/providers/host-runtime-provider";
import { newEmptyEpicSession } from "@/stores/epics/open-epic/test-support/empty-epic-session";
import { NotificationWatchDialog } from "../notification-watch-dialog";

it("saves task and thread overrides on their respective hosts", async () => {
  const taskHost = mockLocalHostEntry;
  const threadHost = mockRemoteHostEntry;
  const method = "host.notifications.watch";
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  const modes = new Map<string | null, NotificationWatchMode>();
  let failNextMute = true;
  let releaseRetry: (() => void) | undefined;
  const retryPending = new Promise<void>((resolve) => {
    releaseRetry = resolve;
  });
  let requestId = 0;
  const messenger = new MockHostMessenger<HostRpcRegistry>({
    registry: hostRpcRegistry,
    requestId: () => String(++requestId),
    handlers: {
      [method]: async (request) => {
        if (request.mode === "mute" && failNextMute) {
          failNextMute = false;
          throw new Error("Save failed");
        }
        if (request.mode === "mute") await retryPending;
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
  epic.store.setState({
    chats: {
      allIds: ["thread"],
      byId: {
        thread: chatProjection("thread", {
          title: "Release",
          chatKind: "thread",
          hostId: threadHost.hostId,
        }),
      },
    },
  });
  const user = userEvent.setup();
  render(
    <HostRuntimeContext.Provider value={binding}>
      <QueryClientProvider client={queryClient}>
        <EpicSessionContext value={epic}>
          <NotificationWatchDialog epicId="task-id" taskTitle="Carrier Retry" />
        </EpicSessionContext>
      </QueryClientProvider>
    </HostRuntimeContext.Provider>,
  );
  await user.click(
    screen.getByRole("button", { name: "Notification settings" }),
  );
  expect(
    screen.getByRole("heading", {
      name: "Notification settings · Carrier Retry",
    }),
  ).not.toBeNull();
  await user.click(screen.getByRole("combobox", { name: "Notifications for" }));
  expect(
    screen.getByRole("option", { name: "Task · Carrier Retry" }),
  ).toBeTruthy();
  await user.keyboard("{Escape}");
  expect(
    screen
      .getByRole("combobox", { name: "Notification level" })
      .getAttribute("aria-describedby"),
  ).toBeTruthy();
  await user.click(
    await screen.findByRole("combobox", { name: "Notification level" }),
  );
  expect(
    screen
      .getByRole("option", { name: "Mute" })
      .getAttribute("aria-describedby"),
  ).toBeTruthy();
  await user.click(screen.getByRole("option", { name: "Watch" }));
  await screen.findByText("Watch", { selector: '[data-slot="select-value"]' });
  await user.click(screen.getByRole("combobox", { name: "Notifications for" }));
  await user.click(screen.getByRole("option", { name: /Release/ }));
  await user.click(
    await screen.findByRole("combobox", { name: "Notification level" }),
  );
  expect(
    screen.getAllByText("Mute silences mentions too.").length,
  ).toBeGreaterThan(0);
  await user.click(screen.getByRole("option", { name: "Mute" }));
  await screen.findByText("Couldn’t save your notification settings.");
  const retry = screen.getByRole("button", { name: "Retry" });
  act(() => {
    fireEvent.click(retry);
    fireEvent.click(retry);
  });
  expect(
    screen.getByRole<HTMLButtonElement>("button", { name: "Retry" }).disabled,
  ).toBe(true);
  await waitFor(() =>
    expect(
      messenger.calls.filter(
        (call) =>
          call.method === method &&
          typeof call.params === "object" &&
          call.params !== null &&
          "mode" in call.params &&
          call.params.mode === "mute",
      ),
    ).toHaveLength(2),
  );
  releaseRetry?.();
  await screen.findByText("Mute", { selector: '[data-slot="select-value"]' });
  expect(
    messenger.calls.filter(
      (call) =>
        call.method === method &&
        typeof call.params === "object" &&
        call.params !== null &&
        "mode" in call.params &&
        call.params.mode !== undefined,
    ),
  ).toMatchObject([
    {
      authority: { endpoint: { hostId: taskHost.hostId } },
      params: { epicId: "task-id", chatId: null, mode: "watch" },
    },
    {
      authority: { endpoint: { hostId: threadHost.hostId } },
      params: { epicId: "task-id", chatId: "thread", mode: "mute" },
    },
    {
      authority: { endpoint: { hostId: threadHost.hostId } },
      params: { epicId: "task-id", chatId: "thread", mode: "mute" },
    },
  ]);
});
