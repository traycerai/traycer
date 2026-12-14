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
}> {
  const user = userEvent.setup();
  openDialog(server, OWNER_ID, false);
  const dialog = await screen.findByRole("dialog");
  const channels = await within(dialog).findByRole("region", {
    name: "Channels",
  });
  const handle = await within(channels).findByRole("textbox", {
    name: "Handle",
  });
  await user.clear(handle);
  await user.type(handle, "night-watch");
  return { user, dialog, channels };
}

async function openWithStagedHandleAndGitLab(server: Server): Promise<{
  readonly user: UserEvent;
  readonly dialog: HTMLElement;
  readonly channels: HTMLElement;
  readonly gitlab: HTMLElement;
}> {
  const { user, dialog, channels } = await openChannelsWithEditedHandle(server);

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
  expect(
    within(dialog).getByText("Select Save to apply your changes to Channels."),
  ).not.toBeNull();
  expect(
    within(dialog).getByText("Select Save to apply your trigger changes."),
  ).not.toBeNull();
  return { user, dialog, channels, gitlab };
}

function expectDisconnectOnly(server: Server): void {
  expect(opsOf(server, "channels.update")).toEqual([
    {
      op: "channels.update",
      write: {
        ...KEY,
        provider: "slack",
        installKey: "T1",
        enabled: false,
        handle: null,
      },
    },
  ]);
}

function expectLockedWithoutSaveInstruction(
  dialog: HTMLElement,
  server: Server,
): void {
  expect(saveButton().disabled).toBe(true);
  expect(within(dialog).queryByText(/^Select Save/)).toBeNull();
  expectDisconnectOnly(server);
  expect(opsOf(server, "bindings.create")).toHaveLength(0);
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
  readonly channels: HTMLElement;
  readonly server: Server;
}): Promise<void> {
  const { user, dialog, channels, server } = args;
  await within(channels).findByRole("button", { name: "Connect Slack" });
  expect(within(channels).queryByText("Connected")).toBeNull();
  expect(
    within(channels).getByRole("textbox", { name: "Handle" }),
  ).toHaveProperty("value", "night-watch");

  const gitlab = await within(dialog).findByTestId(
    "bot-trigger-service-gitlab",
  );
  await waitFor(() => {
    expectGitLabDraftVisible(gitlab);
  });
  await waitFor(() => {
    expect(saveButton().disabled).toBe(false);
  });
  expect(
    within(dialog).queryByText(
      "Select Save to apply your changes to Channels.",
    ),
  ).toBeNull();
  expect(
    within(dialog).getByText("Select Save to apply your trigger changes."),
  ).not.toBeNull();

  await user.click(saveButton());
  await waitFor(() => {
    expect(useBotSettingsDialogStore.getState().target).toBeNull();
  });
  expect(screen.queryByRole("dialog")).toBeNull();
  expectDisconnectOnly(server);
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
}

describe("bot settings dialog deferred Slack Disconnect with handle and GitLab edits", () => {
  it("locks Save and hides Save instructions while Disconnect and readback are unsettled, then saves GitLab without reactivating Slack", async () => {
    const { server, gatedClient } = createGatedServer(null);
    const { user, dialog, channels } =
      await openWithStagedHandleAndGitLab(server);

    const disconnectGate = deferred();
    const readbackGate = deferred();
    server.state.channelUpdateGate = disconnectGate.promise;
    gatedClient.holdNextChannelsRead(readbackGate.promise);
    const channelsReadsBefore = gatedClient.channelsListStarted;
    const bindingsReadsBefore = opsOf(server, "bindings.list").length;

    await user.click(
      within(channels).getByRole("button", { name: "Disconnect Slack" }),
    );
    await waitFor(() => {
      expect(opsOf(server, "channels.update")).toHaveLength(1);
    });
    expectLockedWithoutSaveInstruction(dialog, server);

    server.state.channelUpdateGate = null;
    disconnectGate.resolve();
    await waitFor(() => {
      expect(gatedClient.channelsListStarted).toBeGreaterThan(
        channelsReadsBefore,
      );
      expect(opsOf(server, "bindings.list").length).toBeGreaterThan(
        bindingsReadsBefore,
      );
      expect(
        dialogState.queryClient.isFetching({
          queryKey: ["bot-connector-settings", "bindings"],
        }),
      ).toBe(0);
    });
    expectLockedWithoutSaveInstruction(dialog, server);

    readbackGate.resolve();
    await waitFor(() => {
      expect(dialogState.queryClient.isMutating()).toBe(0);
      expect(dialogState.queryClient.isFetching()).toBe(0);
    });
    await expectGitLabSurvivedAndSaveCloses({ user, dialog, channels, server });
  });

  it("locks Save while Triggers readback fails after Slack Disconnect, then saves the retained GitLab draft on Retry", async () => {
    const { server } = createGatedServer(null);
    const { user, dialog, channels } =
      await openWithStagedHandleAndGitLab(server);

    const disconnectGate = deferred();
    server.state.channelUpdateGate = disconnectGate.promise;
    await user.click(
      within(channels).getByRole("button", { name: "Disconnect Slack" }),
    );
    await waitFor(() => {
      expect(opsOf(server, "channels.update")).toHaveLength(1);
    });
    expectLockedWithoutSaveInstruction(dialog, server);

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
    expectLockedWithoutSaveInstruction(dialog, server);

    server.state.bindingsGate = null;
    bindingsGate.resolve();
    const triggers = within(dialog).getByRole("region", { name: "Triggers" });
    await within(triggers).findByText("Couldn't load Triggers.");
    await waitFor(() => {
      expect(dialogState.queryClient.isMutating()).toBe(0);
      expect(dialogState.queryClient.isFetching()).toBe(0);
    });
    expectLockedWithoutSaveInstruction(dialog, server);

    server.state.bindingsFailure = null;
    await user.click(within(triggers).getByRole("button", { name: "Retry" }));
    await expectGitLabSurvivedAndSaveCloses({ user, dialog, channels, server });
  });

  it("retains the GitLab draft without reactivating Slack when Disconnect succeeds but Channels readback fails, then saves after Retry", async () => {
    const { server, gatedClient } = createGatedServer(null);
    const { user, dialog, channels, gitlab } =
      await openWithStagedHandleAndGitLab(server);

    const disconnectGate = deferred();
    const readbackGate = deferred();
    server.state.channelUpdateGate = disconnectGate.promise;
    await user.click(
      within(channels).getByRole("button", { name: "Disconnect Slack" }),
    );
    await waitFor(() => {
      expect(opsOf(server, "channels.update")).toHaveLength(1);
    });
    expectLockedWithoutSaveInstruction(dialog, server);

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
    expectLockedWithoutSaveInstruction(dialog, server);

    readbackGate.resolve();
    await within(channels).findByText("Couldn't load Channels.");
    await waitFor(() => {
      expect(dialogState.queryClient.isMutating()).toBe(0);
      expect(dialogState.queryClient.isFetching()).toBe(0);
    });
    expectDisconnectOnly(server);
    expect(opsOf(server, "bindings.create")).toHaveLength(0);
    expectGitLabDraftVisible(gitlab);

    server.state.channelsFailure = null;
    await user.click(within(channels).getByRole("button", { name: "Retry" }));
    await expectGitLabSurvivedAndSaveCloses({ user, dialog, channels, server });
  });

  it("holds Save when Slack Disconnect and Channels readback both fail, then saves only GitLab once Retry confirms Slack disconnected", async () => {
    const { server, gatedClient } = createGatedServer({ kind: "unavailable" });
    const { user, dialog, channels, gitlab } =
      await openWithStagedHandleAndGitLab(server);

    const disconnectGate = deferred();
    server.state.channelUpdateGate = disconnectGate.promise;
    await user.click(
      within(channels).getByRole("button", { name: "Disconnect Slack" }),
    );
    await waitFor(() => {
      expect(opsOf(server, "channels.update")).toHaveLength(1);
    });
    expectLockedWithoutSaveInstruction(dialog, server);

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
    expectLockedWithoutSaveInstruction(dialog, server);

    readbackGate.resolve();
    await within(channels).findByText("Couldn't load Channels.");
    await waitFor(() => {
      expect(dialogState.queryClient.isMutating()).toBe(0);
      expect(dialogState.queryClient.isFetching()).toBe(0);
    });
    expectLockedWithoutSaveInstruction(dialog, server);
    expectGitLabDraftVisible(gitlab);

    server.state.channelsFailure = null;
    await user.click(within(channels).getByRole("button", { name: "Retry" }));
    await expectGitLabSurvivedAndSaveCloses({ user, dialog, channels, server });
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
    const [otherMascot] = within(dialog).getAllByRole("button", {
      name: /^Mascot: /,
      pressed: false,
    });
    await user.click(otherMascot);
  }
  await waitFor(() => {
    expect(dialogState.queryClient.isFetching()).toBe(0);
  });
  return { server, gatedClient, user, dialog, channels };
}

describe("bot settings dialog Slack rename verification and stale preflight", () => {
  const workspaceChanged =
    "The Slack workspace changed. Check the handle before saving.";
  const mascotRetry = "Couldn't save Mascot. Save again to retry.";

  async function expectConnectForDraft(dialog: HTMLElement): Promise<void> {
    await within(dialog).findByText("Select Connect to use this handle now.");
    expect(within(dialog).queryByText(workspaceChanged)).toBeNull();
    expect(
      within(dialog).getByRole("textbox", { name: "Handle" }),
    ).toHaveProperty("value", "night-watch");
    expect(
      within(dialog).getByRole("button", { name: "Connect Slack" }),
    ).toHaveProperty("disabled", false);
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
      const { server, gatedClient, user, dialog, channels } =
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
        await expectConnectForDraft(dialog);
      } else {
        await within(dialog).findByText(workspaceChanged);
        expect(
          within(channels).getByRole("textbox", { name: "Handle" }),
        ).toHaveProperty("value", "other-bot");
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
      const { server, user, dialog, channels } =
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

      await within(channels).findByRole("button", { name: "Connect Slack" });
      await within(dialog).findByText(mascotRetry);
      expect(within(dialog).queryByText(/Couldn't save .*Handle/)).toBeNull();
      if (installKey === "T2") {
        await within(dialog).findByText(workspaceChanged);
        expect(
          within(channels).getByRole("textbox", { name: "Handle" }),
        ).toHaveProperty("value", "triage-bot");
      } else {
        await expectConnectForDraft(dialog);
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

  it("does not send an old rename after Escape and reopen once a newer Disconnect is pending", async () => {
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
    await user.click(
      await within(reopened).findByRole("button", {
        name: "Disconnect Slack",
      }),
    );
    await waitFor(() => {
      expect(opsOf(server, "channels.update")).toHaveLength(1);
    });
    expectLockedWithoutSaveInstruction(reopened, server);

    preflightGate.resolve();
    await waitFor(() => {
      expect(dialogState.queryClient.isMutating()).toBe(1);
      expect(
        dialogState.queryClient.isFetching({
          queryKey: ["bot-connector-settings", "channels"],
        }),
      ).toBe(0);
    });
    expectLockedWithoutSaveInstruction(reopened, server);

    server.state.channelUpdateGate = null;
    disconnectGate.resolve();
    await waitFor(() => {
      expect(dialogState.queryClient.isMutating()).toBe(0);
      expect(dialogState.queryClient.isFetching()).toBe(0);
    });
    expect(screen.getByRole("dialog")).toBe(reopened);
    await within(reopened).findByRole("button", { name: "Connect Slack" });
    expect(within(reopened).queryByText("Connected")).toBeNull();
    expectDisconnectOnly(server);
  });
});
