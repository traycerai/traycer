import {
  act,
  fireEvent,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { userEvent, type UserEvent } from "@testing-library/user-event";
import { beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { CHAT_SUBSCRIBE_TRIGGER_PROPOSAL_MINOR } from "@traycer/protocol/host/agent/gui/chat-subscribe-connector-minors";
import {
  recordNegotiatedStreamMethodVersions,
  resetNegotiatedStreamVersions,
} from "@traycer-clients/shared/host-transport/negotiated-stream-version-registry";
import {
  EPIC_ID,
  BOT_ID,
  HOST_ID,
  OWNER_ID,
  dialogState,
  deferred,
  openDialogAtTab,
  setupDialogChannelsHooks,
} from "@/components/task-bots/__tests__/bot-settings-dialog-channels-support";
import {
  G1_ROW,
  GITHUB_DESCRIPTOR,
} from "@/components/task-bots/__tests__/bot-settings-dialog-trigger-support";
import {
  createServer,
  opsOf,
  type Server,
} from "@/components/task-bots/bot-channels/__tests__/bot-channels-test-fixtures";
import {
  closeBotSettings,
  openBotWebhook,
  useBotSettingsDialogStore,
  type BotWebhookOpening,
} from "@/components/task-bots/bot-settings-dialog-store";
import {
  ALERTS,
  ALERTS_ID,
  BACKUPS,
  WEBHOOK_KEY_VALUE,
  webhookServer,
  type WebhookOp,
} from "@/components/task-bots/bot-triggers/webhook/__tests__/webhook-server";
import { useWebhookPressStore } from "@/components/task-bots/bot-triggers/webhook/webhook-press-store";
import { __getOpenEpicRegistryForTests } from "@/lib/registries/epic-session-registry";

setupDialogChannelsHooks();

beforeEach(() => {
  useWebhookPressStore.setState(useWebhookPressStore.getInitialState(), true);
});

/** The bot's settings on Triggers, with these webhooks. */
function open(server: Server): UserEvent {
  openDialogAtTab(server, OWNER_ID, false, "triggers");
  return userEvent.setup();
}

function serverWith(webhooks: Parameters<typeof webhookServer>[0]): Server {
  return createServer({ channels: [], webhooks: webhookServer(webhooks) });
}

function rowNamed(name: string): Promise<HTMLElement> {
  return screen.findByRole("region", { name });
}

async function openRow(user: UserEvent, name: string): Promise<HTMLElement> {
  const row = await rowNamed(name);
  await user.click(within(row).getByRole("button", { name }));
  return row;
}

function textbox(
  scope: HTMLElement,
  name: string,
): HTMLInputElement | HTMLTextAreaElement {
  const element = within(scope).getByRole("textbox", { name });
  if (
    element instanceof HTMLInputElement ||
    element instanceof HTMLTextAreaElement
  ) {
    return element;
  }
  throw new Error(name);
}

function expanded(row: HTMLElement, name: string): string | null {
  return within(row)
    .getByRole("button", { name })
    .getAttribute("aria-expanded");
}

function isOn(row: HTMLElement): string | null {
  return within(row).getByRole("switch").getAttribute("aria-checked");
}

async function settled(): Promise<void> {
  await waitFor(() => {
    expect(dialogState.queryClient.isMutating()).toBe(0);
    expect(dialogState.queryClient.isFetching()).toBe(0);
  });
}

function hold(server: Server, op: WebhookOp): { resolve: () => void } {
  const gate = deferred();
  server.state.webhooks.holds[op] = gate.promise;
  return gate;
}

/** What a row's status line reads out. */
function announced(row: HTMLElement): string | null {
  return within(within(row).getByTestId("webhook-status")).getByRole("status")
    .textContent;
}

/** Hands the bot to someone else, or back. Only its owner may edit it. */
function setOwned(ownedByViewer: boolean): void {
  act(() => {
    __getOpenEpicRegistryForTests()
      .peek(EPIC_ID)
      ?.store.setState(({ chats }) => ({
        chats: {
          ...chats,
          byId: {
            ...chats.byId,
            [BOT_ID]: { ...chats.byId[BOT_ID], ownedByViewer },
          },
        },
      }));
  });
}

async function pressAddWebhook(user: UserEvent): Promise<void> {
  await user.click(await screen.findByRole("button", { name: "Add by hand" }));
  await user.click(await screen.findByRole("button", { name: "Webhook" }));
}

describe("adding a webhook by hand", () => {
  it("adds one at once under an id the app made, opens it and gives it the focus", async () => {
    const server = serverWith([]);
    const user = open(server);

    await pressAddWebhook(user);

    const row = await rowNamed("Webhook");
    const [create] = opsOf(server, "webhooks.create");
    expect(create.write).toMatchObject({
      name: null,
      receiverChatId: null,
      keyKind: "key",
    });
    expect(create.write.bindingId).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[0-9a-f]{4}-[0-9a-f]{12}$/,
    );
    expect(expanded(row, "Webhook")).toBe("true");
    await waitFor(() =>
      expect(document.activeElement).toBe(
        within(row).getByRole("button", { name: "Webhook" }),
      ),
    );
  });

  it("says an add failed, and asks for the same webhook on the next press", async () => {
    const server = serverWith([]);
    server.state.webhooks.failures["webhooks.create"] = {
      kind: "unavailable",
    };
    const user = open(server);
    await pressAddWebhook(user);
    expect((await screen.findByRole("alert")).textContent).toBe(
      "Couldn’t add the webhook · no connection",
    );
    await settled();

    delete server.state.webhooks.failures["webhooks.create"];
    await user.click(screen.getByRole("button", { name: "Webhook" }));

    await rowNamed("Webhook");
    const ids = opsOf(server, "webhooks.create").map(
      (request) => request.write.bindingId,
    );
    expect(ids).toHaveLength(2);
    expect(ids[1]).toBe(ids[0]);
    expect(screen.queryByRole("alert")).toBeNull();
  });
});

describe("the switch", () => {
  it.each([
    ["on", ALERTS, "true", true],
    ["off", { ...ALERTS, state: "paused" } as const, "false", false],
  ])(
    "moves at once from %s, and sends the version it saw",
    async (_name, webhook, before, paused) => {
      const server = serverWith([webhook]);
      const gate = hold(server, "bindings.state");
      const user = open(server);
      const row = await rowNamed("Alerts");
      expect(isOn(row)).toBe(before);

      await user.click(within(row).getByRole("switch"));

      expect(isOn(row)).toBe(before === "true" ? "false" : "true");
      expect(opsOf(server, "bindings.state")[0].write).toMatchObject({
        bindingId: ALERTS_ID,
        paused,
        updatedAt: ALERTS.updatedAt,
      });
      gate.resolve();
      await settled();
      expect(isOn(row)).toBe(before === "true" ? "false" : "true");
    },
  );

  it("moves back and says so when the pause got no answer", async () => {
    const server = serverWith([ALERTS]);
    server.state.webhooks.failures["bindings.state"] = { kind: "unavailable" };
    const user = open(server);
    const row = await rowNamed("Alerts");

    await user.click(within(row).getByRole("switch"));

    await waitFor(() =>
      expect(announced(row)).toBe("Couldn’t pause · no connection"),
    );
    expect(isOn(row)).toBe("true");
  });

  it("sends one call for two presses before the first is answered", async () => {
    const server = serverWith([ALERTS]);
    const gate = hold(server, "bindings.state");
    const user = open(server);
    const row = await rowNamed("Alerts");

    await user.click(within(row).getByRole("switch"));
    await user.click(within(row).getByRole("switch"));
    gate.resolve();
    await settled();

    expect(opsOf(server, "bindings.state")).toHaveLength(1);
    expect(isOn(row)).toBe("false");
  });
});

describe("a webhook's text", () => {
  it("saves the new words over the ones the person started from, and stays open", async () => {
    const server = serverWith([ALERTS]);
    const user = open(server);
    const row = await openRow(user, "Alerts");

    fireEvent.change(textbox(row, "What to do"), {
      target: { value: "Page me." },
    });
    await user.click(within(row).getByRole("button", { name: "Save" }));
    await settled();

    expect(opsOf(server, "webhooks.update")[0].write).toMatchObject({
      name: "Alerts",
      instruction: "Page me.",
      from: { name: "Alerts", instruction: ALERTS.instruction },
    });
    expect(expanded(row, "Alerts")).toBe("true");
    expect(textbox(row, "What to do").value).toBe("Page me.");
    expect(within(row).queryByRole("button", { name: "Save" })).toBeNull();
  });

  it("says someone changed it, keeps what was typed, and saves over theirs on the next press", async () => {
    const server = serverWith([ALERTS]);
    const user = open(server);
    const row = await openRow(user, "Alerts");
    fireEvent.change(textbox(row, "What to do"), {
      target: { value: "Mine" },
    });
    server.state.webhooks.webhooks = [{ ...ALERTS, instruction: "Theirs" }];

    await user.click(within(row).getByRole("button", { name: "Save" }));

    expect((await within(row).findByRole("alert")).textContent).toBe(
      "Couldn’t save · someone changed it",
    );
    await settled();
    expect(textbox(row, "What to do").value).toBe("Mine");

    await user.click(within(row).getByRole("button", { name: "Save" }));
    await settled();
    expect(opsOf(server, "webhooks.update")[1].write.from.instruction).toBe(
      "Theirs",
    );
    expect(server.state.webhooks.webhooks[0].instruction).toBe("Mine");
  });

  /** The dialog's Save, apart from the one in the webhook's row. */
  function dialogSave(row: HTMLElement): HTMLButtonElement {
    const [dialog] = screen
      .getAllByRole("button", { name: "Save" })
      .filter((button) => !row.contains(button));
    if (!(dialog instanceof HTMLButtonElement)) throw new Error("Save");
    return dialog;
  }

  /** Types in Alerts, open beside Backups. */
  async function typed(): Promise<{
    readonly user: UserEvent;
    readonly row: HTMLElement;
  }> {
    const user = open(serverWith([ALERTS, BACKUPS]));
    const row = await openRow(user, "Alerts");
    fireEvent.change(textbox(row, "What to do"), {
      target: { value: "Half typed" },
    });
    return { user, row };
  }

  const LEAVES: ReadonlyArray<
    [string, (user: UserEvent, row: HTMLElement) => Promise<void>]
  > = [
    [
      "the row's Cancel",
      (user, row) =>
        user.click(within(row).getByRole("button", { name: "Cancel" })),
    ],
    [
      "closing the row",
      (user, row) =>
        user.click(within(row).getByRole("button", { name: "Alerts" })),
    ],
    [
      "opening another row",
      (user) => user.click(screen.getByRole("button", { name: "Backups" })),
    ],
    [
      "Escape",
      async (user, row) => {
        await user.click(textbox(row, "What to do"));
        await user.keyboard("{Escape}");
      },
    ],
    [
      "the dialog's Cancel",
      (user) => {
        const buttons = screen.getAllByRole("button", { name: "Cancel" });
        return user.click(buttons[buttons.length - 1]);
      },
    ],
  ];

  it.each(LEAVES)(
    "asks once before %s drops what was typed, and keeps it on Keep editing",
    async (_name, leave) => {
      const { user, row } = await typed();

      await leave(user, row);

      const question = await screen.findByTestId("confirm-destructive-dialog");
      expect(within(question).getByText("Discard changes?")).not.toBeNull();
      await user.click(
        within(question).getByRole("button", { name: "Keep editing" }),
      );
      await waitFor(() =>
        expect(screen.queryByTestId("confirm-destructive-dialog")).toBeNull(),
      );
      expect(textbox(row, "What to do").value).toBe("Half typed");
      expect(expanded(row, "Alerts")).toBe("true");
      expect(useBotSettingsDialogStore.getState().target).not.toBeNull();
    },
  );

  it("asks from another tab too, and closes on Discard", async () => {
    const { user } = await typed();
    fireEvent.mouseDown(screen.getByRole("tab", { name: "Profile" }), {
      button: 0,
      ctrlKey: false,
    });

    await user.click(screen.getByRole("button", { name: "Cancel" }));

    const question = await screen.findByTestId("confirm-destructive-dialog");
    await user.click(within(question).getByRole("button", { name: "Discard" }));
    await waitFor(() =>
      expect(useBotSettingsDialogStore.getState().target).toBeNull(),
    );
  });

  it("turns Ask in chat and Add by hand off while something is typed", async () => {
    recordNegotiatedStreamMethodVersions(
      HOST_ID,
      new Map([
        [
          "chat.subscribe",
          { major: 1, minor: CHAT_SUBSCRIBE_TRIGGER_PROPOSAL_MINOR },
        ],
      ]),
    );
    onTestFinished(resetNegotiatedStreamVersions);
    const { row } = await typed();
    const off = (name: string): boolean =>
      screen.getByRole("button", { name }).hasAttribute("disabled");

    await waitFor(() => expect(off("Ask in chat")).toBe(true));
    expect(off("Add by hand")).toBe(true);
    fireEvent.change(textbox(row, "What to do"), {
      target: { value: ALERTS.instruction },
    });
    expect(off("Add by hand")).toBe(false);
    expect(off("Ask in chat")).toBe(false);
  });

  it("leaves a row usable during the dialog's own Save, and asks before that Save closes the settings", async () => {
    const held = deferred();
    const server = createServer({
      channels: [],
      bindings: [G1_ROW],
      descriptors: [GITHUB_DESCRIPTOR],
      bindingUpdateGate: held.promise,
      webhooks: webhookServer([ALERTS]),
    });
    const user = open(server);
    const row = await openRow(user, "Alerts");
    await user.click(await screen.findByRole("button", { name: "Edit" }));
    fireEvent.change(
      await screen.findByTestId("bot-trigger-param-g1-push-branch"),
      { target: { value: "hotfix" } },
    );
    fireEvent.change(textbox(row, "What to do"), {
      target: { value: "Half typed" },
    });
    await waitFor(() => expect(dialogSave(row).disabled).toBe(false));

    await user.click(dialogSave(row));
    await waitFor(() =>
      expect(opsOf(server, "bindings.update")).toHaveLength(1),
    );

    expect(within(row).getByRole("switch").hasAttribute("disabled")).toBe(
      false,
    );
    expect(textbox(row, "What to do").readOnly).toBe(false);
    held.resolve();
    const question = await screen.findByTestId("confirm-destructive-dialog");
    expect(within(question).getByText("Discard changes?")).not.toBeNull();
    expect(useBotSettingsDialogStore.getState().target).not.toBeNull();
  });
});

describe("copying", () => {
  function everythingHeld(): string {
    return JSON.stringify([
      dialogState.queryClient
        .getQueryCache()
        .getAll()
        .map((query) => query.state.data),
      dialogState.queryClient
        .getMutationCache()
        .getAll()
        .map((mutation) => [mutation.state.data, mutation.state.variables]),
      useWebhookPressStore.getState(),
      document.body.innerHTML,
      [...document.querySelectorAll("input, textarea")].map((field) =>
        field instanceof HTMLInputElement ||
        field instanceof HTMLTextAreaElement
          ? field.value
          : "",
      ),
    ]);
  }

  it("copies the address without asking the server", async () => {
    const server = serverWith([ALERTS]);
    const user = open(server);
    const row = await openRow(user, "Alerts");
    await settled();
    const asked = server.requests.length;

    await user.click(within(row).getByRole("button", { name: "Copy address" }));

    await within(row).findByText("Address copied");
    expect(await navigator.clipboard.readText()).toBe(ALERTS.address);
    expect(server.requests).toHaveLength(asked);
  });

  it("asks for the key at the press, and holds it nowhere", async () => {
    const server = serverWith([ALERTS]);
    const user = open(server);
    const row = await openRow(user, "Alerts");
    await settled();
    expect(opsOf(server, "webhooks.key.reveal")).toHaveLength(0);

    await user.click(within(row).getByRole("button", { name: "Copy key" }));

    await within(row).findByText("Key copied");
    await settled();
    expect(await navigator.clipboard.readText()).toBe(WEBHOOK_KEY_VALUE);
    expect(opsOf(server, "webhooks.key.reveal")).toHaveLength(1);
    expect(everythingHeld()).not.toContain(WEBHOOK_KEY_VALUE);
  });

  it("says Couldn’t copy when the clipboard refuses", async () => {
    const user = open(serverWith([ALERTS]));
    const row = await openRow(user, "Alerts");
    const refused = () => Promise.reject(new Error("refused"));
    vi.spyOn(navigator.clipboard, "writeText").mockImplementation(refused);
    vi.spyOn(navigator.clipboard, "write").mockImplementation(refused);

    await user.click(within(row).getByRole("button", { name: "Copy address" }));

    await waitFor(() => expect(announced(row)).toBe("Couldn’t copy"));
  });
});

describe("who sees what", () => {
  it("shows someone who may only look the webhook and what it does, with nothing to press", async () => {
    const server = serverWith([{ ...ALERTS, address: null, keyHint: null }]);
    open(server);
    await rowNamed("Alerts");

    setOwned(false);

    const row = await rowNamed("Alerts");
    await waitFor(() => expect(within(row).queryByRole("switch")).toBeNull());
    expect(row.textContent).toContain("No requests yet");
    expect(within(row).getByText("What to do")).not.toBeNull();
    expect(within(row).getByText(ALERTS.instruction)).not.toBeNull();
    expect(within(row).queryAllByRole("button")).toHaveLength(0);
    expect(within(row).queryAllByRole("textbox")).toHaveLength(0);
    expect(screen.queryByRole("button", { name: "Add by hand" })).toBeNull();
  });

  it("keeps the other services and offers no Webhook on a server without webhooks", async () => {
    const server = createServer({
      channels: [],
      descriptors: [GITHUB_DESCRIPTOR],
    });
    server.state.webhooks.failures["webhooks.list"] = { kind: "not_found" };
    const user = open(server);

    await user.click(
      await screen.findByRole("button", { name: "Add by hand" }),
    );

    const list = screen.getByRole("list", { name: "Services" });
    expect(
      within(list).getByRole("button", { name: "GitHub (acme-org)" }),
    ).not.toBeNull();
    expect(within(list).queryByText("Webhook")).toBeNull();
    await settled();
    expect(screen.queryByText("Couldn't load Triggers.")).toBeNull();
  });

  it("says Triggers couldn't load in an outage, and reads them again on Retry", async () => {
    const server = serverWith([ALERTS]);
    server.state.webhooks.failures["webhooks.list"] = { kind: "unavailable" };
    const user = open(server);
    await screen.findByText("Couldn't load Triggers.");
    await settled();

    delete server.state.webhooks.failures["webhooks.list"];
    await user.click(screen.getByRole("button", { name: "Retry" }));

    await rowNamed("Alerts");
    expect(screen.queryByText("Couldn't load Triggers.")).toBeNull();
  });
});

describe("when the edit right is lost while the settings are open", () => {
  it("drops what was typed for good, without asking, and turns the row read-only", async () => {
    const user = open(serverWith([ALERTS]));
    const row = await openRow(user, "Alerts");
    fireEvent.change(textbox(row, "What to do"), {
      target: { value: "Half typed" },
    });

    setOwned(false);

    const locked = await rowNamed("Alerts");
    expect(within(locked).queryByRole("textbox")).toBeNull();
    expect(within(locked).queryByRole("switch")).toBeNull();

    setOwned(true);
    const back = await rowNamed("Alerts");
    expect(textbox(back, "What to do").value).toBe(ALERTS.instruction);
    expect(within(back).queryByRole("button", { name: "Save" })).toBeNull();
    await user.click(screen.getByRole("button", { name: "Cancel" }));
    expect(screen.queryByTestId("confirm-destructive-dialog")).toBeNull();
    expect(useBotSettingsDialogStore.getState().target).toBeNull();
  });

  it("takes the open question away with it", async () => {
    const user = open(serverWith([ALERTS]));
    const row = await openRow(user, "Alerts");
    fireEvent.change(textbox(row, "What to do"), {
      target: { value: "Half typed" },
    });
    await user.click(within(row).getByRole("button", { name: "Cancel" }));
    await screen.findByTestId("confirm-destructive-dialog");

    setOwned(false);

    await waitFor(() =>
      expect(screen.queryByTestId("confirm-destructive-dialog")).toBeNull(),
    );
  });

  it("goes back from Recent requests to the list", async () => {
    const user = open(serverWith([ALERTS]));
    const row = await rowNamed("Alerts");
    await user.click(
      within(row).getByRole("button", { name: "More for Alerts" }),
    );
    await user.click(screen.getByRole("menuitem", { name: "Recent requests" }));
    await screen.findByRole("region", { name: "Alerts: recent requests" });

    setOwned(false);

    await rowNamed("Alerts");
    expect(
      screen.queryByRole("region", { name: "Alerts: recent requests" }),
    ).toBeNull();
  });
});

describe("opened at a webhook", () => {
  function openAt(server: Server, opening: BotWebhookOpening): void {
    openDialogAtTab(server, OWNER_ID, false, "profile");
    act(() => {
      closeBotSettings();
    });
    act(() => {
      openBotWebhook(EPIC_ID, BOT_ID, opening, null);
    });
  }

  it("adds one, and only one", async () => {
    const server = serverWith([]);

    openAt(server, { kind: "add" });

    await rowNamed("Webhook");
    await settled();
    act(() => {
      window.dispatchEvent(new Event("focus"));
    });
    await settled();
    expect(opsOf(server, "webhooks.create")).toHaveLength(1);
  });

  it("opens the row it names", async () => {
    openAt(serverWith([ALERTS, BACKUPS]), {
      kind: "edit",
      bindingId: BACKUPS.bindingId,
    });

    const row = await rowNamed("Backups");
    expect(expanded(row, "Backups")).toBe("true");
    expect(expanded(await rowNamed("Alerts"), "Alerts")).toBe("false");
  });

  it("shows the recent requests of the one it names", async () => {
    openAt(serverWith([ALERTS]), {
      kind: "requests",
      bindingId: ALERTS_ID,
    });

    expect(
      await screen.findByRole("region", { name: "Alerts: recent requests" }),
    ).not.toBeNull();
  });
});
