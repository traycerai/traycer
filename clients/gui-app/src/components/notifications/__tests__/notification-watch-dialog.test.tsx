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

it("saves task and thread overrides across scope changes and preserves retry focus", async () => {
  const taskHost = mockLocalHostEntry;
  const threadHost = mockRemoteHostEntry;
  const method = "host.notifications.watch";
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  const modes = new Map<string | null, NotificationWatchMode>();
  let failNextMute = true;
  let failRetryAfterWait = false;
  let releaseRetry: (() => void) | undefined;
  let retryPending = new Promise<void>((resolve) => {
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
        if (request.mode === "mute") {
          await retryPending;
          if (failRetryAfterWait) throw new Error("Retry failed");
        }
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
  const levelDescription = screen
    .getByRole("combobox", { name: "Notification level" })
    .getAttribute("aria-describedby");
  expect(levelDescription).not.toBeNull();
  expect(document.getElementById(levelDescription ?? "")?.textContent).toBe(
    "Use your automatic notification settings.",
  );
  await user.click(
    await screen.findByRole("combobox", { name: "Notification level" }),
  );
  const muteDescription = screen
    .getByRole("option", { name: "Mute" })
    .getAttribute("aria-describedby");
  expect(muteDescription).not.toBeNull();
  expect(document.getElementById(muteDescription ?? "")?.textContent).toBe(
    "Mute silences mentions too.",
  );
  await user.click(screen.getByRole("option", { name: "Watch" }));
  await screen.findByText("Watch", { selector: '[data-slot="select-value"]' });
  await user.click(screen.getByRole("combobox", { name: "Notifications for" }));
  await user.click(screen.getByRole("option", { name: /Release/ }));
  await user.click(
    await screen.findByRole("combobox", { name: "Notification level" }),
  );
  expect(
    screen.getByText("Use your automatic notification settings."),
  ).toBeTruthy();
  await user.click(screen.getByRole("option", { name: "Mute" }));
  await screen.findByText("Couldn’t save your notification settings.");
  const retry = screen.getByRole("button", { name: "Retry" });
  retry.focus();
  act(() => {
    fireEvent.click(retry);
    fireEvent.click(retry);
  });
  expect(retry.getAttribute("aria-disabled")).toBe("true");
  expect(document.activeElement).toBe(retry);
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
  await user.click(screen.getByRole("combobox", { name: "Notifications for" }));
  await user.click(
    screen.getByRole("option", { name: "Task · Carrier Retry" }),
  );
  await user.click(screen.getByRole("combobox", { name: "Notifications for" }));
  await user.click(screen.getByRole("option", { name: /Release/ }));
  expect(
    screen.getByRole<HTMLButtonElement>("combobox", {
      name: "Notification level",
    }).disabled,
  ).toBe(true);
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
  await user.click(
    screen.getByRole("combobox", { name: "Notification level" }),
  );
  await user.click(screen.getByRole("option", { name: "Watch" }));
  await screen.findByText("Watch", { selector: '[data-slot="select-value"]' });
  failNextMute = true;
  retryPending = new Promise<void>((resolve) => {
    releaseRetry = resolve;
  });
  await user.click(
    screen.getByRole("combobox", { name: "Notification level" }),
  );
  await user.click(screen.getByRole("option", { name: "Mute" }));
  await screen.findByText("Couldn’t save your notification settings.");
  const focusedRetry = screen.getByRole("button", { name: "Retry" });
  focusedRetry.focus();
  await user.click(focusedRetry);
  expect(document.activeElement).toBe(focusedRetry);
  releaseRetry?.();
  await screen.findByText("Mute", { selector: '[data-slot="select-value"]' });
  await waitFor(() =>
    expect(document.activeElement).toBe(
      screen.getByRole("combobox", { name: "Notification level" }),
    ),
  );

  await user.click(
    screen.getByRole("combobox", { name: "Notification level" }),
  );
  await user.click(screen.getByRole("option", { name: "Watch" }));
  await screen.findByText("Watch", { selector: '[data-slot="select-value"]' });
  failNextMute = true;
  retryPending = new Promise<void>((resolve) => {
    releaseRetry = resolve;
  });
  await user.click(
    screen.getByRole("combobox", { name: "Notification level" }),
  );
  await user.click(screen.getByRole("option", { name: "Mute" }));
  await screen.findByText("Couldn’t save your notification settings.");
  await user.click(screen.getByRole("button", { name: "Retry" }));
  await user.click(screen.getByRole("combobox", { name: "Notifications for" }));
  await user.click(
    screen.getByRole("option", { name: "Task · Carrier Retry" }),
  );
  await user.click(screen.getByRole("combobox", { name: "Notifications for" }));
  await user.click(screen.getByRole("option", { name: /Release/ }));
  failRetryAfterWait = true;
  releaseRetry?.();
  await screen.findByText("Couldn’t save your notification settings.");
  failRetryAfterWait = false;
  await user.click(screen.getByRole("button", { name: "Retry" }));
  await screen.findByText("Mute", { selector: '[data-slot="select-value"]' });
});
