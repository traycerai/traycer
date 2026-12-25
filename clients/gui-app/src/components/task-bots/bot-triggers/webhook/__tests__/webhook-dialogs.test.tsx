import {
  act,
  fireEvent,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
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
  item: "Key" | "Replace address" | "Remove",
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

  it("sends one call and shows no failure when submit is pressed twice in one tick", async () => {
    const { server, user } = await openFromMenu(ALERTS, "Key");
    const gate = deferred();
    server.state.webhooks.holds["webhooks.key.change"] = gate.promise;
    await user.click(
      within(keyWindow()).getByRole("radio", { name: "No key" }),
    );
    const submit = within(keyWindow()).getByRole("button", {
      name: "Turn off key",
    });

    await act(() => {
      fireEvent.click(submit);
      fireEvent.click(submit);
      return Promise.resolve();
    });

    expect(
      within(keyWindow()).getByTestId("webhook-key-pending"),
    ).not.toBeNull();
    expect(within(keyWindow()).queryByRole("alert")).toBeNull();
    gate.resolve();
    await waitFor(() =>
      expect(screen.queryByTestId("webhook-key-dialog")).toBeNull(),
    );
    expect(opsOf(server, "webhooks.key.change")).toHaveLength(1);
  });
});

describe("after the key kind changes from a closed row", () => {
  it.each<[string, string, string | null, string]>([
    ["Turn off key", "No key", null, "default"],
    ["Use this secret", "The tool’s own secret", "made-up-secret", "outline"],
  ])(
    "%s opens the row and offers the right Copy",
    async (button, choice, secret, variant) => {
      const { user } = await openFromMenu(ALERTS, "Key");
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

      const copy = await screen.findByRole("button", { name: "Copy address" });
      await waitFor(() =>
        expect(copy.getAttribute("data-variant")).toBe(variant),
      );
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
});

const KEY_REPLACED: ConnectorWebhook = {
  ...ALERTS,
  keyHint: "8qz2",
  changed: { what: "key", at: "2026-12-20T09:00:00.000Z" },
};

const ADDRESS_REPLACED: ConnectorWebhook = {
  ...ALERTS,
  address: "https://hooks.example.test/m2v7c5zt8y",
  changed: { what: "address", at: "2026-12-20T09:00:00.000Z" },
};

const REPLACEMENTS = [
  {
    what: "key",
    item: "Key",
    title: "Replace key?",
    op: "webhooks.key.change",
    made: KEY_REPLACED,
    copy: "Copy key",
  },
  {
    what: "address",
    item: "Replace address",
    title: "Replace address?",
    op: "webhooks.address.replace",
    made: ADDRESS_REPLACED,
    copy: "Copy address",
  },
] as const;

describe.each(REPLACEMENTS)("replacing the $what", (replacement) => {
  const { what, item, title, op, made, copy } = replacement;

  /** The question, with its Replace pressed and the call failing this way. */
  async function replaced(
    failure: "forbidden" | "unavailable",
    after: ConnectorWebhook,
  ): Promise<void> {
    const { server, user } = await openFromMenu(ALERTS, item);
    if (item === "Key") {
      await user.click(
        within(keyWindow()).getByRole("button", { name: "Replace" }),
      );
    }
    server.state.webhooks.failures[op] = { kind: failure };
    server.state.webhooks.webhooks = [after];
    await user.click(
      within(question()).getByRole("button", { name: "Replace" }),
    );
  }

  it.each([
    ["forbidden", `Couldn’t replace · the old ${what} still works`],
    ["unavailable", "Couldn’t replace · no connection"],
  ] as const)("stays and says so when it is %s", async (failure, words) => {
    await replaced(failure, ALERTS);

    expect((await within(question()).findByRole("alert")).textContent).toBe(
      words,
    );
    await settled();
    expect(within(question()).getByText(title)).not.toBeNull();
    expect(within(question()).getByRole("alert").textContent).toBe(words);
  });

  it("closes when a lost answer turns out to have been made", async () => {
    await replaced("unavailable", {
      ...made,
      lastDelivered: "2026-12-19T09:00:00.000Z",
    });

    await waitFor(() =>
      expect(screen.queryByTestId("confirm-destructive-dialog")).toBeNull(),
    );
    expect(screen.queryByTestId("webhook-key-dialog")).toBeNull();
    const offered = await screen.findByRole("button", { name: copy });
    expect(offered.getAttribute("data-variant")).toBe("default");
  });
});

describe("a change of key kind whose answer was lost", () => {
  it.each<[string, string, string | null, ConnectorWebhook]>([
    [
      "Use this secret",
      "The tool’s own secret",
      "made-up-secret",
      { ...KEY_REPLACED, keyKind: "tool", keyHint: null },
    ],
    [
      "Turn off key",
      "No key",
      null,
      { ...ADDRESS_REPLACED, keyKind: "none", keyHint: null },
    ],
  ])(
    "closes the window after %s once the webhook shows it",
    async (button, choice, secret, made) => {
      const { server, user } = await openFromMenu(ALERTS, "Key");
      await user.click(
        within(keyWindow()).getByRole("radio", { name: choice }),
      );
      if (secret !== null) {
        await user.type(
          within(keyWindow()).getByLabelText("The tool’s secret"),
          secret,
        );
      }
      server.state.webhooks.failures["webhooks.key.change"] = {
        kind: "unavailable",
      };
      server.state.webhooks.webhooks = [made];

      await user.click(
        within(keyWindow()).getByRole("button", { name: button }),
      );

      await waitFor(() =>
        expect(screen.queryByTestId("webhook-key-dialog")).toBeNull(),
      );
      expect(
        await screen.findByRole("button", { name: "Copy address" }),
      ).not.toBeNull();
    },
  );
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
