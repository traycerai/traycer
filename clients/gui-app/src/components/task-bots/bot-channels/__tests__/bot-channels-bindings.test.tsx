import type { ConnectorBotAudienceResponse } from "@traycer/protocol/environment/connector-bot-audience";
import type { QueryClient } from "@tanstack/react-query";
import { act, cleanup, screen, waitFor, within } from "@testing-library/react";
import { userEvent, type UserEvent } from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { encodeBase64 } from "@traycer-clients/shared/cloud-chat/bytes";
import { botPictureSourceOf } from "@traycer-clients/shared/host-client/bot-picture-source";
import type { BotConnectorSettingsFailure } from "@traycer-clients/shared/host-client/bot-connector-settings";
import {
  BOT,
  DISABLED_SLACK,
  ENABLED_SLACK,
  LATER,
  NOT_CONNECTED_SLACK,
  MENTION_ONLY,
  BUSY,
  STAMP,
  storedPicture,
  createServer,
  opsOf,
  mount,
  EDITABLE,
  sectionLoaded,
  pendingFields,
  buttonNamed,
  buttonOf,
  inputNamed,
  handleInput,
  isChecked,
  type Server,
} from "@/components/task-bots/bot-channels/__tests__/bot-channels-test-fixtures";
import { BLUE_SAVED } from "@/components/task-bots/bot-channels/__tests__/bot-channels-test-looks";
import { mascotPng } from "@/lib/task-bots/mascot-png";
import { setupBotChannelsHooks } from "./bot-channels-support";

setupBotChannelsHooks();

async function createTelegramBot(user: UserEvent): Promise<void> {
  await closeSlackService(user);
  const region = await sectionLoaded();
  await user.click(within(region).getByRole("button", { name: "Add channel" }));
  const picker = await screen.findByRole("dialog", { name: "Add channel" });
  await user.click(within(picker).getByRole("button", { name: "Telegram" }));
  await user.click(await screen.findByRole("button", { name: "Create bot" }));
  const close = screen.queryByRole("button", { name: "Close Telegram" });
  if (close !== null) await user.click(close);
  else {
    const done = screen.queryByRole("button", { name: "Done" });
    if (done !== null) await user.click(done);
  }
}

async function openSlackService(user: UserEvent): Promise<HTMLElement> {
  const open = screen.queryByRole("dialog", { name: "Slack" });
  if (open !== null) return open;
  const region = await sectionLoaded();
  await user.click(within(region).getByRole("button", { name: "Slack" }));
  return screen.findByRole("dialog", { name: "Slack" });
}

async function openSlackRule(
  user: UserEvent,
  channel: string,
): Promise<HTMLElement> {
  const service = await openSlackService(user);
  await user.click(
    await within(service).findByRole("button", {
      name: new RegExp(`Starts on for #${channel}:`),
    }),
  );
  return screen.findByRole("group", { name: `Starts on for #${channel}` });
}

async function closeSlackService(user: UserEvent): Promise<void> {
  const close = screen.queryByRole("button", { name: "Close Slack" });
  if (close !== null) await user.click(close);
  else {
    const done = screen.queryByRole("button", { name: "Done" });
    if (done !== null) await user.click(done);
  }
}

async function addSlackToDraft(user: UserEvent): Promise<void> {
  const service = await openSlackService(user);
  await user.click(within(service).getByRole("button", { name: "Add Slack" }));
  await closeSlackService(user);
}

async function pressSave(user: UserEvent, result: string): Promise<void> {
  await clickSave(user);
  await waitFor(() => expectSaveResult(result));
}

async function clickSave(user: UserEvent): Promise<void> {
  await user.click(buttonNamed("Save"));
}

async function connectSlack(user: UserEvent, result: string): Promise<void> {
  await addSlackToDraft(user);
  await pressSave(user, result);
}

function expectSaveResult(result: string): void {
  expect(screen.getByLabelText("Save result").textContent).toBe(result);
}

describe("a connected bot's channels", () => {
  const enabled = {
    channels: [ENABLED_SLACK],
    bindings: [MENTION_ONLY, BUSY],
  };

  it("shows each binding as a row with what starts the bot, naming a channel by its id when the install's list does not", async () => {
    const user = userEvent.setup();
    mount(createServer(enabled), EDITABLE);
    const region = await sectionLoaded();
    await user.click(within(region).getByRole("button", { name: "Slack" }));
    const service = await screen.findByRole("dialog", { name: "Slack" });
    await within(service).findByText("#general");
    expect(within(service).getByText("#C9")).not.toBeNull();
    await user.click(
      screen.getByRole("button", { name: /Starts on for #general/ }),
    );
    const general = screen.getByRole("group", {
      name: "Starts on for #general",
    });
    expect(
      within(general)
        .getByRole("checkbox", { name: "Mention" })
        .getAttribute("aria-checked"),
    ).toBe("true");
    await user.click(screen.getByRole("button", { name: /Starts on for #C9/ }));
    const c9 = screen.getByRole("group", { name: "Starts on for #C9" });
    expect(
      within(c9)
        .getByRole("checkbox", { name: "Every message" })
        .getAttribute("aria-checked"),
    ).toBe("true");
    expect(
      within(c9)
        .getByRole("checkbox", { name: "Emoji" })
        .getAttribute("aria-checked"),
    ).toBe("true");
    expect(inputNamed("Emoji").value).toBe("eyes");
    await user.click(buttonNamed("Edit handle"));
    expect(handleInput().value).toBe("triage-bot");
    expect(pendingFields()).toBe("");
  });

  it("adds an unbound channel and saves its default rules", async () => {
    const gate = Promise.withResolvers<void>();
    const server = createServer({ ...enabled, optionsGate: gate.promise });
    const user = userEvent.setup();
    mount(server, EDITABLE);
    const service = await openSlackService(user);
    const add = await within(service).findByRole("button", {
      name: "Add channel",
    });
    expect(add.hasAttribute("disabled")).toBe(true);
    gate.resolve();
    await waitFor(() =>
      expect(
        buttonOf(within(service).getByRole("button", { name: "Add channel" }))
          .disabled,
      ).toBe(false),
    );
    await user.click(
      within(service).getByRole("button", { name: "Add channel" }),
    );
    const picker = await screen.findByRole("dialog", { name: "Add channel" });
    expect(
      within(picker).queryByRole("button", { name: "#general" }),
    ).toBeNull();
    await user.click(within(picker).getByRole("button", { name: "#random" }));

    const random = await openSlackRule(user, "random");
    expect(
      isChecked(within(random).getByRole("checkbox", { name: "Mention" })),
    ).toBe(true);
    expect(pendingFields()).toBe("Channels");
    await closeSlackService(user);
    await user.click(buttonNamed("Save"));

    await waitFor(() => {
      expect(opsOf(server, "bindings.create")).toHaveLength(1);
    });
    const [create] = opsOf(server, "bindings.create");
    expect(create).toMatchObject({
      op: "bindings.create",
      binding: {
        provider: "slack",
        installKey: "T1",
        ...BOT,
        scopeKey: "channel:C2",
        createdByUserId: "user-1",
      },
    });
    expect(create.binding.triggers).toEqual([
      { kind: "thread_reply", parameters: {} },
      { kind: "mention", parameters: {} },
    ]);
    await waitFor(() => {
      expect(opsOf(server, "bindings.list")).toHaveLength(2);
    });
    await waitFor(() => {
      expect(pendingFields()).toBe("");
    });
    const savedSlack = await openSlackService(user);
    await within(savedSlack).findByRole("button", {
      name: /Starts on for #random:/,
    });
  });

  it("updates a changed binding with the version it read, writing the reaction without its colons and keeping the thread reply", async () => {
    const server = createServer(enabled);
    const user = userEvent.setup();
    mount(server, EDITABLE);

    const general = await openSlackRule(user, "general");
    const mention = within(general).getByRole("checkbox", { name: "Mention" });
    const everyMessage = within(general).getByRole("checkbox", {
      name: "Every message",
    });
    const emoji = within(general).getByRole("checkbox", { name: "Emoji" });
    await user.click(mention);
    await user.click(everyMessage);
    await user.click(emoji);
    await user.type(
      within(general).getByRole("textbox", { name: "Emoji" }),
      ":tada:",
    );
    expect(pendingFields()).toBe("Channels");
    await closeSlackService(user);
    await user.click(buttonNamed("Save"));

    await waitFor(() => {
      expect(opsOf(server, "bindings.update")).toHaveLength(1);
    });
    expect(opsOf(server, "bindings.update")).toEqual([
      {
        op: "bindings.update",
        binding: {
          ...MENTION_ONLY,
          triggers: [
            { kind: "thread_reply", parameters: {} },
            { kind: "every_message", parameters: {} },
            { kind: "reaction", parameters: { emoji: "tada" } },
          ],
        },
      },
    ]);
  });

  it("keeps a trigger of a kind it does not show when another trigger on that binding changes", async () => {
    const server = createServer(enabled);
    const user = userEvent.setup();
    mount(server, EDITABLE);

    const region = await sectionLoaded();
    await user.click(within(region).getByRole("button", { name: "Slack" }));
    await screen.findByRole("dialog", { name: "Slack" });
    await user.click(screen.getByRole("button", { name: /Starts on for #C9/ }));
    const c9 = screen.getByRole("group", { name: "Starts on for #C9" });
    await user.click(
      within(c9).getByRole("checkbox", { name: "Every message" }),
    );
    await closeSlackService(user);
    await user.click(buttonNamed("Save"));

    await waitFor(() => {
      expect(opsOf(server, "bindings.update")).toHaveLength(1);
    });
    expect(opsOf(server, "bindings.update")).toEqual([
      {
        op: "bindings.update",
        binding: {
          ...BUSY,
          triggers: [
            { kind: "thread_reply", parameters: {} },
            { kind: "reaction", parameters: { emoji: "eyes" } },
            { kind: "future_kind", parameters: { depth: 3 } },
          ],
        },
      },
    ]);
  });

  it("writes nothing for a pick changed and changed back", async () => {
    const server = createServer(enabled);
    const user = userEvent.setup();
    mount(server, EDITABLE);

    const general = await openSlackRule(user, "general");
    const mention = within(general).getByRole("checkbox", { name: "Mention" });
    await user.click(mention);
    expect(pendingFields()).toBe("Channels");
    await user.click(mention);

    expect(pendingFields()).toBe("");
    await closeSlackService(user);
    await user.click(buttonNamed("Save"));
    expect(
      server.requests.filter(
        (request) =>
          request.op.startsWith("bindings.") && request.op !== "bindings.list",
      ),
    ).toEqual([]);
  });

  it("removes a binding on Save, not before", async () => {
    const server = createServer(enabled);
    const user = userEvent.setup();
    mount(server, EDITABLE);

    const region = await sectionLoaded();
    await user.click(within(region).getByRole("button", { name: "Slack" }));
    const service = await screen.findByRole("dialog", { name: "Slack" });
    await within(service).findByText("#general");
    await user.click(
      within(service).getByRole("button", { name: "Remove #general" }),
    );

    expect(within(service).queryByText("#general")).toBeNull();
    expect(opsOf(server, "bindings.remove")).toHaveLength(0);
    expect(pendingFields()).toBe("Channels");
    await closeSlackService(user);
    await user.click(buttonNamed("Save"));

    await waitFor(() => {
      expect(opsOf(server, "bindings.remove")).toEqual([
        { op: "bindings.remove", query: { ...BOT, bindingId: "b1" } },
      ]);
    });
    await waitFor(() => {
      expect(within(service).queryByText("#general")).toBeNull();
      expect(pendingFields()).toBe("");
    });
  });

  it("still lists the bound channels after Slack is disconnected, so a person can remove one", async () => {
    const server = createServer({
      channels: [DISABLED_SLACK],
      bindings: [MENTION_ONLY, BUSY],
    });
    const user = userEvent.setup();
    mount(server, EDITABLE);

    const service = await openSlackService(user);
    await within(service).findByRole("button", {
      name: /Starts on for #general:/,
    });
    await within(service).findByRole("button", { name: /Starts on for #C9:/ });
    await user.click(
      within(service).getByRole("button", { name: "Remove #general" }),
    );
    await closeSlackService(user);
    await user.click(buttonNamed("Save"));

    await waitFor(() => {
      expect(opsOf(server, "bindings.remove")).toEqual([
        { op: "bindings.remove", query: { ...BOT, bindingId: "b1" } },
      ]);
    });
  });

  it("blocks Save while a reaction has no usable name, or a binding no trigger", async () => {
    const server = createServer(enabled);
    const user = userEvent.setup();
    mount(server, EDITABLE);

    const general = await openSlackRule(user, "general");
    expect(buttonNamed("Save").disabled).toBe(false);
    await user.click(within(general).getByRole("checkbox", { name: "Emoji" }));
    expect(buttonNamed("Save").disabled).toBe(true);
    const name = within(general).getByRole("textbox", { name: "Emoji" });
    await user.type(name, "two words");
    expect(buttonNamed("Save").disabled).toBe(true);
    expect(name.getAttribute("aria-invalid")).toBe("true");
    await user.clear(name);
    await user.type(name, ":eyes:");
    expect(buttonNamed("Save").disabled).toBe(false);

    await user.click(within(general).getByRole("checkbox", { name: "Emoji" }));
    await user.click(
      within(general).getByRole("checkbox", { name: "Mention" }),
    );
    expect(buttonNamed("Save").disabled).toBe(true);
    await user.click(
      within(general).getByRole("checkbox", { name: "Every message" }),
    );
    expect(buttonNamed("Save").disabled).toBe(false);
  });

  it("renames the handle on Save, and blocks Save for a handle Slack cannot take", async () => {
    const server = createServer(enabled);
    const user = userEvent.setup();
    mount(server, EDITABLE);

    const service = await openSlackService(user);
    await user.click(
      within(service).getByRole("button", { name: "Edit handle" }),
    );
    await user.clear(handleInput());
    await user.type(handleInput(), "has space");
    expect(buttonNamed("Save").disabled).toBe(true);
    expect(pendingFields()).toBe("");
    await screen.findByText(
      "Start with a letter or number. Use only letters, numbers, dots, underscores and hyphens.",
      { exact: false },
    );
    expect(handleInput().getAttribute("aria-describedby")).not.toBeNull();
    await user.clear(handleInput());
    await user.type(handleInput(), "@night-watch");
    expect(pendingFields()).toBe("Handle");
    await closeSlackService(user);
    await user.click(buttonNamed("Save"));

    await waitFor(() => {
      expect(opsOf(server, "channels.update")).toEqual([
        {
          op: "channels.update",
          write: {
            ...BOT,
            provider: "slack",
            installKey: "T1",
            enabled: true,
            handle: "night-watch",
          },
        },
      ]);
    });
    await waitFor(() => {
      expect(pendingFields()).toBe("");
    });
  });

  it.each([
    ["paid_plan_required", "A paid Slack plan is required."],
    [
      "admin_usergroups_required",
      "Ask a Slack admin to allow managing user groups.",
    ],
  ] as const)(
    "keeps enabled Slack rename refusal %s through Telegram refresh and clears it on edit or install change",
    async (code, guidance) => {
      for (const clearBy of ["edit", "install change"] as const) {
        vi.useFakeTimers({ shouldAdvanceTime: true });
        const server = createServer({
          channels: [
            ENABLED_SLACK,
            { provider: "telegram", state: "not_connected" },
          ],
          channelUpdateFailure: { kind: "channel_refused", code },
        });
        const user = userEvent.setup({
          advanceTimers: (milliseconds) => vi.advanceTimersByTime(milliseconds),
        });
        mount(server, EDITABLE);
        const service = await openSlackService(user);
        await user.click(
          within(service).getByRole("button", { name: "Edit handle" }),
        );
        await user.clear(handleInput());
        await user.type(handleInput(), "new-handle");
        await closeSlackService(user);
        await user.click(buttonNamed("Save"));
        await waitFor(() => expectSaveResult("Handle:false"));
        await openSlackService(user);
        await within(screen.getByRole("dialog", { name: "Slack" })).findByText(
          guidance,
        );
        expect(opsOf(server, "channels.update")).toMatchObject([
          {
            op: "channels.update",
            write: {
              provider: "slack",
              installKey: "T1",
              enabled: true,
              handle: "new-handle",
            },
          },
        ]);
        expect(handleInput().getAttribute("aria-invalid")).toBe("false");

        const readsBeforeTelegram = opsOf(server, "channels.list").length;
        await createTelegramBot(user);
        await openSlackService(user);
        await waitFor(() =>
          expect(opsOf(server, "channels.claim")).toHaveLength(1),
        );
        await act(async () => {
          await vi.advanceTimersByTimeAsync(3_000);
        });
        await waitFor(() =>
          expect(opsOf(server, "channels.list").length).toBeGreaterThan(
            readsBeforeTelegram,
          ),
        );
        expect(screen.getByText(guidance)).not.toBeNull();

        if (clearBy === "edit") {
          const serviceAfterRefresh = await openSlackService(user);
          if (screen.queryByRole("textbox", { name: "Handle" }) === null) {
            await user.click(
              within(serviceAfterRefresh).getByRole("button", {
                name: "Edit handle",
              }),
            );
          }
          await user.type(handleInput(), "2");
          await waitFor(() => expect(screen.queryByText(guidance)).toBeNull());
          expect(handleInput().getAttribute("aria-invalid")).toBe("false");
        } else {
          server.state.channels = [
            { ...ENABLED_SLACK, installKey: "T2" },
            { provider: "telegram", state: "not_connected" },
          ];
          await act(async () => {
            await vi.advanceTimersByTimeAsync(3_000);
          });
          await waitFor(() =>
            expect(opsOf(server, "channels.list").length).toBeGreaterThan(
              readsBeforeTelegram + 1,
            ),
          );
          expect(screen.queryByRole("dialog", { name: "Slack" })).toBeNull();
          expect(screen.queryByText(guidance)).toBeNull();
        }
        cleanup();
      }
    },
  );
  it("locks every control while the person cannot edit", async () => {
    mount(createServer(enabled), { ...EDITABLE, canEdit: false });
    const user = userEvent.setup();
    const service = await openSlackService(user);

    expect(
      buttonOf(within(service).getByRole("button", { name: "Add channel" }))
        .disabled,
    ).toBe(true);
    expect(
      buttonOf(within(service).getByRole("button", { name: "Remove Slack" }))
        .disabled,
    ).toBe(true);
    expect(
      within(service)
        .getByRole("button", { name: /Starts on for #general:/ })
        .hasAttribute("disabled"),
    ).toBe(true);
    expect(
      screen.queryByRole("group", { name: "Starts on for #general" }),
    ).toBeNull();
  });
});

describe("who can message the bot", () => {
  it("shows the stored audience and saves a change with the version it read", async () => {
    const server = createServer({ channels: [ENABLED_SLACK] });
    const user = userEvent.setup();
    mount(server, EDITABLE);

    const select = await screen.findByRole("combobox", {
      name: "Who can message",
    });
    await waitFor(() => {
      expect(select.textContent).toContain("People with access to this bot");
    });
    await user.click(select);
    await user.click(
      await screen.findByRole("option", {
        name: "Everyone in the environment",
      }),
    );
    expect(pendingFields()).toBe("Who can message");
    await user.click(buttonNamed("Save"));

    await waitFor(() => {
      expect(opsOf(server, "audience.update")).toEqual([
        {
          op: "audience.update",
          write: { ...BOT, audience: "environment", updatedAt: STAMP },
        },
      ]);
    });
    await waitFor(() => {
      expect(pendingFields()).toBe("");
    });
    expect(
      screen.getByRole("combobox", { name: "Who can message" }).textContent,
    ).toContain("Everyone in the environment");
  });

  /** The names of the choices the field lists, once it shows `value`. */
  async function choicesUnder(user: UserEvent, value: string) {
    const select = await screen.findByRole("combobox", {
      name: "Who can message",
    });
    await waitFor(() => expect(select.textContent).toBe(value));
    await user.click(select);
    return (await screen.findAllByRole("option")).map(
      (option) => option.textContent,
    );
  }

  const BOT_ACCESS = "People with access to this bot";
  const ENVIRONMENT = "Everyone in the environment";
  const ANYONE = "Anyone who can comment or post";
  const TEAM_BOT = { ...EDITABLE, teamBot: true };
  const OPEN: ConnectorBotAudienceResponse = {
    audience: "environment",
    whoCanMessage: "anyone",
    updatedAt: STAMP,
  };

  it.each([
    ["a team bot", TEAM_BOT, "bot_access", [BOT_ACCESS, ENVIRONMENT, ANYONE]],
    ["a person's own bot", EDITABLE, "bot_access", [BOT_ACCESS, ENVIRONMENT]],
    [
      "a team bot on a server without the choice",
      TEAM_BOT,
      undefined,
      [BOT_ACCESS, ENVIRONMENT],
    ],
  ] as const)(
    "lists the choices of %s",
    async (_name, options, whoCanMessage, choices) => {
      const server = createServer({
        channels: [ENABLED_SLACK],
        audience: { audience: "bot_access", whoCanMessage, updatedAt: STAMP },
      });
      const user = userEvent.setup();
      mount(server, options);

      expect(await choicesUnder(user, BOT_ACCESS)).toEqual(choices);
    },
  );

  it.each([
    ["anyone", "bot_access", BOT_ACCESS, ANYONE],
    ["environment", "anyone", ANYONE, ENVIRONMENT],
  ] as const)("saves a pick of %s", async (sent, stored, from, to) => {
    const server = createServer({
      channels: [ENABLED_SLACK],
      audience: {
        audience: stored === "anyone" ? "environment" : stored,
        whoCanMessage: stored,
        updatedAt: STAMP,
      },
    });
    const user = userEvent.setup();
    mount(server, TEAM_BOT);

    await choicesUnder(user, from);
    await user.click(screen.getByRole("option", { name: to }));
    await pressSave(user, "Who can message:true");

    expect(opsOf(server, "audience.update")).toEqual([
      {
        op: "audience.update",
        write: { ...BOT, audience: sent, updatedAt: STAMP },
      },
    ]);
    await waitFor(() => expect(pendingFields()).toBe(""));
    expect(
      screen.getByRole("combobox", { name: "Who can message" }).textContent,
    ).toBe(to);
  });

  it("keeps the person's pick of anyone, unsaved, when the server no longer knows it", async () => {
    const server = createServer({
      channels: [ENABLED_SLACK],
      audience: {
        ...OPEN,
        audience: "bot_access",
        whoCanMessage: "bot_access",
      },
    });
    const user = userEvent.setup();
    mount(server, TEAM_BOT);
    await choicesUnder(user, BOT_ACCESS);
    await user.click(screen.getByRole("option", { name: ANYONE }));
    server.state.audience = { audience: "bot_access", updatedAt: STAMP };

    await pressSave(user, "Who can message:false");

    await waitFor(() => {
      expect(opsOf(server, "audience.get").length).toBeGreaterThan(1);
    });
    expect(
      screen.getByRole("combobox", { name: "Who can message" }).textContent,
    ).toBe(ANYONE);
    expect(pendingFields()).toBe("Who can message");
    expect(server.state.audience.audience).toBe("bot_access");
  });

  it("is drawn for a bot whose Slack is not connected, and read only once something is offered", async () => {
    const connected = createServer({ channels: [NOT_CONNECTED_SLACK] });
    mount(connected, EDITABLE);

    await screen.findByRole("combobox", { name: "Who can message" });
    expect(opsOf(connected, "audience.get")).toHaveLength(1);
  });
});

interface ConnectCase {
  readonly name: string;
  readonly failure: BotConnectorSettingsFailure | null;
  readonly bindingsReads: number;
  readonly audienceReads: number;
  readonly shows: string;
}

const CONNECT_CASES: ReadonlyArray<ConnectCase> = [
  {
    name: "lands",
    failure: null,
    bindingsReads: 2,
    audienceReads: 2,
    shows: "Channels:true",
  },
  {
    name: "fails with an outage",
    failure: { kind: "unavailable" },
    bindingsReads: 3,
    audienceReads: 3,
    shows: "Channels:false",
  },
  {
    name: "is refused",
    failure: { kind: "channel_refused", code: "paid_plan_required" },
    bindingsReads: 1,
    audienceReads: 1,
    shows: "Channels:false",
  },
];

describe("the reads of a bot after enabling Slack", () => {
  it("shows the audience of the read the Connect asked for, never the earlier one it replaced", async () => {
    const gate = Promise.withResolvers<void>();
    const server = createServer({
      channels: [DISABLED_SLACK],
      audienceGates: [gate.promise],
    });
    const user = userEvent.setup();
    mount(server, EDITABLE);

    await sectionLoaded();
    await waitFor(() => {
      expect(opsOf(server, "audience.get")).toHaveLength(1);
    });
    server.state.audience = { audience: "environment", updatedAt: LATER };
    await connectSlack(user, "Channels:true");

    await waitFor(() => {
      expect(opsOf(server, "audience.get")).toHaveLength(2);
    });
    await waitFor(() => {
      expect(
        screen.getByRole("combobox", { name: "Who can message" }).textContent,
      ).toContain("Everyone in the environment");
    });
    await act(async () => {
      gate.resolve();
      await gate.promise;
    });
    const shown = screen.getByRole("combobox", { name: "Who can message" });
    expect(shown.textContent).toContain("Everyone in the environment");
    expect(shown.textContent).not.toContain("People with access to this bot");
  });

  it.each(CONNECT_CASES)(
    "has asked the bindings $bindingsReads and audience $audienceReads times once activation $name has settled",
    async ({ failure, bindingsReads, audienceReads, shows }) => {
      const server = createServer({
        channels: [DISABLED_SLACK],
        channelUpdateFailure: failure,
      });
      const user = userEvent.setup();
      const view = mount(server, EDITABLE);

      await sectionLoaded();
      await waitFor(() => {
        expect(opsOf(server, "bindings.list")).toHaveLength(1);
        expect(opsOf(server, "audience.get")).toHaveLength(1);
      });
      await connectSlack(user, shows);
      await waitFor(() => {
        expect(view.queryClient.isMutating()).toBe(0);
        expect(view.queryClient.isFetching()).toBe(0);
      });
      expect(opsOf(server, "bindings.list")).toHaveLength(bindingsReads);
      expect(opsOf(server, "audience.get")).toHaveLength(audienceReads);
    },
  );
});

describe("the picture a channel activation sends on Save", () => {
  const PICTURE_ROUTES = { ...EDITABLE, pictureRoutes: true };

  async function mountSettled(server: Server): Promise<QueryClient> {
    const view = mount(server, PICTURE_ROUTES);
    await sectionLoaded();
    await waitFor(() => {
      expect(view.queryClient.isFetching()).toBe(0);
    });
    return view.queryClient;
  }

  it("stages and names the harness look's picture before the channel is enabled, when the bot has none", async () => {
    const server = createServer({ channels: [DISABLED_SLACK] });
    const user = userEvent.setup();
    await mountSettled(server);

    await addSlackToDraft(user);
    expect(opsOf(server, "picture.get")).toEqual([]);
    expect(opsOf(server, "picture.stage")).toEqual([]);
    expect(opsOf(server, "picture.update")).toEqual([]);
    expect(opsOf(server, "channels.update")).toEqual([]);
    await pressSave(user, "Channels:true");

    await waitFor(() => expectSaveResult("Channels:true"));
    expect(
      server.requests
        .map((request) => request.op)
        .filter(
          (op) =>
            op === "picture.stage" ||
            op === "picture.update" ||
            op === "channels.update",
        ),
    ).toEqual(["picture.stage", "picture.update", "channels.update"]);
    expect(opsOf(server, "picture.stage")).toEqual([
      {
        op: "picture.stage",
        upload: {
          ...BOT,
          pngBase64: encodeBase64(mascotPng(BLUE_SAVED.look)),
          expectedUpdatedAt: STAMP,
          source: await botPictureSourceOf(BLUE_SAVED.appearance),
        },
      },
    ]);
    expect(opsOf(server, "picture.update")).toEqual([
      {
        op: "picture.update",
        write: { ...BOT, pictureId: "picture-1", expectedUpdatedAt: STAMP },
      },
    ]);
  });

  it("sends no picture when the stored one was drawn from the saved look", async () => {
    const server = createServer({
      channels: [DISABLED_SLACK],
      picture: storedPicture(await botPictureSourceOf(BLUE_SAVED.appearance)),
    });
    const user = userEvent.setup();
    await mountSettled(server);

    await addSlackToDraft(user);
    expect(opsOf(server, "picture.stage")).toEqual([]);
    expect(opsOf(server, "picture.update")).toEqual([]);
    expect(opsOf(server, "channels.update")).toEqual([]);
    await pressSave(user, "Channels:true");

    await waitFor(() => expectSaveResult("Channels:true"));
    expect(opsOf(server, "picture.stage")).toEqual([]);
    expect(opsOf(server, "picture.update")).toEqual([]);
    expect(opsOf(server, "channels.update")).toHaveLength(1);
  });

  it.each([
    ["another saved look", "other-saved-look"],
    ["no source at all", null],
  ])(
    "sends the saved look's picture, then enables the channel, when the stored one was drawn from %s",
    async (_name, source) => {
      const server = createServer({
        channels: [DISABLED_SLACK],
        picture: storedPicture(source),
      });
      const user = userEvent.setup();
      await mountSettled(server);

      await addSlackToDraft(user);
      expect(opsOf(server, "picture.stage")).toEqual([]);
      expect(opsOf(server, "picture.update")).toEqual([]);
      expect(opsOf(server, "channels.update")).toEqual([]);
      await pressSave(user, "Channels:true");

      await waitFor(() => expectSaveResult("Channels:true"));
      expect(
        server.requests
          .map((request) => request.op)
          .filter(
            (op) =>
              op === "picture.stage" ||
              op === "picture.update" ||
              op === "channels.update",
          ),
      ).toEqual(["picture.stage", "picture.update", "channels.update"]);
      expect(opsOf(server, "picture.stage")).toEqual([
        {
          op: "picture.stage",
          upload: {
            ...BOT,
            pngBase64: encodeBase64(mascotPng(BLUE_SAVED.look)),
            expectedUpdatedAt: STAMP,
            source: await botPictureSourceOf(BLUE_SAVED.appearance),
          },
        },
      ]);
    },
  );

  it("enables the channel, sending no picture, when the server does not serve the picture routes", async () => {
    const server = createServer({ channels: [DISABLED_SLACK] });
    const user = userEvent.setup();
    mount(server, EDITABLE);
    await sectionLoaded();

    await addSlackToDraft(user);
    await pressSave(user, "Channels:true");

    expect(opsOf(server, "picture.stage")).toEqual([]);
    expect(opsOf(server, "channels.update")).toHaveLength(1);
  });

  it.each<[string, () => Partial<Server["state"]>]>([
    ["cannot be read", () => ({ pictureFailure: { kind: "unavailable" } })],
    [
      "cannot be uploaded",
      () => ({ pictureStageFailure: { kind: "unavailable" } }),
    ],
    [
      "cannot be named",
      () => ({ pictureUpdateFailure: { kind: "unavailable" } }),
    ],
  ])(
    "enables the channel, asking for the picture once, when it %s",
    async (_name, failing) => {
      const server = createServer({
        channels: [DISABLED_SLACK],
        ...failing(),
      });
      const user = userEvent.setup();
      await mountSettled(server);

      await addSlackToDraft(user);
      await pressSave(user, "Channels:true");

      expect(opsOf(server, "picture.get")).toHaveLength(1);
      expect(opsOf(server, "channels.update")).toHaveLength(1);
      expect(server.state.picture.pictureId).toBeNull();
    },
  );

  function pictureOps(server: Server): string[] {
    return server.requests
      .map((request) => request.op)
      .filter((op) => op.startsWith("picture."));
  }

  it.each<[string, (gate: Promise<void>) => Partial<Server["state"]>]>([
    ["read", (gate) => ({ pictureGates: [gate] })],
    ["uploaded", (gate) => ({ pictureStageGate: gate })],
    ["named", (gate) => ({ pictureUpdateGate: gate })],
  ])(
    "enables the channel ten seconds into a picture that hangs as it is %s, and sends no more of it when it answers",
    async (_name, hanging) => {
      vi.useFakeTimers({ shouldAdvanceTime: true });
      const gate = Promise.withResolvers<void>();
      const server = createServer({
        channels: [DISABLED_SLACK],
        ...hanging(gate.promise),
      });
      const user = userEvent.setup({
        advanceTimers: (milliseconds) => vi.advanceTimersByTime(milliseconds),
      });
      await mountSettled(server);

      await addSlackToDraft(user);
      await clickSave(user);
      await act(async () => {
        await vi.advanceTimersByTimeAsync(5_000);
      });
      expect(opsOf(server, "channels.update")).toEqual([]);
      await act(async () => {
        await vi.advanceTimersByTimeAsync(5_000);
      });
      await waitFor(() => expectSaveResult("Channels:true"));
      expect(opsOf(server, "channels.update")).toHaveLength(1);
      const sent = pictureOps(server);

      await act(async () => {
        gate.resolve();
        await vi.advanceTimersByTimeAsync(1_000);
      });
      expect(pictureOps(server)).toEqual(sent);
    },
  );

  // The section is drawn for the account signed in now, so the press's
  // failure shows nowhere; what it sent is the proof.
  it("sends nothing, and enables nothing, when the sign-in moved after the press's read", async () => {
    const server = createServer({ channels: [DISABLED_SLACK] });
    const user = userEvent.setup();
    const queryClient = await mountSettled(server);
    server.state.onPictureRead = () => {
      server.state.onPictureRead = null;
      server.moveClientIdentity("user-2");
    };

    await addSlackToDraft(user);
    await pressSave(user, "Channels:false");
    await waitFor(() => {
      expect(opsOf(server, "picture.get")).toHaveLength(1);
      expect(queryClient.isMutating()).toBe(0);
    });

    expect(opsOf(server, "picture.stage")).toEqual([]);
    expect(opsOf(server, "channels.update")).toEqual([]);
  });
});
