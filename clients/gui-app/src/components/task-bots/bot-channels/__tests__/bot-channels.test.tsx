import { act, cleanup, screen, waitFor, within } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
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
  createServer,
  opsOf,
  mount,
  EDITABLE,
  sectionLoaded,
  pendingFields,
  buttonNamed,
  inputNamed,
  handleInput,
  nth,
  checkboxes,
  isChecked,
  signIn,
  signOut,
} from "@/components/task-bots/bot-channels/__tests__/bot-channels-test-fixtures";

const navigateMock = vi.hoisted(() => vi.fn());
vi.mock("@/lib/settings-navigation", () => ({
  navigateToSettingsSection: (section: string): void => {
    navigateMock(section);
  },
}));

beforeEach(() => {
  navigateMock.mockReset();
  signIn("user-1");
});

afterEach(() => {
  cleanup();
  signOut();
});

describe("Channels section visibility", () => {
  it("draws nothing, and asks for nothing else, when Slack is not offered", async () => {
    const server = createServer({ channels: [] });
    mount(server, EDITABLE);

    await screen.findByText("channels loaded");

    expect(screen.queryByRole("region")).toBeNull();
    expect(server.requests.map((request) => request.op)).toEqual([
      "channels.list",
    ]);
  });

  it("draws nothing for a bot the person may not see", async () => {
    const server = createServer({ channelsFailure: { kind: "forbidden" } });
    mount(server, EDITABLE);

    await screen.findByText("channels failed");

    expect(screen.queryByRole("region")).toBeNull();
  });

  it("says an outage in words and reads again on Retry", async () => {
    const server = createServer({
      channelsFailure: { kind: "unavailable" },
      channels: [NOT_CONNECTED_SLACK],
    });
    const user = userEvent.setup();
    mount(server, EDITABLE);

    await screen.findByText("Couldn't load Channels.");
    expect(opsOf(server, "channels.list")).toHaveLength(3);
    server.state.channelsFailure = null;
    await user.click(buttonNamed("Retry"));

    await screen.findByText("Not connected");
    expect(screen.queryByText("Couldn't load Channels.")).toBeNull();
  });

  it("points a bot whose environment has no Slack to the Connectors page", async () => {
    const server = createServer({ channels: [NOT_CONNECTED_SLACK] });
    const user = userEvent.setup();
    mount(server, EDITABLE);

    const region = await sectionLoaded();
    expect(within(region).getByText("Slack")).not.toBeNull();
    expect(within(region).getByText("Not connected")).not.toBeNull();
    await user.click(
      within(region).getByRole("button", { name: "Connectors" }),
    );

    expect(navigateMock).toHaveBeenCalledWith("mcp-servers");
    expect(opsOf(server, "bindings.list")).toHaveLength(0);
    expect(opsOf(server, "options.list")).toHaveLength(0);
  });
});

describe("connecting Slack", () => {
  it("offers the handle made from the bot's name and connects with it", async () => {
    const server = createServer({});
    const user = userEvent.setup();
    mount(server, { ...EDITABLE, botName: "  My Triage Bot!! " });

    await sectionLoaded();
    expect(handleInput().value).toBe("my-triage-bot");
    expect(screen.queryByText("Connected")).toBeNull();
    await user.click(buttonNamed("Connect"));

    await screen.findByText("Connected");
    expect(opsOf(server, "channels.update")).toEqual([
      {
        op: "channels.update",
        write: {
          ...BOT,
          provider: "slack",
          installKey: "T1",
          enabled: true,
          handle: "my-triage-bot",
        },
      },
    ]);
    expect(buttonNamed("Disconnect")).not.toBeNull();
  });

  it("connects with the handle the person typed, without a leading @", async () => {
    const server = createServer({});
    const user = userEvent.setup();
    mount(server, EDITABLE);

    await sectionLoaded();
    await user.clear(handleInput());
    await user.type(handleInput(), "@on-call");
    await user.click(buttonNamed("Connect"));

    await screen.findByText("Connected");
    expect(opsOf(server, "channels.update")[0]).toMatchObject({
      write: { enabled: true, handle: "on-call" },
    });
  });

  it("connects with an uppercase handle as its lowercase form", async () => {
    const server = createServer({});
    const user = userEvent.setup();
    mount(server, EDITABLE);

    await sectionLoaded();
    await user.clear(handleInput());
    await user.type(handleInput(), "  @Night-Watch ");
    await user.click(buttonNamed("Connect"));

    await screen.findByText("Connected");
    expect(opsOf(server, "channels.update")[0]).toMatchObject({
      write: { enabled: true, handle: "night-watch" },
    });
  });

  it("keeps Connect off while the handle is empty or not one Slack takes", async () => {
    const server = createServer({});
    const user = userEvent.setup();
    mount(server, { ...EDITABLE, botName: "!!!" });

    await sectionLoaded();
    expect(handleInput().value).toBe("");
    expect(buttonNamed("Connect").disabled).toBe(true);
    await user.type(handleInput(), "has space");
    expect(buttonNamed("Connect").disabled).toBe(true);
    expect(handleInput().getAttribute("aria-invalid")).toBe("true");

    expect(opsOf(server, "channels.update")).toHaveLength(0);
  });

  it("disconnects at once, retiring the handle", async () => {
    const server = createServer({ channels: [ENABLED_SLACK] });
    const user = userEvent.setup();
    mount(server, EDITABLE);

    await user.click(await screen.findByRole("button", { name: "Disconnect" }));

    await screen.findByRole("button", { name: "Connect" });
    expect(opsOf(server, "channels.update")).toEqual([
      {
        op: "channels.update",
        write: {
          ...BOT,
          provider: "slack",
          installKey: "T1",
          enabled: false,
          handle: null,
        },
      },
    ]);
    expect(screen.queryByText("Connected")).toBeNull();
  });

  it.each([
    ["paid_plan_required", "A paid Slack plan is required."],
    [
      "admin_usergroups_required",
      "Ask a Slack admin to allow managing user groups.",
    ],
  ] as const)("says why Slack refused with %s", async (code, line) => {
    const server = createServer({
      channelUpdateFailure: { kind: "channel_refused", code },
    });
    const user = userEvent.setup();
    mount(server, EDITABLE);

    await sectionLoaded();
    await user.click(buttonNamed("Connect"));

    await screen.findByText(line);
    expect(screen.queryByText("Connected")).toBeNull();
    expect(handleInput().getAttribute("aria-invalid")).toBe("false");
    expect(screen.queryByText("That handle is taken in Slack.")).toBeNull();
  });

  it("marks a taken handle on its own field, keeps it editable, and clears the mark when it changes", async () => {
    const server = createServer({
      channelUpdateFailure: { kind: "channel_refused", code: "handle_taken" },
    });
    const user = userEvent.setup();
    mount(server, EDITABLE);

    await sectionLoaded();
    await user.click(buttonNamed("Connect"));

    await screen.findByText("That handle is taken in Slack.");
    expect(handleInput().getAttribute("aria-invalid")).toBe("true");
    expect(handleInput().disabled).toBe(false);
    expect(screen.queryByText("Couldn't connect. Try again.")).toBeNull();
    await user.type(handleInput(), "2");
    expect(screen.queryByText("That handle is taken in Slack.")).toBeNull();
    expect(handleInput().value).toBe("triage-bot2");
  });

  it("says the connect failed when the call fails for any other reason", async () => {
    const server = createServer({
      channelUpdateFailure: { kind: "unavailable" },
    });
    const user = userEvent.setup();
    mount(server, EDITABLE);

    await sectionLoaded();
    await user.click(buttonNamed("Connect"));

    await screen.findByText("Couldn't connect. Try again.");
    expect(screen.queryByText("Connected")).toBeNull();
    expect(screen.queryByText("Couldn't disconnect. Try again.")).toBeNull();
  });

  it("says the disconnect failed, and stays connected", async () => {
    const server = createServer({
      channels: [ENABLED_SLACK],
      channelUpdateFailure: { kind: "unavailable" },
    });
    const user = userEvent.setup();
    mount(server, EDITABLE);

    await sectionLoaded();
    await user.click(buttonNamed("Disconnect"));

    await screen.findByText("Couldn't disconnect. Try again.");
    expect(screen.getByText("Connected")).not.toBeNull();
    expect(screen.queryByText("Couldn't connect. Try again.")).toBeNull();
  });

  it("locks Connect and the handle while Save runs or when the person cannot edit", async () => {
    for (const lock of [
      { ...EDITABLE, canEdit: false },
      { ...EDITABLE, saving: true },
    ]) {
      const server = createServer({});
      mount(server, lock);

      await sectionLoaded();
      expect(buttonNamed("Connect").disabled).toBe(true);
      expect(handleInput().disabled).toBe(true);
      cleanup();
    }
  });
});

describe("a connected bot's channels", () => {
  const enabled = {
    channels: [ENABLED_SLACK],
    bindings: [MENTION_ONLY, BUSY],
  };

  it("shows each binding as a row with what starts the bot, naming a channel by its id when the install's list does not", async () => {
    mount(createServer(enabled), EDITABLE);

    const group = await screen.findByRole("group", { name: "Channels" });
    await within(group).findByText("general");
    expect(within(group).getByText("C9")).not.toBeNull();
    expect(checkboxes("Mention").map(isChecked)).toEqual([true, false]);
    expect(checkboxes("Every message").map(isChecked)).toEqual([false, true]);
    expect(checkboxes("Emoji").map(isChecked)).toEqual([false, true]);
    expect(inputNamed("Emoji").value).toBe("eyes");
    expect(handleInput().value).toBe("triage-bot");
    expect(pendingFields()).toBe("");
  });

  it("adds a channel from the install's list, leaving out the ones already bound, and creates it on Save with the thread reply always included", async () => {
    const server = createServer(enabled);
    const user = userEvent.setup();
    mount(server, EDITABLE);

    await screen.findByText("general");
    await user.click(buttonNamed("Add channel"));
    expect(screen.queryByRole("option", { name: /general/ })).toBeNull();
    await user.click(await screen.findByRole("option", { name: /random/ }));

    expect(checkboxes("Mention")).toHaveLength(3);
    expect(isChecked(nth(checkboxes("Mention"), 2))).toBe(true);
    expect(pendingFields()).toBe("Channels");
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
    expect(
      create.op === "bindings.create" ? create.binding.triggers : null,
    ).toEqual([
      { kind: "thread_reply", parameters: {} },
      { kind: "mention", parameters: {} },
    ]);
    await waitFor(() => {
      expect(opsOf(server, "bindings.list")).toHaveLength(2);
    });
    await waitFor(() => {
      expect(pendingFields()).toBe("");
    });
    expect(checkboxes("Mention")).toHaveLength(3);
  });

  it("updates a changed binding with the version it read, writing the reaction without its colons and keeping the thread reply", async () => {
    const server = createServer(enabled);
    const user = userEvent.setup();
    mount(server, EDITABLE);

    await screen.findByText("general");
    const mention = nth(checkboxes("Mention"), 0);
    const everyMessage = nth(checkboxes("Every message"), 0);
    const emoji = nth(checkboxes("Emoji"), 0);
    await user.click(mention);
    await user.click(everyMessage);
    await user.click(emoji);
    await user.type(
      nth(screen.getAllByRole("textbox", { name: "Emoji" }), 0),
      ":tada:",
    );
    expect(pendingFields()).toBe("Channels");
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

    await screen.findByText("C9");
    await user.click(nth(checkboxes("Every message"), 1));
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

    await screen.findByText("general");
    const mention = nth(checkboxes("Mention"), 0);
    await user.click(mention);
    expect(pendingFields()).toBe("Channels");
    await user.click(mention);

    expect(pendingFields()).toBe("");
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

    await screen.findByText("general");
    await user.click(nth(screen.getAllByRole("button", { name: "Remove" }), 0));

    expect(screen.queryByText("general")).toBeNull();
    expect(opsOf(server, "bindings.remove")).toHaveLength(0);
    expect(pendingFields()).toBe("Channels");
    await user.click(buttonNamed("Save"));

    await waitFor(() => {
      expect(opsOf(server, "bindings.remove")).toEqual([
        { op: "bindings.remove", query: { ...BOT, bindingId: "b1" } },
      ]);
    });
    await waitFor(() => {
      expect(screen.queryByText("general")).toBeNull();
      expect(pendingFields()).toBe("");
    });
  });

  it("blocks Save while a reaction has no usable name, or a binding no trigger", async () => {
    const server = createServer(enabled);
    const user = userEvent.setup();
    mount(server, EDITABLE);

    await screen.findByText("general");
    expect(buttonNamed("Save").disabled).toBe(false);
    await user.click(nth(checkboxes("Emoji"), 0));
    expect(buttonNamed("Save").disabled).toBe(true);
    const name = nth(screen.getAllByRole("textbox", { name: "Emoji" }), 0);
    await user.type(name, "two words");
    expect(buttonNamed("Save").disabled).toBe(true);
    expect(name.getAttribute("aria-invalid")).toBe("true");
    await user.clear(name);
    await user.type(name, ":eyes:");
    expect(buttonNamed("Save").disabled).toBe(false);

    await user.click(nth(checkboxes("Emoji"), 0));
    await user.click(nth(checkboxes("Mention"), 0));
    expect(buttonNamed("Save").disabled).toBe(true);
    await user.click(nth(checkboxes("Every message"), 0));
    expect(buttonNamed("Save").disabled).toBe(false);
  });

  it("renames the handle on Save, and blocks Save for a handle Slack cannot take", async () => {
    const server = createServer(enabled);
    const user = userEvent.setup();
    mount(server, EDITABLE);

    await screen.findByText("general");
    await user.clear(handleInput());
    await user.type(handleInput(), "has space");
    expect(buttonNamed("Save").disabled).toBe(true);
    expect(pendingFields()).toBe("");
    await user.clear(handleInput());
    await user.type(handleInput(), "@night-watch");
    expect(pendingFields()).toBe("Handle");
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

  it("locks every control while the person cannot edit", async () => {
    mount(createServer(enabled), { ...EDITABLE, canEdit: false });

    await screen.findByText("general");

    expect(buttonNamed("Add channel").disabled).toBe(true);
    expect(buttonNamed("Disconnect").disabled).toBe(true);
    for (const box of checkboxes("Mention")) {
      expect(box.hasAttribute("disabled")).toBe(true);
    }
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
  /** How many times each of the bot's other reads has been asked in all. */
  readonly reads: number;
  readonly shows: string;
}

const CONNECT_CASES: ReadonlyArray<ConnectCase> = [
  { name: "lands", failure: null, reads: 2, shows: "Connected" },
  {
    name: "fails with an outage",
    failure: { kind: "unavailable" },
    reads: 2,
    shows: "Couldn't connect. Try again.",
  },
  {
    name: "is refused",
    failure: { kind: "channel_refused", code: "paid_plan_required" },
    reads: 1,
    shows: "A paid Slack plan is required.",
  },
];

describe("the reads of a bot after a Connect", () => {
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
    await user.click(buttonNamed("Connect"));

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
    "has asked the bindings and the audience $reads time(s) in all once a Connect that $name has settled",
    async ({ failure, reads, shows }) => {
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
      await user.click(buttonNamed("Connect"));

      await screen.findByText(shows);
      await waitFor(() => {
        expect(view.queryClient.isMutating()).toBe(0);
        expect(view.queryClient.isFetching()).toBe(0);
      });
      expect(opsOf(server, "bindings.list")).toHaveLength(reads);
      expect(opsOf(server, "audience.get")).toHaveLength(reads);
    },
  );
});
