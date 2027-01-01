import {
  act,
  fireEvent,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import type { UserEvent } from "@testing-library/user-event";
import { toast } from "sonner";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import type { ConnectorWebhook } from "@traycer/protocol/environment/connector-webhooks";
import { CHAT_SUBSCRIBE_TRIGGER_PROPOSAL_MINOR } from "@traycer/protocol/host/agent/gui/chat-subscribe-connector-minors";
import {
  recordNegotiatedStreamMethodVersions,
  resetNegotiatedStreamVersions,
} from "@traycer-clients/shared/host-transport/negotiated-stream-version-registry";
import {
  EPIC_ID,
  BOT_ID,
  HOST_ID,
  deferred,
} from "@/components/task-bots/__tests__/bot-settings-dialog-channels-support";
import {
  G1_ROW,
  GITHUB_DESCRIPTOR,
} from "@/components/task-bots/__tests__/bot-settings-dialog-trigger-support";
import {
  createServer,
  opsOf,
  type Server,
  UNCONNECTED_GITHUB,
} from "@/components/task-bots/bot-channels/__tests__/bot-channels-test-fixtures";
import { useBotSettingsDialogStore } from "@/components/task-bots/bot-settings-dialog-store";
import {
  ALERTS,
  ALERTS_ID,
  BACKUPS,
  WEBHOOK_KEY_VALUE,
  webhookServer,
} from "@/components/task-bots/bot-triggers/webhook/__tests__/webhook-server";
import {
  cancelForm,
  openService,
} from "@/components/task-bots/bot-triggers/__tests__/bot-triggers-test-support";
import { useWebhookPressStore } from "@/components/task-bots/bot-triggers/webhook/webhook-press-store";
import { __getOpenEpicRegistryForTests } from "@/lib/registries/epic-session-registry";

import {
  announced,
  closeWindow,
  everythingHeld,
  expanded,
  hold,
  isOn,
  open,
  openAt,
  openRow,
  pressAddWebhook,
  rowNamed,
  serverWith,
  settled,
  setupWebhookRowHooks,
  textbox,
} from "@/components/task-bots/bot-triggers/webhook/__tests__/webhook-rows-support";

setupWebhookRowHooks();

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

  it("keeps the new webhook open, with its address, after another service's form was opened and closed", async () => {
    const server = createServer({
      channels: [],
      descriptors: [GITHUB_DESCRIPTOR],
      webhooks: webhookServer([]),
    });
    const user = open(server);
    await pressAddWebhook(user);
    await rowNamed("Webhook");
    const [{ address }] = server.state.webhooks.webhooks;
    if (address === null) throw new Error("the new webhook has no address");
    await settled();

    await openService("GitHub (acme-org)");
    expect(screen.queryByRole("region", { name: "Webhook" })).toBeNull();
    await cancelForm(user);

    const row = await rowNamed("Webhook");
    expect(expanded(row, "Webhook")).toBe("true");
    expect(textbox(row, "Address").value).toBe(address.replace("https://", ""));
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

  /** The Save of the other triggers, apart from the one in the webhook's row. */
  function triggersSave(row: HTMLElement): HTMLButtonElement {
    const [save] = screen
      .getAllByRole("button", { name: "Save" })
      .filter((button) => !row.contains(button));
    if (!(save instanceof HTMLButtonElement)) throw new Error("Save");
    return save;
  }

  /** Types in Alerts, open beside Backups. */
  async function typed(): Promise<{
    readonly user: UserEvent;
    readonly row: HTMLElement;
    readonly server: Server;
  }> {
    const server = serverWith([ALERTS, BACKUPS]);
    const user = open(server);
    const row = await openRow(user, "Alerts");
    fireEvent.change(textbox(row, "What to do"), {
      target: { value: "Half typed" },
    });
    return { user, row, server };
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
    ["the window's X", (user) => closeWindow(user)],
  ];

  it.each(LEAVES)(
    "asks once before %s drops what was typed, and keeps it on Keep editing",
    async (_name, leave) => {
      const { user, row } = await typed();

      await leave(user, row);

      const question = await screen.findByTestId("confirm-destructive-dialog");
      within(question).getByText("Discard changes?");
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

    await closeWindow(user);

    const question = await screen.findByTestId("confirm-destructive-dialog");
    await user.click(within(question).getByRole("button", { name: "Discard" }));
    await waitFor(() =>
      expect(useBotSettingsDialogStore.getState().target).toBeNull(),
    );
  });

  it("asks about what was typed before Ask in chat closes the settings", async () => {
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
    const { user, row } = await typed();
    const ask = screen.getByRole("button", { name: "Ask in chat" });

    await user.click(ask);
    const question = await screen.findByTestId("confirm-destructive-dialog");
    await user.click(
      within(question).getByRole("button", { name: "Keep editing" }),
    );
    expect(textbox(row, "What to do").value).toBe("Half typed");

    await user.click(ask);
    await user.click(
      within(await screen.findByTestId("confirm-destructive-dialog")).getByRole(
        "button",
        { name: "Discard" },
      ),
    );
    await waitFor(() =>
      expect(useBotSettingsDialogStore.getState().target).toBeNull(),
    );
  });

  it("keeps what was typed through Add by hand, until another webhook takes its place", async () => {
    const { user, row, server } = await typed();

    await user.click(screen.getByRole("button", { name: "Add by hand" }));
    await user.click(screen.getByRole("button", { name: "Back" }));
    expect(textbox(row, "What to do").value).toBe("Half typed");

    await pressAddWebhook(user);
    const question = await screen.findByTestId("confirm-destructive-dialog");
    expect(opsOf(server, "webhooks.create")).toHaveLength(0);
    await user.click(within(question).getByRole("button", { name: "Discard" }));
    await waitFor(() =>
      expect(opsOf(server, "webhooks.create")).toHaveLength(1),
    );
  });

  it("keeps what is typed while an add is on its way, and takes no second one", async () => {
    const server = serverWith([ALERTS]);
    const gate = hold(server, "webhooks.create");
    const user = open(server);
    const row = await openRow(user, "Alerts");
    await pressAddWebhook(user);
    await user.click(screen.getByRole("button", { name: "Back" }));
    const field = textbox(row, "What to do");
    act(() => field.focus());
    fireEvent.change(field, { target: { value: "Half typed" } });

    await pressAddWebhook(user);
    expect(screen.queryByTestId("confirm-destructive-dialog")).toBeNull();
    await user.click(screen.getByRole("button", { name: "Back" }));
    act(() => field.focus());
    gate.resolve();

    expect(expanded(await rowNamed("Webhook"), "Webhook")).toBe("false");
    await settled();
    expect(opsOf(server, "webhooks.create")).toHaveLength(1);
    expect(expanded(row, "Alerts")).toBe("true");
    expect(textbox(row, "What to do").value).toBe("Half typed");
    expect(document.activeElement).toBe(field);
  });

  it("leaves another trigger's form open, with what is typed there, when the added one lands", async () => {
    const server = createServer({
      channels: [],
      bindings: [G1_ROW],
      descriptors: [GITHUB_DESCRIPTOR],
      webhooks: webhookServer([ALERTS]),
    });
    const gate = hold(server, "webhooks.create");
    const user = open(server);
    await pressAddWebhook(user);
    await user.click(screen.getByRole("button", { name: "Back" }));
    await user.click(
      await screen.findByRole("button", { name: /^Edit GitHub / }),
    );
    fireEvent.change(
      await screen.findByTestId("bot-trigger-param-g1-push-branch"),
      { target: { value: "hotfix" } },
    );

    gate.resolve();
    await waitFor(() => expect(server.state.webhooks.webhooks).toHaveLength(2));
    await settled();

    expect(
      screen.getByTestId<HTMLInputElement>("bot-trigger-param-g1-push-branch")
        .value,
    ).toBe("hotfix");
  });

  it("keeps what was typed in a row while another trigger's form is open, saves and closes", async () => {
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
    fireEvent.change(textbox(row, "What to do"), {
      target: { value: "Half typed" },
    });
    await user.click(
      await screen.findByRole("button", { name: /^Edit GitHub / }),
    );
    // The list, webhooks and all, is out of sight while the form is open.
    expect(screen.queryByRole("region", { name: "Alerts" })).toBeNull();
    fireEvent.change(
      await screen.findByTestId("bot-trigger-param-g1-push-branch"),
      { target: { value: "hotfix" } },
    );
    await waitFor(() => expect(triggersSave(row).disabled).toBe(false));

    await user.click(triggersSave(row));
    await waitFor(() =>
      expect(opsOf(server, "bindings.update")).toHaveLength(1),
    );

    held.resolve();
    await settled();
    const kept = await rowNamed("Alerts");
    expect(expanded(kept, "Alerts")).toBe("true");
    expect(textbox(kept, "What to do").value).toBe("Half typed");
    expect(useBotSettingsDialogStore.getState().target).not.toBeNull();
  });
});

/** The clipboard takes nothing until what this returns is called, or the test ends. */
function refuseClipboard(): () => void {
  const refused = () => Promise.reject(new Error("refused"));
  const spies = [
    vi.spyOn(navigator.clipboard, "writeText").mockImplementation(refused),
    vi.spyOn(navigator.clipboard, "write").mockImplementation(refused),
  ];
  const allow = () => spies.forEach((spy) => spy.mockRestore());
  onTestFinished(allow);
  return allow;
}

describe("copying", () => {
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

  it("shows a held key copy, ignores another press, and asks again after Copied", async () => {
    const server = serverWith([ALERTS]);
    const user = open(server);
    const row = await openRow(user, "Alerts");
    await settled();
    const first = hold(server, "webhooks.key.reveal");
    const copy = within(row).getByRole("button", { name: "Copy key" });
    const address = within(row).getByRole("button", {
      name: "Copy address",
    });
    const copying = (): boolean =>
      within(row)
        .getAllByRole("status")
        .some((status) => status.textContent === "Copying key");

    await user.click(copy);

    expect(copy.getAttribute("aria-disabled")).toBe("true");
    expect(document.activeElement).toBe(copy);
    expect(address.getAttribute("aria-disabled")).toBeNull();
    expect(address.querySelector("svg")).not.toBeNull();
    expect(copy.querySelector("svg")).toBeNull();
    await waitFor(() => expect(copying()).toBe(true));
    expect(within(row).queryByText("Copied", { exact: true })).toBeNull();
    expect(opsOf(server, "webhooks.key.reveal")).toHaveLength(1);
    fireEvent.click(copy);
    expect(opsOf(server, "webhooks.key.reveal")).toHaveLength(1);

    first.resolve();
    await within(row).findByText("Key copied");
    expect((await navigator.clipboard.readText()) === WEBHOOK_KEY_VALUE).toBe(
      true,
    );

    const second = hold(server, "webhooks.key.reveal");
    await user.click(copy);
    expect(copy.getAttribute("aria-disabled")).toBe("true");
    expect(copy.getAttribute("aria-label")).toBe("Copy key");
    await waitFor(() => expect(copying()).toBe(true));
    expect(opsOf(server, "webhooks.key.reveal")).toHaveLength(2);
    second.resolve();
    await within(row).findByText("Key copied");
  });

  it("clears a held key copy when the server fails", async () => {
    const server = serverWith([ALERTS]);
    const user = open(server);
    const row = await openRow(user, "Alerts");
    await settled();
    const gate = hold(server, "webhooks.key.reveal");
    const copy = within(row).getByRole("button", { name: "Copy key" });
    const copying = (): boolean =>
      within(row)
        .getAllByRole("status")
        .some((status) => status.textContent === "Copying key");

    await user.click(copy);

    expect(copy.getAttribute("aria-disabled")).toBe("true");
    await waitFor(() => expect(copying()).toBe(true));
    server.state.webhooks.failures["webhooks.key.reveal"] = {
      kind: "unavailable",
    };
    gate.resolve();

    await waitFor(() =>
      expect(announced(row)).toBe("Couldn’t copy · no connection"),
    );
    expect(copy.getAttribute("aria-disabled")).toBeNull();
    expect(copy.getAttribute("aria-label")).toBe("Copy key");
    expect(within(row).queryByText("Copied", { exact: true })).toBeNull();
  });

  it("says Couldn’t copy when the clipboard refuses", async () => {
    const user = open(serverWith([ALERTS]));
    const row = await openRow(user, "Alerts");
    refuseClipboard();

    await user.click(within(row).getByRole("button", { name: "Copy address" }));

    await waitFor(() => expect(announced(row)).toBe("Couldn’t copy"));
  });
});

describe("copying an example request", () => {
  async function openMenu(user: UserEvent): Promise<void> {
    await user.click(
      await screen.findByRole("button", { name: "More for Alerts" }),
    );
  }

  async function copyExample(user: UserEvent): Promise<void> {
    await openMenu(user);
    await user.click(
      screen.getByRole("menuitem", { name: "Copy example request" }),
    );
  }

  it.each<{
    when: string;
    changes: Partial<ConnectorWebhook>;
    lines: readonly string[];
  }>([
    {
      when: "with a placeholder for the key",
      changes: {},
      lines: ["  -H 'Authorization: Bearer YOUR_KEY' \\"],
    },
    {
      when: "without the key's header where the address is enough",
      changes: { keyKind: "none", keyHint: null },
      lines: [],
    },
  ])("copies the webhook's address $when", async ({ changes, lines }) => {
    const success = vi.spyOn(toast, "success");
    const server = serverWith([{ ...ALERTS, ...changes }]);

    await copyExample(open(server));

    await waitFor(() =>
      expect(success).toHaveBeenCalledWith("Example request copied"),
    );
    expect(await navigator.clipboard.readText()).toBe(
      [
        `curl -X POST '${ALERTS.address}' \\`,
        ...lines,
        "  -H 'Content-Type: application/json' \\",
        `  -d '{"text": "Build failed"}'`,
      ].join("\n"),
    );
    expect(opsOf(server, "webhooks.key.reveal")).toHaveLength(0);
  });

  it("says Couldn’t copy until a copy works, and still offers the address first", async () => {
    const user = open(serverWith([ALERTS]));
    act(() => useWebhookPressStore.getState().offerNew(ALERTS_ID));
    const row = await rowNamed("Alerts");
    const allow = refuseClipboard();

    await copyExample(user);
    await waitFor(() => expect(announced(row)).toBe("Couldn’t copy"));

    allow();
    await copyExample(user);
    await within(row).findByText("No requests yet");
    expect(within(row).queryByText("Couldn’t copy")).toBeNull();
    expect(useWebhookPressStore.getState().toCopy[ALERTS_ID]?.parts).toEqual([
      "address",
      "key",
    ]);
  });

  it("offers none where only the tool can sign", async () => {
    await openMenu(
      open(serverWith([{ ...ALERTS, keyKind: "tool", keyHint: null }])),
    );

    screen.getByRole("menuitem", { name: "Key" });
    expect(
      screen.queryByRole("menuitem", { name: "Copy example request" }),
    ).toBeNull();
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
    within(row).getByText("What to do");
    within(row).getByText(ALERTS.instruction);
    expect(within(row).queryAllByRole("button")).toHaveLength(0);
    expect(within(row).queryAllByRole("textbox")).toHaveLength(0);
    expect(screen.queryByRole("button", { name: "Add by hand" })).toBeNull();
  });

  it("says nothing failed to someone who may only look, whom the server keeps Slack's places from", async () => {
    const server = serverWith([ALERTS]);
    server.state.placesFailure = { kind: "unavailable" };
    open(server);
    await screen.findByText("Couldn't load Triggers.");

    setOwned(false);

    await waitFor(() =>
      expect(screen.queryByText("Couldn't load Triggers.")).toBeNull(),
    );
    await rowNamed("Alerts");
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
    within(list).getByRole("button", { name: "GitHub (acme-org)" });
    expect(within(list).queryByText("Webhook")).toBeNull();
    await settled();
    expect(screen.queryByText("Couldn't load Triggers.")).toBeNull();
  });

  it("asks a server that knows no webhooks again without a first load, and shows them once it does", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    onTestFinished(() => {
      vi.useRealTimers();
    });
    const server = serverWith([ALERTS]);
    server.state.webhooks.failures["webhooks.list"] = { kind: "not_found" };
    open(server);
    await screen.findByText("Event triggers");
    await settled();
    const asked = opsOf(server, "webhooks.list").length;
    const gate = hold(server, "webhooks.list");

    await act(async () => {
      await vi.advanceTimersByTimeAsync(10_100);
    });
    expect(opsOf(server, "webhooks.list")).toHaveLength(asked + 1);
    expect(screen.queryByTestId("bot-triggers-loading")).toBeNull();

    delete server.state.webhooks.failures["webhooks.list"];
    gate.resolve();
    await rowNamed("Alerts");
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
    await closeWindow(user);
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
  it.each([
    { canEditMentions: false, creates: 0 },
    { canEditMentions: true, creates: 1 },
  ])(
    "waits for the connector right before adding: canEdit $canEditMentions adds $creates",
    async ({ canEditMentions, creates }) => {
      const gate = deferred();
      const server = createServer({
        channels: [],
        webhooks: webhookServer([]),
        descriptors: [UNCONNECTED_GITHUB],
        descriptorsGate: gate.promise,
        canEditMentions,
      });

      openAt(server, { kind: "add" });
      await waitFor(() => {
        expect(opsOf(server, "webhooks.list")).not.toHaveLength(0);
      });
      await screen.findByRole("button", { name: "Add by hand" });
      expect(opsOf(server, "webhooks.create")).toHaveLength(0);
      await act(async () => {
        gate.resolve();
        await gate.promise;
      });
      await waitFor(() => {
        expect(opsOf(server, "mentions.list")).not.toHaveLength(0);
      });
      await settled();

      expect(opsOf(server, "webhooks.create")).toHaveLength(creates);
    },
  );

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

    await screen.findByRole("region", { name: "Alerts: recent requests" });
  });
});
