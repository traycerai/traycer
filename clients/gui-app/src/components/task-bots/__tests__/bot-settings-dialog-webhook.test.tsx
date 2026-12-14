import {
  BOT_ID,
  dialogState,
  EPIC_ID,
  KEY,
  openDialog,
  OWNER_ID,
  setupDialogChannelsHooks,
} from "./bot-settings-dialog-channels-support";
import { act, screen, waitFor } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import type { ConnectorTriggerDescriptor } from "@traycer/protocol/environment/connector-trigger-descriptors";
import { expect, it, onTestFinished, vi } from "vitest";
import {
  createServer,
  opsOf,
} from "@/components/task-bots/bot-channels/__tests__/bot-channels-test-fixtures";
import {
  openBotSettings,
  useBotSettingsDialogStore,
} from "@/components/task-bots/bot-settings-dialog-store";

const WEBHOOK_DESCRIPTOR: ConnectorTriggerDescriptor = {
  provider: "webhook",
  bindingSchema: {
    scopeKinds: ["all"],
    triggers: [
      {
        kind: "webhook.received",
        label: "Any request",
        sender: "system",
        addressesBot: false,
        requiresExistingConversation: false,
        parameters: [],
      },
    ],
  },
  installs: [],
};

setupDialogChannelsHooks();

async function waitForInstalledWebhook(): Promise<void> {
  // The editor only appears once the refreshed descriptor advertises the install.
  await screen.findByRole("checkbox", { name: "Any request" });
  await waitFor(() => {
    expect(dialogState.queryClient.isFetching()).toBe(0);
    expect(dialogState.queryClient.isMutating()).toBe(0);
  });
}

it("keeps the issued webhook copy controls through readback only in the creating dialog", async () => {
  const user = userEvent.setup();
  const writeText = vi
    .spyOn(navigator.clipboard, "writeText")
    .mockResolvedValue(undefined);
  onTestFinished(() => {
    writeText.mockRestore();
  });
  const first = {
    installKey: "70000000-0000-4000-8000-000000000001",
    url: "https://events.example.test/webhooks/first",
    key: "a".repeat(43),
  };
  const server = createServer({
    descriptors: [WEBHOOK_DESCRIPTOR],
    nextWebhook: first,
    options: [],
  });
  openDialog(server, OWNER_ID, false);

  const create = await screen.findByTestId("bot-webhook-create");
  const webhookReads = opsOf(server, "webhook.get").length;
  await user.click(create);
  await waitForInstalledWebhook();
  expect(opsOf(server, "webhook.get").length).toBeGreaterThan(webhookReads);
  expect(screen.getByTestId("bot-webhook-remove")).toHaveProperty(
    "disabled",
    false,
  );
  expect(screen.getByTestId("bot-webhook-url").textContent).toBe(first.url);
  expect(screen.queryByRole("button", { name: "Copy Key" })).not.toBeNull();
  await user.click(screen.getByRole("button", { name: "Copy URL" }));
  await user.click(screen.getByRole("button", { name: "Copy Key" }));
  expect(writeText.mock.calls).toEqual([[first.url], [first.key]]);

  await user.click(screen.getByRole("button", { name: "Cancel" }));
  await waitFor(() => {
    expect(useBotSettingsDialogStore.getState().target).toBeNull();
  });
  act(() => {
    openBotSettings(EPIC_ID, BOT_ID, null, null);
  });
  await waitForInstalledWebhook();
  expect(screen.getByTestId("bot-webhook-url").textContent).toBe(first.url);
  expect(screen.queryByTestId("bot-webhook-key")).toBeNull();
  expect(screen.queryByRole("button", { name: "Copy Key" })).toBeNull();

  await user.click(screen.getByTestId("bot-webhook-remove"));
  const recreate = await screen.findByTestId("bot-webhook-create");
  await waitFor(() => {
    expect(screen.queryByRole("checkbox", { name: "Any request" })).toBeNull();
  });
  expect(screen.queryByRole("button", { name: "Copy URL" })).toBeNull();

  const second = {
    installKey: "70000000-0000-4000-8000-000000000002",
    url: "https://events.example.test/webhooks/second",
    key: "b".repeat(43),
  };
  server.state.nextWebhook = second;
  await user.click(recreate);
  await waitForInstalledWebhook();
  expect(screen.getByTestId("bot-webhook-url").textContent).toBe(second.url);
  expect(screen.getByTestId("bot-webhook-key").textContent).toBe(second.key);
  await user.click(screen.getByTestId("bot-webhook-remove"));
  await screen.findByTestId("bot-webhook-create");
  expect(screen.queryByTestId("bot-webhook-key")).toBeNull();
  expect(screen.queryByRole("button", { name: "Copy Key" })).toBeNull();
  expect(opsOf(server, "webhook.remove")).toEqual([
    { op: "webhook.remove", bot: KEY },
    { op: "webhook.remove", bot: KEY },
  ]);
});
