import { act, screen, waitFor, within } from "@testing-library/react";
import { type UserEvent } from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import {
  BOT,
  DISABLED_SLACK,
  EDITABLE,
  ENABLED_SLACK,
  MENTION_ONLY,
  binding,
  buttonNamed,
  buttonOf,
  checkboxes,
  createServer,
  isChecked,
  mount,
  opsOf,
  pendingFields,
  signIn,
} from "@/components/task-bots/bot-channels/__tests__/bot-channels-test-fixtures";
import {
  FAST_WAIT,
  setupUser,
  saveResult,
  loadedSection,
  ruleCheckbox,
  ruleTextbox,
  slackSwitch,
  slackSwitchReady,
  addChannelNamed,
  openSlackService,
  openSlackRule,
  openHandleEditor,
} from "./bot-channels-draft-support";
import { setupBotChannelsHooks } from "./bot-channels-support";

setupBotChannelsHooks();

const REACTIONS = binding("b3", "channel:C1", [
  { kind: "thread_reply", parameters: {} },
  { kind: "reaction", parameters: { emoji: "eyes", skin: 2 } },
  { kind: "reaction", parameters: { emoji: "bug" } },
]);

describe("a binding's stored triggers", () => {
  it("keeps every stored reaction, and its parameters, when another trigger is added", async () => {
    const server = createServer({
      channels: [ENABLED_SLACK],
      bindings: [REACTIONS],
    });
    const user = setupUser();
    mount(server, EDITABLE);

    const rule = await openSlackRule(user, "#general");
    await user.click(ruleCheckbox(rule, "Mention"));
    await user.click(buttonNamed("Save"));

    await waitFor(() => {
      expect(opsOf(server, "bindings.update")).toEqual([
        {
          op: "bindings.update",
          binding: {
            ...REACTIONS,
            triggers: [
              { kind: "thread_reply", parameters: {} },
              { kind: "mention", parameters: {} },
              { kind: "reaction", parameters: { emoji: "eyes", skin: 2 } },
              { kind: "reaction", parameters: { emoji: "bug" } },
            ],
          },
        },
      ]);
    }, FAST_WAIT);
  });

  it("renames only the first reaction when the Emoji field changes", async () => {
    const server = createServer({
      channels: [ENABLED_SLACK],
      bindings: [REACTIONS],
    });
    const user = setupUser();
    mount(server, EDITABLE);

    const rule = await openSlackRule(user, "#general");
    const emoji = ruleTextbox(rule, "Emoji");
    expect(emoji.value).toBe("eyes");
    await user.clear(emoji);
    await user.type(emoji, ":tada:");
    await user.click(buttonNamed("Save"));

    await waitFor(() => {
      expect(opsOf(server, "bindings.update")).toEqual([
        {
          op: "bindings.update",
          binding: {
            ...REACTIONS,
            triggers: [
              { kind: "thread_reply", parameters: {} },
              { kind: "reaction", parameters: { emoji: "tada", skin: 2 } },
              { kind: "reaction", parameters: { emoji: "bug" } },
            ],
          },
        },
      ]);
    }, FAST_WAIT);
  });
});

describe("the bound-channel list's read", () => {
  it("draws no rows and no Add channel while the stored rows are unknown", async () => {
    const gate = Promise.withResolvers<void>();
    const server = createServer({
      channels: [ENABLED_SLACK],
      bindings: [MENTION_ONLY],
      bindingsGate: gate.promise,
    });
    const user = setupUser();
    mount(server, EDITABLE);

    const region = await loadedSection();

    expect(screen.getByText("list pending")).not.toBeNull();
    expect(region).not.toBeNull();
    const service = await openSlackService(user);
    expect(
      within(service).queryByRole("button", { name: "Add channel" }),
    ).toBeNull();
    expect(
      within(service).queryByRole("button", { name: /Starts on for/ }),
    ).toBeNull();
    expect(pendingFields()).toBe("");
    gate.resolve();
    await openSlackRule(user, "#general");
    expect(
      buttonOf(
        within(await openSlackService(user)).getByRole("button", {
          name: "Add channel",
        }),
      ).disabled,
    ).toBe(false);
  });

  it("says an outage under Channels and reads the rows again on Retry", async () => {
    const server = createServer({
      channels: [ENABLED_SLACK],
      bindings: [MENTION_ONLY],
      bindingsFailure: { kind: "unavailable" },
    });
    const user = setupUser();
    mount(server, EDITABLE);

    await screen.findByText("list outage", {}, FAST_WAIT);
    const service = await openSlackService(user);
    expect(within(service).getByText("Couldn't load Channels.")).not.toBeNull();
    expect(
      within(service).queryByRole("button", { name: "Add channel" }),
    ).toBeNull();
    expect(pendingFields()).toBe("");
    server.state.bindingsFailure = null;
    await user.click(within(service).getByRole("button", { name: "Retry" }));

    await openSlackRule(user, "#general");
    expect(opsOf(server, "bindings.list")).toHaveLength(4);
    expect(within(service).queryByText("Couldn't load Channels.")).toBeNull();
  });

  it("shows the list's spinner in place of Retry while a first read is asked again", async () => {
    const server = createServer({
      channels: [ENABLED_SLACK],
      bindings: [MENTION_ONLY],
      bindingsFailure: { kind: "unavailable" },
    });
    const user = setupUser();
    mount(server, EDITABLE);

    await screen.findByText("list outage", {}, FAST_WAIT);
    const gate = Promise.withResolvers<void>();
    server.state.bindingsFailure = null;
    server.state.bindingsGate = gate.promise;
    const service = await openSlackService(user);
    await user.click(within(service).getByRole("button", { name: "Retry" }));

    await screen.findByText("list pending", {}, FAST_WAIT);
    expect(within(service).queryByRole("button", { name: "Retry" })).toBeNull();
    expect(within(service).queryByText("Couldn't load Channels.")).toBeNull();
    gate.resolve();
    await openSlackRule(user, "#general");
    expect(within(service).queryByRole("button", { name: "Retry" })).toBeNull();
  });

  it("holds Retry while rows it already had are read again after a failure", async () => {
    const server = createServer({
      channels: [ENABLED_SLACK],
      bindings: [MENTION_ONLY],
    });
    const user = setupUser();
    const view = mount(server, EDITABLE);

    await openSlackRule(user, "#general");
    server.state.bindingsFailure = { kind: "unavailable" };
    await act(async () => {
      await view.queryClient.invalidateQueries({
        queryKey: ["bot-connector-settings", "bindings"],
      });
    });
    await screen.findByText("list outage", {}, FAST_WAIT);
    const gate = Promise.withResolvers<void>();
    server.state.bindingsFailure = null;
    server.state.bindingsGate = gate.promise;
    const service = await openSlackService(user);
    await user.click(within(service).getByRole("button", { name: "Retry" }));

    await waitFor(() => {
      expect(
        buttonOf(within(service).getByRole("button", { name: "Retry" }))
          .disabled,
      ).toBe(true);
    }, FAST_WAIT);
    gate.resolve();
    await screen.findByText("list ready", {}, FAST_WAIT);
    expect(within(service).queryByRole("button", { name: "Retry" })).toBeNull();
    await openSlackRule(user, "#general");
  });

  it.each([
    ["forbidden", { kind: "forbidden" }],
    ["not found", { kind: "not_found" }],
  ] as const)(
    "draws no channel list when the person's bindings are refused as %s, and Save still renames the handle",
    async (_name, failure) => {
      const server = createServer({
        channels: [ENABLED_SLACK],
        bindings: [MENTION_ONLY],
        bindingsFailure: failure,
      });
      const user = setupUser();
      mount(server, EDITABLE);

      await screen.findByText("list refused", {}, FAST_WAIT);

      const service = await openSlackService(user);
      expect(
        within(service).queryByRole("button", { name: /Starts on for/ }),
      ).toBeNull();
      expect(within(service).queryByText("Couldn't load Channels.")).toBeNull();
      const handle = await openHandleEditor(user);
      await user.clear(handle);
      await user.type(handle, "other-name{Enter}");
      expect(pendingFields()).toBe("Handle");
    },
  );
});

describe("a draft belongs to its bot and viewer", () => {
  const enabled = { channels: [ENABLED_SLACK], bindings: [MENTION_ONLY] };

  async function draftEdits(user: UserEvent): Promise<void> {
    await openSlackRule(user, "#general");
    const handle = await openHandleEditor(user);
    await user.clear(handle);
    await user.type(handle, "renamed{Enter}");
    await addChannelNamed(user, /random/);
    expect(pendingFields()).toBe("Handle,Channels");
  }

  async function expectNoDraft(user: UserEvent): Promise<void> {
    await openSlackRule(user, "#general");
    const handle = await openHandleEditor(user);
    expect(handle.value).toBe("triage-bot");
    await openSlackRule(user, "#general");
    expect(checkboxes("Mention")).toHaveLength(1);
    expect(pendingFields()).toBe("");
  }

  it("starts another bot clean, and does not bring the first bot's edits back", async () => {
    const server = createServer({
      ...enabled,
      bindings: [
        MENTION_ONLY,
        { ...MENTION_ONLY, id: "binding-for-chat-2", botChatId: "chat-2" },
      ],
    });
    const user = setupUser();
    const view = mount(server, EDITABLE);
    await draftEdits(user);

    view.rerender(
      { ...EDITABLE, bot: { ...BOT, botChatId: "chat-2" } },
      server,
    );
    await expectNoDraft(user);
    view.rerender(EDITABLE, server);

    await expectNoDraft(user);
  });

  it("starts another signed-in account clean, and does not bring the first account's edits back", async () => {
    const server = createServer(enabled);
    const user = setupUser();
    mount(server, EDITABLE);
    await draftEdits(user);

    signIn("user-2");
    await expectNoDraft(user);
    signIn("user-1");

    await expectNoDraft(user);
  });

  it("reads each client's answers apart, even for the same bot and account", async () => {
    const first = createServer({ channels: [DISABLED_SLACK] });
    const second = createServer({
      channels: [ENABLED_SLACK],
      bindings: [MENTION_ONLY],
    });
    const user = setupUser();
    const view = mount(first, EDITABLE);

    const firstService = await openSlackService(user);
    expect(isChecked(slackSwitch())).toBe(false);
    await user.click(
      within(firstService).getByRole("button", { name: "Close Slack" }),
    );
    view.rerender(EDITABLE, second);

    await openSlackRule(user, "#general");
    const secondService = await openSlackService(user);
    expect(opsOf(second, "channels.list")).toHaveLength(1);
    expect(isChecked(slackSwitch())).toBe(true);
    await user.click(
      within(secondService).getByRole("button", { name: "Close Slack" }),
    );
    view.rerender(EDITABLE, first);
    await openSlackService(user);
    await waitFor(() => {
      expect(isChecked(slackSwitch())).toBe(false);
    }, FAST_WAIT);
    expect(
      screen.queryByRole("group", { name: "Starts on for #general" }),
    ).toBeNull();
  });
});

describe("a taken handle", () => {
  it("is marked on a rename Save sent, while the field shows that handle, and clears once the person types another", async () => {
    const server = createServer({
      channels: [ENABLED_SLACK],
      channelUpdateFailure: { kind: "channel_refused", code: "handle_taken" },
    });
    const user = setupUser();
    mount(server, EDITABLE);

    await loadedSection();
    let handle = await openHandleEditor(user);
    await user.clear(handle);
    await user.type(handle, "taken-name");
    await user.click(buttonNamed("Save"));

    await waitFor(() => expect(saveResult()).toBe("Handle:false"), FAST_WAIT);
    expect(saveResult()).toBe("Handle:false");
    handle = await openHandleEditor(user);
    expect(handle.value).toBe("taken-name");
    expect(handle.getAttribute("aria-invalid")).toBe("true");
    await user.type(handle, "2");
    expect(document.activeElement).toBe(handle);
    expect(screen.queryByText("That handle is taken in Slack.")).toBeNull();
    expect(handle.value).toBe("taken-name2");
  });

  it("replaces a stored refusal with validation on edit, then switches Slack on for a valid handle", async () => {
    const server = createServer({
      channels: [{ ...DISABLED_SLACK, refusal: "handle_taken" }],
    });
    const user = setupUser();
    mount(server, EDITABLE);

    await loadedSection();
    let handle = await openHandleEditor(user);
    const service = await openSlackService(user);

    expect(
      within(service).getByText("That handle is taken in Slack."),
    ).not.toBeNull();
    expect(handle.value).toBe("triage-bot");
    await user.type(handle, "2");
    expect(
      within(service).queryByText("That handle is taken in Slack."),
    ).toBeNull();

    handle = await openHandleEditor(user);
    await user.clear(handle);
    await user.type(handle, "has space");
    expect(document.activeElement).toBe(handle);
    expect(handle.value).toBe("has space");
    const hint = within(service).getByText(/^Start with a letter or number/);
    expect(handle.getAttribute("aria-describedby")).toBe(hint.id);
    expect(handle.getAttribute("aria-invalid")).toBe("true");
    expect(slackSwitch().hasAttribute("disabled")).toBe(false);

    handle = await openHandleEditor(user);
    await user.clear(handle);
    await user.type(handle, "clean-handle");

    expect(document.activeElement).toBe(handle);
    expect(handle.value).toBe("clean-handle");
    expect(handle.getAttribute("aria-invalid")).toBe("false");
    expect(slackSwitch().hasAttribute("disabled")).toBe(false);
    expect(pendingFields()).toBe("");
    await user.click(slackSwitch());
    expect(pendingFields()).toBe("Channels");
    expect(opsOf(server, "channels.update")).toHaveLength(0);
  });

  it("shows why Slack refused the handle when Slack is switched on", async () => {
    const server = createServer({
      channels: [{ ...DISABLED_SLACK, refusal: "handle_taken" }],
    });
    const user = setupUser();
    mount(server, EDITABLE);
    await loadedSection();

    await slackSwitchReady();
    await user.click(slackSwitch());

    expect(
      await screen.findByText("That handle is taken in Slack."),
    ).toBeTruthy();
  });

  it("keeps the open Slack submenu when Slack is switched on beside it", async () => {
    const server = createServer({
      channels: [{ ...DISABLED_SLACK, refusal: "handle_taken" }],
    });
    const user = setupUser();
    mount(server, EDITABLE);
    const service = await openSlackService(user);

    await user.click(slackSwitch());

    expect(pendingFields()).toBe("Channels");
    expect(screen.getByRole("dialog", { name: "Slack" })).toBe(service);
  });

  it("drops a handle Slack cannot take when its menu closes", async () => {
    const server = createServer({
      channels: [{ ...DISABLED_SLACK, refusal: "handle_taken" }],
    });
    const user = setupUser();
    mount(server, EDITABLE);
    const region = await loadedSection();
    await user.click(within(region).getByRole("button", { name: "Slack" }));
    const service = await screen.findByRole(
      "dialog",
      { name: "Slack" },
      FAST_WAIT,
    );
    const handle = await openHandleEditor(user);
    await user.clear(handle);
    await user.type(handle, "not valid");
    expect(document.activeElement).toBe(handle);
    expect(handle.getAttribute("aria-invalid")).toBe("true");

    await user.click(
      within(service).getByRole("button", { name: "Close Slack" }),
    );
    expect(screen.queryByRole("dialog", { name: "Slack" })).toBeNull();
    await user.click(within(region).getByRole("button", { name: "Slack" }));
    const reopened = await screen.findByRole(
      "dialog",
      { name: "Slack" },
      FAST_WAIT,
    );

    expect(within(reopened).queryByDisplayValue("not valid")).toBeNull();
    expect(pendingFields()).toBe("");
  });
});
