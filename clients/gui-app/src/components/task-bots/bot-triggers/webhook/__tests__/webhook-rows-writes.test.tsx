import {
  act,
  fireEvent,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import type { UserEvent } from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import type { ConnectorWebhook } from "@traycer/protocol/environment/connector-webhooks";
import {
  BOT_ID,
  EPIC_ID,
  KEY,
  OWNER_ID,
  dialogState,
  openDialogAtTab,
} from "@/components/task-bots/__tests__/bot-settings-dialog-channels-support";
import { GITHUB_DESCRIPTOR } from "@/components/task-bots/__tests__/bot-settings-dialog-trigger-support";
import {
  createServer,
  opsOf,
  type Server,
} from "@/components/task-bots/bot-channels/__tests__/bot-channels-test-fixtures";
import {
  closeBotSettings,
  openBotWebhook,
} from "@/components/task-bots/bot-settings-dialog-store";
import {
  ALERTS,
  BACKUPS,
  webhookServer,
} from "@/components/task-bots/bot-triggers/webhook/__tests__/webhook-server";
import {
  announced,
  closeWindow,
  everythingHeld,
  hold,
  isOn,
  open,
  openRow,
  pressAddWebhook,
  rowNamed,
  serverWith,
  settled,
  setupWebhookRowHooks,
  textbox,
} from "@/components/task-bots/bot-triggers/webhook/__tests__/webhook-rows-support";
import { botConnectorQueryKeys } from "@/lib/query-keys";
import { __getOpenEpicRegistryForTests } from "@/lib/registries/epic-session-registry";

setupWebhookRowHooks();

/** The window is focused, so the lists are read again. */
async function readAgain(): Promise<void> {
  act(() => {
    window.dispatchEvent(new Event("focus"));
  });
  await settled();
}

async function chooseFromMenu(
  user: UserEvent,
  name: string,
  item: "Key" | "Replace address" | "Remove",
): Promise<void> {
  await user.click(screen.getByRole("button", { name: `More for ${name}` }));
  await user.click(screen.getByRole("menuitem", { name: item }));
}

async function answerQuestion(
  user: UserEvent,
  action: "Remove" | "Replace" | "Discard",
): Promise<void> {
  const question = await screen.findByTestId("confirm-destructive-dialog");
  await user.click(within(question).getByRole("button", { name: action }));
  await waitFor(() =>
    expect(screen.queryByTestId("confirm-destructive-dialog")).toBeNull(),
  );
}

function type(row: HTMLElement, field: string, value: string): void {
  fireEvent.change(textbox(row, field), { target: { value } });
}

function save(row: HTMLElement): HTMLElement {
  return within(row).getByRole("button", { name: "Save" });
}

describe("removing while something is typed", () => {
  it("keeps what was typed in another webhook's row", async () => {
    const user = open(serverWith([ALERTS, BACKUPS]));
    const row = await openRow(user, "Alerts");
    type(row, "What to do", "Half typed");

    await chooseFromMenu(user, "Backups", "Remove");
    await answerQuestion(user, "Remove");

    await waitFor(() =>
      expect(screen.queryByRole("region", { name: "Backups" })).toBeNull(),
    );
    expect(textbox(row, "What to do").value).toBe("Half typed");
    expect(save(row)).not.toBeNull();
  });

  it("asks nothing more when the typed webhook itself is removed", async () => {
    const user = open(serverWith([ALERTS, BACKUPS]));
    const row = await openRow(user, "Alerts");
    type(row, "What to do", "Half typed");

    await chooseFromMenu(user, "Alerts", "Remove");
    await answerQuestion(user, "Remove");
    await waitFor(() =>
      expect(screen.queryByRole("region", { name: "Alerts" })).toBeNull(),
    );
    await closeWindow(user);

    expect(screen.queryByTestId("confirm-destructive-dialog")).toBeNull();
  });
});

describe("while a Test is under way", () => {
  async function testing(): Promise<{
    readonly server: Server;
    readonly user: UserEvent;
    readonly row: HTMLElement;
    readonly answer: () => void;
  }> {
    const server = serverWith([ALERTS]);
    const gate = hold(server, "webhooks.test");
    const user = open(server);
    const row = await openRow(user, "Alerts");
    await settled();
    await user.click(within(row).getByRole("button", { name: "Test" }));
    return { server, user, row, answer: gate.resolve };
  }

  it("pauses at once, and the Test's late answer is not told over it", async () => {
    const { server, user, row, answer } = await testing();

    await user.click(within(row).getByRole("switch"));

    expect(opsOf(server, "bindings.state")).toHaveLength(1);
    await waitFor(() => expect(isOn(row)).toBe("false"));
    answer();
    await settled();
    expect(announced(row)).toBe("");
  });

  it("saves at once, and still tells that the Test arrived", async () => {
    const { server, user, row, answer } = await testing();
    type(row, "What to do", "Page me.");

    await user.click(save(row));

    expect(opsOf(server, "webhooks.update")).toHaveLength(1);
    answer();
    await settled();
    expect(announced(row)).toBe("Test arrived just now");
  });

  it("removes at once", async () => {
    const { server, user, answer } = await testing();

    await chooseFromMenu(user, "Alerts", "Remove");
    await answerQuestion(user, "Remove");

    expect(opsOf(server, "webhooks.remove")).toHaveLength(1);
    answer();
    await settled();
  });

  it("leaves a pause in place when the Test answers with an older webhook", async () => {
    const { server, user, row, answer } = await testing();
    hold(server, "webhooks.list");

    await user.click(within(row).getByRole("switch"));
    await waitFor(() => {
      expect(
        within(row).getByRole("switch").getAttribute("aria-disabled"),
      ).toBeNull();
      expect(isOn(row)).toBe("false");
    });
    // The answer is the webhook from before the pause, at an earlier version.
    server.state.webhooks.webhooks = [ALERTS];
    server.state.webhooks.writes = -10;
    answer();
    await waitFor(() => expect(dialogState.queryClient.isMutating()).toBe(0));

    expect(isOn(row)).toBe("false");
  });

  it("leaves a replaced address in place when the Test answers at the same version, and keeps its test time", async () => {
    const { server, user, row, answer } = await testing();
    const replacedAddress = "https://hooks.example.test/m2v7c5zt8y";
    const testAt = "2026-12-12T08:30:05.000Z";
    hold(server, "webhooks.list");
    server.state.webhooks.answers["webhooks.address.replace"] = {
      kind: "ok",
      answer: {
        op: "webhooks.address.replace",
        webhook: {
          ...ALERTS,
          address: replacedAddress,
          changed: { what: "address", at: ALERTS.updatedAt },
        },
      },
    };
    server.state.webhooks.answers["webhooks.test"] = {
      kind: "ok",
      answer: {
        op: "webhooks.test",
        webhook: { ...ALERTS, lastTest: testAt },
      },
    };

    await chooseFromMenu(user, "Alerts", "Replace address");
    await answerQuestion(user, "Replace");
    answer();
    await waitFor(() => expect(dialogState.queryClient.isMutating()).toBe(0));

    expect(textbox(row, "Address").value).toBe("hooks.example.test/m2v7c5zt8y");
    const cached = dialogState.queryClient.getQueryData<
      ReadonlyArray<ConnectorWebhook>
    >(
      botConnectorQueryKeys.webhooks(
        { client: server.client, signIn: server.client.signIn() },
        KEY,
      ),
    );
    expect(cached?.[0]?.lastTest).toBe(testAt);
  });

  it("does not bring a removed webhook back when the Test answers with it", async () => {
    const { server, user, answer } = await testing();
    hold(server, "webhooks.list");
    server.state.webhooks.answers["webhooks.test"] = {
      kind: "ok",
      answer: {
        op: "webhooks.test",
        webhook: { ...ALERTS, lastTest: "2026-12-12T08:30:05.000Z" },
      },
    };

    await chooseFromMenu(user, "Alerts", "Remove");
    await answerQuestion(user, "Remove");
    await waitFor(() =>
      expect(screen.queryByRole("region", { name: "Alerts" })).toBeNull(),
    );
    answer();
    await waitFor(() => expect(dialogState.queryClient.isMutating()).toBe(0));

    expect(screen.queryByRole("region", { name: "Alerts" })).toBeNull();
  });
});

describe("while a pause is under way", () => {
  async function pausing(typed: string | null): Promise<{
    readonly user: UserEvent;
    readonly row: HTMLElement;
  }> {
    const server = serverWith([ALERTS]);
    hold(server, "bindings.state");
    const user = open(server);
    const row = await openRow(user, "Alerts");
    if (typed !== null) type(row, "What to do", typed);
    await user.click(within(row).getByRole("switch"));
    return { user, row };
  }

  it.each([
    ["Test", null],
    ["Save", "Half typed"],
  ])("turns ⋯ and %s off", async (button, typed) => {
    const { row } = await pausing(typed);
    const more = within(row).getByRole("button", { name: "More for Alerts" });

    expect(more.hasAttribute("disabled")).toBe(true);
    expect(
      within(row)
        .getByRole("button", { name: button })
        .hasAttribute("disabled"),
    ).toBe(true);
    expect(document.activeElement).toBe(within(row).getByRole("switch"));
  });

  it("ignores submitting Name, keeping a failed Save alert and its base", async () => {
    const server = serverWith([ALERTS]);
    const user = open(server);
    const row = await openRow(user, "Alerts");
    type(row, "What to do", "Mine");
    server.state.webhooks.webhooks = [{ ...ALERTS, instruction: "Theirs" }];
    fireEvent.click(save(row));
    expect((await within(row).findByRole("alert")).textContent).toBe(
      "Couldn’t save · someone changed it",
    );
    await settled();

    const pauseGate = hold(server, "bindings.state");
    fireEvent.click(within(row).getByRole("switch"));
    fireEvent.submit(textbox(row, "Name"));

    expect(within(row).getByRole("alert").textContent).toBe(
      "Couldn’t save · someone changed it",
    );
    expect(opsOf(server, "webhooks.update")).toHaveLength(1);

    server.state.webhooks.webhooks = [{ ...ALERTS, instruction: "Third" }];
    pauseGate.resolve();
    await settled();
    fireEvent.click(save(row));
    await settled();

    expect(opsOf(server, "webhooks.update")[1].write.from.instruction).toBe(
      "Third",
    );
  });

  it("sends no Test pressed in the same tick as Pause", async () => {
    const server = serverWith([ALERTS]);
    const gate = hold(server, "bindings.state");
    const user = open(server);
    const row = await openRow(user, "Alerts");
    await settled();
    const pauseSwitch = within(row).getByRole("switch");
    const testButton = within(row).getByRole("button", { name: "Test" });

    act(() => {
      fireEvent.click(pauseSwitch);
      fireEvent.click(testButton);
    });
    gate.resolve();
    await settled();

    expect(opsOf(server, "bindings.state")).toHaveLength(1);
    expect(opsOf(server, "webhooks.test")).toHaveLength(0);
    expect(announced(row)).toBe("");
  });
});

it("says Saving while a Save waits for its answer", async () => {
  const server = serverWith([ALERTS]);
  const gate = hold(server, "webhooks.update");
  const user = open(server);
  const row = await openRow(user, "Alerts");
  type(row, "What to do", "Page me");
  fireEvent.click(save(row));

  const saving = await within(row).findByRole("button", { name: "Saving" });
  expect(saving.getAttribute("aria-disabled")).toBe("true");

  gate.resolve();
  await settled();
  expect(within(row).queryByRole("button", { name: "Saving" })).toBeNull();
});

describe("what a failed Save said", () => {
  async function discard(user: UserEvent, row: HTMLElement): Promise<void> {
    await user.click(within(row).getByRole("button", { name: "Cancel" }));
    await answerQuestion(user, "Discard");
  }

  it("goes with what was typed", async () => {
    const server = serverWith([ALERTS]);
    server.state.webhooks.failures["webhooks.update"] = { kind: "forbidden" };
    const user = open(server);
    const row = await openRow(user, "Alerts");
    type(row, "What to do", "Mine");
    await user.click(save(row));
    expect((await within(row).findByRole("alert")).textContent).toBe(
      "Couldn’t save",
    );

    await discard(user, row);
    type(row, "What to do", "Mine again");

    expect(within(row).queryByRole("alert")).toBeNull();
  });

  it("does not let the next typing save over a later change", async () => {
    const server = serverWith([ALERTS]);
    const user = open(server);
    const row = await openRow(user, "Alerts");
    type(row, "What to do", "Mine");
    server.state.webhooks.webhooks = [{ ...ALERTS, instruction: "Theirs" }];
    await user.click(save(row));
    await within(row).findByRole("alert");
    await settled();
    await discard(user, row);
    type(row, "What to do", "Mine again");
    server.state.webhooks.webhooks = [{ ...ALERTS, instruction: "Third" }];

    await readAgain();

    await user.click(save(row));
    await settled();

    expect(opsOf(server, "webhooks.update")[1].write.from.instruction).toBe(
      "Theirs",
    );
    expect(within(row).getByRole("alert").textContent).toBe(
      "Couldn’t save · someone changed it",
    );
  });

  it("sends theirs for the field they changed and mine for the one typed in", async () => {
    const server = serverWith([ALERTS]);
    const user = open(server);
    const row = await openRow(user, "Alerts");
    type(row, "What to do", "Mine");
    server.state.webhooks.webhooks = [{ ...ALERTS, name: "Payments" }];
    await user.click(save(row));
    const theirs = await rowNamed("Payments");
    await within(theirs).findByRole("alert");
    await settled();
    expect(textbox(theirs, "Name").value).toBe("Payments");

    await user.click(save(theirs));
    await settled();

    expect(opsOf(server, "webhooks.update")[1].write).toMatchObject({
      name: "Payments",
      instruction: "Mine",
    });
  });
});

describe("a list that was read once and then fails", () => {
  it.each([
    ["beside other services", [GITHUB_DESCRIPTOR]],
    ["for a bot with no other services", []],
  ])("still offers Webhook %s", async (_name, descriptors) => {
    const server = createServer({
      channels: [],
      descriptors,
      webhooks: webhookServer([ALERTS]),
    });
    const user = open(server);
    await rowNamed("Alerts");
    await settled();

    server.state.webhooks.failures["webhooks.list"] = { kind: "unavailable" };
    await readAgain();
    expect(opsOf(server, "webhooks.list").length).toBeGreaterThan(1);
    await user.click(screen.getByRole("button", { name: "Add by hand" }));

    expect(
      within(screen.getByRole("list", { name: "Services" })).getByRole(
        "button",
        { name: "Webhook" },
      ),
    ).not.toBeNull();
  });
});

describe("the tool's own secret", () => {
  it("is held nowhere once the Key window has closed", async () => {
    const secret = "made-up-tool-secret";
    const user = open(serverWith([ALERTS]));
    const row = await openRow(user, "Alerts");
    await chooseFromMenu(user, "Alerts", "Key");
    const keyWindow = screen.getByTestId("webhook-key-dialog");
    await user.click(
      within(keyWindow).getByRole("radio", { name: "The tool’s own secret" }),
    );
    await user.type(
      within(keyWindow).getByLabelText("The tool’s secret"),
      secret,
    );

    await user.click(
      within(keyWindow).getByRole("button", { name: "Use this secret" }),
    );

    await waitFor(() =>
      expect(screen.queryByTestId("webhook-key-dialog")).toBeNull(),
    );
    await settled();
    await waitFor(() => expect(everythingHeld()).not.toContain(secret));
    expect(row.isConnected).toBe(true);
  });
});

describe("the id an add is asked under", () => {
  function sentIds(server: Server): string[] {
    return opsOf(server, "webhooks.create").map(
      (request) => request.write.bindingId,
    );
  }

  it("is new after a lost add turns out to have been made", async () => {
    const server = serverWith([]);
    server.state.webhooks.failures["webhooks.create"] = {
      kind: "unavailable",
    };
    const user = open(server);
    await pressAddWebhook(user);
    await screen.findByRole("alert");
    await settled();
    server.state.webhooks.webhooks = [
      { ...ALERTS, bindingId: sentIds(server)[0], name: "Made after all" },
    ];
    delete server.state.webhooks.failures["webhooks.create"];

    await readAgain();
    await rowNamed("Made after all");
    expect(screen.queryByRole("alert")).toBeNull();
    await pressAddWebhook(user);
    await settled();

    const ids = sentIds(server);
    expect(ids).toHaveLength(2);
    expect(ids[1]).not.toBe(ids[0]);
  });

  it("is new after a refused add", async () => {
    const server = serverWith([]);
    server.state.webhooks.failures["webhooks.create"] = { kind: "forbidden" };
    const user = open(server);
    await pressAddWebhook(user);
    await screen.findByRole("alert");
    await settled();
    delete server.state.webhooks.failures["webhooks.create"];

    await user.click(screen.getByRole("button", { name: "Webhook" }));
    await settled();

    const ids = sentIds(server);
    expect(ids).toHaveLength(2);
    expect(ids[1]).not.toBe(ids[0]);
  });
});

describe("a copy that works after one that did not", () => {
  it.each([
    ["the row's own", false],
    ["the Key window's", true],
  ])("puts the line back, when it is %s", async (_name, fromWindow) => {
    const user = open(serverWith([ALERTS]));
    const row = await openRow(user, "Alerts");
    await settled();
    const line = within(row).getByTestId("webhook-status");
    const before = line.textContent;
    const refused = () => Promise.reject(new Error("refused"));
    const spies = [
      vi.spyOn(navigator.clipboard, "writeText").mockImplementation(refused),
      vi.spyOn(navigator.clipboard, "write").mockImplementation(refused),
    ];
    const copyAddress = within(row).getByRole("button", {
      name: "Copy address",
    });
    await user.click(copyAddress);
    await waitFor(() => expect(announced(row)).toBe("Couldn’t copy"));
    spies.forEach((spy) => spy.mockRestore());

    if (fromWindow) {
      await chooseFromMenu(user, "Alerts", "Key");
      await user.click(
        within(screen.getByTestId("webhook-key-dialog")).getByRole("button", {
          name: "Copy key",
        }),
      );
    } else {
      await user.click(copyAddress);
    }

    await waitFor(() => expect(line.textContent).toBe(before));
  });
});

describe("opened to add one", () => {
  /** Takes the bot's row out of the task, and gives back what puts it back. */
  function takeBotRow(): () => void {
    const store = __getOpenEpicRegistryForTests().peek(EPIC_ID)?.store;
    if (store === undefined) throw new Error("no task");
    const { chats } = store.getState();
    const byId = Object.fromEntries(
      Object.entries(chats.byId).filter(([id]) => id !== BOT_ID),
    );
    act(() => {
      store.setState({ chats: { ...chats, byId } });
    });
    return () => {
      act(() => {
        store.setState({ chats });
      });
    };
  }

  it("adds no second one when the bot's row leaves and returns", async () => {
    const server = serverWith([]);
    openDialogAtTab(server, OWNER_ID, false, "profile");
    act(() => {
      closeBotSettings();
    });
    act(() => {
      openBotWebhook(
        { taskId: EPIC_ID, botOwnerKey: OWNER_ID, botChatId: BOT_ID },
        { kind: "add" },
        null,
      );
    });
    await rowNamed("Webhook");
    await settled();

    const putBack = takeBotRow();
    await waitFor(() =>
      expect(screen.queryByRole("region", { name: "Webhook" })).toBeNull(),
    );
    putBack();
    await rowNamed("Webhook");
    await settled();

    expect(opsOf(server, "webhooks.create")).toHaveLength(1);
  });
});
