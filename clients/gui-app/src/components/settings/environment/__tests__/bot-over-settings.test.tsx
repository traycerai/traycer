// The support file registers the mocks the other imports must load behind.
import {
  BOT,
  closeSettings,
  readList,
  dropTaskHandle,
  setupHeldTask,
  taskHandle,
} from "./bot-over-settings-test-support";
import {
  deferred,
  triggerInput,
  dialogState,
  setupDialogChannelsHooks,
  BOT_ID,
  EPIC_ID,
  KEY,
  HOST_ID,
  OWNER_ID,
} from "@/components/task-bots/__tests__/bot-settings-dialog-channels-support";
import {
  G1_ROW,
  GITHUB_DESCRIPTOR,
  SENTRY_DESCRIPTOR,
} from "@/components/task-bots/__tests__/bot-settings-dialog-trigger-support";
import { StrictMode, type ReactNode } from "react";
import { QueryClientProvider } from "@tanstack/react-query";
import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { Toaster } from "sonner";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  onTestFinished,
  vi,
  type MockInstance,
} from "vitest";
import { CHAT_SUBSCRIBE_TRIGGER_PROPOSAL_MINOR } from "@traycer/protocol/host/agent/gui/chat-subscribe-connector-minors";
import { recordNegotiatedStreamMethodVersions } from "@traycer-clients/shared/host-transport/negotiated-stream-version-registry";
import { EpicViewTabContext } from "@/components/epic-canvas/view-tab-context";
import { chatProjection } from "@/components/layout/tabs/side-strip/__tests__/warm-epic-fixture";
import {
  createServer,
  DISABLED_SLACK,
  telegramConnected,
  telegramRead,
  opsOf,
  type Server,
} from "@/components/task-bots/bot-channels/__tests__/bot-channels-test-fixtures";
import {
  placeRow,
  placesPage,
} from "@/components/task-bots/bot-channels/__tests__/bot-places-fixtures";
import {
  ADDED,
  linearServer,
} from "@/components/task-bots/bot-channels/__tests__/linear-test-fixtures";
import { BotSettingsDialogMount } from "@/components/task-bots/bot-settings-dialog";
import {
  openBotOverSettings,
  openBotSettings,
  useBotSettingsDialogStore,
  type TriggersOpening,
} from "@/components/task-bots/bot-settings-dialog-store";
import { TooltipProvider } from "@/components/ui/tooltip";
import { BotConnectorSettingsClientContext } from "@/hooks/bot-connectors/bot-connector-settings-client";
import { botConnectorQueryKeys } from "@/lib/query-keys/bot-connector-query-keys";
import { getEpicSessionController } from "@/lib/registries/epic-session-controller";
import { EpicSessionContext } from "@/lib/registries/epic-session-registry";
import {
  __resetTabNavigationControllerForTesting,
  tabNavigationController,
} from "@/lib/tab-navigation";
import { useComposerDraftStore } from "@/stores/composer/composer-draft-store";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { useTabsStore } from "@/stores/tabs/store";
import { BotOverSettings } from "../bot-over-settings";
import { ConnectorBotList } from "../connector-bots";
import { ConnectorRow } from "../connector-list-row";
import { SettingsOpenContext } from "./settings-presence-stand-in";

setupDialogChannelsHooks();
setupHeldTask();

interface Page {
  readonly service?: "telegram" | "linear";
  /** The Settings page with the connector's row is on screen. */
  readonly shown: boolean;
  /** The bots the connector's row lists. */
  readonly bots: ReadonlyArray<typeof BOT>;
  /** The bot's task also has a tab in this window. */
  readonly taskTab: boolean;
}

const PAGE: Page = {
  shown: true,
  bots: [BOT],
  taskTab: false,
};

function SettingsPage(props: Page): ReactNode {
  return (
    <>
      {props.shown ? (
        <ul>
          <ConnectorRow
            connector={props.service ?? "sentry"}
            connecting={false}
            connected
            onLit={null}
          >
            <ConnectorBotList
              usedBy={{
                environmentId: "env-a",
                installKey: "S1",
                connectedBy: null,
                connected: true,
                bots: props.bots,
                more: 0,
              }}
              catalogueId={props.service ?? "sentry"}
              canEdit={false}
              adding={null}
            />
          </ConnectorRow>
        </ul>
      ) : null}
      <SettingsOpenContext value={props.shown}>
        <BotOverSettings />
      </SettingsOpenContext>
      {props.taskTab ? (
        <EpicSessionContext.Provider value={taskHandle()}>
          <EpicViewTabContext.Provider value="task-tab">
            <BotSettingsDialogMount epicId={EPIC_ID} />
          </EpicViewTabContext.Provider>
        </EpicSessionContext.Provider>
      ) : null}
      <Toaster />
    </>
  );
}

function renderPage(server: Server, strict: boolean) {
  const view = render(<SettingsPage {...PAGE} />, {
    wrapper: (props: { readonly children: ReactNode }) => {
      const tree = (
        <QueryClientProvider client={dialogState.queryClient}>
          <TooltipProvider>
            <BotConnectorSettingsClientContext value={server.client}>
              {props.children}
            </BotConnectorSettingsClientContext>
          </TooltipProvider>
        </QueryClientProvider>
      );
      return strict ? <StrictMode>{tree}</StrictMode> : tree;
    },
  });
  return {
    change: (change: Partial<Page>) =>
      view.rerender(<SettingsPage {...PAGE} {...change} />),
  };
}

function editBot(): HTMLElement {
  return screen.getByRole("button", {
    name: `Edit ${BOT.title}`,
    hidden: true,
  });
}

/** Opens the bot as Settings does for a press that names a trigger form. */
function openOnForm(on: TriggersOpening): void {
  act(() => {
    openBotOverSettings({
      bot: BOT,
      initialTab: "triggers",
      triggersOn: on,
      opener: editBot(),
      releaseAnchor: null,
    });
  });
  readList(true);
}

function sentryServer(): Server {
  return createServer({
    channels: [DISABLED_SLACK],
    bindings: [],
    descriptors: [SENTRY_DESCRIPTOR],
    options: [{ key: "all", label: "All projects" }],
  });
}

const NEW_SENTRY: TriggersOpening = {
  kind: "new",
  provider: "sentry",
  installKey: "S1",
};

function targetOpen(): boolean {
  return useBotSettingsDialogStore.getState().target !== null;
}

function taskHeld(): boolean {
  return getEpicSessionController().readEpicHostId(EPIC_ID) !== null;
}

function negotiateTriggerCards(): void {
  recordNegotiatedStreamMethodVersions(
    HOST_ID,
    new Map([
      [
        "chat.subscribe",
        { major: 1, minor: CHAT_SUBSCRIBE_TRIGGER_PROPOSAL_MINOR },
      ],
    ]),
  );
}

/** Asserts Settings closed and the bot's task tab was activated once. */
function expectLeftForTaskTab(
  activate: MockInstance<typeof tabNavigationController.activate>,
): string {
  expect(closeSettings).toHaveBeenCalledOnce();
  expect(targetOpen()).toBe(false);
  expect(activate).toHaveBeenCalledExactlyOnceWith(
    expect.any(Function),
    expect.objectContaining({ kind: "open-epic", epicId: EPIC_ID }),
    undefined,
  );
  const canvas = useEpicCanvasStore.getState();
  expect(canvas.openTabOrder).toHaveLength(1);
  const tabId = canvas.openTabOrder[0];
  expect(canvas.tabsById[tabId]?.epicId).toBe(EPIC_ID);
  expect(canvas.activeTabId).toBe(tabId);
  return tabId;
}

describe("a bot opened over Settings", () => {
  beforeEach(() => {
    __resetTabNavigationControllerForTesting();
    useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
    useTabsStore.setState(useTabsStore.getInitialState(), true);
  });

  afterEach(() => {
    __resetTabNavigationControllerForTesting();
    useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
    useTabsStore.setState(useTabsStore.getInitialState(), true);
    useComposerDraftStore
      .getState()
      .replaceDraft(
        { epicId: EPIC_ID, chatId: BOT_ID },
        { type: "doc", content: [] },
        null,
      );
  });

  it("opens once its task's list is read, and only over Settings", async () => {
    const user = userEvent.setup();
    const page = renderPage(sentryServer(), false);
    await user.click(editBot());
    page.change({ taskTab: true });
    expect(taskHeld()).toBe(true);
    expect(screen.queryByRole("dialog")).toBeNull();

    readList(true);

    expect(await screen.findByRole("dialog")).toBeDefined();
    expect(screen.getAllByRole("dialog", { hidden: true })).toHaveLength(1);
  });

  it.each(["a task that can't be loaded", "a bot that is gone from its task"])(
    "says it couldn't open %s and frees the buttons",
    async (failure) => {
      const user = userEvent.setup();
      const loadable = failure !== "a task that can't be loaded";
      if (!loadable) {
        dropTaskHandle();
      }
      renderPage(sentryServer(), false);
      await user.click(editBot());
      if (loadable) readList(false);

      expect(await screen.findByText("Couldn't open this bot")).toBeDefined();
      expect(targetOpen()).toBe(false);
      expect(editBot().getAttribute("aria-disabled")).toBeNull();
      expect(screen.queryByRole("dialog")).toBeNull();
    },
  );

  it.each(["menuitem", "button"] as const)(
    "keeps focus on the Linear Remove %s after opening Channels from Connectors",
    async (role) => {
      if (role === "button") {
        vi.stubGlobal("innerWidth", 390);
        onTestFinished(() => {
          vi.unstubAllGlobals();
        });
      }
      const user = userEvent.setup();
      const server = linearServer(ADDED);
      server.state.places = placesPage({ paused: null });
      const page = renderPage(server, true);
      page.change({ service: "linear" });
      await user.click(
        await screen.findByRole("button", { name: "More for Triage Bot" }),
      );
      await user.click(
        await screen.findByRole(role, { name: "Remove from Linear" }),
      );
      readList(true);
      const remove = await screen.findByRole(role, {
        name: "Remove from Linear",
      });
      await waitFor(() => expect(dialogState.queryClient.isFetching()).toBe(0));
      expect(document.activeElement).toBe(remove);
      await user.keyboard("{Escape}");
      await waitFor(() => expect(remove.isConnected).toBe(false));
      expect(targetOpen()).toBe(true);
      expect(opsOf(server, "mentions.update")).toEqual([]);
    },
  );

  it.each(["Cancel", "Remove"])(
    "opens Telegram's question from Connectors and returns focus after %s and closing Channels",
    async (action) => {
      const user = userEvent.setup();
      const gate = Promise.withResolvers<void>();
      const server = createServer({
        channels: [],
        telegram: telegramRead(telegramConnected({})),
        telegramReadGate: gate.promise,
        places: placesPage({ paused: null }),
      });
      // On a return visit the old Telegram answer draws a row during the read.
      if (action === "Cancel") {
        dialogState.queryClient.setQueryData(
          botConnectorQueryKeys.telegram(
            { client: server.client, signIn: server.client.signIn() },
            KEY,
          ),
          telegramRead(telegramConnected({})),
        );
      }
      const page = renderPage(server, true);
      page.change({ service: "telegram" });
      const more = await screen.findByRole("button", {
        name: "More for Triage Bot",
      });
      const row = screen.getAllByRole("listitem")[0];
      await user.click(more);
      await user.click(
        await screen.findByRole("menuitem", { name: "Remove from Telegram" }),
      );
      readList(true);
      await waitFor(() =>
        expect(opsOf(server, "telegram.get").length).toBeGreaterThan(0),
      );
      await waitFor(() => expect(dialogState.queryClient.isFetching()).toBe(1));
      expect(
        screen.queryByRole("dialog", {
          name: "Remove Telegram from Triage Bot?",
        }),
      ).toBeNull();
      await act(() => {
        gate.resolve();
        return gate.promise;
      });
      const question = await screen.findByRole("dialog", {
        name: "Remove Telegram from Triage Bot?",
      });
      expect(opsOf(server, "telegram.remove")).toEqual([]);
      await user.click(within(question).getByRole("button", { name: action }));
      await waitFor(() => expect(question.isConnected).toBe(false));
      if (action === "Remove") {
        await waitFor(() =>
          expect(opsOf(server, "telegram.remove")).toHaveLength(1),
        );
        page.change({ service: "telegram", bots: [] });
      }
      expect(targetOpen()).toBe(true);
      await user.keyboard("{Escape}");
      await waitFor(() =>
        expect(document.activeElement).toBe(action === "Cancel" ? more : row),
      );
      expect(targetOpen()).toBe(false);
    },
  );

  it("gives focus back to the pressed Edit bot as it closes", async () => {
    const user = userEvent.setup();
    renderPage(sentryServer(), false);
    const edit = editBot();
    await user.click(edit);
    readList(true);
    await screen.findByRole("dialog");

    await user.keyboard("{Escape}");

    await waitFor(() => expect(document.activeElement).toBe(edit));
    expect(targetOpen()).toBe(false);
    expect(taskHeld()).toBe(false);
  });

  it("gives focus to the connector's list item when the button is gone", async () => {
    const user = userEvent.setup();
    const page = renderPage(sentryServer(), false);
    const row = screen.getAllByRole("listitem")[0];
    await user.click(editBot());
    readList(true);
    await screen.findByRole("dialog");
    page.change({ bots: [] });

    await user.keyboard("{Escape}");

    await waitFor(() => expect(document.activeElement).toBe(row));
  });

  it.each([false, true])(
    "closes and lets the task go with its Settings page (Strict Mode: %s)",
    async (strict) => {
      const user = userEvent.setup();
      const page = renderPage(sentryServer(), strict);
      await user.click(editBot());
      readList(true);
      await screen.findByRole("dialog");
      expect(targetOpen()).toBe(true);
      expect(taskHeld()).toBe(true);

      await act(async () => {
        page.change({ shown: false });
        await Promise.resolve();
      });

      expect(targetOpen()).toBe(false);
      expect(taskHeld()).toBe(false);
      expect(screen.queryByRole("dialog")).toBeNull();
    },
  );

  it.each(["Cancel", "Save"])(
    "opens on a new trigger's form, and %s closes the window",
    async (button) => {
      const user = userEvent.setup();
      const server = sentryServer();
      renderPage(server, false);
      openOnForm(NEW_SENTRY);
      const form = await screen.findByRole("group", {
        name: /^New .*trigger$/,
      });
      if (button === "Save") {
        await user.click(
          within(form).getByRole("checkbox", { name: "Issue resolved" }),
        );
        const save = within(form).getByRole("button", { name: "Save" });
        await waitFor(() => expect(save).toHaveProperty("disabled", false));
      }

      await user.click(within(form).getByRole("button", { name: button }));

      await waitFor(() => expect(targetOpen()).toBe(false));
      expect(opsOf(server, "bindings.create")).toHaveLength(
        button === "Save" ? 1 : 0,
      );
    },
  );

  it("asks before a new trigger's Cancel drops changes elsewhere", async () => {
    const user = userEvent.setup();
    renderPage(sentryServer(), false);
    openOnForm(NEW_SENTRY);
    await screen.findByRole("group", { name: /^New .*trigger$/ });
    await user.click(screen.getByRole("tab", { name: "Profile" }));
    await user.type(screen.getByRole("textbox", { name: "Name" }), " two");
    await user.click(screen.getByRole("tab", { name: /^Triggers/ }));

    await user.click(screen.getByRole("button", { name: "Cancel" }));

    expect(
      await screen.findByRole("dialog", {
        name: "Save changes to Triage Bot?",
      }),
    ).toBeDefined();
    expect(targetOpen()).toBe(true);
  });

  it.each(["Cancel", "Save"])(
    "opens on a stored trigger's form, and %s returns to the list",
    async (button) => {
      const user = userEvent.setup();
      const held = deferred();
      const server = createServer({
        channels: [DISABLED_SLACK],
        bindings: [G1_ROW],
        descriptors: [GITHUB_DESCRIPTOR],
        options: [{ key: "repo:G1", label: "Repo One" }],
      });
      server.state.bindingUpdateGate = held.promise;
      renderPage(server, false);
      openOnForm({ kind: "trigger", bindingId: "g1" });
      await screen.findByTestId("bot-trigger-param-g1-push-branch");
      if (button === "Save") {
        await user.type(triggerInput("bot-trigger-param-g1-push-branch"), "2");
      }

      await user.click(screen.getByRole("button", { name: button }));
      await act(async () => {
        held.resolve();
        await held.promise;
      });

      expect(
        await screen.findByRole("button", { name: "Add by hand" }),
      ).toBeDefined();
      expect(
        screen.queryByTestId("bot-trigger-param-g1-push-branch"),
      ).toBeNull();
      expect(targetOpen()).toBe(true);
      expect(opsOf(server, "bindings.update")).toHaveLength(
        button === "Save" ? 1 : 0,
      );
    },
  );

  it("closes Settings on Ask in chat", async () => {
    const user = userEvent.setup();
    const activate = vi.spyOn(tabNavigationController, "activate");
    onTestFinished(() => activate.mockRestore());
    negotiateTriggerCards();
    renderPage(sentryServer(), false);
    await user.click(editBot());
    readList(true);

    await user.click(
      await screen.findByRole("button", { name: "Ask in chat" }),
    );

    expectLeftForTaskTab(activate);
  });

  it("closes Settings and activates the task tab on a Slack Listening in thread link", async () => {
    const user = userEvent.setup();
    const activate = vi.spyOn(tabNavigationController, "activate");
    onTestFinished(() => activate.mockRestore());
    const threadId = "thread-1";
    const server = createServer({
      channels: [DISABLED_SLACK],
      bindings: [],
      descriptors: [],
      options: [],
      slackApp: {
        state: "connected",
        installKey: "22222222-2222-4222-8222-222222222222",
        name: BOT.title,
        openUrl: "https://slack.com/app_redirect?app=A1&team=T1",
      },
      places: placesPage({
        places: [
          placeRow({
            place: "C1",
            name: "#ops",
            receiverChatId: threadId,
          }),
        ],
        counts: { places: 1, threads: 0 },
      }),
    });
    renderPage(server, false);
    await user.click(editBot());
    readList(true);
    const botChat = taskHandle().store.getState().chats.byId[BOT_ID];
    act(() => {
      taskHandle().store.setState({
        chats: {
          allIds: [BOT_ID, threadId],
          byId: {
            [BOT_ID]: botChat,
            [threadId]: chatProjection(threadId, {
              title: "Deploy thread",
              userId: OWNER_ID,
              hostId: HOST_ID,
              chatKind: "thread",
              threadOf: BOT_ID,
            }),
          },
        },
      });
    });

    await user.click(await screen.findByRole("tab", { name: "Channels" }));
    await user.click(
      await screen.findByRole("button", { name: "Slack settings" }),
    );
    const panel = await screen.findByRole("dialog", {
      name: "Listening in Slack",
    });
    await user.click(
      await within(panel).findByRole("button", { name: "A Traycer thread" }),
    );

    const tabId = expectLeftForTaskTab(activate);
    const tiles = Object.values(
      useEpicCanvasStore.getState().canvasByTabId[tabId]?.tilesByInstanceId ??
        {},
    );
    expect(
      tiles.some((tile) => tile?.type === "chat" && tile.id === threadId),
    ).toBe(true);
  });

  it("does not close Settings or open a new task tab on Ask in chat from the task's own window", async () => {
    const user = userEvent.setup();
    const activate = vi.spyOn(tabNavigationController, "activate");
    onTestFinished(() => activate.mockRestore());
    negotiateTriggerCards();
    const existingTabId = useEpicCanvasStore
      .getState()
      .openEpicTabWithId("task-tab", EPIC_ID, "Triage task");
    const page = renderPage(sentryServer(), false);
    page.change({ shown: false, taskTab: true });
    act(() => {
      openBotSettings(EPIC_ID, BOT_ID, null, null);
    });
    readList(true);

    await user.click(await screen.findByRole("tab", { name: /^Triggers/ }));
    await user.click(
      await screen.findByRole("button", { name: "Ask in chat" }),
    );

    expect(closeSettings).not.toHaveBeenCalled();
    expect(targetOpen()).toBe(false);
    expect(activate).not.toHaveBeenCalled();
    const canvas = useEpicCanvasStore.getState();
    expect(canvas.openTabOrder).toEqual([existingTabId]);
    expect(Object.keys(canvas.tabsById)).toEqual([existingTabId]);
    expect(canvas.activeTabId).toBe(existingTabId);
  });
});
