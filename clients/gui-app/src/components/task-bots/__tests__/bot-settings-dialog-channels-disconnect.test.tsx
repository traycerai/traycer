import {
  BOT_ID,
  EPIC_ID,
  KEY,
  OWNER_ID,
  deferred,
  dialogState,
  host,
  openDialog,
  saveButton,
  setupDialogChannelsHooks,
} from "./bot-settings-dialog-channels-support";
import {
  act,
  fireEvent,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { userEvent, type UserEvent } from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import { openService } from "@/components/task-bots/bot-triggers/__tests__/bot-triggers-test-support";
import type {
  BotConnectorSettingsFailure,
  BotConnectorSettingsRequest,
  BotConnectorSettingsResult,
} from "@traycer-clients/shared/host-client/bot-connector-settings";
import type { ConnectorTriggerDescriptor } from "@traycer/protocol/environment/connector-trigger-descriptors";
import {
  DISABLED_SLACK,
  ENABLED_SLACK,
  createServer,
  opsOf,
  type Server,
} from "@/components/task-bots/bot-channels/__tests__/bot-channels-test-fixtures";
import {
  openBotSettings,
  useBotSettingsDialogStore,
} from "@/components/task-bots/bot-settings-dialog-store";
import type {
  BotConnectorSettingsClient,
  BotConnectorSignIn,
} from "@/hooks/bot-connectors/bot-connector-settings-client";

setupDialogChannelsHooks();

const GITLAB_DESCRIPTOR: ConnectorTriggerDescriptor = {
  provider: "gitlab",
  bindingSchema: {
    scopeKinds: ["project"],
    triggers: [
      {
        kind: "issue.opened",
        label: "Issue opened",
        sender: "human",
        parameters: [],
        addressesBot: false,
        requiresExistingConversation: false,
      },
    ],
  },
  installs: [{ installKey: "GL1", accountDisplayName: null }],
};

class ChannelsReadGateClient implements BotConnectorSettingsClient {
  readonly #inner: BotConnectorSettingsClient;
  #nextChannelsReadGate: Promise<void> | null = null;
  #channelsListStarted = 0;

  constructor(inner: BotConnectorSettingsClient) {
    this.#inner = inner;
  }

  get channelsListStarted(): number {
    return this.#channelsListStarted;
  }

  holdNextChannelsRead(gate: Promise<void>): void {
    this.#nextChannelsReadGate = gate;
  }

  signIn(): BotConnectorSignIn | null {
    return this.#inner.signIn();
  }

  subscribe(listener: () => void): () => void {
    return this.#inner.subscribe(listener);
  }

  async send(
    request: BotConnectorSettingsRequest,
    origin: BotConnectorSignIn,
  ): Promise<BotConnectorSettingsResult> {
    if (request.op === "channels.list") {
      this.#channelsListStarted += 1;
      const gate = this.#nextChannelsReadGate;
      if (gate !== null) {
        this.#nextChannelsReadGate = null;
        await gate;
      }
    }
    return this.#inner.send(request, origin);
  }
}

function withChannelsGate(base: Server): {
  readonly server: Server;
  readonly gatedClient: ChannelsReadGateClient;
} {
  const gatedClient = new ChannelsReadGateClient(base.client);
  return {
    server: { ...base, client: gatedClient },
    gatedClient,
  };
}

function createGatedServer(
  channelUpdateFailure: BotConnectorSettingsFailure | null,
): {
  readonly server: Server;
  readonly gatedClient: ChannelsReadGateClient;
} {
  return withChannelsGate(
    createServer({
      channels: [ENABLED_SLACK],
      bindings: [],
      descriptors: [GITLAB_DESCRIPTOR],
      options: [{ key: "project:1", label: "Sample project" }],
      channelUpdateFailure,
    }),
  );
}

async function chooseScope(
  user: UserEvent,
  scope: HTMLElement,
  optionName: string,
): Promise<void> {
  fireEvent.keyDown(scope, { key: "ArrowDown" });
  await user.click(await screen.findByRole("option", { name: optionName }));
}

async function openChannelsWithEditedHandle(server: Server): Promise<{
  readonly user: UserEvent;
  readonly dialog: HTMLElement;
  readonly channels: HTMLElement;
  readonly slack: HTMLElement;
}> {
  const user = userEvent.setup();
  openDialog(server, OWNER_ID, false);
  const dialog = await screen.findByRole("dialog");
  const channels = await within(dialog).findByRole("region", {
    name: "Channels",
  });
  await user.click(within(channels).getByRole("button", { name: "Slack" }));
  const slack = await screen.findByRole("dialog", { name: "Slack" });
  await user.click(within(slack).getByRole("button", { name: "Edit handle" }));
  const handle = await within(slack).findByRole("textbox", {
    name: "Handle",
  });
  await user.clear(handle);
  await user.type(handle, "night-watch");
  return { user, dialog, channels, slack };
}

async function openChannelsTab(
  user: UserEvent,
  dialog: HTMLElement,
): Promise<HTMLElement> {
  await user.click(within(dialog).getByRole("tab", { name: "Channels" }));
  return within(dialog).findByRole("region", { name: "Channels" });
}

async function removeSlackFromDraft(
  user: UserEvent,
  dialog: HTMLElement,
): Promise<HTMLElement> {
  const channels = await openChannelsTab(user, dialog);
  await user.click(within(channels).getByRole("button", { name: "Slack" }));
  const slack = await screen.findByRole("dialog", { name: "Slack" });
  await user.click(within(slack).getByRole("button", { name: "Remove Slack" }));
  return within(dialog).findByRole("region", { name: "Channels" });
}

async function openWithStagedHandleAndGitLab(server: Server): Promise<{
  readonly user: UserEvent;
  readonly dialog: HTMLElement;
  readonly gitlab: HTMLElement;
}> {
  const { user, dialog, slack } = await openChannelsWithEditedHandle(server);
  await user.click(within(slack).getByRole("button", { name: "Close Slack" }));
  await user.click(within(dialog).getByRole("tab", { name: "Triggers" }));
  await openService("GitLab");

  const gitlab = await within(dialog).findByTestId(
    "bot-trigger-service-gitlab",
  );
  const scope = await within(gitlab).findByRole("combobox", { name: "Scope" });
  await chooseScope(user, scope, "Sample project");
  await user.click(
    within(gitlab).getByRole("checkbox", { name: "Issue opened" }),
  );
  await waitFor(() => {
    expect(saveButton().disabled).toBe(false);
  });
  return { user, dialog, gitlab };
}

function expectNoWrites(server: Server): void {
  expect(opsOf(server, "channels.update")).toHaveLength(0);
  expect(opsOf(server, "bindings.create")).toHaveLength(0);
}

function expectSlackRemoved(server: Server, times: number): void {
  const removal = {
    op: "channels.update",
    write: {
      ...KEY,
      provider: "slack",
      installKey: "T1",
      enabled: false,
      handle: null,
    },
  };
  expect(opsOf(server, "channels.update")).toEqual(
    Array.from({ length: times }, () => removal),
  );
}

function expectSlackRemovedOnce(server: Server): void {
  expectSlackRemoved(server, 1);
}

async function showTab(
  user: UserEvent,
  dialog: HTMLElement,
  name: "Profile" | "Channels" | "Triggers",
): Promise<HTMLElement> {
  await user.click(within(dialog).getByRole("tab", { name }));
  return dialog;
}

/** Save is held while the removal write is out; GitLab's refused write was sent before it. */
function expectLockedAfterGitLabRefusal(server: Server): void {
  expect(saveButton().disabled).toBe(true);
  expectSlackRemovedOnce(server);
  expect(opsOf(server, "bindings.create")).toHaveLength(1);
}

function expectGitLabDraftVisible(gitlab: HTMLElement): void {
  expect(
    within(gitlab).getByRole("combobox", { name: "Scope" }).textContent,
  ).toContain("Sample project");
  expect(
    within(gitlab)
      .getByRole("checkbox", { name: "Issue opened" })
      .getAttribute("aria-checked"),
  ).toBe("true");
}

async function expectGitLabSurvivedAndSaveCloses(args: {
  readonly user: UserEvent;
  readonly dialog: HTMLElement;
  readonly server: Server;
  /** How many times the removal was sent: a refused one stays staged for the retry. */
  readonly removals: number;
}): Promise<void> {
  const { user, dialog, server } = args;
  await showTab(user, dialog, "Triggers");
  const gitlab = await within(dialog).findByTestId(
    "bot-trigger-service-gitlab",
  );
  await waitFor(() => {
    expectGitLabDraftVisible(gitlab);
  });
  await waitFor(() => {
    expect(saveButton().disabled).toBe(false);
  });

  await user.click(saveButton());
  await waitFor(() => {
    expect(useBotSettingsDialogStore.getState().target).toBeNull();
  });
  expect(screen.queryByRole("dialog")).toBeNull();
  expectSlackRemoved(server, args.removals);
  const gitlabCreate = {
    binding: {
      provider: "gitlab",
      installKey: "GL1",
      scopeKey: "project:1",
      triggers: [{ kind: "issue.opened", parameters: {} }],
    },
  };
  // The refused write, then the retry: Slack is not removed a second time.
  expect(opsOf(server, "bindings.create")).toMatchObject([
    gitlabCreate,
    gitlabCreate,
  ]);
}

describe("bot settings dialog deferred Slack Disconnect with handle and GitLab edits", () => {
  it("keeps Slack removal as a draft until Save, then waits for channel readback after GitLab is written", async () => {
    const { server, gatedClient } = createGatedServer(null);
    const { user, dialog } = await openWithStagedHandleAndGitLab(server);
    await removeSlackFromDraft(user, dialog);
    expectNoWrites(server);

    const disconnectGate = deferred();
    const readbackGate = deferred();
    server.state.channelUpdateGate = disconnectGate.promise;
    const channelsReadsBefore = gatedClient.channelsListStarted;
    await user.click(saveButton());
    await waitFor(() => {
      expect(opsOf(server, "channels.update")).toHaveLength(1);
      expect(opsOf(server, "bindings.create")).toHaveLength(1);
    });
    expect(saveButton().disabled).toBe(true);
    gatedClient.holdNextChannelsRead(readbackGate.promise);

    server.state.channelUpdateGate = null;
    disconnectGate.resolve();
    await waitFor(() => {
      expect(gatedClient.channelsListStarted).toBeGreaterThan(
        channelsReadsBefore,
      );
    });
    expect(saveButton().disabled).toBe(true);

    readbackGate.resolve();
    await waitFor(() => {
      expect(useBotSettingsDialogStore.getState().target).toBeNull();
    });
    expectSlackRemovedOnce(server);
    expect(opsOf(server, "bindings.create")).toMatchObject([
      {
        binding: {
          provider: "gitlab",
          installKey: "GL1",
          scopeKey: "project:1",
          triggers: [{ kind: "issue.opened", parameters: {} }],
        },
      },
    ]);
    expect(
      server.requests
        .filter(
          (request) =>
            request.op === "bindings.create" ||
            request.op === "channels.update",
        )
        .map((request) => request.op),
    ).toEqual(["bindings.create", "channels.update"]);
  });

  it("locks Save while Triggers readback fails after Slack removal, then saves the retained GitLab draft on Retry", async () => {
    const { server } = createGatedServer(null);
    const { user, dialog } = await openWithStagedHandleAndGitLab(server);

    const disconnectGate = deferred();
    server.state.channelUpdateGate = disconnectGate.promise;
    server.state.bindingCreateFailure = { kind: "unavailable" };
    await removeSlackFromDraft(user, dialog);
    expectNoWrites(server);
    await user.click(saveButton());
    await waitFor(() => {
      expect(opsOf(server, "channels.update")).toHaveLength(1);
    });
    expectLockedAfterGitLabRefusal(server);

    const bindingsGate = deferred();
    const bindingsReadsBefore = opsOf(server, "bindings.list").length;
    server.state.bindingsFailure = { kind: "unavailable" };
    server.state.bindingsGate = bindingsGate.promise;
    server.state.channelUpdateGate = null;
    disconnectGate.resolve();
    await waitFor(() => {
      expect(opsOf(server, "bindings.list").length).toBeGreaterThan(
        bindingsReadsBefore,
      );
    });
    expect(saveButton().disabled).toBe(true);

    server.state.bindingsGate = null;
    bindingsGate.resolve();
    const triggers = await showTab(user, dialog, "Triggers");
    await within(triggers).findByText("Couldn't load Triggers.");
    await waitFor(() => {
      expect(dialogState.queryClient.isMutating()).toBe(0);
      expect(dialogState.queryClient.isFetching()).toBe(0);
    });
    expect(saveButton().disabled).toBe(true);
    expectSlackRemovedOnce(server);

    server.state.bindingsFailure = null;
    server.state.bindingCreateFailure = null;
    await user.click(within(triggers).getByRole("button", { name: "Retry" }));
    await expectGitLabSurvivedAndSaveCloses({
      user,
      dialog,
      server,
      removals: 1,
    });
  });

  it("retains the GitLab draft without reactivating Slack when removal succeeds but Channels readback fails, then saves after Retry", async () => {
    const { server, gatedClient } = createGatedServer(null);
    const { user, dialog } = await openWithStagedHandleAndGitLab(server);

    const disconnectGate = deferred();
    const readbackGate = deferred();
    server.state.channelUpdateGate = disconnectGate.promise;
    server.state.bindingCreateFailure = { kind: "unavailable" };
    await removeSlackFromDraft(user, dialog);
    expectNoWrites(server);
    await user.click(saveButton());
    await waitFor(() => {
      expect(opsOf(server, "channels.update")).toHaveLength(1);
    });
    expectLockedAfterGitLabRefusal(server);

    const channelsReadsBefore = gatedClient.channelsListStarted;
    gatedClient.holdNextChannelsRead(readbackGate.promise);
    server.state.channelsFailure = { kind: "unavailable" };
    server.state.channelUpdateGate = null;
    disconnectGate.resolve();
    await waitFor(() => {
      expect(gatedClient.channelsListStarted).toBeGreaterThan(
        channelsReadsBefore,
      );
    });
    expect(saveButton().disabled).toBe(true);

    readbackGate.resolve();
    const channels = await showTab(user, dialog, "Channels");
    await within(channels).findByText("Couldn't load Channels.");
    await waitFor(() => {
      expect(dialogState.queryClient.isMutating()).toBe(0);
      expect(dialogState.queryClient.isFetching()).toBe(0);
    });
    expect(opsOf(server, "channels.update")).toHaveLength(1);
    await showTab(user, dialog, "Triggers");
    expectGitLabDraftVisible(
      await within(dialog).findByTestId("bot-trigger-service-gitlab"),
    );

    server.state.channelsFailure = null;
    server.state.bindingCreateFailure = null;
    await user.click(
      within(await showTab(user, dialog, "Channels")).getByRole("button", {
        name: "Retry",
      }),
    );
    await expectGitLabSurvivedAndSaveCloses({
      user,
      dialog,
      server,
      removals: 1,
    });
  });

  it("holds Save when Slack removal and Channels readback both fail, then saves only GitLab once Retry confirms Slack is disabled", async () => {
    const { server, gatedClient } = createGatedServer({ kind: "unavailable" });
    const { user, dialog } = await openWithStagedHandleAndGitLab(server);

    const disconnectGate = deferred();
    server.state.channelUpdateGate = disconnectGate.promise;
    server.state.bindingCreateFailure = { kind: "unavailable" };
    await removeSlackFromDraft(user, dialog);
    expectNoWrites(server);
    await user.click(saveButton());
    await waitFor(() => {
      expect(opsOf(server, "channels.update")).toHaveLength(1);
    });
    expectLockedAfterGitLabRefusal(server);

    const readbackGate = deferred();
    const channelsReadsBefore = gatedClient.channelsListStarted;
    gatedClient.holdNextChannelsRead(readbackGate.promise);
    server.state.channels = [DISABLED_SLACK];
    server.state.channelsFailure = { kind: "unavailable" };
    server.state.channelUpdateGate = null;
    disconnectGate.resolve();
    await waitFor(() => {
      expect(gatedClient.channelsListStarted).toBeGreaterThan(
        channelsReadsBefore,
      );
    });
    expect(saveButton().disabled).toBe(true);

    readbackGate.resolve();
    const channels = await showTab(user, dialog, "Channels");
    await within(channels).findByText("Couldn't load Channels.");
    await waitFor(() => {
      expect(dialogState.queryClient.isMutating()).toBe(0);
      expect(dialogState.queryClient.isFetching()).toBe(0);
    });
    expect(saveButton().disabled).toBe(true);
    await showTab(user, dialog, "Triggers");
    expectGitLabDraftVisible(
      await within(dialog).findByTestId("bot-trigger-service-gitlab"),
    );

    server.state.channelUpdateFailure = null;
    server.state.channelsFailure = null;
    server.state.bindingCreateFailure = null;
    await user.click(
      within(await showTab(user, dialog, "Channels")).getByRole("button", {
        name: "Retry",
      }),
    );
    await expectGitLabSurvivedAndSaveCloses({
      user,
      dialog,
      server,
      removals: 2,
    });
  });
});

async function openWithEditedSlackHandle(
  fields: "Handle" | "Handle and Mascot",
): Promise<{
  readonly server: Server;
  readonly gatedClient: ChannelsReadGateClient;
  readonly user: UserEvent;
  readonly dialog: HTMLElement;
  readonly channels: HTMLElement;
}> {
  if (fields === "Handle and Mascot") {
    host.methods.add("epic.setChatAppearance");
    host.appearanceUpdated = false;
  }
  const { server, gatedClient } = withChannelsGate(
    createServer({ channels: [ENABLED_SLACK] }),
  );
  const { user, dialog, channels } = await openChannelsWithEditedHandle(server);
  if (fields === "Handle and Mascot") {
    await user.click(
      within(await screen.findByRole("dialog", { name: "Slack" })).getByRole(
        "button",
        { name: "Close Slack" },
      ),
    );
    await showTab(user, dialog, "Profile");
    const [otherMascot] = within(dialog).getAllByRole("button", {
      name: /^Mascot: /,
      pressed: false,
    });
    await user.click(otherMascot);
    await showTab(user, dialog, "Channels");
  }
  await waitFor(() => {
    expect(dialogState.queryClient.isFetching()).toBe(0);
  });
  return { server, gatedClient, user, dialog, channels };
}

async function openSlackAgain(
  user: UserEvent,
  dialog: HTMLElement,
): Promise<HTMLElement> {
  const open = screen.queryByRole("dialog", { name: "Slack" });
  if (open !== null) return open;
  await showTab(user, dialog, "Channels");
  await user.click(
    within(
      await within(dialog).findByRole("region", { name: "Channels" }),
    ).getByRole("button", { name: "Slack" }),
  );
  return screen.findByRole("dialog", { name: "Slack" });
}

describe("bot settings dialog Slack rename verification and stale preflight", () => {
  const workspaceChanged =
    "The Slack workspace changed. Check the handle before saving.";
  const mascotRetry = "Couldn't save Mascot. Save again to retry.";

  async function expectAddSlackForDraft(
    user: UserEvent,
    dialog: HTMLElement,
  ): Promise<void> {
    expect(within(dialog).queryByText(workspaceChanged)).toBeNull();
    expect(within(dialog).queryByText(/Connection changed/)).toBeNull();
    const slack = await openSlackAgain(user, dialog);
    expect(
      within(slack).getByRole("button", { name: "Edit handle" }).textContent,
    ).toBe("@night-watch");
    expect(
      within(slack).getByRole("button", { name: "Add Slack" }),
    ).toHaveProperty("disabled", false);
    await user.click(
      within(slack).getByRole("button", { name: "Close Slack" }),
    );
  }

  /** A replacement install blocks Save until its stale edits are discarded. */
  async function discardReplacedInstall(
    user: UserEvent,
    dialog: HTMLElement,
    server: Server,
    renamesSent: number,
  ): Promise<void> {
    await within(dialog).findByText(/Connection changed/);
    expect(saveButton().disabled).toBe(true);
    expect(opsOf(server, "channels.update")).toHaveLength(renamesSent);
    await user.click(
      within(dialog).getByRole("button", { name: "Discard unavailable edits" }),
    );
    await waitFor(() => {
      expect(within(dialog).queryByText(/Connection changed/)).toBeNull();
    });
  }

  it.each([
    ["Handle", "replacement"],
    ["Handle and Mascot", "replacement"],
    ["Handle", "disabled"],
    ["Handle and Mascot", "disabled"],
  ] as const)(
    "does not retry a rename when saving %s finds a %s Slack install at verification",
    async (fields, install) => {
      const mascotFailed = fields === "Handle and Mascot";
      const { server, gatedClient, user, dialog } =
        await openWithEditedSlackHandle(fields);

      const updateGate = deferred();
      server.state.channelUpdateGate = updateGate.promise;
      await user.click(saveButton());
      await waitFor(() => {
        expect(opsOf(server, "channels.update")).toEqual([
          {
            op: "channels.update",
            write: {
              ...KEY,
              provider: "slack",
              installKey: "T1",
              enabled: true,
              handle: "night-watch",
            },
          },
        ]);
      });

      const verificationGate = deferred();
      const channelsReadsBefore = gatedClient.channelsListStarted;
      gatedClient.holdNextChannelsRead(verificationGate.promise);
      server.state.channelUpdateGate = null;
      updateGate.resolve();
      await waitFor(() => {
        expect(gatedClient.channelsListStarted).toBeGreaterThan(
          channelsReadsBefore,
        );
      });

      server.state.channels = [
        install === "disabled"
          ? DISABLED_SLACK
          : { ...ENABLED_SLACK, installKey: "T2", handle: "other-bot" },
      ];
      verificationGate.resolve();
      await waitFor(() => {
        expect(dialogState.queryClient.isMutating()).toBe(0);
        expect(dialogState.queryClient.isFetching()).toBe(0);
      });

      expect(screen.getByRole("dialog")).toBe(dialog);
      expect(useBotSettingsDialogStore.getState().target).not.toBeNull();
      if (install === "disabled") {
        await expectAddSlackForDraft(user, dialog);
      } else {
        await discardReplacedInstall(user, dialog, server, 1);
        const slack = await openSlackAgain(user, dialog);
        expect(
          within(slack).getByRole("button", { name: "Edit handle" })
            .textContent,
        ).toBe("@other-bot");
        await user.click(
          within(slack).getByRole("button", { name: "Close Slack" }),
        );
      }
      if (mascotFailed) {
        expect(within(dialog).getByText(mascotRetry)).not.toBeNull();
        host.appearanceUpdated = true;
      } else {
        expect(within(dialog).queryByText(/Save again to retry/)).toBeNull();
      }
      expect(within(dialog).queryByText(/Couldn't save .*Handle/)).toBeNull();
      expect(
        within(dialog).queryByText(
          "Select Save to apply your changes to Channels.",
        ),
      ).toBeNull();
      await waitFor(() => {
        expect(saveButton().disabled).toBe(false);
      });

      await user.click(saveButton());
      await waitFor(() => {
        expect(useBotSettingsDialogStore.getState().target).toBeNull();
      });
      expect(screen.queryByRole("dialog")).toBeNull();
      expect(opsOf(server, "channels.update")).toHaveLength(1);
      if (mascotFailed) expect(host.appearanceWrites).toBe(2);
    },
  );

  it.each(["T1", "T2"] as const)(
    "does not enable Slack when the rename preflight finds disabled %s",
    async (installKey) => {
      const { server, user, dialog } =
        await openWithEditedSlackHandle("Handle and Mascot");
      // Save must discover the disabled install on its own preflight read.
      await act(async () => {
        await dialogState.queryClient.invalidateQueries({
          queryKey: ["bot-connector-settings", "channels"],
          refetchType: "none",
        });
      });
      server.state.channels = [{ ...DISABLED_SLACK, installKey }];
      await user.click(saveButton());

      await within(dialog).findByText(mascotRetry);
      expect(within(dialog).queryByText(/Couldn't save .*Handle/)).toBeNull();
      if (installKey === "T2") {
        await discardReplacedInstall(user, dialog, server, 0);
        const slack = await openSlackAgain(user, dialog);
        expect(
          within(slack).getByRole("button", { name: "Edit handle" })
            .textContent,
        ).toBe("@triage-bot");
        await user.click(
          within(slack).getByRole("button", { name: "Close Slack" }),
        );
      } else {
        await expectAddSlackForDraft(user, dialog);
      }

      host.appearanceUpdated = true;
      await user.click(saveButton());
      await waitFor(() => {
        expect(screen.queryByRole("dialog")).toBeNull();
      });
      expect(host.appearanceWrites).toBe(2);
      expect(opsOf(server, "channels.update")).toHaveLength(0);
    },
  );

  it("does not send an old rename after Escape and reopen once a newer Remove Slack is pending", async () => {
    const { server, gatedClient, user } =
      await openWithEditedSlackHandle("Handle");

    const refetchGate = deferred();
    const refetchReadsBefore = gatedClient.channelsListStarted;
    gatedClient.holdNextChannelsRead(refetchGate.promise);
    act(() => {
      void dialogState.queryClient.invalidateQueries({
        queryKey: ["bot-connector-settings", "channels"],
      });
    });
    await waitFor(() => {
      expect(gatedClient.channelsListStarted).toBeGreaterThan(
        refetchReadsBefore,
      );
    });
    expect(saveButton().disabled).toBe(false);

    const preflightGate = deferred();
    const preflightReadsBefore = gatedClient.channelsListStarted;
    gatedClient.holdNextChannelsRead(preflightGate.promise);
    await user.click(saveButton());
    await waitFor(() => {
      expect(gatedClient.channelsListStarted).toBeGreaterThan(
        preflightReadsBefore,
      );
    });
    refetchGate.resolve();
    expect(opsOf(server, "channels.update")).toHaveLength(0);

    await user.keyboard("{Escape}");
    await waitFor(() => {
      expect(screen.queryByRole("dialog")).toBeNull();
    });
    act(() => {
      openBotSettings(EPIC_ID, BOT_ID, null, null);
    });
    const reopened = await screen.findByRole("dialog");

    const disconnectGate = deferred();
    server.state.channelUpdateGate = disconnectGate.promise;
    const removed = await removeSlackFromDraft(user, reopened);
    expect(removed).not.toBeNull();
    expect(opsOf(server, "channels.update")).toHaveLength(0);
    await user.click(saveButton());
    await waitFor(() => {
      expect(opsOf(server, "channels.update")).toHaveLength(1);
    });
    expect(saveButton().disabled).toBe(true);
    expectSlackRemovedOnce(server);

    preflightGate.resolve();
    await waitFor(() => {
      expect(
        dialogState.queryClient.isFetching({
          queryKey: ["bot-connector-settings", "channels"],
        }),
      ).toBe(0);
    });
    expect(saveButton().disabled).toBe(true);
    expectSlackRemovedOnce(server);

    server.state.channelUpdateGate = null;
    disconnectGate.resolve();
    await waitFor(() => {
      expect(useBotSettingsDialogStore.getState().target).toBeNull();
    });
    expect(dialogState.queryClient.isMutating()).toBe(0);
    expectSlackRemovedOnce(server);
  });
});
