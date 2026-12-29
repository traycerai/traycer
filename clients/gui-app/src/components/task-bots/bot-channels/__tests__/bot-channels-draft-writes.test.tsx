import { act, screen, waitFor, within } from "@testing-library/react";
import type { UserEvent } from "@testing-library/user-event";
import type { QueryClient } from "@tanstack/react-query";
import type { BotConnectorSettingsRequest } from "@traycer-clients/shared/host-client/bot-connector-settings";
import { describe, expect, it } from "vitest";
import {
  BUSY,
  DISABLED_SLACK,
  EDITABLE,
  ENABLED_SLACK,
  LATER,
  MENTION_ONLY,
  NOT_CONNECTED_SLACK,
  buttonNamed,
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

const LOCKED_BUTTON_NAME = /^(?:Add to Slack|Add channel)$/;

async function slackRuleButtons(user: UserEvent): Promise<readonly string[]> {
  if (screen.queryByRole("group", { name: /Starts on for / }) !== null) {
    await user.keyboard("{Escape}");
  }
  const service = await openSlackService(user);
  return within(service)
    .queryAllByRole("button", { name: /Starts on for / })
    .map((button) => button.getAttribute("aria-label") ?? "");
}

describe("a channel submenu whose service disappears", () => {
  it("retires a Slack submenu on disconnect and does not reopen when Slack returns", async () => {
    const server = createServer({ channels: [ENABLED_SLACK] });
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
    await user.type(handle, "night-watch{Enter}");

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
    const server = createServer({ channels: [ENABLED_SLACK] });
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
    await user.type(handle, "night-watch{Enter}");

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
    expect(within(reopened).getByRole("button", { name: "Edit handle" }));
    expect((await openHandleEditor(user)).value).toBe("night-watch");
    expect(pendingFields()).toBe("Handle");
  });
});

describe("a write that lost to a newer one", () => {
  it("keeps the person's picks on the row read again, drops the edit of a row another writer removed, and sends the fresh version on the next Save", async () => {
    const server = createServer({
      channels: [ENABLED_SLACK],
      bindings: [MENTION_ONLY, BUSY],
      bindingUpdateFailure: { kind: "stale" },
    });
    const user = setupUser();
    mount(server, EDITABLE);

    const generalBefore = await openSlackRule(user, "#general");
    await user.click(ruleCheckbox(generalBefore, "Every message"));
    const c9 = await openSlackRule(user, "a Slack channel");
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
    const generalAfter = await openSlackRule(user, "#general");
    await waitFor(() => {
      expect(isChecked(ruleCheckbox(generalAfter, "Emoji"))).toBe(true);
    }, FAST_WAIT);
    expect(ruleTextbox(generalAfter, "Emoji").value).toBe("eyes");
    expect(isChecked(ruleCheckbox(generalAfter, "Every message"))).toBe(true);
    expect(isChecked(ruleCheckbox(generalAfter, "Mention"))).toBe(true);
    expect(checkboxes("Mention")).toHaveLength(1);
    expect(screen.queryByText("1 channel")).toBeNull();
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
});

describe("Save order", () => {
  it("frees a removed channel before it is bound again", async () => {
    const gate = Promise.withResolvers<void>();
    const server = createServer({
      channels: [ENABLED_SLACK],
      bindings: [MENTION_ONLY],
      removeGate: gate.promise,
    });
    const user = setupUser();
    mount(server, EDITABLE);

    await openSlackRule(user, "#general");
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
  read: "bindings" | "channels",
): Promise<void> {
  await act(async () => {
    await queryClient.invalidateQueries({
      queryKey: ["bot-connector-settings", read],
    });
  });
}

describe("an edit held while its read is down", () => {
  const enabled = { channels: [ENABLED_SLACK], bindings: [MENTION_ONLY] };

  it("makes an edit whose rows cannot be read a write that fails, and sends nothing", async () => {
    const server = createServer(enabled);
    const user = setupUser();
    const view = mount(server, EDITABLE);

    const rule = await openSlackRule(user, "#general");
    await user.click(ruleCheckbox(rule, "Every message"));
    server.state.bindingsFailure = { kind: "unavailable" };
    await refetch(view.queryClient, "bindings");
    await screen.findByText("list outage", {}, FAST_WAIT);
    expect(pendingFields()).toBe("Channels");
    await user.click(buttonNamed("Save"));

    await waitFor(() => {
      expect(saveResult()).toBe("Channels:false");
    }, FAST_WAIT);
    expect(opsOf(server, "bindings.update")).toEqual([]);
  });

  it("holds Save while the rows are read afresh, and the edit is still there when they answer", async () => {
    const server = createServer(enabled);
    const user = setupUser();
    const view = mount(server, EDITABLE);

    const ruleBefore = await openSlackRule(user, "#general");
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
    const ruleAfter = await openSlackRule(user, "#general");
    expect(isChecked(ruleCheckbox(ruleAfter, "Every message"))).toBe(true);
    expect(pendingFields()).toBe("Channels");
    expect(buttonNamed("Save").disabled).toBe(false);
  });

  it.each(["unavailable", "forbidden"] as const)(
    "makes a typed handle whose channel reads %s a write that fails, and sends nothing",
    async (kind) => {
      const server = createServer({ channels: [ENABLED_SLACK] });
      const user = setupUser();
      const view = mount(server, EDITABLE);

      await loadedSection();
      const handle = await openHandleEditor(user);
      await user.clear(handle);
      await user.type(handle, "night-watch{Enter}");
      server.state.channelsFailure = { kind };
      await refetch(view.queryClient, "channels");
      await screen.findByText("channels failed", {}, FAST_WAIT);
      await user.click(buttonNamed("Save"));

      await waitFor(() => {
        expect(saveResult()).toBe("Channels:false");
      }, FAST_WAIT);
      expect(opsOf(server, "channels.update")).toEqual([]);
    },
  );

  it("does not hold a handle edit for a bindings outage it does not rest on", async () => {
    const server = createServer({
      ...enabled,
      bindingsFailure: { kind: "unavailable" },
    });
    const user = setupUser();
    mount(server, EDITABLE);

    await screen.findByText("list outage", {}, FAST_WAIT);
    const handle = await openHandleEditor(user);
    await user.clear(handle);
    await user.type(handle, "night-watch{Enter}");

    expect(pendingFields()).toBe("Handle");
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
    .filter((request) => !request.op.endsWith(".list"));
}

describe("a Save and the sign-in it was made under", () => {
  it("stops sending once another account is signed in, and answers the channels field failed", async () => {
    const gate = Promise.withResolvers<void>();
    const server = createServer({
      channels: [ENABLED_SLACK],
      bindings: [MENTION_ONLY, BUSY],
      removeGate: gate.promise,
    });
    const user = setupUser();
    mount(server, EDITABLE);

    await openSlackRule(user, "a Slack channel");
    const service = await openSlackService(user);
    await user.click(
      await within(service).findByRole(
        "button",
        { name: "Remove a Slack channel" },
        FAST_WAIT,
      ),
    );
    const general = await openSlackRule(user, "#general");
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
    const server = createServer({
      channels: [ENABLED_SLACK],
      bindings: [MENTION_ONLY],
    });
    const user = setupUser();
    mount(server, EDITABLE);

    const ruleBefore = await openSlackRule(user, "#general");
    await user.click(ruleCheckbox(ruleBefore, "Every message"));
    expect(pendingFields()).toBe("Channels");
    act(() => {
      signOut();
    });
    signIn("user-1");

    const ruleAfter = await openSlackRule(user, "#general");
    expect(pendingFields()).toBe("");
    expect(isChecked(ruleCheckbox(ruleAfter, "Every message"))).toBe(false);
    const sentBefore = server.requests.length;
    await user.click(buttonNamed("Save"));

    expect(writeRequests(server, sentBefore)).toEqual([]);
  });

  it("starts clean under a replacement client for the same account and server", async () => {
    const server = createServer({
      channels: [ENABLED_SLACK],
      bindings: [MENTION_ONLY],
    });
    const user = setupUser();
    const view = mount(server, EDITABLE);

    const ruleBefore = await openSlackRule(user, "#general");
    await user.click(ruleCheckbox(ruleBefore, "Every message"));
    expect(pendingFields()).toBe("Channels");
    view.rerender(EDITABLE, { ...server, client: server.newClient() });

    const ruleAfter = await openSlackRule(user, "#general");
    expect(pendingFields()).toBe("");
    expect(isChecked(ruleCheckbox(ruleAfter, "Every message"))).toBe(false);
  });
});

describe("what a lost write leaves held", () => {
  it("does not send a toggle that was undone, so it cannot override another writer's newer value", async () => {
    const server = createServer({
      channels: [ENABLED_SLACK],
      bindings: [MENTION_ONLY],
      bindingUpdateFailure: { kind: "stale" },
    });
    const user = setupUser();
    mount(server, EDITABLE);

    const ruleBefore = await openSlackRule(user, "#general");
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
    const ruleAfter = await openSlackRule(user, "#general");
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
    const server = createServer({
      channels: [ENABLED_SLACK],
      bindings: [MENTION_ONLY],
      bindingUpdateFailure: { kind: "stale" },
    });
    const user = setupUser();
    const view = mount(server, EDITABLE);

    await addChannelNamed(user, /random/);
    const rule = await openSlackRule(user, "#general");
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
});

describe("an answer from a session that has moved on", () => {
  it("never shows a read the old session asked for once the same person signed in again", async () => {
    const gate = Promise.withResolvers<void>();
    const server = createServer({
      channels: [ENABLED_SLACK],
      bindings: [MENTION_ONLY],
    });
    const user = setupUser();
    const view = mount(server, EDITABLE);

    const rule = await openSlackRule(user, "#general");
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

    await openSlackRule(user, "a Slack channel");
    await waitFor(() => {
      expect(view.queryClient.isFetching()).toBe(0);
    }, FAST_WAIT);
    expect(screen.queryByText("general")).toBeNull();
    expect(pendingFields()).toBe("");
  });

  it("does not let a Connect answered after the session moved replace the new session's channel", async () => {
    const gate = Promise.withResolvers<void>();
    const server = createServer({
      channels: [DISABLED_SLACK],
      channelUpdateGate: gate.promise,
    });
    const user = setupUser();
    const view = mount(server, EDITABLE);

    await loadedSection();
    await slackSwitchReady();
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
    expect(buttonNamed("Add to Slack")).not.toBeNull();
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

    const rule = await openSlackRule(user, "#general");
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
    await slackSwitchReady();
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
    const server = createServer({ ...twoPages, optionsGate: gate.promise });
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
    const server = createServer({ ...twoPages, optionsGate: gate.promise });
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
    const server = createServer({
      channels: [ENABLED_SLACK],
      bindings: [MENTION_ONLY],
    });
    const user = setupUser();
    mount(server, EDITABLE);

    const ruleBefore = await openSlackRule(user, "#general");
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
    const ruleAfter = await openSlackRule(user, "#general");
    expect(pendingFields()).toBe("");
    expect(isChecked(ruleCheckbox(ruleAfter, "Every message"))).toBe(false);
  });
});

describe("the install a channel setting belongs to", () => {
  it("holds a setting while its install is disconnected, and gives it back when the same install reconnects", async () => {
    const server = createServer({
      channels: [ENABLED_SLACK],
      bindings: [MENTION_ONLY],
    });
    const user = setupUser();
    const view = mount(server, EDITABLE);

    const ruleBefore = await openSlackRule(user, "#general");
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

    const ruleAfter = await openSlackRule(user, "#general");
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
    const server = createServer({
      channels: [ENABLED_SLACK],
      bindings: [MENTION_ONLY],
    });
    const user = setupUser();
    const view = mount(server, EDITABLE);

    const rule = await openSlackRule(user, "#general");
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
