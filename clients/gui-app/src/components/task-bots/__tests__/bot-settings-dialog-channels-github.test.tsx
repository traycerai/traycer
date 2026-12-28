import {
  act,
  fireEvent,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { userEvent, type UserEvent } from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  WIRE_PHASE_ID,
  wireEnvelope,
  wireJson,
  type ConnectorReturnWireOptions,
} from "@/components/settings/environment/__tests__/connector-return-runtime-test-support";
import { githubConnectedResult } from "@/components/settings/environment/__tests__/environment-connectors-support";
import {
  BOT,
  opsOf,
} from "@/components/task-bots/bot-channels/__tests__/bot-channels-test-fixtures";
import {
  ACME,
  addPress,
  CONNECT_ACCOUNT,
  descriptor,
  githubServer,
  installKeyOf,
  OFF,
  offerTwoAccounts,
  pickAccount,
  returnFromGithub,
  setupGithubWorld,
} from "@/components/task-bots/bot-channels/github/__tests__/github-channel-test-support";
import {
  GITHUB_EVENTS,
  stored,
} from "@/components/task-bots/bot-triggers/__tests__/bot-triggers-test-support";
import { BotSettingsDialogMount } from "@/components/task-bots/bot-settings-dialog";
import {
  closeBotSettings,
  openBotSettings,
} from "@/components/task-bots/bot-settings-dialog-store";
import { TooltipProvider } from "@/components/ui/tooltip";
import { BotConnectorSettingsClientContext } from "@/hooks/bot-connectors/bot-connector-settings-client";
import { EpicViewTabContext } from "@/components/epic-canvas/view-tab-context";

const world = setupGithubWorld();

afterEach(() => {
  act(() => {
    closeBotSettings();
  });
});

describe("GitHub in BotSettingsDialog", () => {
  it("keeps connecting when switching tabs and adds the bot even while Profile is active", async () => {
    world.state.accounts = [];
    world.openTask();
    const server = githubServer([], { githubRemoved: true });
    const user = userEvent.setup();
    let finished = false;
    const { wire, runtime } = await world.mountSurface(
      <BotConnectorSettingsClientContext value={server.client}>
        <EpicViewTabContext value="tab-1">
          <TooltipProvider>
            <BotSettingsDialogMount epicId={BOT.taskId} />
          </TooltipProvider>
        </EpicViewTabContext>
      </BotConnectorSettingsClientContext>,
      {
        attempt: (call, operation) =>
          operation === "status" && finished
            ? wireEnvelope(call, githubConnectedResult(ACME), WIRE_PHASE_ID)
            : null,
      },
    );

    act(() => {
      openBotSettings(BOT.taskId, BOT.botChatId, null, null);
    });
    const dialog = await screen.findByRole("dialog");
    await user.click(within(dialog).getByRole("tab", { name: "Channels" }));

    await user.click(await addPress());
    await waitFor(() => expect(runtime.opened).toHaveLength(1));
    await screen.findByText("Finish connecting in your browser");

    await user.click(within(dialog).getByRole("tab", { name: "Profile" }));
    await waitFor(() =>
      expect(
        screen.queryByText("Finish connecting in your browser"),
      ).toBeNull(),
    );

    await user.click(within(dialog).getByRole("tab", { name: "Channels" }));
    await screen.findByText("Finish connecting in your browser");

    await user.click(within(dialog).getByRole("tab", { name: "Profile" }));
    await waitFor(() =>
      expect(
        screen.queryByText("Finish connecting in your browser"),
      ).toBeNull(),
    );

    finished = true;
    world.state.accounts = [ACME];
    server.state.descriptors = [descriptor([ACME])];
    server.state.mentions = OFF;
    returnFromGithub({ wire, runtime });

    await waitFor(() =>
      expect(
        opsOf(server, "mentions.update").map(({ write }) => write),
      ).toEqual([expect.objectContaining({ scopeKeys: ["all"] })]),
    );

    await user.click(within(dialog).getByRole("tab", { name: "Channels" }));
    await screen.findByRole("button", { name: "GitHub settings" });
  });

  it("opens the account list again inside itself, and adds the bot once with the account chosen there", async () => {
    const { server, user, wire } = await backInList(() => null);
    world.state.cloudResponses.set(CONNECT_ACCOUNT, () => {
      world.state.accounts = [ACME];
      server.state.descriptors = [descriptor([ACME])];
      server.state.mentions = OFF;
      return wireJson(200, githubConnectedResult(ACME));
    });

    await pickAccount(user, "acme");

    await waitFor(() =>
      expect(
        opsOf(server, "mentions.update").map(({ write }) => write),
      ).toEqual([expect.objectContaining({ scopeKeys: ["all"] })]),
    );
    await screen.findByRole("button", { name: "GitHub settings" });
    await world.settled();
    expect(opsOf(server, "mentions.update")).toHaveLength(1);
    expect(
      wire.attemptCalls().filter(({ operation }) => operation === "cancel"),
    ).toHaveLength(1);
  });

  it("leaves the bot off GitHub when its trip is cancelled after a press in the list couldn't end it", async () => {
    let cancels = 0;
    const { server, user } = await backInList((call, operation) => {
      if (operation !== "cancel") return null;
      cancels += 1;
      return cancels === 1
        ? wireJson(500, {})
        : wireEnvelope(call, githubConnectedResult(ACME), WIRE_PHASE_ID);
    });
    await pickAccount(user, "acme");
    const again = await screen.findByRole("button", { name: "Cancel again" });
    world.state.accounts = [ACME];
    server.state.descriptors = [descriptor([ACME])];
    server.state.mentions = OFF;

    await user.click(again);

    await waitFor(() => expect(cancels).toBe(2));
    await waitFor(() =>
      expect(screen.queryByRole("button", { name: "Cancel again" })).toBeNull(),
    );
    await world.settled();
    expect(opsOf(server, "mentions.update")).toEqual([]);
  });
});

describe("a bot's owner who may not change what it is connected to, in BotSettingsDialog", () => {
  it("opens GitHub's panel, with its triggers locked", async () => {
    const { user } = await openWithTrigger({ canEditMentions: false });
    const panel = await openGithubPanel(user);
    await world.settled();

    expect(await within(panel).findByRole("combobox", RUNNING)).toHaveProperty(
      "disabled",
      true,
    );
    expect(panel.isConnected).toBe(true);
  });
});

describe("a trigger that couldn't be changed, in BotSettingsDialog", () => {
  it("says nothing in GitHub's panel about a Remove that failed in Triggers", async () => {
    const { server, user } = await openWithTrigger({});
    const send = server.client.send.bind(server.client);
    vi.spyOn(server.client, "send").mockImplementation((request, origin) =>
      request.op === "bindings.remove"
        ? Promise.resolve({ kind: "unavailable" })
        : send(request, origin),
    );
    await user.click(screen.getByRole("tab", { name: /^Triggers/ }));
    await user.click(await screen.findByTestId("bot-trigger-remove-b1"));
    await screen.findByText("Couldn't save");

    await user.click(screen.getByRole("tab", { name: "Channels" }));
    const panel = await openGithubPanel(user);

    await within(panel).findByRole("combobox", RUNNING);
    expect(within(panel).queryByRole("alert")).toBeNull();
  });

  it("says a failed pause in GitHub's panel, and not once the panel was closed", async () => {
    const { user } = await openWithTrigger({
      bindingStateFailure: { kind: "unavailable" },
    });
    const panel = await openGithubPanel(user);
    await user.click(await within(panel).findByRole("combobox", RUNNING));
    await user.click(await screen.findByRole("option", { name: "Paused" }));
    await within(panel).findByRole("alert");

    await user.keyboard("{Escape}");
    await waitFor(() =>
      expect(
        screen.queryByRole("dialog", { name: "Listening in GitHub" }),
      ).toBeNull(),
    );
    const again = await openGithubPanel(user);

    await within(again).findByRole("combobox", RUNNING);
    expect(within(again).queryByRole("alert")).toBeNull();
  });
});

/** The trigger's own On and Paused in GitHub's panel. */
const RUNNING = { name: /^New pull requests,/ };

/** The bot's window on Channels, on GitHub with one trigger. */
async function openWithTrigger(init: Parameters<typeof githubServer>[1]) {
  world.openTask();
  const server = githubServer([ACME], {
    descriptors: [{ ...descriptor([ACME]), bindingSchema: GITHUB_EVENTS }],
    bindings: [
      stored({
        id: "b1",
        provider: "github",
        installKey: installKeyOf(ACME),
        scopeKey: "repo:1",
        triggers: [{ kind: "pull_request_opened", parameters: {} }],
      }),
    ],
    ...init,
  });
  const user = userEvent.setup();
  await world.mountSurface(
    <BotConnectorSettingsClientContext value={server.client}>
      <EpicViewTabContext value="tab-1">
        <TooltipProvider>
          <BotSettingsDialogMount epicId={BOT.taskId} />
        </TooltipProvider>
      </EpicViewTabContext>
    </BotConnectorSettingsClientContext>,
    {},
  );
  act(() => {
    openBotSettings(BOT.taskId, BOT.botChatId, null, null);
  });
  const dialog = await screen.findByRole("dialog");
  await user.click(within(dialog).getByRole("tab", { name: "Channels" }));
  return { server, user };
}

async function openGithubPanel(user: UserEvent): Promise<HTMLElement> {
  await user.click(
    await screen.findByRole("button", { name: "GitHub settings" }),
  );
  return screen.findByRole("dialog", { name: "Listening in GitHub" });
}

/** The bot's window with its account list open again after a trip. */
async function backInList(
  attempt: NonNullable<ConnectorReturnWireOptions["attempt"]>,
) {
  offerTwoAccounts(world.state);
  world.openTask();
  const server = githubServer([], { githubRemoved: true });
  const user = userEvent.setup();
  const { wire, runtime } = await world.mountSurface(
    <BotConnectorSettingsClientContext value={server.client}>
      <EpicViewTabContext value="tab-1">
        <TooltipProvider>
          <BotSettingsDialogMount epicId={BOT.taskId} />
        </TooltipProvider>
      </EpicViewTabContext>
    </BotConnectorSettingsClientContext>,
    { attempt },
  );
  const list = () =>
    screen.findByRole("dialog", { name: "Choose a GitHub account" });

  act(() => {
    openBotSettings(BOT.taskId, BOT.botChatId, null, null);
  });
  const dialog = await screen.findByRole("dialog");
  await user.click(within(dialog).getByRole("tab", { name: "Channels" }));
  await user.click(await addPress());
  await user.click(
    within(await list()).getByRole("button", {
      name: "Use another GitHub account",
    }),
  );
  await waitFor(() => expect(runtime.opened).toHaveLength(1));
  await world.settled();

  fireEvent.focus(window);
  await list();
  return { server, user, wire };
}
