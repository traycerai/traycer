import {
  addTriggerButton,
  BOT_ID,
  EPIC_ID,
  KEY,
  OWNER_ID,
  deferred,
  dialogState,
  openDialog,
  setupDialogChannelsHooks,
  writesSettled,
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
  buttonOf,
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

async function openWithGitLabDraft(server: Server): Promise<{
  readonly user: UserEvent;
  readonly dialog: HTMLElement;
  readonly gitlab: HTMLElement;
}> {
  const user = userEvent.setup();
  openDialog(server, OWNER_ID, false);
  const dialog = await screen.findByRole("dialog");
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
    expect(addTriggerButton(gitlab).disabled).toBe(false);
  });
  return { user, dialog, gitlab };
}

/** The Slack switch, on the tab it is drawn on. */
function slackSwitch(dialog: HTMLElement): HTMLButtonElement {
  return buttonOf(within(dialog).getByRole("switch", { name: "Slack" }));
}

function expectSlackRemoved(server: Server): void {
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

async function showTab(
  user: UserEvent,
  dialog: HTMLElement,
  name: "Profile" | "Channels" | "Triggers",
): Promise<HTMLElement> {
  await user.click(
    within(dialog).getByRole("tab", { name: new RegExp(`^${name}`) }),
  );
  return dialog;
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

const gitlabCreate = {
  binding: {
    provider: "gitlab",
    installKey: "GL1",
    scopeKey: "project:1",
    triggers: [{ kind: "issue.opened", parameters: {} }],
  },
};

/** The kept draft is added by its own button, and Slack is not removed again. */
async function expectGitLabSurvivedAndAdds(args: {
  readonly user: UserEvent;
  readonly dialog: HTMLElement;
  readonly server: Server;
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
    expect(addTriggerButton(gitlab).disabled).toBe(false);
  });

  await user.click(addTriggerButton(gitlab));
  await waitFor(() => {
    expect(opsOf(server, "bindings.create")).toHaveLength(2);
  });
  await writesSettled();
  expect(useBotSettingsDialogStore.getState().target).not.toBeNull();
  expectSlackRemoved(server);
  // The refused Add, then the retry.
  expect(opsOf(server, "bindings.create")).toMatchObject([
    gitlabCreate,
    gitlabCreate,
  ]);
}

/** The GitLab Add is refused once, so the draft is still held. */
async function refuseGitLabAdd(
  user: UserEvent,
  dialog: HTMLElement,
  gitlab: HTMLElement,
  server: Server,
): Promise<void> {
  server.state.bindingCreateFailure = { kind: "unavailable" };
  await user.click(addTriggerButton(gitlab));
  await within(dialog).findByText(
    "Couldn't save Triggers. Add again to retry.",
  );
  await writesSettled();
  expect(opsOf(server, "bindings.create")).toHaveLength(1);
}

describe("bot settings dialog Slack Disconnect beside a GitLab trigger draft", () => {
  it("removes Slack as it is switched off and keeps Add off until the channels are read back", async () => {
    const { server, gatedClient } = createGatedServer(null);
    const { user, dialog } = await openWithGitLabDraft(server);
    await showTab(user, dialog, "Channels");

    const disconnectGate = deferred();
    const readbackGate = deferred();
    server.state.channelUpdateGate = disconnectGate.promise;
    const channelsReadsBefore = gatedClient.channelsListStarted;
    await user.click(slackSwitch(dialog));
    await waitFor(() => {
      expect(opsOf(server, "channels.update")).toHaveLength(1);
    });
    gatedClient.holdNextChannelsRead(readbackGate.promise);
    server.state.channelUpdateGate = null;
    disconnectGate.resolve();
    await waitFor(() => {
      expect(gatedClient.channelsListStarted).toBeGreaterThan(
        channelsReadsBefore,
      );
    });
    await showTab(user, dialog, "Triggers");
    const gitlab = within(dialog).getByTestId("bot-trigger-service-gitlab");
    expect(addTriggerButton(gitlab).disabled).toBe(true);
    expect(opsOf(server, "bindings.create")).toEqual([]);

    readbackGate.resolve();
    await writesSettled();
    await waitFor(() => expect(addTriggerButton(gitlab).disabled).toBe(false));
    expectGitLabDraftVisible(gitlab);
    await user.click(addTriggerButton(gitlab));
    await waitFor(() => {
      expect(opsOf(server, "bindings.create")).toHaveLength(1);
    });
    await writesSettled();
    expectSlackRemoved(server);
    expect(opsOf(server, "bindings.create")).toMatchObject([gitlabCreate]);
  });

  it("keeps the GitLab draft while Triggers readback fails after Slack removal, then adds it after Retry", async () => {
    const { server } = createGatedServer(null);
    const { user, dialog, gitlab } = await openWithGitLabDraft(server);
    await refuseGitLabAdd(user, dialog, gitlab, server);
    await showTab(user, dialog, "Channels");

    const bindingsReadsBefore = opsOf(server, "bindings.list").length;
    server.state.bindingsFailure = { kind: "unavailable" };
    await user.click(slackSwitch(dialog));
    await waitFor(() => {
      expect(opsOf(server, "bindings.list").length).toBeGreaterThan(
        bindingsReadsBefore,
      );
    });
    const triggers = await showTab(user, dialog, "Triggers");
    await within(triggers).findByText("Couldn't load Triggers.");
    await writesSettled();
    expectSlackRemoved(server);

    server.state.bindingsFailure = null;
    server.state.bindingCreateFailure = null;
    await user.click(within(triggers).getByRole("button", { name: "Retry" }));
    await expectGitLabSurvivedAndAdds({ user, dialog, server });
  });

  it("keeps the GitLab draft without reactivating Slack when removal succeeds but Channels readback fails", async () => {
    const { server } = createGatedServer(null);
    const { user, dialog, gitlab } = await openWithGitLabDraft(server);
    await refuseGitLabAdd(user, dialog, gitlab, server);
    await showTab(user, dialog, "Channels");

    server.state.channelsFailure = { kind: "unavailable" };
    await user.click(slackSwitch(dialog));
    await within(dialog).findByText("Couldn't load Channels.");
    await writesSettled();
    expectSlackRemoved(server);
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
    await expectGitLabSurvivedAndAdds({ user, dialog, server });
  });

  it("does not send the removal again when its answer and the Channels readback both fail", async () => {
    const { server } = createGatedServer({ kind: "unavailable" });
    const { user, dialog, gitlab } = await openWithGitLabDraft(server);
    await refuseGitLabAdd(user, dialog, gitlab, server);
    await showTab(user, dialog, "Channels");

    // The removal reaches the server, but neither its answer nor the next
    // read comes back.
    server.state.channels = [ENABLED_SLACK];
    const disconnectGate = deferred();
    server.state.channelUpdateGate = disconnectGate.promise;
    await user.click(slackSwitch(dialog));
    await waitFor(() => {
      expect(opsOf(server, "channels.update")).toHaveLength(1);
    });
    server.state.channels = [DISABLED_SLACK];
    server.state.channelsFailure = { kind: "unavailable" };
    server.state.channelUpdateGate = null;
    disconnectGate.resolve();
    await within(dialog).findByText("Couldn't load Channels.");
    await writesSettled();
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
    await waitFor(() =>
      expect(slackSwitch(dialog).getAttribute("aria-checked")).toBe("false"),
    );
    await expectGitLabSurvivedAndAdds({ user, dialog, server });
  });
});

async function openWithEditedSlackHandle(): Promise<{
  readonly server: Server;
  readonly gatedClient: ChannelsReadGateClient;
  readonly user: UserEvent;
  readonly dialog: HTMLElement;
  readonly channels: HTMLElement;
}> {
  const { server, gatedClient } = withChannelsGate(
    createServer({ channels: [ENABLED_SLACK] }),
  );
  const { user, dialog, channels } = await openChannelsWithEditedHandle(server);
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
  const workspaceChanged = "The Slack workspace changed. Check the handle.";

  /** Slack reads as off, and no edit waits to be discarded. */
  async function expectSlackOff(dialog: HTMLElement): Promise<void> {
    expect(within(dialog).queryByText(/Connection changed/)).toBeNull();
    const toggle = within(dialog).getByRole("switch", { name: "Slack" });
    expect(toggle.getAttribute("aria-checked")).toBe("false");
    await waitFor(() => expect(toggle).toHaveProperty("disabled", false));
  }

  it.each(["replacement", "disabled"] as const)(
    "does not retry a rename when it finds a %s Slack install at verification",
    async (install) => {
      const { server, gatedClient, user, dialog } =
        await openWithEditedSlackHandle();

      const updateGate = deferred();
      server.state.channelUpdateGate = updateGate.promise;
      await user.keyboard("{Enter}");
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
      await writesSettled();
      await waitFor(() => {
        expect(dialogState.queryClient.isFetching()).toBe(0);
      });

      expect(useBotSettingsDialogStore.getState().target).not.toBeNull();
      if (install === "disabled") {
        await expectSlackOff(dialog);
      } else {
        const slack = await openSlackAgain(user, dialog);
        expect(
          within(slack).getByRole("button", { name: "Edit handle" })
            .textContent,
        ).toBe("@other-bot");
      }
      expect(opsOf(server, "channels.update")).toHaveLength(1);
    },
  );

  it.each(["T1", "T2"] as const)(
    "does not enable Slack when the rename preflight finds disabled %s",
    async (installKey) => {
      const { server, user, dialog } = await openWithEditedSlackHandle();
      // The send must discover the disabled install on its own preflight read.
      await act(async () => {
        await dialogState.queryClient.invalidateQueries({
          queryKey: ["bot-connector-settings", "channels"],
          refetchType: "none",
        });
      });
      server.state.channels = [{ ...DISABLED_SLACK, installKey }];
      await user.keyboard("{Enter}");

      await writesSettled();
      await waitFor(() => {
        expect(dialogState.queryClient.isFetching()).toBe(0);
      });
      await expectSlackOff(dialog);
      // Only a replacement install is another workspace.
      expect(within(dialog).queryByText(workspaceChanged) !== null).toBe(
        installKey === "T2",
      );
      expect(opsOf(server, "channels.update")).toHaveLength(0);
    },
  );

  it("does not send an old rename after Escape and reopen once a newer Slack switch-off is pending", async () => {
    const { server, gatedClient, user } = await openWithEditedSlackHandle();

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

    const preflightGate = deferred();
    const preflightReadsBefore = gatedClient.channelsListStarted;
    gatedClient.holdNextChannelsRead(preflightGate.promise);
    await user.keyboard("{Enter}");
    await waitFor(() => {
      expect(gatedClient.channelsListStarted).toBeGreaterThan(
        preflightReadsBefore,
      );
    });
    refetchGate.resolve();
    expect(opsOf(server, "channels.update")).toHaveLength(0);

    // Escape for the Slack menu, then for the window, which waits for the write
    // being sent; a second one closes it at once.
    await user.keyboard("{Escape}");
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("dialog")).not.toBeNull();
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
    await showTab(user, reopened, "Channels");
    await user.click(slackSwitch(reopened));
    await waitFor(() => {
      expect(opsOf(server, "channels.update")).toHaveLength(1);
    });
    expect(slackSwitch(reopened).disabled).toBe(true);
    expectSlackRemoved(server);

    preflightGate.resolve();
    await waitFor(() => {
      expect(
        dialogState.queryClient.isFetching({
          queryKey: ["bot-connector-settings", "channels"],
        }),
      ).toBe(0);
    });
    expect(slackSwitch(reopened).disabled).toBe(true);
    expectSlackRemoved(server);

    server.state.channelUpdateGate = null;
    disconnectGate.resolve();
    await writesSettled();
    expectSlackRemoved(server);
  });
});
