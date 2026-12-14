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
  checkboxes,
  createServer,
  handleInput,
  inputNamed,
  isChecked,
  mount,
  nth,
  opsOf,
  pendingFields,
  sectionLoaded,
  signIn,
  signOut,
  type Server,
} from "@/components/task-bots/bot-channels/__tests__/bot-channels-test-fixtures";

const REACTIONS = binding("b3", "channel:C1", [
  { kind: "thread_reply", parameters: {} },
  { kind: "reaction", parameters: { emoji: "eyes", skin: 2 } },
  { kind: "reaction", parameters: { emoji: "bug" } },
]);

function saveResult(): string {
  return screen.getByRole("status", { name: "Save result" }).textContent;
}

async function addChannelNamed(user: UserEvent, name: RegExp): Promise<void> {
  await user.click(buttonNamed("Add channel"));
  await user.click(await screen.findByRole("option", { name }));
}

async function chooseAudience(user: UserEvent, name: string): Promise<void> {
  await user.click(
    await screen.findByRole("combobox", { name: "Who can message" }),
  );
  await user.click(await screen.findByRole("option", { name }));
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
    const server = createServer({
      channels: [ENABLED_SLACK],
      bindings: [REACTIONS],
    });
    const user = userEvent.setup();
    mount(server, EDITABLE);

    await screen.findByText("general");
    await user.click(nth(checkboxes("Mention"), 0));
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
    });
  });

  it("renames only the first reaction when the Emoji field changes", async () => {
    const server = createServer({
      channels: [ENABLED_SLACK],
      bindings: [REACTIONS],
    });
    const user = userEvent.setup();
    mount(server, EDITABLE);

    await screen.findByText("general");
    const emoji = inputNamed("Emoji");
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
    });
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
    mount(server, EDITABLE);

    await sectionLoaded();

    expect(screen.getByText("list pending")).not.toBeNull();
    expect(screen.getByRole("group", { name: "Channels" })).not.toBeNull();
    expect(screen.queryByRole("button", { name: "Add channel" })).toBeNull();
    expect(screen.queryAllByRole("checkbox")).toHaveLength(0);
    expect(pendingFields()).toBe("");
    gate.resolve();
    await screen.findByText("general");
    expect(buttonNamed("Add channel").disabled).toBe(false);
  });

  it("says an outage under Channels and reads the rows again on Retry", async () => {
    const server = createServer({
      channels: [ENABLED_SLACK],
      bindings: [MENTION_ONLY],
      bindingsFailure: { kind: "unavailable" },
    });
    const user = userEvent.setup();
    mount(server, EDITABLE);

    await screen.findByText("list outage");
    const group = screen.getByRole("group", { name: "Channels" });
    expect(within(group).getByText("Couldn't load Channels.")).not.toBeNull();
    expect(screen.queryByRole("button", { name: "Add channel" })).toBeNull();
    expect(screen.queryAllByRole("checkbox")).toHaveLength(0);
    expect(pendingFields()).toBe("");
    server.state.bindingsFailure = null;
    await user.click(within(group).getByRole("button", { name: "Retry" }));

    await screen.findByText("general");
    expect(opsOf(server, "bindings.list")).toHaveLength(4);
    expect(screen.queryByText("Couldn't load Channels.")).toBeNull();
  });

  it("shows the list's spinner in place of Retry while a first read is asked again", async () => {
    const server = createServer({
      channels: [ENABLED_SLACK],
      bindings: [MENTION_ONLY],
      bindingsFailure: { kind: "unavailable" },
    });
    const user = userEvent.setup();
    mount(server, EDITABLE);

    await screen.findByText("list outage");
    const gate = Promise.withResolvers<void>();
    server.state.bindingsFailure = null;
    server.state.bindingsGate = gate.promise;
    await user.click(buttonNamed("Retry"));

    await screen.findByText("list pending");
    expect(screen.queryByRole("button", { name: "Retry" })).toBeNull();
    expect(screen.queryByText("Couldn't load Channels.")).toBeNull();
    gate.resolve();
    await screen.findByText("general");
    expect(screen.queryByRole("button", { name: "Retry" })).toBeNull();
  });

  it("holds Retry while rows it already had are read again after a failure", async () => {
    const server = createServer({
      channels: [ENABLED_SLACK],
      bindings: [MENTION_ONLY],
    });
    const user = userEvent.setup();
    const view = mount(server, EDITABLE);

    await screen.findByText("general");
    server.state.bindingsFailure = { kind: "unavailable" };
    await act(async () => {
      await view.queryClient.invalidateQueries({
        queryKey: ["bot-connector-settings", "bindings"],
      });
    });
    await screen.findByText("list outage");
    const gate = Promise.withResolvers<void>();
    server.state.bindingsFailure = null;
    server.state.bindingsGate = gate.promise;
    await user.click(buttonNamed("Retry"));

    await waitFor(() => {
      expect(buttonNamed("Retry").disabled).toBe(true);
    });
    gate.resolve();
    await screen.findByText("list ready");
    expect(screen.queryByRole("button", { name: "Retry" })).toBeNull();
    expect(screen.getByText("general")).not.toBeNull();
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
      const user = userEvent.setup();
      mount(server, EDITABLE);

      await screen.findByText("list refused");

      expect(screen.queryByRole("group", { name: "Channels" })).toBeNull();
      expect(screen.queryByText("Couldn't load Channels.")).toBeNull();
      await user.clear(handleInput());
      await user.type(handleInput(), "other-name");
      expect(pendingFields()).toBe("Handle");
    },
  );
});

describe("a draft belongs to its bot and viewer", () => {
  const enabled = { channels: [ENABLED_SLACK], bindings: [MENTION_ONLY] };

  async function draftEdits(user: UserEvent): Promise<void> {
    await screen.findByText("general");
    await user.clear(handleInput());
    await user.type(handleInput(), "renamed");
    await addChannelNamed(user, /random/);
    await chooseAudience(user, "Everyone in the environment");
    expect(pendingFields()).toBe("Handle,Channels,Who can message");
  }

  async function expectNoDraft(): Promise<void> {
    await screen.findByText("general");
    await waitFor(() => {
      expect(
        screen.getByRole("combobox", { name: "Who can message" }).textContent,
      ).toContain("People with access to this bot");
    });
    expect(handleInput().value).toBe("triage-bot");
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
    const user = userEvent.setup();
    const view = mount(server, EDITABLE);
    await draftEdits(user);

    view.rerender(
      { ...EDITABLE, bot: { ...BOT, botChatId: "chat-2" } },
      server,
    );
    await expectNoDraft();
    view.rerender(EDITABLE, server);

    await expectNoDraft();
  });

  it("starts another signed-in account clean, and does not bring the first account's edits back", async () => {
    const server = createServer(enabled);
    const user = userEvent.setup();
    mount(server, EDITABLE);
    await draftEdits(user);

    signIn("user-2");
    await expectNoDraft();
    signIn("user-1");

    await expectNoDraft();
  });

  it("reads each client's answers apart, even for the same bot and account", async () => {
    const first = createServer({ channels: [NOT_CONNECTED_SLACK] });
    const second = createServer({ channels: [ENABLED_SLACK] });
    const view = mount(first, EDITABLE);

    await screen.findByText("Not connected");
    view.rerender(EDITABLE, second);

    await screen.findByText("Connected");
    expect(opsOf(second, "channels.list")).toHaveLength(1);
    expect(screen.queryByText("Not connected")).toBeNull();
    view.rerender(EDITABLE, first);
    await screen.findByText("Not connected");
    expect(screen.queryByText("Connected")).toBeNull();
  });
});

describe("a taken handle", () => {
  it("is marked on a rename Save sent, while the field shows that handle, and clears once the person types another", async () => {
    const server = createServer({
      channels: [ENABLED_SLACK],
      channelUpdateFailure: { kind: "channel_refused", code: "handle_taken" },
    });
    const user = userEvent.setup();
    mount(server, EDITABLE);

    await sectionLoaded();
    await user.clear(handleInput());
    await user.type(handleInput(), "taken-name");
    await user.click(buttonNamed("Save"));

    await screen.findByText("That handle is taken in Slack.");
    expect(saveResult()).toBe("Handle:false");
    expect(handleInput().value).toBe("taken-name");
    expect(handleInput().getAttribute("aria-invalid")).toBe("true");
    await user.type(handleInput(), "2");
    expect(screen.queryByText("That handle is taken in Slack.")).toBeNull();
    expect(handleInput().value).toBe("taken-name2");
  });

  it("replaces a stored refusal with validation on edit, then offers Connect for a valid handle", async () => {
    const server = createServer({
      channels: [{ ...DISABLED_SLACK, refusal: "handle_taken" }],
    });
    const user = userEvent.setup();
    mount(server, EDITABLE);

    await sectionLoaded();

    expect(screen.getByText("That handle is taken in Slack.")).not.toBeNull();
    expect(handleInput().value).toBe("triage-bot");
    await user.type(handleInput(), "2");
    expect(screen.queryByText("That handle is taken in Slack.")).toBeNull();

    await user.clear(handleInput());
    await user.type(handleInput(), "has space");
    const hint = screen.getByText(/^Start with a letter or number/);
    expect(handleInput().getAttribute("aria-describedby")).toBe(hint.id);
    expect(handleInput().getAttribute("aria-invalid")).toBe("true");
    expect(buttonNamed("Connect Slack").disabled).toBe(true);

    await user.clear(handleInput());
    await user.type(handleInput(), "clean-handle");

    expect(handleInput().getAttribute("aria-invalid")).toBe("false");
    expect(buttonNamed("Connect Slack").disabled).toBe(false);
    expect(
      screen.getByText("Select Connect to use this handle now."),
    ).not.toBeNull();
    expect(pendingFields()).toBe("");
    expect(opsOf(server, "channels.update")).toHaveLength(0);
  });
});

describe("a write that lost to a newer one", () => {
  it("keeps the person's picks on the row read again, drops the edit of a row another writer removed, and sends the fresh version on the next Save", async () => {
    const server = createServer({
      channels: [ENABLED_SLACK],
      bindings: [MENTION_ONLY, BUSY],
      bindingUpdateFailure: { kind: "stale" },
    });
    const user = userEvent.setup();
    mount(server, EDITABLE);

    await screen.findByText("general");
    await user.click(nth(checkboxes("Every message"), 0));
    await user.click(nth(checkboxes("Mention"), 1));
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
    });
    await waitFor(() => {
      expect(isChecked(nth(checkboxes("Emoji"), 0))).toBe(true);
    });
    expect(inputNamed("Emoji").value).toBe("eyes");
    expect(isChecked(nth(checkboxes("Every message"), 0))).toBe(true);
    expect(isChecked(nth(checkboxes("Mention"), 0))).toBe(true);
    expect(checkboxes("Mention")).toHaveLength(1);
    expect(screen.queryByText("C9")).toBeNull();
    expect(pendingFields()).toBe("Channels");
    expect(buttonNamed("Save").disabled).toBe(false);

    const sentBefore = server.requests.length;
    server.state.bindingUpdateFailure = null;
    await user.click(buttonNamed("Save"));

    await waitFor(() => {
      expect(saveResult()).toBe("Channels:true");
    });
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
    const user = userEvent.setup();
    mount(server, EDITABLE);

    await chooseAudience(user, "People with access to this bot");
    expect(pendingFields()).toBe("Who can message");
    server.state.audience = { audience: "environment", updatedAt: LATER };
    await user.click(buttonNamed("Save"));

    await waitFor(() => {
      expect(saveResult()).toBe("Who can message:false");
    });
    expect(
      screen.getByRole("combobox", { name: "Who can message" }).textContent,
    ).toContain("People with access to this bot");
    expect(pendingFields()).toBe("Who can message");

    server.state.audienceUpdateFailure = null;
    await user.click(buttonNamed("Save"));

    await waitFor(() => {
      expect(saveResult()).toBe("Who can message:true");
    });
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
    const server = createServer({
      channels: [ENABLED_SLACK],
      bindings: [MENTION_ONLY],
      removeGate: gate.promise,
    });
    const user = userEvent.setup();
    mount(server, EDITABLE);

    await screen.findByText("general");
    await user.click(nth(screen.getAllByRole("button", { name: "Remove" }), 0));
    await addChannelNamed(user, /general/);
    expect(pendingFields()).toBe("Channels");
    await user.click(buttonNamed("Save"));
    await waitFor(() => {
      expect(opsOf(server, "bindings.remove")).toHaveLength(1);
    });
    gate.resolve();

    await waitFor(() => {
      expect(opsOf(server, "bindings.create")).toHaveLength(1);
    });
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
    const server = createServer(enabled);
    const user = userEvent.setup();
    const view = mount(server, EDITABLE);

    await screen.findByText("general");
    await user.click(nth(checkboxes("Every message"), 0));
    expect(buttonNamed("Save").disabled).toBe(false);
    server.state.bindingsFailure = { kind: "unavailable" };
    await refetch(view.queryClient, "bindings");

    await screen.findByText("list outage");
    expect(buttonNamed("Save").disabled).toBe(true);
    server.state.bindingsFailure = null;
    await user.click(
      within(screen.getByRole("group", { name: "Channels" })).getByRole(
        "button",
        { name: "Retry" },
      ),
    );

    await screen.findByText("list ready");
    expect(isChecked(nth(checkboxes("Every message"), 0))).toBe(true);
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
    });
  });

  it("holds Save while the rows are read afresh, and the edit is still there when they answer", async () => {
    const server = createServer(enabled);
    const user = userEvent.setup();
    const view = mount(server, EDITABLE);

    await screen.findByText("general");
    await user.click(nth(checkboxes("Every message"), 0));
    const gate = Promise.withResolvers<void>();
    server.state.bindingsGate = gate.promise;
    act(() => {
      void view.queryClient.resetQueries({
        queryKey: ["bot-connector-settings", "bindings"],
      });
    });

    await screen.findByText("list pending");
    expect(buttonNamed("Save").disabled).toBe(true);
    gate.resolve();

    await screen.findByText("list ready");
    expect(isChecked(nth(checkboxes("Every message"), 0))).toBe(true);
    expect(pendingFields()).toBe("Channels");
    expect(buttonNamed("Save").disabled).toBe(false);
  });

  it("holds Save through a channels outage, and sends the typed handle once Retry answers", async () => {
    const server = createServer({ channels: [ENABLED_SLACK] });
    const user = userEvent.setup();
    const view = mount(server, EDITABLE);

    await sectionLoaded();
    await user.clear(handleInput());
    await user.type(handleInput(), "night-watch");
    expect(pendingFields()).toBe("Handle");
    server.state.channelsFailure = { kind: "unavailable" };
    await refetch(view.queryClient, "channels");

    await screen.findByText("channels failed");
    expect(buttonNamed("Save").disabled).toBe(true);
    server.state.channelsFailure = null;
    await user.click(buttonNamed("Retry"));

    await screen.findByText("channels loaded");
    expect(handleInput().value).toBe("night-watch");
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
    });
  });

  it("holds Save through an audience outage, and sends the pick once Retry under the select answers", async () => {
    const server = createServer({ channels: [ENABLED_SLACK] });
    const user = userEvent.setup();
    const view = mount(server, EDITABLE);

    await chooseAudience(user, "Everyone in the environment");
    expect(pendingFields()).toBe("Who can message");
    server.state.audienceFailure = { kind: "unavailable" };
    await refetch(view.queryClient, "audience");

    await screen.findByText("Couldn't load Channels.");
    expect(buttonNamed("Save").disabled).toBe(true);
    expect(
      within(screen.getByRole("region", { name: "Channels" })).getByRole(
        "combobox",
        { name: "Who can message" },
      ).textContent,
    ).toContain("Everyone in the environment");
    server.state.audienceFailure = null;
    await user.click(buttonNamed("Retry"));

    await waitFor(() => {
      expect(screen.queryByText("Couldn't load Channels.")).toBeNull();
    });
    expect(buttonNamed("Save").disabled).toBe(false);
    await user.click(buttonNamed("Save"));

    await waitFor(() => {
      expect(opsOf(server, "audience.update")).toEqual([
        {
          op: "audience.update",
          write: { ...BOT, audience: "environment", updatedAt: STAMP },
        },
      ]);
    });
  });

  it("does not hold a handle edit for a bindings outage it does not rest on", async () => {
    const server = createServer({
      ...enabled,
      bindingsFailure: { kind: "unavailable" },
    });
    const user = userEvent.setup();
    mount(server, EDITABLE);

    await screen.findByText("list outage");
    await user.clear(handleInput());
    await user.type(handleInput(), "night-watch");

    expect(pendingFields()).toBe("Handle");
    expect(buttonNamed("Save").disabled).toBe(false);
  });
});

describe("a channels read in error", () => {
  it("holds Save while it is refused, and the edit is still pending when it answers again", async () => {
    const server = createServer({
      channels: [ENABLED_SLACK],
      bindings: [MENTION_ONLY],
    });
    const user = userEvent.setup();
    const view = mount(server, EDITABLE);

    await screen.findByText("general");
    await user.click(nth(checkboxes("Every message"), 0));
    expect(pendingFields()).toBe("Channels");
    expect(
      screen.getByText("Select Save to apply your changes to Channels."),
    ).not.toBeNull();
    server.state.channelsFailure = { kind: "forbidden" };
    await refetch(view.queryClient, "channels");

    await screen.findByText("channels failed");
    expect(buttonNamed("Save").disabled).toBe(true);
    expect(pendingFields()).toBe("");
    server.state.channelsFailure = null;
    await refetch(view.queryClient, "channels");

    await screen.findByText("channels loaded");
    expect(isChecked(nth(checkboxes("Every message"), 0))).toBe(true);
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
    const server = createServer({
      channels: [ENABLED_SLACK],
      bindings: [MENTION_ONLY, BUSY],
      removeGate: gate.promise,
    });
    const user = userEvent.setup();
    mount(server, EDITABLE);

    await screen.findByText("C9");
    await user.click(nth(screen.getAllByRole("button", { name: "Remove" }), 0));
    await user.click(nth(checkboxes("Mention"), 0));
    expect(pendingFields()).toBe("Channels");
    await user.click(buttonNamed("Save"));
    await waitFor(() => {
      expect(opsOf(server, "bindings.remove")).toHaveLength(1);
    });
    signIn("user-2");
    gate.resolve();

    await waitFor(() => {
      expect(saveResult()).toBe("Channels:false");
    });
    expect(opsOf(server, "bindings.update")).toEqual([]);
    expect(opsOf(server, "bindings.create")).toEqual([]);
  });

  it("does not send a draft from before the same person signed out and in again", async () => {
    const server = createServer({
      channels: [ENABLED_SLACK],
      bindings: [MENTION_ONLY],
    });
    const user = userEvent.setup();
    mount(server, EDITABLE);

    await screen.findByText("general");
    await user.click(nth(checkboxes("Every message"), 0));
    expect(pendingFields()).toBe("Channels");
    act(() => {
      signOut();
    });
    signIn("user-1");

    await screen.findByText("general");
    expect(pendingFields()).toBe("");
    expect(isChecked(nth(checkboxes("Every message"), 0))).toBe(false);
    const sentBefore = server.requests.length;
    await user.click(buttonNamed("Save"));

    expect(writeRequests(server, sentBefore)).toEqual([]);
  });

  it("starts clean under a replacement client for the same account and server", async () => {
    const server = createServer({
      channels: [ENABLED_SLACK],
      bindings: [MENTION_ONLY],
    });
    const user = userEvent.setup();
    const view = mount(server, EDITABLE);

    await screen.findByText("general");
    await user.click(nth(checkboxes("Every message"), 0));
    expect(pendingFields()).toBe("Channels");
    view.rerender(EDITABLE, { ...server, client: server.newClient() });

    await screen.findByText("general");
    expect(pendingFields()).toBe("");
    expect(isChecked(nth(checkboxes("Every message"), 0))).toBe(false);
  });
});

describe("what a lost write leaves held", () => {
  it("does not send a toggle that was undone, so it cannot override another writer's newer value", async () => {
    const server = createServer({
      channels: [ENABLED_SLACK],
      bindings: [MENTION_ONLY],
      bindingUpdateFailure: { kind: "stale" },
    });
    const user = userEvent.setup();
    mount(server, EDITABLE);

    await screen.findByText("general");
    await user.click(nth(checkboxes("Mention"), 0));
    await user.click(nth(checkboxes("Mention"), 0));
    expect(pendingFields()).toBe("");
    await user.click(nth(checkboxes("Every message"), 0));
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
    });
    await waitFor(() => {
      expect(isChecked(nth(checkboxes("Mention"), 0))).toBe(false);
    });
    expect(isChecked(nth(checkboxes("Every message"), 0))).toBe(true);
    const sentBefore = server.requests.length;
    server.state.bindingUpdateFailure = null;
    await user.click(buttonNamed("Save"));

    await waitFor(() => {
      expect(saveResult()).toBe("Channels:true");
    });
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
    const user = userEvent.setup();
    const view = mount(server, EDITABLE);

    await screen.findByText("general");
    await addChannelNamed(user, /random/);
    await user.click(nth(checkboxes("Every message"), 0));
    expect(pendingFields()).toBe("Channels");
    await user.click(buttonNamed("Save"));

    await waitFor(() => {
      expect(saveResult()).toBe("Channels:false");
    });
    expect(opsOf(server, "bindings.create")).toHaveLength(1);
    await waitFor(() => {
      expect(checkboxes("Mention")).toHaveLength(2);
    });
    expect(screen.getByText("random")).not.toBeNull();
    expect(pendingFields()).toBe("Channels");
    server.state.bindings = server.state.bindings.filter(
      (row) => row.scopeKey !== "channel:C2",
    );
    await refetch(view.queryClient, "bindings");

    await waitFor(() => {
      expect(checkboxes("Mention")).toHaveLength(1);
    });
    const sentBefore = server.requests.length;
    server.state.bindingUpdateFailure = null;
    await user.click(buttonNamed("Save"));

    await waitFor(() => {
      expect(saveResult()).toBe("Channels:true");
    });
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
    const user = userEvent.setup();
    const view = mount(server, EDITABLE);

    await screen.findByText("general");
    await user.click(nth(checkboxes("Every message"), 0));
    await chooseAudience(user, "Everyone in the environment");
    expect(pendingFields()).toBe("Channels,Who can message");
    await user.click(buttonNamed("Save"));

    await waitFor(() => {
      expect(saveResult()).toBe("Channels:false,Who can message:true");
    });
    expect(pendingFields()).toBe("Channels");
    server.state.audience = { audience: "bot_access", updatedAt: LATER };
    await refetch(view.queryClient, "audience");

    await waitFor(() => {
      expect(
        screen.getByRole("combobox", { name: "Who can message" }).textContent,
      ).toContain("People with access to this bot");
    });
    server.state.bindingUpdateFailure = null;
    await user.click(buttonNamed("Save"));

    await waitFor(() => {
      expect(saveResult()).toBe("Channels:true");
    });
    expect(opsOf(server, "audience.update")).toHaveLength(1);
  });
});

describe("an answer from a session that has moved on", () => {
  it("never shows a read the old session asked for once the same person signed in again", async () => {
    const gate = Promise.withResolvers<void>();
    const server = createServer({
      channels: [ENABLED_SLACK],
      bindings: [MENTION_ONLY],
    });
    const user = userEvent.setup();
    const view = mount(server, EDITABLE);

    await screen.findByText("general");
    await user.click(nth(checkboxes("Every message"), 0));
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
    });
    act(() => {
      signOut();
    });
    server.state.bindings = [BUSY];
    signIn("user-1");
    await screen.findByText("list pending");
    gate.resolve();

    await screen.findByText("C9");
    await waitFor(() => {
      expect(view.queryClient.isFetching()).toBe(0);
    });
    expect(screen.queryByText("general")).toBeNull();
    expect(pendingFields()).toBe("");
  });

  it("does not let a Connect answered after the session moved replace the new session's channel", async () => {
    const gate = Promise.withResolvers<void>();
    const server = createServer({
      channels: [DISABLED_SLACK],
      channelUpdateGate: gate.promise,
    });
    const user = userEvent.setup();
    const view = mount(server, EDITABLE);

    await sectionLoaded();
    await user.click(buttonNamed("Connect Slack"));
    await waitFor(() => {
      expect(opsOf(server, "channels.update")).toHaveLength(1);
    });
    act(() => {
      signOut();
    });
    server.state.channels = [NOT_CONNECTED_SLACK];
    signIn("user-1");
    await screen.findByText("Not connected");
    gate.resolve();

    await waitFor(() => {
      expect(view.queryClient.isMutating()).toBe(0);
    });
    expect(server.state.channels).toMatchObject([
      { state: "connected", enabled: true },
    ]);
    expect(screen.getByText("Not connected")).not.toBeNull();
    expect(screen.queryByText("Connected")).toBeNull();
  });
});

/** Every control of the section is off, or the section is not drawn at all. */
function expectNoControlOn(): void {
  for (const name of [
    "Connect Slack",
    "Disconnect Slack",
    "Add channel",
    "Remove",
  ]) {
    for (const button of screen.queryAllByRole("button", { name })) {
      expect(button.hasAttribute("disabled")).toBe(true);
    }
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
    const user = userEvent.setup();
    const view = mount(server, EDITABLE);

    await screen.findByText("general");
    await user.click(nth(checkboxes("Every message"), 0));
    expect(pendingFields()).toBe("Channels");
    const sentBefore = server.requests.length;
    server.moveClientIdentity("user-2");
    view.rerender(EDITABLE, server);

    expectNoControlOn();
    expect(pendingFields()).toBe("");
    await user.click(buttonNamed("Save"));
    expect(server.requests.slice(sentBefore)).toEqual([]);
  });

  it("keeps Connect off", async () => {
    const server = createServer({ channels: [DISABLED_SLACK] });
    const view = mount(server, EDITABLE);

    await sectionLoaded();
    expect(buttonNamed("Connect Slack").disabled).toBe(false);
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

    await sectionLoaded();
    await waitFor(() => {
      expect(opsOf(server, "options.list")).toHaveLength(1);
    });
    server.moveClientIdentity("user-2");
    view.rerender(EDITABLE, server);
    gate.resolve();

    await waitFor(() => {
      expect(view.queryClient.isFetching()).toBe(0);
    });
    expect(opsOf(server, "options.list")).toHaveLength(1);
    expect(secondPagesAsked(server)).toBe(0);
  });

  it("leaves the next page to the new session's own read when the same person signed in again", async () => {
    const gate = Promise.withResolvers<void>();
    const server = createServer({ ...twoPages, optionsGate: gate.promise });
    const view = mount(server, EDITABLE);

    await sectionLoaded();
    await waitFor(() => {
      expect(opsOf(server, "options.list")).toHaveLength(1);
    });
    act(() => {
      signOut();
    });
    signIn("user-1");
    await waitFor(() => {
      expect(opsOf(server, "options.list")).toHaveLength(2);
    });
    gate.resolve();

    await waitFor(() => {
      expect(view.queryClient.isFetching()).toBe(0);
    });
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
    const user = userEvent.setup();
    mount(server, EDITABLE);

    await screen.findByText("general");
    await user.click(nth(checkboxes("Every message"), 0));
    expect(pendingFields()).toBe("Channels");
    const channelsBefore = opsOf(server, "channels.list").length;
    const bindingsBefore = opsOf(server, "bindings.list").length;
    act(() => {
      signOut();
      signIn("user-1");
    });

    await waitFor(() => {
      expect(opsOf(server, "channels.list")).toHaveLength(channelsBefore + 1);
    });
    await waitFor(() => {
      expect(opsOf(server, "bindings.list")).toHaveLength(bindingsBefore + 1);
    });
    await screen.findByText("general");
    expect(pendingFields()).toBe("");
    expect(isChecked(nth(checkboxes("Every message"), 0))).toBe(false);
  });
});

describe("the install a channel setting belongs to", () => {
  it("holds a setting while its install is disconnected, and gives it back when the same install reconnects", async () => {
    const server = createServer({
      channels: [ENABLED_SLACK],
      bindings: [MENTION_ONLY],
    });
    const user = userEvent.setup();
    const view = mount(server, EDITABLE);

    await screen.findByText("general");
    await user.click(nth(checkboxes("Every message"), 0));
    expect(pendingFields()).toBe("Channels");
    const sentBefore = server.requests.length;
    server.state.channels = [NOT_CONNECTED_SLACK];
    await refetch(view.queryClient, "channels");
    await refetch(view.queryClient, "bindings");

    await screen.findByText("Not connected");
    expect(buttonNamed("Open Connectors to set up Slack")).not.toBeNull();
    expect(screen.queryAllByRole("checkbox")).toHaveLength(0);
    expect(screen.queryByRole("button", { name: "Add channel" })).toBeNull();
    expect(screen.queryByText("general")).toBeNull();
    server.state.channels = [ENABLED_SLACK];
    await refetch(view.queryClient, "channels");
    await refetch(view.queryClient, "bindings");

    await screen.findByText("general");
    expect(isChecked(nth(checkboxes("Every message"), 0))).toBe(true);
    expect(pendingFields()).toBe("Channels");
    expect(writeRequests(server, sentBefore)).toEqual([]);
    expect(server.state.bindings).toEqual([MENTION_ONLY]);
  });

  it("reads a different install like one never configured, never removes the old settings, and creates under the new install", async () => {
    const server = createServer({
      channels: [ENABLED_SLACK],
      bindings: [MENTION_ONLY],
    });
    const user = userEvent.setup();
    const view = mount(server, EDITABLE);

    await screen.findByText("general");
    await user.click(nth(checkboxes("Every message"), 0));
    expect(pendingFields()).toBe("Channels");
    const sentBefore = server.requests.length;
    server.state.channels = [{ ...ENABLED_SLACK, installKey: "T2" }];
    server.state.bindings = [];
    await refetch(view.queryClient, "channels");
    await refetch(view.queryClient, "bindings");

    await waitFor(() => {
      expect(screen.queryByText("general")).toBeNull();
    });
    expect(screen.queryAllByRole("checkbox")).toHaveLength(0);
    expect(pendingFields()).toBe("");
    await waitFor(() => {
      expect(
        server.requests.some(
          (request) =>
            request.op === "options.list" && request.query.installKey === "T2",
        ),
      ).toBe(true);
    });
    await user.click(buttonNamed("Save"));
    expect(writeRequests(server, sentBefore)).toEqual([]);

    await addChannelNamed(user, /random/);
    await user.click(buttonNamed("Save"));

    await waitFor(() => {
      expect(opsOf(server, "bindings.create")).toHaveLength(1);
    });
    expect(opsOf(server, "bindings.create")[0]).toMatchObject({
      binding: { installKey: "T2", scopeKey: "channel:C2" },
    });
    expect(opsOf(server, "bindings.update")).toEqual([]);
    expect(opsOf(server, "bindings.remove")).toEqual([]);
  });
});
