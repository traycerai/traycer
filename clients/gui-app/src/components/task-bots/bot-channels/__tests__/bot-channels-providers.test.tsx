import { act, screen, waitFor, within } from "@testing-library/react";
import userEvent, { type UserEvent } from "@testing-library/user-event";

const EMPTY_HINT = "Enter a handle like triage-bot.";
const RULES_HINT =
  "Start with a letter or number. Use only letters, numbers, dots, underscores and hyphens.";
import { afterEach, describe, expect, it } from "vitest";
import { setPhoneLayoutOnly } from "@/lib/mobile-app";
import {
  isChecked,
  BOT,
  DISABLED_SLACK,
  ENABLED_SLACK,
  NOT_CONNECTED_SLACK,
  createServer,
  opsOf,
  mount,
  EDITABLE,
  sectionLoaded,
  buttonNamed,
  connectRequests,
  handleInput,
  pendingFields,
} from "@/components/task-bots/bot-channels/__tests__/bot-channels-test-fixtures";
import { setupBotChannelsHooks } from "./bot-channels-support";

setupBotChannelsHooks();

/** The person comes back to the window, which reads the channel list again. */
function returnToWindow(): void {
  act(() => {
    window.dispatchEvent(new Event("focus"));
  });
}

describe("Channels section visibility", () => {
  it("draws nothing when neither Slack nor Telegram is offered, and reads only Telegram, the channel list, the Slack, Teams, Linear and Jira apps, the Discord servers and trigger choices", async () => {
    const server = createServer({ channels: [] });
    mount(server, EDITABLE);

    await screen.findByText("channels loaded");

    expect(screen.queryByRole("region")).toBeNull();
    expect(server.requests.map((request) => request.op)).toEqual([
      "linear-app.get",
      "telegram.get",
      "descriptors.list",
      "channels.list",
      "slack-app.get",
      "jira-app.get",
      "teams-app.get",
      "discord.servers",
      "mentions.list",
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

    const region = await sectionLoaded();
    expect(
      within(region).getByRole("button", { name: "Add to Slack" }),
    ).not.toBeNull();
    expect(screen.queryByText("Couldn't load Channels.")).toBeNull();
  });

  it("asks to connect Slack from a bot whose environment has none, and reads no rules or options", async () => {
    const server = createServer({ channels: [NOT_CONNECTED_SLACK] });
    const user = userEvent.setup();
    mount(server, EDITABLE);

    const region = await sectionLoaded();
    await user.click(
      within(region).getByRole("button", { name: "Add to Slack" }),
    );

    expect(connectRequests).toEqual(["slack"]);
    expect(opsOf(server, "bindings.list")).toHaveLength(0);
    expect(opsOf(server, "options.list")).toHaveLength(0);
    expect(opsOf(server, "channels.update")).toEqual([]);
  });
});

describe("multiple channel providers", () => {
  it("turns Telegram off at once with the minimal install write", async () => {
    const server = createServer({
      channels: [
        {
          provider: "telegram",
          state: "connected",
          installKey: "TG1",
          enabled: true,
          handle: "triage_bot",
        },
      ],
    });
    const user = userEvent.setup();
    const region = (mount(server, EDITABLE), await sectionLoaded());

    await user.click(
      await within(region).findByRole("switch", { name: "Telegram" }),
    );
    await waitFor(() =>
      expect(opsOf(server, "channels.update")).toHaveLength(1),
    );
    expect(opsOf(server, "channels.update")).toEqual([
      {
        op: "channels.update",
        write: {
          ...BOT,
          provider: "telegram",
          installKey: "TG1",
          enabled: false,
        },
      },
    ]);
  });
});

function saveResult(): string {
  return screen.getByRole("status", { name: "Save result" }).textContent;
}

async function openSlack(user: UserEvent): Promise<HTMLElement> {
  const open = screen.queryByRole("dialog", { name: "Slack" });
  if (open !== null) return open;
  await user.click(
    within(screen.getByRole("region", { name: "Channels" })).getByRole(
      "button",
      { name: "Slack" },
    ),
  );
  return screen.findByRole("dialog", { name: "Slack" });
}

async function editHandle(user: UserEvent, text: string): Promise<void> {
  const slack = await openSlack(user);
  const edit = within(slack).queryByRole("button", { name: "Edit handle" });
  if (edit !== null) await user.click(edit);
  await user.clear(handleInput());
  await user.type(handleInput(), text);
}

function slackSwitch(): HTMLElement {
  return screen.getByRole("switch", { name: "Slack" });
}

async function addSlackAndSave(user: UserEvent): Promise<void> {
  await user.click(slackSwitch());
  await user.click(buttonNamed("Save"));
}

describe("Slack without a user group", () => {
  afterEach(() => setPhoneLayoutOnly(false));

  it.each([
    {
      refusal: "admin_usergroups_required",
      handle: "scout",
      guidance:
        "A Slack admin can allow user groups in Workspace settings, under Roles & permissions.",
      phone: false,
    },
    {
      refusal: "paid_plan_required",
      handle: "launch-notes",
      guidance: "It needs a paid Slack plan.",
      phone: true,
    },
  ] as const)(
    "copies the saved handle through Traycer for $refusal until Slack accepts it",
    async ({ refusal, handle, guidance, phone }) => {
      setPhoneLayoutOnly(phone);
      const accepted = { ...ENABLED_SLACK, handle };
      const server = createServer({
        channels: [{ ...accepted, groupId: null, refusal }],
      });
      const user = userEvent.setup();
      const { queryClient } = mount(server, EDITABLE);
      await sectionLoaded();

      const address = `@Traycer ${handle}`;
      expect(screen.getByText(address)).not.toBeNull();
      await user.click(buttonNamed(`Copy ${address}`));
      expect(await navigator.clipboard.readText()).toBe(address);

      const slack = within(await openSlack(user));
      const reason = `Slack didn't allow @${handle}. ${guidance}`;
      expect(
        slack.getByText(reason).classList.contains("text-muted-foreground"),
      ).toBe(true);
      expect(slack.getByText("Type")).not.toBeNull();
      expect(
        slack.getByRole("button", { name: "Edit handle" }).textContent,
      ).toBe(address);
      await navigator.clipboard.writeText("");
      await user.click(slack.getByRole("button", { name: "Copy text" }));
      expect(await navigator.clipboard.readText()).toBe(address);

      server.state.channels = [accepted];
      await act(async () => {
        await queryClient.invalidateQueries({
          queryKey: ["bot-connector-settings", "channels"],
        });
      });
      await waitFor(() => expect(slack.queryByText(reason)).toBeNull());
      expect(slack.queryByText(address)).toBeNull();
      if (phone) expect(handleInput().value).toBe(handle);
      else
        expect(
          slack.getByRole("button", { name: "Edit handle" }).textContent,
        ).toBe(`@${handle}`);
      await user.click(
        slack.getByRole("button", { name: phone ? "Done" : "Close Slack" }),
      );
      expect(screen.getByText(`@${handle}`)).not.toBeNull();
      expect(screen.queryByText(address)).toBeNull();
    },
  );
});

describe("adding Slack", () => {
  it("offers the handle made from the bot's name, and enables Slack only on Save", async () => {
    const server = createServer({});
    const user = userEvent.setup();
    mount(server, { ...EDITABLE, botName: "  My Triage Bot!! " });

    await sectionLoaded();
    const slack = await openSlack(user);
    expect(
      within(slack).getByRole("button", { name: "Edit handle" }).textContent,
    ).toBe("@my-triage-bot");
    await user.keyboard("{Escape}");
    await user.click(slackSwitch());
    // A handle Slack takes leaves nothing to fix, so no menu opens.
    expect(screen.queryByRole("dialog", { name: "Slack" })).toBeNull();
    expect(screen.getByText("@my-triage-bot")).not.toBeNull();
    expect(pendingFields()).toBe("Channels");
    expect(opsOf(server, "channels.update")).toEqual([]);
    await user.click(buttonNamed("Save"));

    await waitFor(() => expect(saveResult()).toBe("Channels:true"));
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
  });

  it.each([
    ["@on-call", "on-call"],
    ["  @Night-Watch ", "night-watch"],
  ] as const)(
    "sends the handle typed as %j in its lowercase form without a leading @",
    async (typed, sent) => {
      const server = createServer({});
      const user = userEvent.setup();
      mount(server, EDITABLE);

      await sectionLoaded();
      await editHandle(user, typed);
      await addSlackAndSave(user);

      await waitFor(() => expect(saveResult()).toBe("Channels:true"));
      expect(opsOf(server, "channels.update")).toMatchObject([
        { write: { enabled: true, handle: sent } },
      ]);
    },
  );

  it("opens the handle field when Slack is switched on with no handle, and leaves it off until the handle is one Slack takes", async () => {
    const server = createServer({});
    const user = userEvent.setup();
    mount(server, { ...EDITABLE, botName: "!!!" });

    await sectionLoaded();
    await user.click(slackSwitch());
    await screen.findByRole("dialog", { name: "Slack" });
    expect(handleInput().value).toBe("");
    const emptyHint = await screen.findByText(EMPTY_HINT, { exact: false });
    expect(handleInput().getAttribute("aria-describedby")).toBe(emptyHint.id);
    await user.type(handleInput(), "has space{Enter}");
    expect(handleInput().getAttribute("aria-invalid")).toBe("true");
    const hint = await screen.findByText(RULES_HINT, { exact: false });
    expect(handleInput().getAttribute("aria-describedby")).toBe(hint.id);
    expect(pendingFields()).toBe("");
    expect(isChecked(slackSwitch())).toBe(false);

    await user.clear(handleInput());
    await user.type(handleInput(), "clean-handle{Enter}");
    expect(screen.queryByText(RULES_HINT, { exact: false })).toBeNull();
    expect(screen.queryByText(EMPTY_HINT, { exact: false })).toBeNull();
    await user.click(slackSwitch());
    expect(opsOf(server, "channels.update")).toHaveLength(0);
    await user.click(buttonNamed("Save"));

    await waitFor(() =>
      expect(opsOf(server, "channels.update")).toMatchObject([
        { write: { enabled: true, handle: "clean-handle" } },
      ]),
    );
  });

  it.each([
    ["paid_plan_required", "A paid Slack plan is required."],
    [
      "admin_usergroups_required",
      "A Slack admin can allow user groups in Workspace settings, under Roles & permissions.",
    ],
  ] as const)("says why Slack refused with %s", async (code, line) => {
    const server = createServer({
      channelUpdateFailure: { kind: "channel_refused", code },
    });
    const user = userEvent.setup();
    mount(server, EDITABLE);

    await sectionLoaded();
    await addSlackAndSave(user);

    await waitFor(() => expect(saveResult()).toBe("Channels:false"));
    await openSlack(user);
    await screen.findByText(line);
    expect(handleInput().getAttribute("aria-invalid")).toBe("false");
    expect(screen.queryByText("That handle is taken in Slack.")).toBeNull();
    expect(pendingFields()).toBe("Channels");
  });

  it("marks a taken handle on its own field, keeps it editable, and clears the mark when it changes", async () => {
    const server = createServer({
      channelUpdateFailure: { kind: "channel_refused", code: "handle_taken" },
    });
    const user = userEvent.setup();
    mount(server, EDITABLE);

    await sectionLoaded();
    await addSlackAndSave(user);

    await waitFor(() => expect(saveResult()).toBe("Channels:false"));
    await openSlack(user);
    await screen.findByText("That handle is taken in Slack.");
    expect(handleInput().getAttribute("aria-invalid")).toBe("true");
    expect(handleInput().disabled).toBe(false);
    await user.type(handleInput(), "2");
    expect(screen.queryByText("That handle is taken in Slack.")).toBeNull();
    expect(handleInput().value).toBe("triage-bot2");
  });

  it("drops a refusal when another Slack install replaces the refused one, and sends nothing until the stale edit is discarded", async () => {
    const server = createServer({
      channelUpdateFailure: { kind: "channel_refused", code: "handle_taken" },
    });
    const user = userEvent.setup();
    const { queryClient } = mount(server, EDITABLE);
    await sectionLoaded();
    await addSlackAndSave(user);
    await waitFor(() => expect(saveResult()).toBe("Channels:false"));
    await openSlack(user);
    await screen.findByText("That handle is taken in Slack.");

    server.state.channels = [{ ...DISABLED_SLACK, installKey: "T2" }];
    await act(async () => {
      await queryClient.invalidateQueries({
        queryKey: ["bot-connector-settings", "channels"],
      });
    });
    await screen.findByText(/Connection changed/);
    expect(buttonNamed("Save").disabled).toBe(true);
    expect(opsOf(server, "channels.update")).toHaveLength(1);

    await user.click(buttonNamed("Discard unavailable edits"));
    await waitFor(() => expect(buttonNamed("Save").disabled).toBe(false));
    expect(pendingFields()).toBe("");
    await openSlack(user);
    expect(screen.queryByText("That handle is taken in Slack.")).toBeNull();
    expect(
      within(await openSlack(user)).getByRole("button", {
        name: "Edit handle",
      }).textContent,
    ).toBe("@triage-bot");

    server.state.channelUpdateFailure = null;
    await addSlackAndSave(user);
    await waitFor(() => expect(saveResult()).toBe("Channels:true"));
    expect(opsOf(server, "channels.update")).toMatchObject([
      { write: { installKey: "T1", handle: "triage-bot" } },
      { write: { installKey: "T2", handle: "triage-bot" } },
    ]);
  });

  it("holds Save through a failed write's readback, then asks to discard the edit once another install shows", async () => {
    const server = createServer({
      channelUpdateFailure: { kind: "unavailable" },
    });
    const user = userEvent.setup();
    const { queryClient } = mount(server, EDITABLE);
    await sectionLoaded();
    await editHandle(user, "triage-bot2");
    await user.click(slackSwitch());
    await waitFor(() => expect(queryClient.isFetching()).toBe(0));

    const readback = Promise.withResolvers<void>();
    server.state.bindingsGate = readback.promise;
    server.state.channels = [{ ...DISABLED_SLACK, installKey: "T2" }];
    await user.click(buttonNamed("Save"));
    await waitFor(() =>
      expect(opsOf(server, "channels.update")).toHaveLength(1),
    );
    expect(buttonNamed("Save").disabled).toBe(true);

    readback.resolve();
    await waitFor(() => expect(saveResult()).toBe("Channels:false"));
    await screen.findByText(/Connection changed/);
    expect(buttonNamed("Save").disabled).toBe(true);
    await user.click(buttonNamed("Discard unavailable edits"));
    await waitFor(() => expect(buttonNamed("Save").disabled).toBe(false));
    expect(opsOf(server, "channels.update")).toMatchObject([
      { write: { installKey: "T1", handle: "triage-bot2" } },
    ]);
  });

  it.each(["edit", "install change"] as const)(
    "keeps a refused Slack rename through a reread on window focus, then clears it on %s",
    async (change) => {
      const server = createServer({
        channels: [
          ENABLED_SLACK,
          { provider: "telegram", state: "not_connected" },
        ],
        channelUpdateFailure: {
          kind: "channel_refused",
          code: "handle_taken",
        },
      });
      const user = userEvent.setup();
      const { queryClient } = mount(server, EDITABLE);
      await sectionLoaded();
      await editHandle(user, "new-handle");
      await user.click(buttonNamed("Save"));
      await waitFor(() => expect(saveResult()).toBe("Handle:false"));
      await openSlack(user);
      await screen.findByText("That handle is taken in Slack.");
      await user.click(buttonNamed("Close Slack"));
      const readsBeforeFocus = opsOf(server, "channels.list").length;

      returnToWindow();
      await waitFor(() =>
        expect(opsOf(server, "channels.list").length).toBeGreaterThan(
          readsBeforeFocus,
        ),
      );
      await openSlack(user);
      expect(screen.getByText("That handle is taken in Slack.")).not.toBeNull();
      expect(handleInput().getAttribute("aria-invalid")).toBe("true");

      if (change === "edit") {
        await user.type(handleInput(), "2");
        await waitFor(() =>
          expect(
            screen.queryByText("That handle is taken in Slack."),
          ).toBeNull(),
        );
        expect(handleInput().getAttribute("aria-invalid")).toBe("false");
      } else {
        server.state.channels = [
          { ...ENABLED_SLACK, installKey: "T2" },
          { provider: "telegram", state: "not_connected" },
        ];
        await act(async () => {
          await queryClient.invalidateQueries({
            queryKey: ["bot-connector-settings", "channels"],
          });
        });
        await screen.findByText(/Connection changed/);
        await user.click(buttonNamed("Discard unavailable edits"));
        await openSlack(user);
        expect(screen.queryByText("That handle is taken in Slack.")).toBeNull();
      }
    },
  );

  it.each([
    ["paid_plan_required", "A paid Slack plan is required."],
    [
      "admin_usergroups_required",
      "A Slack admin can allow user groups in Workspace settings, under Roles & permissions.",
    ],
  ] as const)(
    "keeps Slack's %s guidance visible through a reread on window focus",
    async (code, guidance) => {
      const server = createServer({
        channels: [
          DISABLED_SLACK,
          { provider: "telegram", state: "not_connected" },
        ],
        channelUpdateFailure: { kind: "channel_refused", code },
      });
      const user = userEvent.setup();
      mount(server, EDITABLE);
      await sectionLoaded();
      await addSlackAndSave(user);
      await waitFor(() => expect(saveResult()).toBe("Channels:false"));
      await openSlack(user);
      await screen.findByText(guidance);
      await user.click(buttonNamed("Close Slack"));
      const readsBeforeFocus = opsOf(server, "channels.list").length;

      returnToWindow();
      await waitFor(() =>
        expect(opsOf(server, "channels.list").length).toBeGreaterThan(
          readsBeforeFocus,
        ),
      );
      await openSlack(user);
      expect(screen.getByText(guidance)).not.toBeNull();
    },
  );

  it("keeps Slack switched on as a draft when the call fails for any other reason", async () => {
    const server = createServer({
      channelUpdateFailure: { kind: "unavailable" },
    });
    const user = userEvent.setup();
    mount(server, EDITABLE);

    await sectionLoaded();
    await addSlackAndSave(user);

    await waitFor(() => expect(saveResult()).toBe("Channels:false"));
    expect(pendingFields()).toBe("Channels");
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("keeps Slack switched off as a draft when the call fails, and sends it again on the next Save", async () => {
    const server = createServer({
      channels: [ENABLED_SLACK],
      channelUpdateFailure: { kind: "unavailable" },
    });
    const user = userEvent.setup();
    mount(server, EDITABLE);

    await sectionLoaded();
    await user.click(slackSwitch());
    expect(opsOf(server, "channels.update")).toEqual([]);
    await user.click(buttonNamed("Save"));

    await waitFor(() => expect(saveResult()).toBe("Channels:false"));
    expect(pendingFields()).toBe("Channels");
    server.state.channelUpdateFailure = null;
    await user.click(buttonNamed("Save"));
    await waitFor(() => expect(saveResult()).toBe("Channels:true"));
    expect(opsOf(server, "channels.update")).toHaveLength(2);
  });

  it("locks the Slack switch and row while Save runs", async () => {
    mount(createServer({}), { ...EDITABLE, saving: true });

    await sectionLoaded();
    expect(slackSwitch().hasAttribute("disabled")).toBe(true);
    expect(buttonNamed("Slack").disabled).toBe(true);
  });

  it.each([
    { who: "a person who cannot edit", canEdit: false, mayChange: undefined },
    {
      who: "a person whose changes the server refuses",
      canEdit: true,
      mayChange: false,
    },
  ])(
    "locks the Slack switch and the handle for $who",
    async ({ canEdit, mayChange }) => {
      const user = userEvent.setup();
      mount(createServer({ mayChange }), { ...EDITABLE, canEdit });

      await sectionLoaded();
      expect(slackSwitch().hasAttribute("disabled")).toBe(true);
      const slack = await openSlack(user);
      expect(
        within(slack).getByRole<HTMLButtonElement>("button", {
          name: "Edit handle",
        }).disabled,
      ).toBe(true);
    },
  );

  it.each([
    { says: "refuses their changes", mayChange: false, offered: ["Slack"] },
    {
      says: "takes their changes",
      mayChange: true,
      offered: ["Slack", "Telegram"],
    },
    {
      says: "doesn't say",
      mayChange: undefined,
      offered: ["Slack", "Telegram"],
    },
  ])(
    "offers $offered where the server $says",
    async ({ mayChange, offered }) => {
      const server = createServer({
        channels: [
          NOT_CONNECTED_SLACK,
          { provider: "telegram", state: "not_connected" },
        ],
        mayChange,
      });
      mount(server, EDITABLE);

      await sectionLoaded();
      // Slack's only opens the Connectors page, which says who can connect it.
      await waitFor(() => {
        expect(
          screen
            .getAllByRole<HTMLButtonElement>("button", { name: /^Add to / })
            .filter((tile) => !tile.disabled)
            .map((tile) => tile.getAttribute("aria-label")),
        ).toEqual(offered.map((service) => `Add to ${service}`));
      });
    },
  );
});
