import { screen, waitFor, within } from "@testing-library/react";
import { userEvent, type UserEvent } from "@testing-library/user-event";
import { beforeEach, describe, expect, it } from "vitest";
import type { ConnectorWebhook } from "@traycer/protocol/environment/connector-webhooks";
import {
  OWNER_ID,
  dialogState,
  deferred,
  openDialogAtTab,
  setupDialogChannelsHooks,
} from "@/components/task-bots/__tests__/bot-settings-dialog-channels-support";
import {
  createServer,
  opsOf,
  type Server,
} from "@/components/task-bots/bot-channels/__tests__/bot-channels-test-fixtures";
import {
  ALERTS,
  ALERTS_ID,
  webhookServer,
} from "@/components/task-bots/bot-triggers/webhook/__tests__/webhook-server";
import { useWebhookPressStore } from "@/components/task-bots/bot-triggers/webhook/webhook-press-store";

setupDialogChannelsHooks();

beforeEach(() => {
  useWebhookPressStore.setState(useWebhookPressStore.getInitialState(), true);
});

/** The settings on Triggers, with one choice of Alerts' ⋯ already made. */
async function openFromMenu(
  webhook: ConnectorWebhook,
  item: "Key" | "Remove",
): Promise<{ readonly server: Server; readonly user: UserEvent }> {
  const server = createServer({
    channels: [],
    webhooks: webhookServer([webhook]),
  });
  openDialogAtTab(server, OWNER_ID, false, "triggers");
  const user = userEvent.setup();
  await user.click(
    await screen.findByRole("button", { name: "More for Alerts" }),
  );
  await user.click(screen.getByRole("menuitem", { name: item }));
  return { server, user };
}

function keyWindow(): HTMLElement {
  return screen.getByTestId("webhook-key-dialog");
}

function question(): HTMLElement {
  return screen.getByTestId("confirm-destructive-dialog");
}

async function settled(): Promise<void> {
  await waitFor(() => {
    expect(dialogState.queryClient.isMutating()).toBe(0);
    expect(dialogState.queryClient.isFetching()).toBe(0);
  });
}

describe("the Key window", () => {
  it.each<{
    readonly name: string;
    readonly current: ConnectorWebhook["keyKind"];
    readonly choice: string;
    readonly secret: string | null;
    readonly button: string;
    readonly sent: object;
  }>([
    {
      name: "no key",
      current: "key",
      choice: "No key",
      secret: null,
      button: "Turn off key",
      sent: { keyKind: "none" },
    },
    {
      name: "the tool's own secret",
      current: "key",
      choice: "The tool’s own secret",
      secret: "made-up-secret",
      button: "Use this secret",
      sent: { keyKind: "tool", toolSecret: "made-up-secret" },
    },
    {
      name: "Traycer's key",
      current: "tool",
      choice: "Traycer’s key",
      secret: null,
      button: "Use Traycer’s key",
      sent: { keyKind: "key" },
    },
  ])(
    "sends a change to $name and closes",
    async ({ current, choice, secret, button, sent }) => {
      const { server, user } = await openFromMenu(
        { ...ALERTS, keyKind: current },
        "Key",
      );

      await user.click(
        within(keyWindow()).getByRole("radio", { name: choice }),
      );
      if (secret !== null) {
        await user.type(
          within(keyWindow()).getByLabelText("The tool’s secret"),
          secret,
        );
      }
      await user.click(
        within(keyWindow()).getByRole("button", { name: button }),
      );

      await waitFor(() =>
        expect(screen.queryByTestId("webhook-key-dialog")).toBeNull(),
      );
      const [change] = opsOf(server, "webhooks.key.change");
      expect(change.write).toMatchObject(sent);
      expect(change.bindingId).toBe(ALERTS_ID);
    },
  );
});

describe("Replace key?", () => {
  async function asked(): Promise<{
    readonly server: Server;
    readonly user: UserEvent;
  }> {
    const opened = await openFromMenu(ALERTS, "Key");
    await opened.user.click(
      within(keyWindow()).getByRole("button", { name: "Replace" }),
    );
    return opened;
  }

  it("takes the Key window's place, with the focus on Cancel", async () => {
    await asked();

    expect(within(question()).getByText("Replace key?")).not.toBeNull();
    expect(screen.queryByTestId("webhook-key-dialog")).toBeNull();
    await waitFor(() =>
      expect(document.activeElement).toBe(
        within(question()).getByRole("button", { name: "Cancel" }),
      ),
    );
  });

  it.each<[string, (user: UserEvent) => Promise<void>]>([
    [
      "Cancel",
      (user) =>
        user.click(within(question()).getByRole("button", { name: "Cancel" })),
    ],
    ["Escape", (user) => user.keyboard("{Escape}")],
  ])(
    "gives the Key window back on %s, with the focus on Replace",
    async (_name, leave) => {
      const { server, user } = await asked();

      await leave(user);

      await waitFor(() =>
        expect(document.activeElement).toBe(
          within(keyWindow()).getByRole("button", { name: "Replace" }),
        ),
      );
      expect(screen.queryByTestId("confirm-destructive-dialog")).toBeNull();
      expect(opsOf(server, "webhooks.key.change")).toHaveLength(0);
    },
  );

  it("replaces the key, closes, and opens the row to copy it", async () => {
    const { server, user } = await asked();

    await user.click(
      within(question()).getByRole("button", { name: "Replace" }),
    );

    await waitFor(() =>
      expect(screen.queryByTestId("confirm-destructive-dialog")).toBeNull(),
    );
    expect(screen.queryByTestId("webhook-key-dialog")).toBeNull();
    expect(opsOf(server, "webhooks.key.change")[0].write).toMatchObject({
      keyKind: "key",
    });
    expect(
      await screen.findByRole("button", { name: "Copy key" }),
    ).not.toBeNull();
  });

  it("says the old key still works when the replace failed, and stays", async () => {
    const { server, user } = await asked();
    server.state.webhooks.failures["webhooks.key.change"] = {
      kind: "unavailable",
    };

    await user.click(
      within(question()).getByRole("button", { name: "Replace" }),
    );

    expect((await within(question()).findByRole("alert")).textContent).toBe(
      "Couldn’t replace · the old key still works",
    );
    await settled();
    expect(within(question()).getByText("Replace key?")).not.toBeNull();
  });
});

describe("Remove", () => {
  it("sends one call for two presses, and puts the focus on the tab's panel", async () => {
    const { server, user } = await openFromMenu(ALERTS, "Remove");
    const gate = deferred();
    server.state.webhooks.holds["webhooks.remove"] = gate.promise;
    const remove = within(question()).getByRole("button", { name: "Remove" });

    await user.click(remove);
    await user.click(remove);
    gate.resolve();

    await waitFor(() =>
      expect(screen.queryByRole("region", { name: "Alerts" })).toBeNull(),
    );
    expect(opsOf(server, "webhooks.remove")).toHaveLength(1);
    await waitFor(() =>
      expect(document.activeElement).toBe(
        screen.getByRole("tabpanel", { name: "Triggers" }),
      ),
    );
  });

  it("counts a webhook someone else removed first as removed", async () => {
    const { server, user } = await openFromMenu(ALERTS, "Remove");
    server.state.webhooks.webhooks = [];
    const read = deferred();
    server.state.webhooks.holds["webhooks.list"] = read.promise;

    await user.click(
      within(question()).getByRole("button", { name: "Remove" }),
    );

    await waitFor(() =>
      expect(screen.queryByTestId("confirm-destructive-dialog")).toBeNull(),
    );
    expect(opsOf(server, "webhooks.remove")).toHaveLength(1);
    expect(screen.queryByRole("alert")).toBeNull();
    read.resolve();
    await waitFor(() =>
      expect(screen.queryByRole("region", { name: "Alerts" })).toBeNull(),
    );
  });
});
