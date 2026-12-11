import { act, cleanup, screen, waitFor, within } from "@testing-library/react";
import { userEvent, type UserEvent } from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  BOT,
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
    const server = createServer(enabled);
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

  it("is marked from the server's stored refusal until the first edit of the field", async () => {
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
  });
});

describe("a write that lost to a newer one", () => {
  it("reports the channels field failed and shows the stored row instead of the held edit", async () => {
    const server = createServer({
      channels: [ENABLED_SLACK],
      bindings: [MENTION_ONLY],
      bindingUpdateFailure: { kind: "stale" },
    });
    const user = userEvent.setup();
    mount(server, EDITABLE);

    await screen.findByText("general");
    await user.click(nth(checkboxes("Every message"), 0));
    expect(pendingFields()).toBe("Channels");
    server.state.bindings = [
      {
        ...MENTION_ONLY,
        triggers: [
          { kind: "thread_reply", parameters: {} },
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
    expect(isChecked(nth(checkboxes("Mention"), 0))).toBe(false);
    expect(isChecked(nth(checkboxes("Every message"), 0))).toBe(false);
    expect(pendingFields()).toBe("");
  });

  it("reports the audience field failed and shows the stored audience instead of the held edit", async () => {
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
    await waitFor(() => {
      expect(
        screen.getByRole("combobox", { name: "Who can message" }).textContent,
      ).toContain("Everyone in the environment");
    });
    expect(pendingFields()).toBe("");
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

describe("a channels read in error", () => {
  it("leaves nothing to write while it is refused, even for edits made before", async () => {
    const server = createServer({
      channels: [ENABLED_SLACK],
      bindings: [MENTION_ONLY],
    });
    const user = userEvent.setup();
    const view = mount(server, EDITABLE);

    await screen.findByText("general");
    await user.click(nth(checkboxes("Every message"), 0));
    expect(pendingFields()).toBe("Channels");
    server.state.channelsFailure = { kind: "forbidden" };
    await act(async () => {
      await view.queryClient.invalidateQueries({
        queryKey: ["bot-connector-settings", "channels"],
      });
    });

    await screen.findByText("channels failed");
    expect(pendingFields()).toBe("");
  });
});
