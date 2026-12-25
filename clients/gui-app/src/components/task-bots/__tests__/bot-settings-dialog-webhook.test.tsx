import {
  BOT_ID,
  deferred,
  dialogState,
  EPIC_ID,
  KEY,
  openDialogAtTab,
  OWNER_ID,
  saveButton,
  setupDialogChannelsHooks,
} from "./bot-settings-dialog-channels-support";
import { botConnectorQueryKeys } from "@/lib/query-keys";
import { act, screen, waitFor, within } from "@testing-library/react";
import { userEvent, type UserEvent } from "@testing-library/user-event";
import type { ConnectorBindingWrite } from "@traycer/protocol/environment/connector-bot-settings";
import type {
  ConnectorTriggerDescriptor,
  ConnectorTriggerDescriptors,
} from "@traycer/protocol/environment/connector-trigger-descriptors";
import { expect, it, onTestFinished, vi } from "vitest";
import {
  binding,
  createServer,
  opsOf,
  type Server,
} from "@/components/task-bots/bot-channels/__tests__/bot-channels-test-fixtures";
import {
  openBotSettings,
  useBotSettingsDialogStore,
} from "@/components/task-bots/bot-settings-dialog-store";
import {
  cancelForm,
  openService,
} from "@/components/task-bots/bot-triggers/__tests__/bot-triggers-test-support";
import { SENTRY_NEW_ISSUE_DESCRIPTOR } from "./bot-settings-dialog-trigger-support";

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
const PREVIOUS_WEBHOOK_DESCRIPTOR: ConnectorTriggerDescriptor = {
  ...WEBHOOK_DESCRIPTOR,
  installs: [{ installKey: "previous", accountDisplayName: null }],
};

const FIRST_WEBHOOK = {
  installKey: "70000000-0000-4000-8000-000000000001",
  url: "https://events.example.test/webhooks/first",
  key: "a".repeat(43),
};

setupDialogChannelsHooks();

function mockClipboard() {
  const writeText = vi
    .spyOn(navigator.clipboard, "writeText")
    .mockResolvedValue(undefined);
  onTestFinished(() => {
    writeText.mockRestore();
  });
  return writeText;
}

// The address and descriptor settle independently, including during reissue.
function advertisedWebhook(server: Server): string | undefined {
  const { client } = server;
  const key = botConnectorQueryKeys.descriptors(
    { client, signIn: client.signIn() },
    KEY,
  );
  return dialogState.queryClient
    .getQueryData<ConnectorTriggerDescriptors>(key)
    ?.providers.find((entry) => entry.provider === "webhook")?.installs[0]
    ?.installKey;
}

async function waitForInstalledWebhook(
  server: Server,
  installKey: string,
): Promise<void> {
  await screen.findByTestId("bot-trigger-service-webhook");
  await waitFor(() => {
    expect(advertisedWebhook(server)).toBe(installKey);
    expect(dialogState.queryClient.isFetching()).toBe(0);
    expect(dialogState.queryClient.isMutating()).toBe(0);
    expect(screen.queryByTestId("bot-webhook-loading")).toBeNull();
    expect(screen.queryByText("Couldn't load Triggers.")).toBeNull();
  });
}

async function cancelAndOpen(user: UserEvent, botId: string): Promise<void> {
  await user.click(screen.getByRole("button", { name: "Cancel" }));
  await waitFor(() => {
    expect(useBotSettingsDialogStore.getState().target).toBeNull();
  });
  act(() => {
    openBotSettings(EPIC_ID, botId, null, null);
  });
}

async function selectTriggers(user: UserEvent): Promise<HTMLElement> {
  const dialog = await screen.findByRole("dialog");
  await user.click(within(dialog).getByRole("tab", { name: "Triggers" }));
  return within(dialog).findByRole("region", { name: "Triggers" });
}

it("keeps the issued webhook copy controls through readback only in the creating dialog", async () => {
  const user = userEvent.setup();
  const writeText = mockClipboard();
  const server = createServer({
    descriptors: [WEBHOOK_DESCRIPTOR],
    nextWebhook: FIRST_WEBHOOK,
    options: [],
  });
  openDialogAtTab(server, OWNER_ID, false, "triggers");

  const create = await screen.findByTestId("bot-webhook-create");
  expect(
    screen.queryByText("Copy the key before closing. You won’t see it again."),
  ).toBeNull();
  const webhookReads = opsOf(server, "webhook.get").length;
  await user.click(create);
  await waitForInstalledWebhook(server, FIRST_WEBHOOK.installKey);
  expect(
    screen.getByRole("button", {
      name: "Remove",
      description: "Remove takes effect immediately.",
    }),
  ).toHaveProperty("disabled", false);
  expect(
    screen.getByText("Copy the key before closing. You won’t see it again."),
  ).not.toBeNull();
  expect(saveButton().disabled).toBe(false);
  expect(opsOf(server, "webhook.get").length).toBeGreaterThan(webhookReads);
  expect(screen.getByTestId("bot-webhook-url").textContent).toBe(
    FIRST_WEBHOOK.url,
  );
  expect(screen.queryByRole("button", { name: "Copy Key" })).not.toBeNull();
  await user.click(screen.getByRole("button", { name: "Copy URL" }));
  await user.click(screen.getByRole("button", { name: "Copy Key" }));
  expect(writeText.mock.calls).toEqual([
    [FIRST_WEBHOOK.url],
    [FIRST_WEBHOOK.key],
  ]);

  await cancelAndOpen(user, BOT_ID);
  await selectTriggers(user);
  await waitForInstalledWebhook(server, FIRST_WEBHOOK.installKey);
  expect(
    screen.queryByText("Copy the key before closing. You won’t see it again."),
  ).toBeNull();
  expect(screen.getByTestId("bot-webhook-url").textContent).toBe(
    FIRST_WEBHOOK.url,
  );
  expect(screen.queryByTestId("bot-webhook-key")).toBeNull();
  expect(screen.queryByRole("button", { name: "Copy Key" })).toBeNull();

  // Leave the first install advertised while Remove and the next Create land.
  const descriptors = deferred();
  server.state.descriptorsGate = descriptors.promise;
  await user.click(screen.getByTestId("bot-webhook-remove"));
  const recreate = await screen.findByTestId("bot-webhook-create");
  expect(advertisedWebhook(server)).toBe(FIRST_WEBHOOK.installKey);
  expect(screen.queryByRole("button", { name: "Copy URL" })).toBeNull();

  const second = {
    installKey: "70000000-0000-4000-8000-000000000002",
    url: "https://events.example.test/webhooks/second",
    key: "b".repeat(43),
  };
  server.state.nextWebhook = second;
  await user.click(recreate);
  await screen.findByTestId("bot-webhook-remove");
  await waitFor(() => {
    expect(dialogState.queryClient.isMutating()).toBe(0);
    expect(screen.queryByTestId("bot-webhook-pending")).toBeNull();
  });
  expect(screen.getByTestId("bot-webhook-url").textContent).toBe(second.url);
  expect(advertisedWebhook(server)).toBe(FIRST_WEBHOOK.installKey);
  expect(screen.queryByRole("button", { name: "Copy Key" })).toBeNull();
  expect(saveButton().disabled).toBe(true);

  server.state.descriptorsFailure = { kind: "unavailable" };
  server.state.descriptorsGate = null;
  descriptors.resolve();
  const retry = await within(
    screen.getByRole("region", { name: "Triggers" }),
  ).findByRole("button", { name: "Retry" });
  expect(screen.getByTestId("bot-webhook-url").textContent).toBe(second.url);
  expect(screen.queryByRole("button", { name: "Copy Key" })).toBeNull();
  expect(screen.queryByTestId("bot-webhook-remove")).toBeNull();
  expect(saveButton().disabled).toBe(true);
  server.state.descriptorsFailure = null;
  await user.click(retry);
  await waitForInstalledWebhook(server, second.installKey);
  expect(screen.queryByRole("button", { name: "Copy Key" })).not.toBeNull();
  expect(saveButton().disabled).toBe(false);
  await user.click(screen.getByRole("button", { name: "Copy Key" }));
  expect(writeText).toHaveBeenLastCalledWith(second.key);

  const removal = deferred();
  server.state.webhookWriteGate = removal.promise;
  await user.click(screen.getByTestId("bot-webhook-remove"));
  await screen.findByTestId("bot-webhook-pending");
  expect(saveButton().disabled).toBe(true);
  removal.resolve();
  await screen.findByTestId("bot-webhook-create");
  expect(screen.queryByTestId("bot-webhook-key")).toBeNull();
  expect(screen.queryByRole("button", { name: "Copy Key" })).toBeNull();
  expect(opsOf(server, "webhook.remove")).toEqual([
    { op: "webhook.remove", bot: KEY },
    { op: "webhook.remove", bot: KEY },
  ]);
});

it.each(["bindingsFailure", "descriptorsFailure"] as const)(
  "keeps the issued webhook read-only through %s and Retry",
  async (read) => {
    const user = userEvent.setup();
    const writeText = mockClipboard();
    const server = createServer({
      descriptors: [WEBHOOK_DESCRIPTOR],
      nextWebhook: FIRST_WEBHOOK,
      options: [],
    });
    openDialogAtTab(server, OWNER_ID, false, "triggers");

    const create = await screen.findByTestId("bot-webhook-create");
    server.state[read] = { kind: "unavailable" };
    await user.click(create);

    const triggers = screen.getByRole("region", { name: "Triggers" });
    const retry = await within(triggers).findByRole("button", {
      name: "Retry",
    });
    expect(screen.getByTestId("bot-webhook-url").textContent).toBe(
      FIRST_WEBHOOK.url,
    );
    expect(screen.queryByRole("button", { name: "Copy Key" })).not.toBeNull();
    expect(screen.queryByTestId("bot-webhook-remove")).toBeNull();
    server.state[read] = null;
    await user.click(retry);
    await waitForInstalledWebhook(server, FIRST_WEBHOOK.installKey);

    expect(screen.getByTestId("bot-webhook-key").textContent).toBe(
      FIRST_WEBHOOK.key,
    );
    await user.click(screen.getByRole("button", { name: "Copy URL" }));
    await user.click(screen.getByRole("button", { name: "Copy Key" }));
    expect(writeText.mock.calls).toEqual([
      [FIRST_WEBHOOK.url],
      [FIRST_WEBHOOK.key],
    ]);
  },
);

it.each(["unavailable", "forbidden"] as const)(
  "handles webhook.get returning %s before the replacement key can be shown",
  async (failure) => {
    const user = userEvent.setup();
    const server = createServer({
      descriptors: [PREVIOUS_WEBHOOK_DESCRIPTOR],
      nextWebhook: FIRST_WEBHOOK,
      options: [],
    });
    openDialogAtTab(server, OWNER_ID, false, "triggers");
    await waitForInstalledWebhook(server, "previous");

    const descriptors = deferred();
    server.state.descriptorsGate = descriptors.promise;
    server.state.webhookFailure = { kind: failure };
    await user.click(screen.getByTestId("bot-webhook-create"));
    await screen.findByText("Couldn't load the webhook.");
    expect(screen.queryByRole("button", { name: "Copy Key" })).toBeNull();
    expect(dialogState.queryClient.isMutating()).toBe(0);

    server.state.descriptorsGate = null;
    descriptors.resolve();
    await waitForInstalledWebhook(server, FIRST_WEBHOOK.installKey);
    expect(screen.getByText("Couldn't load the webhook.")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Copy Key" })).toBeNull();
    expect(saveButton().disabled).toBe(failure === "unavailable");

    server.state.webhookFailure = null;
    await user.click(screen.getByRole("button", { name: "Retry" }));
    expect((await screen.findByTestId("bot-webhook-url")).textContent).toBe(
      FIRST_WEBHOOK.url,
    );
    expect(saveButton().disabled).toBe(false);
    if (failure === "forbidden") {
      expect(screen.queryByRole("button", { name: "Copy Key" })).toBeNull();
      return;
    }
    expect(screen.getByTestId("bot-webhook-key").textContent).toBe(
      FIRST_WEBHOOK.key,
    );

    // Later outages must not lock Save once the key has actually appeared.
    server.state.webhookFailure = { kind: "unavailable" };
    await act(async () => {
      await dialogState.queryClient.invalidateQueries({
        queryKey: ["bot-connector-settings", "webhook"],
      });
    });
    await screen.findByText("Couldn't load the webhook.");
    expect(saveButton().disabled).toBe(false);
  },
);

it.each(["Cancel", "withdrawal", "denial"] as const)(
  "releases Save and retires an unseen replacement on %s",
  async (change) => {
    const user = userEvent.setup();
    // The removed install is still advertised when the next Create is pressed.
    const server = createServer({
      descriptors: [PREVIOUS_WEBHOOK_DESCRIPTOR],
      nextWebhook: FIRST_WEBHOOK,
      options: [],
    });
    openDialogAtTab(server, OWNER_ID, false, "triggers");
    await waitForInstalledWebhook(server, "previous");
    server.state.descriptorsFailure = { kind: "unavailable" };
    await user.click(screen.getByTestId("bot-webhook-create"));
    const retry = await within(
      screen.getByRole("region", { name: "Triggers" }),
    ).findByRole("button", { name: "Retry" });
    expect(screen.queryByRole("button", { name: "Copy Key" })).toBeNull();
    expect(saveButton().disabled).toBe(true);

    const installed = server.state.descriptors;
    if (change === "Cancel") {
      await cancelAndOpen(user, BOT_ID);
      await selectTriggers(user);
      await screen.findByTestId("bot-webhook-url");
    } else {
      server.state.descriptorsFailure =
        change === "denial" ? { kind: "forbidden" } : null;
      if (change === "withdrawal") server.state.descriptors = [];
      await user.click(retry);
      await waitFor(() =>
        expect(screen.queryByTestId("bot-trigger-service-webhook")).toBeNull(),
      );
    }
    expect(saveButton().disabled).toBe(false);

    server.state.descriptors = installed;
    server.state.descriptorsFailure = null;
    await act(async () => {
      await dialogState.queryClient.invalidateQueries({
        queryKey: ["bot-connector-settings", "descriptors"],
      });
    });
    await waitForInstalledWebhook(server, FIRST_WEBHOOK.installKey);
    expect(screen.getByTestId("bot-webhook-url").textContent).toBe(
      FIRST_WEBHOOK.url,
    );
    expect(screen.queryByRole("button", { name: "Copy Key" })).toBeNull();
    expect(saveButton().disabled).toBe(false);
  },
);

it("retires the issued key when bindings are forbidden during a descriptor outage", async () => {
  const user = userEvent.setup();
  const server = createServer({
    descriptors: [WEBHOOK_DESCRIPTOR],
    nextWebhook: FIRST_WEBHOOK,
    options: [],
  });
  openDialogAtTab(server, OWNER_ID, false, "triggers");

  await user.click(await screen.findByTestId("bot-webhook-create"));
  await waitForInstalledWebhook(server, FIRST_WEBHOOK.installKey);
  expect(screen.getByTestId("bot-webhook-key").textContent).toBe(
    FIRST_WEBHOOK.key,
  );

  server.state.descriptorsFailure = { kind: "unavailable" };
  server.state.bindingsFailure = { kind: "forbidden" };
  await act(async () => {
    await dialogState.queryClient.invalidateQueries({
      queryKey: ["bot-connector-settings"],
    });
  });
  await screen.findByText("Couldn't load Triggers.");
  const retry = within(
    screen.getByRole("region", { name: "Triggers" }),
  ).getByRole("button", { name: "Retry" });
  expect(screen.queryByTestId("bot-webhook-url")).toBeNull();
  expect(screen.queryByTestId("bot-webhook-key")).toBeNull();
  expect(screen.queryByRole("button", { name: "Copy Key" })).toBeNull();

  server.state.descriptorsFailure = null;
  server.state.bindingsFailure = null;
  await user.click(retry);
  await waitForInstalledWebhook(server, FIRST_WEBHOOK.installKey);
  expect(screen.getByTestId("bot-webhook-url").textContent).toBe(
    FIRST_WEBHOOK.url,
  );
  expect(screen.queryByTestId("bot-webhook-key")).toBeNull();
  expect(screen.queryByRole("button", { name: "Copy Key" })).toBeNull();
});

it("manages an installed webhook with a stored binding only through the endpoint", async () => {
  const address = {
    installKey: "70000000-0000-4000-8000-000000000009",
    url: "https://events.example.test/webhooks/stored",
  };
  const descriptor: ConnectorTriggerDescriptor = {
    ...WEBHOOK_DESCRIPTOR,
    installs: [{ installKey: address.installKey, accountDisplayName: null }],
  };
  const stored: ConnectorBindingWrite = {
    ...binding("stored-webhook-trigger", "all", [
      { kind: "webhook.received", parameters: {} },
    ]),
    ...KEY,
    provider: "webhook",
    installKey: address.installKey,
  };
  const server = createServer({
    channels: [],
    descriptors: [descriptor],
    webhook: address,
    bindings: [stored],
    options: [],
  });
  const user = userEvent.setup();
  openDialogAtTab(server, OWNER_ID, false, "triggers");

  await waitForInstalledWebhook(server, address.installKey);
  const card = within(screen.getByTestId("bot-trigger-service-webhook"));
  expect(card.getByTestId("bot-webhook-url").textContent).toBe(address.url);
  expect(card.getByRole("button", { name: "Copy URL" })).not.toBeNull();
  expect(card.getAllByRole("button")).toHaveLength(2);
  expect(card.queryByRole("checkbox")).toBeNull();
  expect(card.queryByRole("combobox")).toBeNull();
  expect(opsOf(server, "options.list")).toEqual([]);

  await user.click(card.getByRole("button", { name: "Remove" }));
  await card.findByRole("button", { name: "Create" });
  expect(opsOf(server, "webhook.remove")).toEqual([
    { op: "webhook.remove", bot: KEY },
  ]);
  expect(opsOf(server, "bindings.create")).toEqual([]);
  expect(opsOf(server, "bindings.update")).toEqual([]);
  expect(opsOf(server, "bindings.remove")).toEqual([]);
});

it("blocks Save only for the issuing bot and keeps a late key out of a reopened dialog", async () => {
  const user = userEvent.setup();
  const gate = deferred();
  const server = createServer({
    descriptors: [WEBHOOK_DESCRIPTOR],
    nextWebhook: FIRST_WEBHOOK,
    options: [],
    webhookWriteGate: gate.promise,
  });
  dialogState.secondBot = true;
  openDialogAtTab(server, OWNER_ID, false, "triggers");

  await user.click(await screen.findByTestId("bot-webhook-create"));
  await screen.findByTestId("bot-webhook-pending");
  expect(opsOf(server, "webhook.create")).toEqual([
    { op: "webhook.create", bot: KEY },
  ]);
  expect(saveButton().disabled).toBe(true);
  expect(screen.getByRole("button", { name: "Cancel" })).toHaveProperty(
    "disabled",
    false,
  );
  await cancelAndOpen(user, "bot-dialog-other");
  expect(await screen.findByTestId("bot-webhook-create")).toHaveProperty(
    "disabled",
    false,
  );
  expect(saveButton().disabled).toBe(false);

  await cancelAndOpen(user, BOT_ID);
  expect(await screen.findByTestId("bot-webhook-create")).toHaveProperty(
    "disabled",
    true,
  );
  expect(saveButton().disabled).toBe(true);
  expect(screen.queryByTestId("bot-webhook-url")).toBeNull();
  expect(screen.queryByTestId("bot-webhook-key")).toBeNull();

  const webhookReads = opsOf(server, "webhook.get").length;
  gate.resolve();
  await waitForInstalledWebhook(server, FIRST_WEBHOOK.installKey);
  expect(saveButton().disabled).toBe(false);
  expect(opsOf(server, "webhook.get").length).toBeGreaterThan(webhookReads);
  expect(screen.getByTestId("bot-webhook-url").textContent).toBe(
    FIRST_WEBHOOK.url,
  );
  expect(screen.queryByTestId("bot-webhook-key")).toBeNull();
  expect(screen.queryByRole("button", { name: "Copy Key" })).toBeNull();
});

it("keeps the webhook's address and one-time key after another service's form was opened and closed", async () => {
  const user = userEvent.setup();
  const server = createServer({
    descriptors: [WEBHOOK_DESCRIPTOR, SENTRY_NEW_ISSUE_DESCRIPTOR],
    nextWebhook: FIRST_WEBHOOK,
    options: [],
  });
  openDialogAtTab(server, OWNER_ID, false, "triggers");
  await user.click(await screen.findByTestId("bot-webhook-create"));
  await waitForInstalledWebhook(server, FIRST_WEBHOOK.installKey);
  expect(screen.getByTestId("bot-webhook-key").textContent).toBe(
    FIRST_WEBHOOK.key,
  );

  await openService("Sentry");
  // The list, webhook and all, is out of sight while the form is open.
  expect(screen.queryByRole("group", { name: "Webhook" })).toBeNull();
  await cancelForm(user);

  const webhook = within(screen.getByRole("group", { name: "Webhook" }));
  expect(webhook.getByTestId("bot-webhook-url").textContent).toBe(
    FIRST_WEBHOOK.url,
  );
  expect(webhook.getByTestId("bot-webhook-key").textContent).toBe(
    FIRST_WEBHOOK.key,
  );
});
