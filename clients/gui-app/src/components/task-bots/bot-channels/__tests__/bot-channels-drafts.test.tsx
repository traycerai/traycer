import { act, cleanup, screen, waitFor, within } from "@testing-library/react";
import { userEvent, type UserEvent } from "@testing-library/user-event";
import type { QueryClient } from "@tanstack/react-query";
import type { BotConnectorSettingsRequest } from "@traycer-clients/shared/host-client/bot-connector-settings";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  BOT,
  BUSY,
  DISABLED_SLACK,
  EDITABLE,
  ENABLED_SLACK,
  LATER,
  MENTION_ONLY,
  NOT_CONNECTED_SLACK,
  STAMP,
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
  signOut,
  type Server,
} from "@/components/task-bots/bot-channels/__tests__/bot-channels-test-fixtures";

const FAST_WAIT = { interval: 5 };

const LOCKED_BUTTON_NAME = /^(?:Connect Slack|Add channel)$/;

const REACTIONS = binding("b3", "channel:C1", [
  { kind: "thread_reply", parameters: {} },
  { kind: "reaction", parameters: { emoji: "eyes", skin: 2 } },
  { kind: "reaction", parameters: { emoji: "bug" } },
]);

// A missing audience route keeps the unrelated "Who can message" picker
// out of channel-only edits. Audience and access checks use the full server.
function createChannelServer(init: Parameters<typeof createServer>[0]): Server {
  return createServer({ audienceFailure: { kind: "not_found" }, ...init });
}

// Skip hover and paste complete values during setup. Keep individual
// keystrokes where the case checks focus or editing in place.
function setupUser(): UserEvent {
  return userEvent.setup({ delay: null, skipHover: true });
}

function saveResult(): string {
  return screen.getByRole("status", { name: "Save result" }).textContent;
}

async function loadedSection(): Promise<HTMLElement> {
  await screen.findByText("channels loaded", {}, FAST_WAIT);
  return screen.getByRole("region", { name: "Channels" });
}

function ruleCheckbox(rule: HTMLElement, name: string): HTMLElement {
  return within(rule).getByRole("checkbox", { name });
}

function ruleTextbox(rule: HTMLElement, name: string): HTMLInputElement {
  const input = within(rule).getByRole("textbox", { name });
  if (!(input instanceof HTMLInputElement)) {
    throw new Error(`${name} is not an HTMLInputElement`);
  }
  return input;
}

function slackSwitch(): HTMLElement {
  return screen.getByRole("switch", { name: "Slack" });
}

function handleTextbox(service: HTMLElement): HTMLInputElement {
  const input = within(service).getByRole("textbox", { name: "Handle" });
  if (!(input instanceof HTMLInputElement)) {
    throw new Error("Handle is not an HTMLInputElement");
  }
  return input;
}

async function addChannelNamed(user: UserEvent, name: RegExp): Promise<void> {
  if (screen.queryByRole("textbox", { name: "Handle" }) !== null) {
    await user.keyboard("{Escape}");
  }
  const service = await openSlackService(user);
  await user.click(
    within(service).getByRole("button", { name: "Add channel" }),
  );
  const picker = await screen.findByRole(
    "dialog",
    { name: "Add channel" },
    FAST_WAIT,
  );
  await user.click(within(picker).getByRole("button", { name }));
}

async function openSlackService(user: UserEvent): Promise<HTMLElement> {
  const open = screen.queryByRole("dialog", { name: "Slack" });
  if (open !== null) return open;
  const region = await loadedSection();
  await user.click(within(region).getByRole("button", { name: "Slack" }));
  return screen.findByRole("dialog", { name: "Slack" }, FAST_WAIT);
}

// The list cases only need the enabled row. Open its editor for rule checks.
function findSlackRuleButton(
  service: HTMLElement,
  channel: string,
): Promise<HTMLElement> {
  return within(service).findByRole(
    "button",
    { name: new RegExp(`Starts on for #${channel}:`) },
    FAST_WAIT,
  );
}

async function openSlackRule(
  user: UserEvent,
  channel: string,
): Promise<HTMLElement> {
  const openGroup = screen.queryByRole("group", { name: /Starts on for #/ });
  if (openGroup !== null) {
    if (openGroup.getAttribute("aria-label") === `Starts on for #${channel}`) {
      return openGroup;
    }
    await user.keyboard("{Escape}");
  }
  const service = await openSlackService(user);
  await user.click(await findSlackRuleButton(service, channel));
  return screen.findByRole(
    "group",
    { name: `Starts on for #${channel}` },
    FAST_WAIT,
  );
}

async function slackRuleButtons(user: UserEvent): Promise<readonly string[]> {
  if (screen.queryByRole("group", { name: /Starts on for #/ }) !== null) {
    await user.keyboard("{Escape}");
  }
  const service = await openSlackService(user);
  return within(service)
    .queryAllByRole("button", { name: /Starts on for #/ })
    .map((button) => button.getAttribute("aria-label") ?? "");
}

async function openHandleEditor(user: UserEvent): Promise<HTMLInputElement> {
  if (screen.queryByRole("group", { name: /Starts on for #/ }) !== null) {
    await user.keyboard("{Escape}");
  }
  const service = await openSlackService(user);
  const shown = within(service).queryByRole("textbox", { name: "Handle" });
  if (shown instanceof HTMLInputElement) return shown;
  await user.click(
    within(service).getByRole("button", { name: "Edit handle" }),
  );
  return handleTextbox(service);
}

async function chooseAudience(user: UserEvent, name: string): Promise<void> {
  await user.click(
    await screen.findByRole("combobox", { name: "Who can message" }, FAST_WAIT),
  );
  await user.click(await screen.findByRole("option", { name }, FAST_WAIT));
}

beforeEach(() => {
  signIn("user-1");
});

afterEach(() => {
  cleanup();
  signOut();
});

describe("a binding's stored triggers", () => {
  it("keeps every stored reaction, and its parameters, when another trigger is added", async () => {
    const server = createChannelServer({
      channels: [ENABLED_SLACK],
      bindings: [REACTIONS],
    });
    const user = setupUser();
    mount(server, EDITABLE);

    const rule = await openSlackRule(user, "general");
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
    const server = createChannelServer({
      channels: [ENABLED_SLACK],
      bindings: [REACTIONS],
    });
    const user = setupUser();
    mount(server, EDITABLE);

    const rule = await openSlackRule(user, "general");
    const emoji = ruleTextbox(rule, "Emoji");
    expect(emoji.value).toBe("eyes");
    await user.clear(emoji);
    await user.paste(":tada:");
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
  async function expectGeneralRow(service: HTMLElement): Promise<void> {
    const row = await findSlackRuleButton(service, "general");
    expect(buttonOf(row).disabled).toBe(false);
  }

  it("draws no rows and no Add channel while the stored rows are unknown", async () => {
    const gate = Promise.withResolvers<void>();
    const server = createChannelServer({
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
    await expectGeneralRow(service);
    expect(
      buttonOf(
        within(service).getByRole("button", {
          name: "Add channel",
        }),
      ).disabled,
    ).toBe(false);
  });

  it("says an outage under Channels and reads the rows again on Retry", async () => {
    const server = createChannelServer({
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

    await expectGeneralRow(service);
    expect(opsOf(server, "bindings.list")).toHaveLength(4);
    expect(within(service).queryByText("Couldn't load Channels.")).toBeNull();
  });

  it("shows the list's spinner in place of Retry while a first read is asked again", async () => {
    const server = createChannelServer({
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
    await expectGeneralRow(service);
    expect(within(service).queryByRole("button", { name: "Retry" })).toBeNull();
  });

  it("holds Retry while rows it already had are read again after a failure", async () => {
    const server = createChannelServer({
      channels: [ENABLED_SLACK],
      bindings: [MENTION_ONLY],
    });
    const user = setupUser();
    const view = mount(server, EDITABLE);

    await openSlackRule(user, "general");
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
    await expectGeneralRow(service);
  });

  it.each([
    ["forbidden", { kind: "forbidden" }],
    ["not found", { kind: "not_found" }],
  ] as const)(
    "draws no channel list when the person's bindings are refused as %s, and Save still renames the handle",
    async (_name, failure) => {
      const server = createChannelServer({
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
      await user.paste("other-name");
      expect(pendingFields()).toBe("Handle");
    },
  );
});

describe("a draft belongs to its bot and viewer", () => {
  const enabled = { channels: [ENABLED_SLACK], bindings: [MENTION_ONLY] };

  async function draftEdits(user: UserEvent): Promise<void> {
    await screen.findByText("list ready", {}, FAST_WAIT);
    const handle = await openHandleEditor(user);
    await user.clear(handle);
    await user.paste("renamed");
    await addChannelNamed(user, /random/);
    await chooseAudience(user, "Everyone in the environment");
    expect(pendingFields()).toBe("Handle,Channels,Who can message");
  }

  async function expectNoDraft(user: UserEvent): Promise<void> {
    await screen.findByText("list ready", {}, FAST_WAIT);
    await waitFor(() => {
      expect(
        screen.getByRole("combobox", { name: "Who can message" }).textContent,
      ).toContain("People with access to this bot");
    }, FAST_WAIT);
    const handle = await openHandleEditor(user);
    expect(handle.value).toBe("triage-bot");
    await openSlackRule(user, "general");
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
    const first = createChannelServer({ channels: [DISABLED_SLACK] });
    const second = createChannelServer({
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

    await openSlackRule(user, "general");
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
    const server = createChannelServer({
      channels: [ENABLED_SLACK],
      channelUpdateFailure: { kind: "channel_refused", code: "handle_taken" },
    });
    const user = setupUser();
    mount(server, EDITABLE);

    let handle = await openHandleEditor(user);
    await user.clear(handle);
    await user.paste("taken-name");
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
    const server = createChannelServer({
      channels: [{ ...DISABLED_SLACK, refusal: "handle_taken" }],
    });
    const user = setupUser();
    mount(server, EDITABLE);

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
    const server = createChannelServer({
      channels: [{ ...DISABLED_SLACK, refusal: "handle_taken" }],
    });
    const user = setupUser();
    mount(server, EDITABLE);
    await loadedSection();

    await user.click(slackSwitch());

    expect(
      await screen.findByText("That handle is taken in Slack."),
    ).toBeTruthy();
  });

  it("keeps the open Slack submenu when Slack is switched on beside it", async () => {
    const server = createChannelServer({
      channels: [{ ...DISABLED_SLACK, refusal: "handle_taken" }],
    });
    const user = setupUser();
    mount(server, EDITABLE);
    const service = await openSlackService(user);

    await user.click(slackSwitch());

    expect(pendingFields()).toBe("Channels");
    expect(screen.getByRole("dialog", { name: "Slack" })).toBe(service);
  });

  it("keeps an invalid handle draft editable when its Slack submenu is reopened", async () => {
    const server = createChannelServer({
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

    const reopenedHandle = handleTextbox(reopened);
    expect(reopenedHandle.value).toBe("not valid");
    expect(reopenedHandle.getAttribute("aria-invalid")).toBe("true");
    await user.type(reopenedHandle, "-fixed");
    expect(document.activeElement).toBe(reopenedHandle);
    expect(reopenedHandle.value).toBe("not valid-fixed");
  });
});

describe("a channel submenu whose service disappears", () => {
  it("retires a Slack submenu on disconnect and does not reopen when Slack returns", async () => {
    const server = createChannelServer({ channels: [ENABLED_SLACK] });
    const user = setupUser();
    const view = mount(server, EDITABLE);
    const region = await loadedSection();
    await user.click(within(region).getByRole("button", { name: "Slack" }));
    const service = await screen.findByRole(
      "dialog",
      { name: "Slack" },
      FAST_WAIT,
    );
    await user.click(
      within(service).getByRole("button", { name: "Edit handle" }),
    );
    const handle = await openHandleEditor(user);
    await user.clear(handle);
    await user.paste("invalid handle");

    server.state.channels = [NOT_CONNECTED_SLACK];
    await refetch(view.queryClient, "channels");
    await screen.findByText("channels loaded", {}, FAST_WAIT);
    await waitFor(
      () => expect(screen.queryByRole("dialog", { name: "Slack" })).toBeNull(),
      FAST_WAIT,
    );

    server.state.channels = [DISABLED_SLACK];
    await refetch(view.queryClient, "channels");
    const reloaded = await loadedSection();
    expect(screen.queryByRole("dialog", { name: "Slack" })).toBeNull();
    expect(within(reloaded).getByText(/Connection changed/)).not.toBeNull();
    expect(buttonNamed("Discard unavailable edits").disabled).toBe(false);
  });

  it("retires a Slack submenu on a failed channels read, keeps edits, and stays closed after Retry", async () => {
    const server = createChannelServer({ channels: [ENABLED_SLACK] });
    const user = setupUser();
    const view = mount(server, EDITABLE);
    const region = await loadedSection();
    await user.click(within(region).getByRole("button", { name: "Slack" }));
    const service = await screen.findByRole(
      "dialog",
      { name: "Slack" },
      FAST_WAIT,
    );
    await user.click(
      within(service).getByRole("button", { name: "Edit handle" }),
    );
    const handle = await openHandleEditor(user);
    await user.clear(handle);
    await user.paste("invalid handle");

    server.state.channelsFailure = { kind: "unavailable" };
    await refetch(view.queryClient, "channels");
    await screen.findByText("channels failed", {}, FAST_WAIT);
    await waitFor(
      () => expect(screen.queryByRole("dialog", { name: "Slack" })).toBeNull(),
      FAST_WAIT,
    );

    server.state.channelsFailure = null;
    await user.click(buttonNamed("Retry"));
    const reloaded = await loadedSection();
    expect(screen.queryByRole("dialog", { name: "Slack" })).toBeNull();
    await user.click(within(reloaded).getByRole("button", { name: "Slack" }));
    const reopened = await screen.findByRole(
      "dialog",
      { name: "Slack" },
      FAST_WAIT,
    );
    const reopenedHandle = handleTextbox(reopened);
    expect(reopenedHandle.value).toBe("invalid handle");
    expect(reopenedHandle.getAttribute("aria-invalid")).toBe("true");
  });
});

describe("a write that lost to a newer one", () => {
  it("keeps the person's picks on the row read again, drops the edit of a row another writer removed, and sends the fresh version on the next Save", async () => {
    const server = createChannelServer({
      channels: [ENABLED_SLACK],
      bindings: [MENTION_ONLY, BUSY],
      bindingUpdateFailure: { kind: "stale" },
    });
    const user = setupUser();
    mount(server, EDITABLE);

    const generalBefore = await openSlackRule(user, "general");
    await user.click(ruleCheckbox(generalBefore, "Every message"));
    const c9 = await openSlackRule(user, "C9");
    await user.click(ruleCheckbox(c9, "Mention"));
    expect(pendingFields()).toBe("Channels");
    server.state.bindings = [
      {
        ...MENTION_ONLY,
        triggers: [
          { kind: "thread_reply", parameters: {} },
          { kind: "mention", parameters: {} },
          { kind: "reaction", parameters: { emoji: "eyes" } },
        ],
        updatedAt: LATER,
      },
    ];
    await user.click(buttonNamed("Save"));

    await waitFor(() => {
      expect(saveResult()).toBe("Channels:false");
    }, FAST_WAIT);
    const generalAfter = await openSlackRule(user, "general");
    await waitFor(() => {
      expect(isChecked(ruleCheckbox(generalAfter, "Emoji"))).toBe(true);
    }, FAST_WAIT);
    expect(ruleTextbox(generalAfter, "Emoji").value).toBe("eyes");
    expect(isChecked(ruleCheckbox(generalAfter, "Every message"))).toBe(true);
    expect(isChecked(ruleCheckbox(generalAfter, "Mention"))).toBe(true);
    expect(checkboxes("Mention")).toHaveLength(1);
    expect(screen.queryByText("C9")).toBeNull();
    expect(pendingFields()).toBe("Channels");
    expect(buttonNamed("Save").disabled).toBe(false);

    const sentBefore = server.requests.length;
    server.state.bindingUpdateFailure = null;
    await user.click(buttonNamed("Save"));

    await waitFor(() => {
      expect(saveResult()).toBe("Channels:true");
    }, FAST_WAIT);
    const writes = server.requests
      .slice(sentBefore)
      .filter((request) => !request.op.endsWith(".list"));
    expect(writes).toEqual([
      {
        op: "bindings.update",
        binding: {
          ...MENTION_ONLY,
          updatedAt: LATER,
          triggers: [
            { kind: "thread_reply", parameters: {} },
            { kind: "mention", parameters: {} },
            { kind: "every_message", parameters: {} },
            { kind: "reaction", parameters: { emoji: "eyes" } },
          ],
        },
      },
    ]);
  });

  it("keeps the person's audience pick after a stale answer, and sends the fresh version on the next Save", async () => {
    const server = createServer({
      channels: [ENABLED_SLACK],
      audience: { audience: "environment", updatedAt: STAMP },
      audienceUpdateFailure: { kind: "stale" },
    });
    const user = setupUser();
    mount(server, EDITABLE);

    await chooseAudience(user, "People with access to this bot");
    expect(pendingFields()).toBe("Who can message");
    server.state.audience = { audience: "environment", updatedAt: LATER };
    await user.click(buttonNamed("Save"));

    await waitFor(() => {
      expect(saveResult()).toBe("Who can message:false");
    }, FAST_WAIT);
    expect(
      screen.getByRole("combobox", { name: "Who can message" }).textContent,
    ).toContain("People with access to this bot");
    expect(pendingFields()).toBe("Who can message");

    server.state.audienceUpdateFailure = null;
    await user.click(buttonNamed("Save"));

    await waitFor(() => {
      expect(saveResult()).toBe("Who can message:true");
    }, FAST_WAIT);
    expect(opsOf(server, "audience.update")).toEqual([
      {
        op: "audience.update",
        write: { ...BOT, audience: "bot_access", updatedAt: STAMP },
      },
      {
        op: "audience.update",
        write: { ...BOT, audience: "bot_access", updatedAt: LATER },
      },
    ]);
  });
});

describe("Save order", () => {
  it("frees a removed channel before it is bound again", async () => {
    const gate = Promise.withResolvers<void>();
    const server = createChannelServer({
      channels: [ENABLED_SLACK],
      bindings: [MENTION_ONLY],
      removeGate: gate.promise,
    });
    const user = setupUser();
    mount(server, EDITABLE);

    const service = await openSlackService(user);
    await user.click(
      await within(service).findByRole(
        "button",
        { name: "Remove #general" },
        FAST_WAIT,
      ),
    );
    await addChannelNamed(user, /random/);
    expect(pendingFields()).toBe("Channels");
    await user.click(buttonNamed("Save"));
    await waitFor(() => {
      expect(opsOf(server, "bindings.remove")).toHaveLength(1);
    }, FAST_WAIT);
    gate.resolve();

    await waitFor(() => {
      expect(opsOf(server, "bindings.create")).toHaveLength(1);
    }, FAST_WAIT);
    const createdAt = server.requests.findIndex(
      (request) => request.op === "bindings.create",
    );
    expect(server.state.removalAnsweredAt).not.toBeNull();
    expect(createdAt).toBeGreaterThanOrEqual(
      server.state.removalAnsweredAt ?? Number.POSITIVE_INFINITY,
    );
  });
});

/** Asks the app's cache to read one of the bot's connector reads again. */
async function refetch(
  queryClient: QueryClient,
  read: "bindings" | "channels" | "audience",
): Promise<void> {
  await act(async () => {
    await queryClient.invalidateQueries({
      queryKey: ["bot-connector-settings", read],
    });
  });
}

describe("an edit held while its read is down", () => {
  const enabled = { channels: [ENABLED_SLACK], bindings: [MENTION_ONLY] };

  it("holds Save through a bindings outage, and sends the edit once Retry brings the rows back", async () => {
    const server = createChannelServer(enabled);
    const user = setupUser();
    const view = mount(server, EDITABLE);

    const ruleBefore = await openSlackRule(user, "general");
    await user.click(ruleCheckbox(ruleBefore, "Every message"));
    expect(buttonNamed("Save").disabled).toBe(false);
    server.state.bindingsFailure = { kind: "unavailable" };
    await refetch(view.queryClient, "bindings");

    await screen.findByText("list outage", {}, FAST_WAIT);
    expect(buttonNamed("Save").disabled).toBe(true);
    server.state.bindingsFailure = null;
    await user.click(
      within(await openSlackService(user)).getByRole("button", {
        name: "Retry",
      }),
    );

    await screen.findByText("list ready", {}, FAST_WAIT);
    const ruleAfter = await openSlackRule(user, "general");
    expect(isChecked(ruleCheckbox(ruleAfter, "Every message"))).toBe(true);
    expect(pendingFields()).toBe("Channels");
    expect(buttonNamed("Save").disabled).toBe(false);
    await user.click(buttonNamed("Save"));

    await waitFor(() => {
      expect(opsOf(server, "bindings.update")).toEqual([
        {
          op: "bindings.update",
          binding: {
            ...MENTION_ONLY,
            triggers: [
              { kind: "thread_reply", parameters: {} },
              { kind: "mention", parameters: {} },
              { kind: "every_message", parameters: {} },
            ],
          },
        },
      ]);
    }, FAST_WAIT);
  });

  it("holds Save while the rows are read afresh, and the edit is still there when they answer", async () => {
    const server = createChannelServer(enabled);
    const user = setupUser();
    const view = mount(server, EDITABLE);

    const ruleBefore = await openSlackRule(user, "general");
    await user.click(ruleCheckbox(ruleBefore, "Every message"));
    const gate = Promise.withResolvers<void>();
    server.state.bindingsGate = gate.promise;
    act(() => {
      void view.queryClient.resetQueries({
        queryKey: ["bot-connector-settings", "bindings"],
      });
    });

    await screen.findByText("list pending", {}, FAST_WAIT);
    expect(buttonNamed("Save").disabled).toBe(true);
    gate.resolve();

    await screen.findByText("list ready", {}, FAST_WAIT);
    const ruleAfter = await openSlackRule(user, "general");
    expect(isChecked(ruleCheckbox(ruleAfter, "Every message"))).toBe(true);
    expect(pendingFields()).toBe("Channels");
    expect(buttonNamed("Save").disabled).toBe(false);
  });

  it("holds Save through a channels outage, and sends the typed handle once Retry answers", async () => {
    const server = createChannelServer({ channels: [ENABLED_SLACK] });
    const user = setupUser();
    const view = mount(server, EDITABLE);

    let handle = await openHandleEditor(user);
    await user.clear(handle);
    await user.paste("night-watch");
    expect(pendingFields()).toBe("Handle");
    server.state.channelsFailure = { kind: "unavailable" };
    await refetch(view.queryClient, "channels");

    await screen.findByText("channels failed", {}, FAST_WAIT);
    expect(buttonNamed("Save").disabled).toBe(true);
    server.state.channelsFailure = null;
    await user.click(buttonNamed("Retry"));

    await screen.findByText("channels loaded", {}, FAST_WAIT);
    handle = await openHandleEditor(user);
    expect(handle.value).toBe("night-watch");
    expect(buttonNamed("Save").disabled).toBe(false);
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
    }, FAST_WAIT);
  });

  it("holds Save through an audience outage, and sends the pick once Retry under the select answers", async () => {
    const server = createServer({ channels: [ENABLED_SLACK] });
    const user = setupUser();
    const view = mount(server, EDITABLE);

    await chooseAudience(user, "Everyone in the environment");
    expect(pendingFields()).toBe("Who can message");
    server.state.audienceFailure = { kind: "unavailable" };
    await refetch(view.queryClient, "audience");

    await screen.findByText("Couldn't load Channels.", {}, FAST_WAIT);
    expect(buttonNamed("Save").disabled).toBe(true);
    const region = screen.getByRole("region", { name: "Channels" });
    expect(
      within(region).getByRole("combobox", { name: "Who can message" })
        .textContent,
    ).toContain("Everyone in the environment");
    server.state.audienceFailure = null;
    await user.click(within(region).getByRole("button", { name: "Retry" }));

    await waitFor(() => {
      expect(screen.queryByText("Couldn't load Channels.")).toBeNull();
    }, FAST_WAIT);
    expect(buttonNamed("Save").disabled).toBe(false);
    await user.click(buttonNamed("Save"));

    await waitFor(() => {
      expect(opsOf(server, "audience.update")).toEqual([
        {
          op: "audience.update",
          write: { ...BOT, audience: "environment", updatedAt: STAMP },
        },
      ]);
    }, FAST_WAIT);
  });

  it("does not hold a handle edit for a bindings outage it does not rest on", async () => {
    const server = createChannelServer({
      ...enabled,
      bindingsFailure: { kind: "unavailable" },
    });
    const user = setupUser();
    mount(server, EDITABLE);

    await screen.findByText("list outage", {}, FAST_WAIT);
    const handle = await openHandleEditor(user);
    await user.clear(handle);
    await user.paste("night-watch");

    expect(pendingFields()).toBe("Handle");
    expect(buttonNamed("Save").disabled).toBe(false);
  });
});

describe("a channels read in error", () => {
  it("holds Save while it is refused, and the edit is still pending when it answers again", async () => {
    const server = createChannelServer({
      channels: [ENABLED_SLACK],
      bindings: [MENTION_ONLY],
    });
    const user = setupUser();
    const view = mount(server, EDITABLE);

    const ruleBefore = await openSlackRule(user, "general");
    await user.click(ruleCheckbox(ruleBefore, "Every message"));
    expect(pendingFields()).toBe("Channels");
    server.state.channelsFailure = { kind: "forbidden" };
    await refetch(view.queryClient, "channels");

    await screen.findByText("channels failed", {}, FAST_WAIT);
    expect(buttonNamed("Save").disabled).toBe(true);
    expect(pendingFields()).toBe("");
    server.state.channelsFailure = null;
    await refetch(view.queryClient, "channels");

    await screen.findByText("channels loaded", {}, FAST_WAIT);
    const ruleAfter = await openSlackRule(user, "general");
    expect(isChecked(ruleCheckbox(ruleAfter, "Every message"))).toBe(true);
    expect(pendingFields()).toBe("Channels");
    expect(buttonNamed("Save").disabled).toBe(false);
  });
});

/** What the server was asked to change since request number `since`. */
function writeRequests(
  server: Server,
  since: number,
): ReadonlyArray<BotConnectorSettingsRequest> {
  return server.requests
    .slice(since)
    .filter(
      (request) =>
        !request.op.endsWith(".list") && request.op !== "audience.get",
    );
}

describe("a Save and the sign-in it was made under", () => {
  it("stops sending once another account is signed in, and answers the channels field failed", async () => {
    const gate = Promise.withResolvers<void>();
    const server = createChannelServer({
      channels: [ENABLED_SLACK],
      bindings: [MENTION_ONLY, BUSY],
      removeGate: gate.promise,
    });
    const user = setupUser();
    mount(server, EDITABLE);

    const service = await openSlackService(user);
    await user.click(
      await within(service).findByRole(
        "button",
        { name: "Remove #C9" },
        FAST_WAIT,
      ),
    );
    const general = await openSlackRule(user, "general");
    await user.click(ruleCheckbox(general, "Every message"));
    expect(pendingFields()).toBe("Channels");
    await user.click(buttonNamed("Save"));
    await waitFor(() => {
      expect(opsOf(server, "bindings.remove")).toHaveLength(1);
    }, FAST_WAIT);
    signIn("user-2");
    gate.resolve();

    await waitFor(() => {
      expect(saveResult()).toBe("Channels:false");
    }, FAST_WAIT);
    expect(opsOf(server, "bindings.update")).toEqual([]);
    expect(opsOf(server, "bindings.create")).toEqual([]);
  });

  it("does not send a draft from before the same person signed out and in again", async () => {
    const server = createChannelServer({
      channels: [ENABLED_SLACK],
      bindings: [MENTION_ONLY],
    });
    const user = setupUser();
    mount(server, EDITABLE);

    const ruleBefore = await openSlackRule(user, "general");
    await user.click(ruleCheckbox(ruleBefore, "Every message"));
    expect(pendingFields()).toBe("Channels");
    act(() => {
      signOut();
    });
    signIn("user-1");

    const ruleAfter = await openSlackRule(user, "general");
    expect(pendingFields()).toBe("");
    expect(isChecked(ruleCheckbox(ruleAfter, "Every message"))).toBe(false);
    const sentBefore = server.requests.length;
    await user.click(buttonNamed("Save"));

    expect(writeRequests(server, sentBefore)).toEqual([]);
  });

  it("starts clean under a replacement client for the same account and server", async () => {
    const server = createChannelServer({
      channels: [ENABLED_SLACK],
      bindings: [MENTION_ONLY],
    });
    const user = setupUser();
    const view = mount(server, EDITABLE);

    const ruleBefore = await openSlackRule(user, "general");
    await user.click(ruleCheckbox(ruleBefore, "Every message"));
    expect(pendingFields()).toBe("Channels");
    view.rerender(EDITABLE, { ...server, client: server.newClient() });

    const ruleAfter = await openSlackRule(user, "general");
    expect(pendingFields()).toBe("");
    expect(isChecked(ruleCheckbox(ruleAfter, "Every message"))).toBe(false);
  });
});

describe("what a lost write leaves held", () => {
  it("does not send a toggle that was undone, so it cannot override another writer's newer value", async () => {
    const server = createChannelServer({
      channels: [ENABLED_SLACK],
      bindings: [MENTION_ONLY],
      bindingUpdateFailure: { kind: "stale" },
    });
    const user = setupUser();
    mount(server, EDITABLE);

    const ruleBefore = await openSlackRule(user, "general");
    const mention = ruleCheckbox(ruleBefore, "Mention");
    await user.click(mention);
    await user.click(mention);
    expect(pendingFields()).toBe("");
    await user.click(ruleCheckbox(ruleBefore, "Every message"));
    expect(pendingFields()).toBe("Channels");
    server.state.bindings = [
      {
        ...MENTION_ONLY,
        triggers: [{ kind: "thread_reply", parameters: {} }],
        updatedAt: LATER,
      },
    ];
    await user.click(buttonNamed("Save"));

    await waitFor(() => {
      expect(saveResult()).toBe("Channels:false");
    }, FAST_WAIT);
    const ruleAfter = await openSlackRule(user, "general");
    await waitFor(() => {
      expect(isChecked(ruleCheckbox(ruleAfter, "Mention"))).toBe(false);
    }, FAST_WAIT);
    expect(isChecked(ruleCheckbox(ruleAfter, "Every message"))).toBe(true);
    const sentBefore = server.requests.length;
    server.state.bindingUpdateFailure = null;
    await user.click(buttonNamed("Save"));

    await waitFor(() => {
      expect(saveResult()).toBe("Channels:true");
    }, FAST_WAIT);
    expect(writeRequests(server, sentBefore)).toEqual([
      {
        op: "bindings.update",
        binding: {
          ...MENTION_ONLY,
          updatedAt: LATER,
          triggers: [
            { kind: "thread_reply", parameters: {} },
            { kind: "every_message", parameters: {} },
          ],
        },
      },
    ]);
  });

  it("does not create a channel again that already landed, even after another writer removed it", async () => {
    const server = createChannelServer({
      channels: [ENABLED_SLACK],
      bindings: [MENTION_ONLY],
      bindingUpdateFailure: { kind: "stale" },
    });
    const user = setupUser();
    const view = mount(server, EDITABLE);

    await addChannelNamed(user, /random/);
    const rule = await openSlackRule(user, "general");
    await user.click(ruleCheckbox(rule, "Every message"));
    expect(pendingFields()).toBe("Channels");
    await user.click(buttonNamed("Save"));

    await waitFor(() => {
      expect(saveResult()).toBe("Channels:false");
    }, FAST_WAIT);
    expect(opsOf(server, "bindings.create")).toHaveLength(1);
    await waitFor(async () => {
      expect(await slackRuleButtons(user)).toHaveLength(2);
    }, FAST_WAIT);
    expect(pendingFields()).toBe("Channels");
    server.state.bindings = server.state.bindings.filter(
      (row) => row.scopeKey !== "channel:C2",
    );
    await refetch(view.queryClient, "bindings");

    await waitFor(async () => {
      expect(await slackRuleButtons(user)).toHaveLength(1);
    }, FAST_WAIT);
    const sentBefore = server.requests.length;
    server.state.bindingUpdateFailure = null;
    await user.click(buttonNamed("Save"));

    await waitFor(() => {
      expect(saveResult()).toBe("Channels:true");
    }, FAST_WAIT);
    expect(opsOf(server, "bindings.create")).toHaveLength(1);
    expect(writeRequests(server, sentBefore)).toEqual([
      {
        op: "bindings.update",
        binding: {
          ...MENTION_ONLY,
          triggers: [
            { kind: "thread_reply", parameters: {} },
            { kind: "mention", parameters: {} },
            { kind: "every_message", parameters: {} },
          ],
        },
      },
    ]);
  });

  it("does not send an audience pick again that already landed while Channels failed", async () => {
    const server = createServer({
      channels: [ENABLED_SLACK],
      bindings: [MENTION_ONLY],
      bindingUpdateFailure: { kind: "unavailable" },
    });
    const user = setupUser();
    const view = mount(server, EDITABLE);

    const rule = await openSlackRule(user, "general");
    await user.click(ruleCheckbox(rule, "Every message"));
    await chooseAudience(user, "Everyone in the environment");
    expect(pendingFields()).toBe("Channels,Who can message");
    await user.click(buttonNamed("Save"));

    await waitFor(() => {
      expect(saveResult()).toBe("Channels:false,Who can message:true");
    }, FAST_WAIT);
    expect(pendingFields()).toBe("Channels");
    server.state.audience = { audience: "bot_access", updatedAt: LATER };
    await refetch(view.queryClient, "audience");

    await waitFor(() => {
      expect(
        screen.getByRole("combobox", { name: "Who can message" }).textContent,
      ).toContain("People with access to this bot");
    }, FAST_WAIT);
    server.state.bindingUpdateFailure = null;
    await user.click(buttonNamed("Save"));

    await waitFor(() => {
      expect(saveResult()).toBe("Channels:true");
    }, FAST_WAIT);
    expect(opsOf(server, "audience.update")).toHaveLength(1);
  });
});

describe("an answer from a session that has moved on", () => {
  it("never shows a read the old session asked for once the same person signed in again", async () => {
    const gate = Promise.withResolvers<void>();
    const server = createChannelServer({
      channels: [ENABLED_SLACK],
      bindings: [MENTION_ONLY],
    });
    const user = setupUser();
    const view = mount(server, EDITABLE);

    const rule = await openSlackRule(user, "general");
    await user.click(ruleCheckbox(rule, "Every message"));
    expect(pendingFields()).toBe("Channels");
    server.state.bindingsGate = gate.promise;
    const readsBefore = opsOf(server, "bindings.list").length;
    act(() => {
      void view.queryClient.invalidateQueries({
        queryKey: ["bot-connector-settings", "bindings"],
      });
    });
    await waitFor(() => {
      expect(opsOf(server, "bindings.list")).toHaveLength(readsBefore + 1);
    }, FAST_WAIT);
    act(() => {
      signOut();
    });
    server.state.bindings = [BUSY];
    signIn("user-1");
    await screen.findByText("list pending", {}, FAST_WAIT);
    gate.resolve();

    await openSlackRule(user, "C9");
    await waitFor(() => {
      expect(view.queryClient.isFetching()).toBe(0);
    }, FAST_WAIT);
    expect(screen.queryByText("general")).toBeNull();
    expect(pendingFields()).toBe("");
  });

  it("does not let a Connect answered after the session moved replace the new session's channel", async () => {
    const gate = Promise.withResolvers<void>();
    const server = createChannelServer({
      channels: [DISABLED_SLACK],
      channelUpdateGate: gate.promise,
    });
    const user = setupUser();
    const view = mount(server, EDITABLE);

    await loadedSection();
    await user.click(slackSwitch());
    await user.click(buttonNamed("Save"));
    await waitFor(() => {
      expect(opsOf(server, "channels.update")).toHaveLength(1);
    }, FAST_WAIT);
    act(() => {
      signOut();
    });
    server.state.channels = [NOT_CONNECTED_SLACK];
    signIn("user-1");
    await screen.findByText("channels loaded", {}, FAST_WAIT);
    gate.resolve();

    await waitFor(() => {
      expect(view.queryClient.isMutating()).toBe(0);
    }, FAST_WAIT);
    expect(server.state.channels).toMatchObject([
      { state: "connected", enabled: true },
    ]);
    expect(buttonNamed("Connect Slack")).not.toBeNull();
    expect(screen.queryByRole("switch", { name: "Slack" })).toBeNull();
  });
});

/** Every control of the section is off, or the section is not drawn at all. */
function expectNoControlOn(): void {
  for (const button of screen.queryAllByRole("button", {
    name: LOCKED_BUTTON_NAME,
  })) {
    expect(button.hasAttribute("disabled")).toBe(true);
  }
  for (const toggle of screen.queryAllByRole("switch")) {
    expect(toggle.hasAttribute("disabled")).toBe(true);
  }
  for (const box of screen.queryAllByRole("checkbox")) {
    expect(box.hasAttribute("disabled")).toBe(true);
  }
  for (const field of screen.queryAllByRole("textbox")) {
    expect(field.hasAttribute("disabled")).toBe(true);
  }
}

describe("a client ahead of the signed-in account", () => {
  it("offers nothing to edit, forgets the draft and writes nothing", async () => {
    const server = createServer({
      channels: [ENABLED_SLACK],
      bindings: [MENTION_ONLY],
    });
    const user = setupUser();
    const view = mount(server, EDITABLE);

    const rule = await openSlackRule(user, "general");
    await user.click(ruleCheckbox(rule, "Every message"));
    expect(pendingFields()).toBe("Channels");
    const sentBefore = server.requests.length;
    server.moveClientIdentity("user-2");
    view.rerender(EDITABLE, server);

    expectNoControlOn();
    expect(pendingFields()).toBe("");
    await user.click(buttonNamed("Save"));
    expect(server.requests.slice(sentBefore)).toEqual([]);
  });

  it("keeps the Slack switch off limits", async () => {
    const server = createServer({ channels: [DISABLED_SLACK] });
    const view = mount(server, EDITABLE);

    await loadedSection();
    expect(slackSwitch().hasAttribute("disabled")).toBe(false);
    const sentBefore = server.requests.length;
    server.moveClientIdentity("user-2");
    view.rerender(EDITABLE, server);

    expectNoControlOn();
    expect(server.requests.slice(sentBefore)).toEqual([]);
  });
});

describe("the channel options read", () => {
  const twoPages = {
    channels: [ENABLED_SLACK],
    bindings: [MENTION_ONLY],
    moreOptions: [{ key: "channel:C3", label: "third" }],
  };

  function secondPagesAsked(server: Server): number {
    return server.requests.filter(
      (request) =>
        request.op === "options.list" && request.query.cursor !== undefined,
    ).length;
  }

  it("does not ask for its next page once the client's account moved ahead of the page it was reading", async () => {
    const gate = Promise.withResolvers<void>();
    const server = createChannelServer({
      ...twoPages,
      optionsGate: gate.promise,
    });
    const view = mount(server, EDITABLE);

    await loadedSection();
    await waitFor(() => {
      expect(opsOf(server, "options.list")).toHaveLength(1);
    }, FAST_WAIT);
    server.moveClientIdentity("user-2");
    view.rerender(EDITABLE, server);
    gate.resolve();

    await waitFor(() => {
      expect(view.queryClient.isFetching()).toBe(0);
    }, FAST_WAIT);
    expect(opsOf(server, "options.list")).toHaveLength(1);
    expect(secondPagesAsked(server)).toBe(0);
  });

  it("leaves the next page to the new session's own read when the same person signed in again", async () => {
    const gate = Promise.withResolvers<void>();
    const server = createChannelServer({
      ...twoPages,
      optionsGate: gate.promise,
    });
    const view = mount(server, EDITABLE);

    await loadedSection();
    await waitFor(() => {
      expect(opsOf(server, "options.list")).toHaveLength(1);
    }, FAST_WAIT);
    act(() => {
      signOut();
    });
    signIn("user-1");
    await waitFor(() => {
      expect(opsOf(server, "options.list")).toHaveLength(2);
    }, FAST_WAIT);
    gate.resolve();

    await waitFor(() => {
      expect(view.queryClient.isFetching()).toBe(0);
    }, FAST_WAIT);
    expect(opsOf(server, "options.list")).toHaveLength(3);
    expect(secondPagesAsked(server)).toBe(1);
  });
});

describe("a sign-in that moves without the store showing it", () => {
  it("drops the draft and reads again when the same person signs out and in within one batch", async () => {
    const server = createChannelServer({
      channels: [ENABLED_SLACK],
      bindings: [MENTION_ONLY],
    });
    const user = setupUser();
    mount(server, EDITABLE);

    const ruleBefore = await openSlackRule(user, "general");
    await user.click(ruleCheckbox(ruleBefore, "Every message"));
    expect(pendingFields()).toBe("Channels");
    const channelsBefore = opsOf(server, "channels.list").length;
    const bindingsBefore = opsOf(server, "bindings.list").length;
    act(() => {
      signOut();
      signIn("user-1");
    });

    await waitFor(() => {
      expect(opsOf(server, "channels.list")).toHaveLength(channelsBefore + 1);
    }, FAST_WAIT);
    await waitFor(() => {
      expect(opsOf(server, "bindings.list")).toHaveLength(bindingsBefore + 1);
    }, FAST_WAIT);
    const ruleAfter = await openSlackRule(user, "general");
    expect(pendingFields()).toBe("");
    expect(isChecked(ruleCheckbox(ruleAfter, "Every message"))).toBe(false);
  });
});

describe("the install a channel setting belongs to", () => {
  it("holds a setting while its install is disconnected, and gives it back when the same install reconnects", async () => {
    const server = createChannelServer({
      channels: [ENABLED_SLACK],
      bindings: [MENTION_ONLY],
    });
    const user = setupUser();
    const view = mount(server, EDITABLE);

    const ruleBefore = await openSlackRule(user, "general");
    await user.click(ruleCheckbox(ruleBefore, "Every message"));
    expect(pendingFields()).toBe("Channels");
    const sentBefore = server.requests.length;
    server.state.channels = [NOT_CONNECTED_SLACK];
    await refetch(view.queryClient, "channels");
    await refetch(view.queryClient, "bindings");
    await screen.findByText("channels loaded", {}, FAST_WAIT);
    expect(screen.getByText(/Connection changed/)).not.toBeNull();
    const writesBeforeDiscard = writeRequests(server, sentBefore);
    expect(writesBeforeDiscard).toEqual([]);
    expect(buttonNamed("Save").disabled).toBe(true);
    server.state.channels = [ENABLED_SLACK];
    await refetch(view.queryClient, "channels");
    await refetch(view.queryClient, "bindings");

    expect(buttonNamed("Save").disabled).toBe(true);
    expect(writeRequests(server, sentBefore)).toEqual([]);
    await user.click(buttonNamed("Discard unavailable edits"));

    const ruleAfter = await openSlackRule(user, "general");
    expect(isChecked(ruleCheckbox(ruleAfter, "Every message"))).toBe(false);
    expect(pendingFields()).toBe("");
    expect(writeRequests(server, sentBefore)).toEqual([]);
    expect(server.state.bindings).toEqual([MENTION_ONLY]);
    const sentBeforeReselection = server.requests.length;
    await user.click(ruleCheckbox(ruleAfter, "Every message"));
    await user.click(buttonNamed("Save"));
    await waitFor(() => {
      expect(opsOf(server, "bindings.update")).toHaveLength(1);
    }, FAST_WAIT);
    expect(writeRequests(server, sentBeforeReselection)).toHaveLength(1);
  });

  it("reads a different install like one never configured, never removes the old settings, and creates under the new install", async () => {
    const server = createChannelServer({
      channels: [ENABLED_SLACK],
      bindings: [MENTION_ONLY],
    });
    const user = setupUser();
    const view = mount(server, EDITABLE);

    const rule = await openSlackRule(user, "general");
    await user.click(ruleCheckbox(rule, "Every message"));
    expect(pendingFields()).toBe("Channels");
    const sentBefore = server.requests.length;
    server.state.channels = [{ ...ENABLED_SLACK, installKey: "T2" }];
    server.state.bindings = [];
    await refetch(view.queryClient, "channels");
    await refetch(view.queryClient, "bindings");

    await waitFor(() => {
      expect(screen.queryByText("general")).toBeNull();
    }, FAST_WAIT);
    expect(screen.queryAllByRole("checkbox")).toHaveLength(0);
    expect(screen.getByText(/Connection changed/)).not.toBeNull();
    expect(buttonNamed("Save").disabled).toBe(true);
    expect(writeRequests(server, sentBefore)).toEqual([]);
    await waitFor(() => {
      expect(
        server.requests.some(
          (request) =>
            request.op === "options.list" && request.query.installKey === "T2",
        ),
      ).toBe(true);
    }, FAST_WAIT);
    expect(buttonNamed("Save").disabled).toBe(true);
    await user.click(buttonNamed("Discard unavailable edits"));
    await user.click(buttonNamed("Save"));
    expect(writeRequests(server, sentBefore)).toEqual([]);

    await addChannelNamed(user, /random/);
    await user.click(buttonNamed("Save"));

    await waitFor(() => {
      expect(opsOf(server, "bindings.create")).toHaveLength(1);
    }, FAST_WAIT);
    expect(opsOf(server, "bindings.create")[0]).toMatchObject({
      binding: { installKey: "T2", scopeKey: "channel:C2" },
    });
    expect(opsOf(server, "bindings.update")).toEqual([]);
    expect(opsOf(server, "bindings.remove")).toEqual([]);
  });
});
