import {
  act,
  fireEvent,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { userEvent, type UserEvent } from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import type { ChatAppearance } from "@traycer/protocol/host/epic/chat-appearance";
import type { ConnectorBindingWrite } from "@traycer/protocol/environment/connector-bot-settings";
import {
  DISABLED_SLACK,
  ENABLED_SLACK,
  binding,
  checkboxes,
  createServer,
  nth,
  opsOf,
  isChecked,
  type Server,
} from "@/components/task-bots/bot-channels/__tests__/bot-channels-test-fixtures";
import {
  closeBotSettings,
  openBotSettings,
  useBotSettingsDialogStore,
} from "@/components/task-bots/bot-settings-dialog-store";
import type { ConnectorTriggerDescriptor } from "@traycer/protocol/environment/connector-trigger-descriptors";
import {
  host,
  EPIC_ID,
  OWNER_ID,
  BOT_ID,
  KEY,
  STORED,
  dialogState,
  openDialog,
  saveButton,
  setupDialogChannelsHooks,
} from "./bot-settings-dialog-channels-support";

// The host layer is not under test here: the dialog's own fields reach a host
// client, a support probe or a host mutation, none of which this suite can
// stand up without a host runtime. Each stub below answers "nothing to do" for
// the field it feeds, so only Name and the Channels section are live.
//
// - Support probe: reads the process-wide RPC tier plan, which only a booted
//   app sets. Answering false keeps Mascot and Description read-only and adds
//   no write to Save.
//   A test names the methods its host has in `host.methods`.
vi.mock("@/hooks/host/use-host-supports-method", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/hooks/host/use-host-supports-method")
  >()),
  useHostSupportsMethod: (
    _hostId: string | null,
    method: string | { readonly method: string },
  ) => host.methods.has(typeof method === "string" ? method : method.method),
}));
// - Host client and directory row: both resolve through a mounted host runtime.
vi.mock("@/hooks/host/use-host-client-for-host-id", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/hooks/host/use-host-client-for-host-id")
  >()),
  useHostClientForHostId: () => null,
  useHostDirectoryEntryForHostId: () => null,
}));
// - Host mutations and the rename commit: Save adds none of these writes here,
//   so they only have to exist.
vi.mock("@/hooks/epic/use-epic-chat-mutations", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/hooks/epic/use-epic-chat-mutations")
  >()),
  useEpicArchiveChats: () => ({
    mutateAsync: async (input: {
      readonly chats: ReadonlyArray<{ readonly chatId: string }>;
    }) => {
      host.archived.push(...input.chats.map((chat) => chat.chatId));
      if (host.archiveGate !== null) await host.archiveGate;
      return input.chats.map(() => ({
        status: "fulfilled",
        value: { updated: true },
      }));
    },
  }),
}));
vi.mock(
  "@/hooks/epic/use-epic-set-chat-appearance-mutation",
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import("@/hooks/epic/use-epic-set-chat-appearance-mutation")
    >()),
    useEpicSetChatAppearance: () => ({
      mutateAsync: async (input: { readonly appearance: ChatAppearance }) => {
        host.appearanceWrites += 1;
        host.onAppearanceWrite(input.appearance);
        if (host.appearanceGate !== null) await host.appearanceGate;
        if (host.appearanceAnswerLost) {
          throw new Error("the host connection dropped");
        }
        return { updated: host.appearanceUpdated };
      },
    }),
  }),
);
vi.mock("@/components/epic-canvas/canvas/use-rename-canvas-tab", () => ({
  useRenameCanvasTabCommit: () => () => Promise.resolve(true),
}));
// - Archive's route: reads the record-write routing snapshot of a booted app.
vi.mock(
  "@/hooks/epic/use-epic-record-mutation-client",
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import("@/hooks/epic/use-epic-record-mutation-client")
    >()),
    useRecordWriteServingHostId: (hostId: string | null) => hostId,
  }),
);
// - The viewport query: jsdom has no media-query layout; the dialog form is
//   the one under test, not the phone sheet.
vi.mock("@/hooks/ui/use-mobile-viewport", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/hooks/ui/use-mobile-viewport")>()),
  useIsMobileViewport: () => false,
}));

setupDialogChannelsHooks();

/** The bindings read fails from now on, and the app reads it again. */
async function takeBindingsDown(server: Server): Promise<void> {
  server.state.bindingsFailure = { kind: "unavailable" };
  await act(async () => {
    await dialogState.queryClient.invalidateQueries({
      queryKey: ["bot-connector-settings", "bindings"],
    });
  });
}

describe("the bot settings dialog's Channels section", () => {
  it("draws the section for the bot's full key, and Save sends the edited channel and closes", async () => {
    const server = createServer({
      channels: [ENABLED_SLACK],
      bindings: [STORED],
    });
    const user = userEvent.setup();
    openDialog(server, OWNER_ID, false);

    const dialog = await screen.findByRole("dialog");
    await within(dialog).findByText("general");
    expect(
      within(dialog).getByRole("region", { name: "Channels" }),
    ).not.toBeNull();
    expect(opsOf(server, "channels.list")).toEqual([
      { op: "channels.list", bot: KEY },
    ]);
    expect(saveButton().disabled).toBe(false);
    await user.click(nth(checkboxes("Every message"), 0));
    await user.click(saveButton());

    await waitFor(() => {
      expect(useBotSettingsDialogStore.getState().target).toBeNull();
    });
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(opsOf(server, "bindings.update")).toEqual([
      {
        op: "bindings.update",
        binding: {
          ...STORED,
          triggers: [
            { kind: "thread_reply", parameters: {} },
            { kind: "mention", parameters: {} },
            { kind: "every_message", parameters: {} },
          ],
        },
      },
    ]);
  });

  it("holds Save and the dialog open through a bindings outage, then sends the kept edit on Retry and closes", async () => {
    const server = createServer({
      channels: [ENABLED_SLACK],
      bindings: [STORED],
    });
    const user = userEvent.setup();
    openDialog(server, OWNER_ID, false);

    const dialog = await screen.findByRole("dialog");
    await within(dialog).findByText("general");
    await user.click(nth(checkboxes("Every message"), 0));
    expect(saveButton().disabled).toBe(false);
    await takeBindingsDown(server);

    await within(dialog).findByText("Couldn't load Channels.");
    expect(saveButton().disabled).toBe(true);
    expect(screen.getByRole("dialog")).not.toBeNull();
    expect(useBotSettingsDialogStore.getState().target).toMatchObject({
      taskId: EPIC_ID,
      botChatId: BOT_ID,
    });
    server.state.bindingsFailure = null;
    await user.click(within(dialog).getByRole("button", { name: "Retry" }));

    await within(dialog).findByText("general");
    expect(isChecked(nth(checkboxes("Every message"), 0))).toBe(true);
    expect(saveButton().disabled).toBe(false);
    await user.click(saveButton());

    await waitFor(() => {
      expect(useBotSettingsDialogStore.getState().target).toBeNull();
    });
    expect(opsOf(server, "bindings.update")).toEqual([
      {
        op: "bindings.update",
        binding: {
          ...STORED,
          triggers: [
            { kind: "thread_reply", parameters: {} },
            { kind: "mention", parameters: {} },
            { kind: "every_message", parameters: {} },
          ],
        },
      },
    ]);
  });

  it("keeps the dialog open and the edit when a channel write fails, and says which field", async () => {
    const server = createServer({
      channels: [ENABLED_SLACK],
      bindings: [STORED],
      bindingUpdateFailure: { kind: "unavailable" },
    });
    const user = userEvent.setup();
    openDialog(server, OWNER_ID, false);

    const dialog = await screen.findByRole("dialog");
    await within(dialog).findByText("general");
    await user.click(nth(checkboxes("Every message"), 0));
    await user.click(saveButton());

    await within(dialog).findByText(
      "Couldn't save Channels. Save again to retry.",
    );
    expect(useBotSettingsDialogStore.getState().target).toMatchObject({
      taskId: EPIC_ID,
      botChatId: BOT_ID,
    });
    expect(isChecked(nth(checkboxes("Every message"), 0))).toBe(true);
    await waitFor(() => {
      expect(saveButton().disabled).toBe(false);
    });
    expect(opsOf(server, "bindings.update")).toHaveLength(1);
  });

  it("does not let a held Channels Save close a reopened dialog or erase its edit", async () => {
    const gate = Promise.withResolvers<void>();
    const server = createServer({
      channels: [ENABLED_SLACK],
      bindings: [STORED],
      bindingUpdateGate: gate.promise,
    });
    const user = userEvent.setup();
    openDialog(server, OWNER_ID, false);
    const firstDialog = await screen.findByRole("dialog");
    await within(firstDialog).findByText("general");
    await user.click(nth(checkboxes("Every message"), 0));
    await user.click(saveButton());
    await waitFor(() =>
      expect(opsOf(server, "bindings.update")).toHaveLength(1),
    );

    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    act(() => openBotSettings(EPIC_ID, BOT_ID, null));
    const reopened = await screen.findByRole("dialog");
    await within(reopened).findByText("general");
    const mention = nth(checkboxes("Mention"), 0);
    await user.click(mention);
    expect(isChecked(mention)).toBe(false);

    await act(async () => {
      gate.resolve();
      await gate.promise;
    });
    await waitFor(() => expect(dialogState.queryClient.isMutating()).toBe(0));

    expect(screen.getByRole("dialog")).not.toBeNull();
    expect(useBotSettingsDialogStore.getState().target).toMatchObject({
      taskId: EPIC_ID,
      botChatId: BOT_ID,
    });
    expect(isChecked(nth(checkboxes("Mention"), 0))).toBe(false);
  });
  it("does not let a Telegram claim outlive a closed and reopened bot dialog", async () => {
    const gate = Promise.withResolvers<void>();
    const server = createServer({
      channels: [{ provider: "telegram", state: "not_connected" }],
      claimGate: gate.promise,
    });
    const user = userEvent.setup();
    openDialog(server, OWNER_ID, false);
    const firstDialog = await screen.findByRole("dialog");
    const channels = within(firstDialog).getByRole("region", {
      name: "Channels",
    });
    await user.click(
      await within(channels).findByRole("button", { name: "Connect" }),
    );
    await waitFor(() =>
      expect(opsOf(server, "channels.claim")).toHaveLength(1),
    );

    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    act(() => openBotSettings(EPIC_ID, BOT_ID, null));
    const reopened = await screen.findByRole("dialog");
    await within(reopened).findByRole("region", { name: "Channels" });
    const readsBeforeClaimAnswer = opsOf(server, "channels.list").length;

    await act(async () => {
      gate.resolve();
      await gate.promise;
    });
    await waitFor(() => expect(dialogState.queryClient.isMutating()).toBe(0));

    expect(screen.getByRole("dialog")).not.toBeNull();
    expect(opsOf(server, "channels.list")).toHaveLength(readsBeforeClaimAnswer);
    expect(within(reopened).getByText("Not connected")).not.toBeNull();
  });
  it("draws no Channels and asks the server for nothing when the bot's record names no owner, and Name still edits", async () => {
    const server = createServer({
      channels: [ENABLED_SLACK],
      bindings: [STORED],
    });
    const user = userEvent.setup();
    openDialog(server, null, false);

    const dialog = await screen.findByRole("dialog");
    const name = within(dialog).getByRole("textbox", { name: "Name" });
    if (!(name instanceof HTMLInputElement)) throw new Error("Name");
    expect(name.value).toBe("Triage Bot");
    await user.type(name, " Two");

    expect(name.value).toBe("Triage Bot Two");
    expect(
      within(dialog).queryByRole("region", { name: "Channels" }),
    ).toBeNull();
    expect(saveButton().disabled).toBe(false);
    expect(server.requests).toEqual([]);
  });

  it.each([
    ["a bot with an owner", OWNER_ID],
    ["a bot whose record names no owner", null],
  ])("shows no Slack interest control for %s", async (_name, ownerId) => {
    const server = createServer({
      channels: [ENABLED_SLACK],
      bindings: [STORED],
    });
    openDialog(server, ownerId, false);

    const dialog = await screen.findByRole("dialog");
    await within(dialog).findByRole("textbox", { name: "Name" });

    expect(within(dialog).queryByText("I want this")).toBeNull();
    expect(within(dialog).queryByText("Not available yet")).toBeNull();
  });
});

describe("a Save that lost to another writer in another workspace", () => {
  it("reads everything again, shows the workspace the server now answers for, and sends nothing about the rows it no longer lists", async () => {
    const other: ConnectorBindingWrite = {
      ...binding("b2", "channel:C3", [
        { kind: "thread_reply", parameters: {} },
        { kind: "mention", parameters: {} },
      ]),
      ...KEY,
      installKey: "T2",
    };
    const server: Server = createServer({
      channels: [ENABLED_SLACK],
      bindings: [STORED, other],
      listedInstall: "T1",
      options: [
        { key: "channel:C1", label: "general" },
        { key: "channel:C2", label: "random" },
        { key: "channel:C3", label: "third" },
      ],
      bindingUpdateFailure: { kind: "stale" },
      onBindingUpdateFailure: () => {
        server.state.channels = [{ ...ENABLED_SLACK, installKey: "T2" }];
        server.state.listedInstall = "T2";
      },
    });
    const user = userEvent.setup();
    openDialog(server, OWNER_ID, false);

    const dialog = await screen.findByRole("dialog");
    await within(dialog).findByText("general");
    await user.click(nth(checkboxes("Every message"), 0));
    await user.click(
      within(dialog).getByRole("button", { name: "Add channel" }),
    );
    await user.click(await screen.findByRole("option", { name: /random/ }));
    const before = {
      channels: opsOf(server, "channels.list").length,
      bindings: opsOf(server, "bindings.list").length,
      audience: opsOf(server, "audience.get").length,
    };
    await user.click(saveButton());

    await within(dialog).findByText(
      "Couldn't save Channels. Save again to retry.",
    );
    expect(opsOf(server, "channels.list").length).toBeGreaterThan(
      before.channels,
    );
    expect(opsOf(server, "bindings.list").length).toBeGreaterThan(
      before.bindings,
    );
    expect(opsOf(server, "audience.get").length).toBeGreaterThan(
      before.audience,
    );
    await within(dialog).findByText("third");
    expect(within(dialog).queryByText("general")).toBeNull();
    const sentBefore = server.requests.length;
    await user.click(saveButton());

    await waitFor(() => {
      expect(useBotSettingsDialogStore.getState().target).toBeNull();
    });
    expect(
      server.requests
        .slice(sentBefore)
        .filter(
          (request) =>
            request.op.startsWith("bindings.") && !request.op.endsWith(".list"),
        ),
    ).toEqual([]);
    expect(opsOf(server, "bindings.update")).toHaveLength(1);
    expect(opsOf(server, "bindings.remove")).toEqual([]);
    expect(opsOf(server, "bindings.create")).toHaveLength(1);
    expect(
      server.state.bindings.filter((row) => row.scopeKey === "channel:C2"),
    ).toHaveLength(1);
    expect(server.state.bindings.find((row) => row.id === "b1")).toEqual(
      STORED,
    );
  });
});

const LINEAR_DESCRIPTOR: ConnectorTriggerDescriptor = {
  provider: "linear",
  bindingSchema: {
    scopeKinds: ["repo"],
    triggers: [
      {
        kind: "push",
        label: "Push",
        sender: "either",
        requiresExistingConversation: false,
        addressesBot: false,
        parameters: [{ key: "branch", type: "string", required: true }],
      },
    ],
  },
  installs: [{ installKey: "L1", accountDisplayName: null }],
};

const LINEAR_ROW: ConnectorBindingWrite = {
  ...binding("lt1", "repo:1", [
    { kind: "push", parameters: { branch: "main" } },
  ]),
  provider: "linear",
  installKey: "L1",
  ...KEY,
};

const JIRA_DESCRIPTOR: ConnectorTriggerDescriptor = {
  provider: "jira",
  bindingSchema: LINEAR_DESCRIPTOR.bindingSchema,
  installs: [{ installKey: "J1", accountDisplayName: null }],
};

const JIRA_ROW: ConnectorBindingWrite = {
  ...binding("jt1", "repo:9", [
    { kind: "push", parameters: { branch: "main" } },
  ]),
  provider: "jira",
  installKey: "J1",
  ...KEY,
};

function triggerInput(testId: string): HTMLInputElement {
  const element = screen.getByTestId(testId);
  if (!(element instanceof HTMLInputElement)) throw new Error(testId);
  return element;
}

interface Deferred {
  readonly promise: Promise<void>;
  resolve: () => void;
}

function deferred(): Deferred {
  let resolve = (): void => undefined;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

describe("the bot settings dialog's Triggers section", () => {
  it.each([
    ["serves no descriptors route", { kind: "not_found" }],
    ["refuses the descriptors read", { kind: "forbidden" }],
  ] as const)(
    "draws no Triggers section when the server %s, and Save writes none",
    async (_name, failure) => {
      const server = createServer({
        channels: [DISABLED_SLACK],
        bindings: [LINEAR_ROW],
        descriptors: [LINEAR_DESCRIPTOR],
        descriptorsFailure: failure,
      });
      const user = userEvent.setup();
      openDialog(server, OWNER_ID, false);

      const dialog = await screen.findByRole("dialog");
      await waitFor(() => {
        expect(opsOf(server, "descriptors.list").length).toBeGreaterThan(0);
      });
      await waitFor(() => {
        expect(saveButton().disabled).toBe(false);
      });
      expect(within(dialog).queryByTestId("bot-triggers")).toBeNull();
      expect(within(dialog).queryByText("Couldn't load Triggers.")).toBeNull();
      expect(
        within(dialog).queryByRole("textbox", { name: "branch" }),
      ).toBeNull();
      await user.click(saveButton());

      await waitFor(() => {
        expect(useBotSettingsDialogStore.getState().target).toBeNull();
      });
      expect(opsOf(server, "bindings.update")).toHaveLength(0);
      expect(opsOf(server, "bindings.create")).toHaveLength(0);
      expect(opsOf(server, "bindings.remove")).toHaveLength(0);
    },
  );

  it("sends a trigger edit on the dialog Save and closes", async () => {
    const server = createServer({
      channels: [DISABLED_SLACK],
      bindings: [LINEAR_ROW],
      descriptors: [LINEAR_DESCRIPTOR],
    });
    const user = userEvent.setup();
    openDialog(server, OWNER_ID, false);

    const dialog = await screen.findByRole("dialog");
    const branch = await within(dialog).findByRole("textbox", {
      name: "branch",
    });
    fireEvent.change(branch, { target: { value: "release" } });
    await waitFor(() => {
      expect(saveButton().disabled).toBe(false);
    });
    await user.click(saveButton());

    await waitFor(() => {
      expect(useBotSettingsDialogStore.getState().target).toBeNull();
    });
    expect(opsOf(server, "descriptors.list").length).toBeGreaterThan(0);
    expect(opsOf(server, "bindings.update")).toEqual([
      {
        op: "bindings.update",
        binding: {
          ...LINEAR_ROW,
          triggers: [{ kind: "push", parameters: { branch: "release" } }],
        },
      },
    ]);
    expect(opsOf(server, "bindings.create")).toHaveLength(0);
  });

  it("draws a stored row when the provider is listed with no installs, and draws GitHub beside it", async () => {
    const server = createServer({
      channels: [DISABLED_SLACK],
      bindings: [LINEAR_ROW],
      descriptors: [
        {
          provider: "github",
          bindingSchema: LINEAR_DESCRIPTOR.bindingSchema,
          installs: [{ installKey: "G1", accountDisplayName: "octocat" }],
        },
        { ...LINEAR_DESCRIPTOR, installs: [] },
      ],
    });
    const user = userEvent.setup();
    openDialog(server, OWNER_ID, false);

    const dialog = await screen.findByRole("dialog");
    const branch = await within(dialog).findByRole("textbox", {
      name: "branch",
    });
    expect(branch).toBeTruthy();
    expect(
      within(dialog).getByTestId("bot-trigger-connectors-linear"),
    ).toBeTruthy();
    expect(within(dialog).getByText("GitHub")).toBeTruthy();
    expect(within(dialog).getByText("octocat")).toBeTruthy();
    await waitFor(() => {
      expect(saveButton().disabled).toBe(false);
    });
    await user.click(saveButton());

    await waitFor(() => {
      expect(useBotSettingsDialogStore.getState().target).toBeNull();
    });
    expect(opsOf(server, "bindings.remove")).toHaveLength(0);
    expect(opsOf(server, "bindings.update")).toHaveLength(0);
    expect(opsOf(server, "bindings.create")).toHaveLength(0);
  });

  it("does not offer a provider the descriptor omits, and does not delete its row", async () => {
    const server = createServer({
      channels: [DISABLED_SLACK],
      bindings: [LINEAR_ROW],
      descriptors: [],
    });
    const user = userEvent.setup();
    openDialog(server, OWNER_ID, false);

    const dialog = await screen.findByRole("dialog");
    await waitFor(() => {
      expect(opsOf(server, "descriptors.list").length).toBeGreaterThan(0);
    });
    expect(within(dialog).queryByTestId("bot-triggers")).toBeNull();
    expect(within(dialog).queryByText("Linear")).toBeNull();
    await waitFor(() => {
      expect(saveButton().disabled).toBe(false);
    });
    await user.click(saveButton());

    await waitFor(() => {
      expect(useBotSettingsDialogStore.getState().target).toBeNull();
    });
    expect(opsOf(server, "bindings.remove")).toHaveLength(0);
    expect(opsOf(server, "bindings.update")).toHaveLength(0);
    expect(opsOf(server, "bindings.create")).toHaveLength(0);
  });

  it("shows the load failure when the descriptor read is unavailable, and writes nothing", async () => {
    const server = createServer({
      channels: [DISABLED_SLACK],
      bindings: [LINEAR_ROW],
      descriptorsFailure: { kind: "unavailable" },
    });
    openDialog(server, OWNER_ID, false);

    const dialog = await screen.findByRole("dialog");
    expect(
      await within(dialog).findByText("Couldn't load Triggers."),
    ).toBeTruthy();
    expect(
      within(dialog).queryByRole("textbox", { name: "branch" }),
    ).toBeNull();
    expect(opsOf(server, "bindings.remove")).toHaveLength(0);
    expect(opsOf(server, "bindings.update")).toHaveLength(0);
    expect(opsOf(server, "bindings.create")).toHaveLength(0);
  });

  it("keeps a closed provider's edit when another provider's save lands", async () => {
    const server = createServer({
      channels: [DISABLED_SLACK],
      bindings: [LINEAR_ROW, JIRA_ROW],
      descriptors: [LINEAR_DESCRIPTOR, JIRA_DESCRIPTOR],
    });
    const user = userEvent.setup();
    openDialog(server, OWNER_ID, false);

    const dialog = await screen.findByRole("dialog");
    const linear = await within(dialog).findByTestId(
      "bot-trigger-param-lt1-push-branch",
    );
    const jira = await within(dialog).findByTestId(
      "bot-trigger-param-jt1-push-branch",
    );
    fireEvent.change(linear, { target: { value: "release" } });
    fireEvent.change(jira, { target: { value: "held" } });
    server.state.optionsClosed = ["jira"];
    await act(async () => {
      await dialogState.queryClient.invalidateQueries({
        queryKey: ["bot-connector-settings", "options"],
      });
    });

    await waitFor(() => {
      expect(triggerInput("bot-trigger-param-jt1-push-branch").disabled).toBe(
        true,
      );
    });
    expect(triggerInput("bot-trigger-param-jt1-push-branch").value).toBe(
      "held",
    );
    expect(triggerInput("bot-trigger-param-lt1-push-branch").value).toBe(
      "release",
    );
    await user.click(saveButton());

    expect(
      await screen.findByText("Couldn't save Triggers. Save again to retry."),
    ).toBeTruthy();
    expect(screen.getByRole("dialog")).toBeTruthy();
    expect(useBotSettingsDialogStore.getState().target).not.toBeNull();
    expect(opsOf(server, "bindings.update")).toEqual([
      {
        op: "bindings.update",
        binding: {
          ...LINEAR_ROW,
          triggers: [{ kind: "push", parameters: { branch: "release" } }],
        },
      },
    ]);
    expect(triggerInput("bot-trigger-param-jt1-push-branch").value).toBe(
      "held",
    );
    expect(opsOf(server, "bindings.create")).toHaveLength(0);
    expect(opsOf(server, "bindings.remove")).toHaveLength(0);

    server.state.optionsClosed = [];
    await act(async () => {
      await dialogState.queryClient.invalidateQueries({
        queryKey: ["bot-connector-settings", "options"],
      });
    });
    await waitFor(() => {
      expect(triggerInput("bot-trigger-param-jt1-push-branch").disabled).toBe(
        false,
      );
      expect(saveButton().disabled).toBe(false);
    });
    expect(triggerInput("bot-trigger-param-jt1-push-branch").value).toBe(
      "held",
    );
    await user.click(saveButton());

    await waitFor(() => {
      expect(useBotSettingsDialogStore.getState().target).toBeNull();
    });
    expect(opsOf(server, "bindings.update")).toHaveLength(2);
    expect(opsOf(server, "bindings.update")[0]).toMatchObject({
      op: "bindings.update",
      binding: { id: "lt1", installKey: "L1" },
    });
    expect(opsOf(server, "bindings.update")[1]).toMatchObject({
      op: "bindings.update",
      binding: {
        id: "jt1",
        installKey: "J1",
        triggers: [{ kind: "push", parameters: { branch: "held" } }],
      },
    });
  });

  it("does not close a reopened dialog when an older save answers", async () => {
    const { server, held } = await saveWithHeldAnswer(null);

    act(() => {
      closeBotSettings();
    });
    await waitFor(() => {
      expect(screen.queryByRole("dialog")).toBeNull();
    });

    act(() => {
      openBotSettings(EPIC_ID, BOT_ID, null);
    });
    const reopened = await screen.findByRole("dialog");
    await waitFor(() => {
      expect(triggerInput("bot-trigger-param-lt1-push-branch").value).toBe(
        "old",
      );
    });
    fireEvent.change(
      within(reopened).getByTestId("bot-trigger-param-lt1-push-branch"),
      { target: { value: "fresh" } },
    );

    server.state.bindingUpdateGate = null;
    held.resolve();
    await waitFor(() => {
      expect(dialogState.queryClient.isMutating()).toBe(0);
    });

    expect(useBotSettingsDialogStore.getState().target).not.toBeNull();
    expect(screen.getByRole("dialog")).toBeTruthy();
    expect(triggerInput("bot-trigger-param-lt1-push-branch").value).toBe(
      "fresh",
    );
    expect(
      screen.queryByText("Couldn't save Triggers. Save again to retry."),
    ).toBeNull();
    expect(opsOf(server, "bindings.update")).toHaveLength(1);
  });

  it("gives a dialog opened again over a pending save its own form, which the old save's failure does not reach", async () => {
    const { server, held } = await saveWithHeldAnswer({ kind: "unavailable" });
    const pressedOn = useBotSettingsDialogStore.getState().target;

    act(() => {
      openBotSettings(EPIC_ID, BOT_ID, null);
    });
    const opening = useBotSettingsDialogStore.getState().target;
    expect(opening?.opening).not.toBe(pressedOn?.opening);
    const dialog = screen.getByRole("dialog");
    const name = within(dialog).getByRole("textbox", { name: "Name" });
    expect(name).toHaveProperty("disabled", false);

    server.state.bindingUpdateGate = null;
    held.resolve();
    await waitFor(() => {
      expect(dialogState.queryClient.isMutating()).toBe(0);
    });

    expect(useBotSettingsDialogStore.getState().target).toBe(opening);
    expect(screen.getByRole("dialog")).toBe(dialog);
    expect(screen.queryByText(/^Couldn't save/)).toBeNull();
    expect(opsOf(server, "bindings.update")).toHaveLength(1);
  });

  it("drops an Archive confirm when the same bot is opened again, so it cannot archive", async () => {
    dialogState.secondBot = true;
    host.methods.add("epic.setChatArchived");
    const server = createServer({ channels: [DISABLED_SLACK], bindings: [] });
    const user = userEvent.setup();
    openDialog(server, OWNER_ID, false);

    await openArchiveConfirm(user);
    act(() => {
      openBotSettings(EPIC_ID, BOT_ID, null);
    });

    expect(screen.queryByRole("button", { name: "Archive" })).toBeNull();
    expect(screen.getByRole("dialog")).toBeTruthy();
    expect(host.archived).toEqual([]);
  });

  it("keeps a dialog opened again open when an Archive confirmed on the earlier opening finishes", async () => {
    dialogState.secondBot = true;
    host.methods.add("epic.setChatArchived");
    const gate = deferred();
    host.archiveGate = gate.promise;
    const server = createServer({ channels: [DISABLED_SLACK], bindings: [] });
    const user = userEvent.setup();
    openDialog(server, OWNER_ID, false);

    await user.click(await openArchiveConfirm(user));
    await waitFor(() => {
      expect(host.archived).toEqual([BOT_ID]);
    });
    act(() => {
      openBotSettings(EPIC_ID, BOT_ID, null);
    });
    const opening = useBotSettingsDialogStore.getState().target;

    gate.resolve();
    await waitFor(() => {
      expect(dialogState.queryClient.isMutating()).toBe(0);
    });

    expect(useBotSettingsDialogStore.getState().target).toBe(opening);
    expect(screen.getByRole("dialog")).toBeTruthy();
  });
});

/**
 * Opens the dialog, edits the Linear branch, and presses Save; the server
 * answers the update with `failure` (null: stores it) and holds that answer.
 */
async function saveWithHeldAnswer(
  failure: Server["state"]["bindingUpdateFailure"],
): Promise<{
  readonly server: Server;
  readonly held: Deferred;
}> {
  const held = deferred();
  const server = createServer({
    channels: [DISABLED_SLACK],
    bindings: [LINEAR_ROW],
    descriptors: [LINEAR_DESCRIPTOR],
    bindingUpdateFailure: failure,
    bindingUpdateGate: held.promise,
  });
  const user = userEvent.setup();
  openDialog(server, OWNER_ID, false);

  const dialog = await screen.findByRole("dialog");
  const branch = await within(dialog).findByRole("textbox", {
    name: "branch",
  });
  fireEvent.change(branch, { target: { value: "old" } });
  await waitFor(() => {
    expect(saveButton().disabled).toBe(false);
  });
  await user.click(saveButton());
  await waitFor(() => {
    expect(opsOf(server, "bindings.update")).toHaveLength(1);
  });
  return { server, held };
}

/** Presses Archive bot; answers the confirm's action button. */
async function openArchiveConfirm(user: UserEvent): Promise<HTMLElement> {
  const archiveBot = await screen.findByRole("button", { name: "Archive bot" });
  await waitFor(() => {
    expect(archiveBot).toHaveProperty("disabled", false);
  });
  await user.click(archiveBot);
  return screen.findByRole("button", { name: "Archive" });
}
