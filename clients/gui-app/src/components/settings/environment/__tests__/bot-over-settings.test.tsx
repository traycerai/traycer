import {
  deferred,
  triggerInput,
  dialogState,
  setupDialogChannelsHooks,
  BOT_ID,
  EPIC_ID,
  HOST_ID,
  KEY,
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
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CHAT_SUBSCRIBE_TRIGGER_PROPOSAL_MINOR } from "@traycer/protocol/host/agent/gui/chat-subscribe-connector-minors";
import {
  recordNegotiatedStreamMethodVersions,
  resetNegotiatedStreamVersions,
} from "@traycer-clients/shared/host-transport/negotiated-stream-version-registry";
import { EpicViewTabContext } from "@/components/epic-canvas/view-tab-context";
import { chatProjection } from "@/components/layout/tabs/side-strip/__tests__/warm-epic-fixture";
import {
  createServer,
  DISABLED_SLACK,
  opsOf,
  type Server,
} from "@/components/task-bots/bot-channels/__tests__/bot-channels-test-fixtures";
import { BotSettingsDialogMount } from "@/components/task-bots/bot-settings-dialog";
import {
  openBotOverSettings,
  useBotSettingsDialogStore,
  type TriggersOpening,
} from "@/components/task-bots/bot-settings-dialog-store";
import { TooltipProvider } from "@/components/ui/tooltip";
import { BotConnectorSettingsClientContext } from "@/hooks/bot-connectors/bot-connector-settings-client";
import { mountTestSelectionAuthority } from "@/lib/host/test-support/selection-authority-fixture";
import {
  getEpicSessionController,
  installEpicSessionControllerEnvironment,
} from "@/lib/registries/epic-session-controller";
import {
  __getOpenEpicRegistryForTests,
  EpicSessionContext,
  handleHostIds,
} from "@/lib/registries/epic-session-registry";
import { defaultTestEpicSessionEnvironment } from "@/lib/registries/test-support/epic-session-controller-test-support";
import { silentLaneFactories } from "@/stores/epics/open-epic/test-support/lane-session-fixture";
import {
  openStoreForTest,
  type OpenedStoreForTest,
} from "@/stores/epics/open-epic/test-support/open-store-for-test";
import { setSystemTabModalApi } from "@/stores/tabs/system-tab-modal-bridge";
import { BotOverSettings } from "../bot-over-settings";
import { ConnectorBotList } from "../connector-bots";
import { ConnectorRow } from "../connector-list-row";

/** The session a held task is given; null: it can't be built. */
const built = vi.hoisted((): { handle: OpenedStoreForTest | null } => ({
  handle: null,
}));

vi.mock(
  "@/lib/registries/epic-session-handle-factory",
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import("@/lib/registries/epic-session-handle-factory")
    >()),
    createEpicSessionHandle: () => {
      if (built.handle === null) throw new Error("the worker did not start");
      return built.handle;
    },
  }),
);
vi.mock("@tanstack/react-router", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@tanstack/react-router")>()),
  useNavigate: () => () => Promise.resolve(),
}));

setupDialogChannelsHooks();

const BOT = { ...KEY, title: "Triage Bot" };
const closeSettings = vi.fn();

function taskHandle(): OpenedStoreForTest {
  if (built.handle === null) throw new Error("no session for the task");
  return built.handle;
}

/** The task's chat list arrives, with the bot in it or without. */
function readList(withBot: boolean): void {
  const chats = withBot
    ? [
        chatProjection(BOT_ID, {
          title: BOT.title,
          userId: OWNER_ID,
          hostId: HOST_ID,
          chatKind: "bot",
        }),
      ]
    : [];
  act(() => {
    taskHandle().store.setState({
      chats: {
        allIds: chats.map((chat) => chat.id),
        byId: Object.fromEntries(chats.map((chat) => [chat.id, chat])),
      },
      snapshotLoaded: true,
      chatRecordListAuthoritative: true,
      permissionRole: "owner",
    });
  });
}

beforeEach(() => {
  mountTestSelectionAuthority({
    hosts: [
      { hostId: HOST_ID, kind: "local", teamOwned: false, route: "direct" },
    ],
    localHostId: HOST_ID,
    readyComputers: [HOST_ID],
  });
  installEpicSessionControllerEnvironment({
    ...defaultTestEpicSessionEnvironment(),
    artifactIndexLane: null,
  });
  built.handle = openStoreForTest({
    epicId: EPIC_ID,
    userId: "user-1",
    factories: silentLaneFactories(),
    writeCommand: null,
  });
  handleHostIds.set(built.handle, HOST_ID);
  closeSettings.mockClear();
  setSystemTabModalApi({
    active: {
      kind: "settings",
      section: "mcp-servers",
    },
    openSettings: () => undefined,
    openHistory: () => undefined,
    close: closeSettings,
    setSection: () => undefined,
    isOverlayActive: (kind) => kind === "settings",
  });
});

afterEach(() => {
  setSystemTabModalApi(null);
  resetNegotiatedStreamVersions();
  __getOpenEpicRegistryForTests().disposeAll();
  built.handle?.dispose();
  built.handle = null;
});

interface Page {
  /** The Settings page with the connector's row is on screen. */
  readonly shown: boolean;
  /** The bots the connector's row lists. */
  readonly bots: ReadonlyArray<typeof BOT>;
  /** A second Settings page is drawn, as one the bot's window opened. */
  readonly stacked: boolean;
  /** The bot's task also has a tab in this window. */
  readonly taskTab: boolean;
}

const PAGE: Page = {
  shown: true,
  bots: [BOT],
  stacked: false,
  taskTab: false,
};

function SettingsPage(props: Page): ReactNode {
  return (
    <>
      {props.shown ? (
        <>
          <ul>
            <ConnectorRow connector="sentry" connecting={false} connected>
              <ConnectorBotList bots={props.bots} catalogueId="sentry" />
            </ConnectorRow>
          </ul>
          <BotOverSettings />
        </>
      ) : null}
      {props.stacked ? <BotOverSettings /> : null}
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
  return screen.getByRole("button", { name: "Edit bot", hidden: true });
}

/** Opens the bot as Settings does for a press that names a trigger form. */
function openOnForm(on: TriggersOpening): void {
  act(() => {
    openBotOverSettings({
      bot: BOT,
      initialTab: "triggers",
      triggersOn: on,
      opener: editBot(),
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

describe("a bot opened over Settings", () => {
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
        built.handle?.dispose();
        built.handle = null;
      }
      renderPage(sentryServer(), false);
      await user.click(editBot());
      if (loadable) readList(false);

      expect(await screen.findByText("Couldn't open this bot")).toBeDefined();
      expect(targetOpen()).toBe(false);
      expect(editBot()).toHaveProperty("disabled", false);
      expect(screen.queryByRole("dialog")).toBeNull();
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

  it("is drawn once, and stays, under a Settings page its window opens", async () => {
    const user = userEvent.setup();
    const page = renderPage(sentryServer(), false);
    await user.click(editBot());
    readList(true);
    await screen.findByRole("dialog");

    page.change({ stacked: true });
    expect(screen.getAllByRole("dialog", { hidden: true })).toHaveLength(1);
    await act(async () => {
      page.change({ stacked: false });
      await Promise.resolve();
    });

    expect(targetOpen()).toBe(true);
    expect(screen.getByRole("dialog")).toBeDefined();
  });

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
    recordNegotiatedStreamMethodVersions(
      HOST_ID,
      new Map([
        [
          "chat.subscribe",
          { major: 1, minor: CHAT_SUBSCRIBE_TRIGGER_PROPOSAL_MINOR },
        ],
      ]),
    );
    renderPage(sentryServer(), false);
    await user.click(editBot());
    readList(true);

    await user.click(
      await screen.findByRole("button", { name: "Ask in chat" }),
    );

    expect(closeSettings).toHaveBeenCalledOnce();
    expect(targetOpen()).toBe(false);
  });
});
