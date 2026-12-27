import {
  BOT_ID,
  dialogState,
  EPIC_ID,
  host,
  HOST_ID,
  KEY,
  openDialogAtTab,
  OWNER_ID,
  setupDialogChannelsHooks,
} from "./bot-settings-dialog-channels-support";
import { SENTRY_DESCRIPTOR } from "./bot-settings-dialog-trigger-support";
import { QueryClientProvider } from "@tanstack/react-query";
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { beforeEach, describe, expect, it } from "vitest";
import type { ConnectorBindingDetails } from "@traycer/protocol/environment/connector-bot-settings";
import { chatProjection } from "@/components/layout/tabs/side-strip/__tests__/warm-epic-fixture";
import {
  binding,
  createServer,
  DISABLED_SLACK,
  opsOf,
  type Server,
} from "@/components/task-bots/bot-channels/__tests__/bot-channels-test-fixtures";
import { PAGERDUTY } from "@/components/task-bots/bot-triggers/__tests__/pagerduty-trigger-test-support";
import { TriggerProposalContext } from "@/components/chat/segments/trigger-proposal-context";
import { CourierConnectorLine } from "@/components/courier/courier-connector-line";
import type { DrawnConnectorLine } from "@/components/courier/courier-connector-lines";
import {
  closeBotSettings,
  openBotTriggers,
  useBotSettingsDialogStore,
} from "@/components/task-bots/bot-settings-dialog-store";
import { BotConnectorSettingsClientContext } from "@/hooks/bot-connectors/bot-connector-settings-client";
import { paneLayout } from "@/stores/epics/canvas/__tests__/canvas-test-fixtures";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import type { ChatProjection } from "@/stores/epics/open-epic/types";

setupDialogChannelsHooks();

const WORKER_ID = "worker-dialog-triage";
const WORKER_NAME = "PagerDuty triage";
const QUESTION = { name: "Save changes to Triage Bot?" };

let viewTabId = "";

beforeEach(() => {
  useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
  viewTabId = useEpicCanvasStore.getState().openEpicTab(EPIC_ID, "Task");
});

function worker(overrides: Partial<ChatProjection>): ChatProjection {
  return chatProjection(WORKER_ID, {
    title: WORKER_NAME,
    parentId: BOT_ID,
    userId: OWNER_ID,
    hostId: HOST_ID,
    ...overrides,
  });
}

/** The ids of the chats the task shows beside each other. */
function openChats(): ReadonlyArray<string> {
  const canvas = useEpicCanvasStore.getState().canvasByTabId[viewTabId];
  if (canvas === undefined) throw new Error("the task has no canvas");
  return paneLayout(canvas).flatMap((pane) => pane.tabs);
}

function windowOpen(): boolean {
  return useBotSettingsDialogStore.getState().target !== null;
}

/** Opens Triggers on `trigger`, with PagerDuty and Sentry connected. */
async function openTriggersOn(
  trigger: Omit<ConnectorBindingDetails, "paused" | "origin">,
): Promise<HTMLElement> {
  const server = createServer({
    channels: [DISABLED_SLACK],
    bindings: [{ ...trigger, paused: false, origin: "manual" }],
    descriptors: [
      {
        provider: "pagerduty",
        bindingSchema: PAGERDUTY.descriptor,
        installs: [{ installKey: "P1", accountDisplayName: "acme" }],
      },
      SENTRY_DESCRIPTOR,
    ],
  });
  openDialogAtTab(server, OWNER_ID, false, "triggers");
  const list = await screen.findByRole("list", { name: "Event triggers" });
  return within(list).findByRole("listitem");
}

/** Opens Triggers on a PagerDuty trigger whose events go to `receiverChatId`. */
function openTriggers(receiverChatId: string | null): Promise<HTMLElement> {
  return openTriggersOn({
    ...binding("p1", "all", [{ kind: "incident.triggered", parameters: {} }]),
    ...KEY,
    provider: "pagerduty",
    installKey: "P1",
    answers: "a note on the incident",
    receiverChatId,
  });
}

function receiverLink(): HTMLElement {
  return screen.getByRole("button", { name: WORKER_NAME });
}

describe("who gets a PagerDuty trigger's events", () => {
  it("names the worker, and a press opens its chat in the window's place", async () => {
    dialogState.otherChats = [worker({})];
    const row = await openTriggers(WORKER_ID);
    expect(row.textContent).toContain(
      `Answers: a note on the incidentGoes to${WORKER_NAME}`,
    );
    expect(within(row).getAllByText(WORKER_NAME)).toHaveLength(1);
    expect(openChats()).toEqual([]);

    await userEvent.setup().click(receiverLink());

    expect(windowOpen()).toBe(false);
    expect(openChats()).toEqual([WORKER_ID]);
  });

  it("keeps the line of an archived worker, whose chat still opens", async () => {
    dialogState.otherChats = [worker({ archivedAt: 1 })];
    await openTriggers(WORKER_ID);

    await userEvent.setup().click(receiverLink());

    expect(openChats()).toEqual([WORKER_ID]);
  });

  it.each([
    { receiver: "no chat of its own", chatId: null, chats: [worker({})] },
    { receiver: "the bot itself", chatId: BOT_ID, chats: [worker({})] },
    {
      receiver: "a chat the person can't see",
      chatId: WORKER_ID,
      chats: [],
    },
    {
      receiver: "a chat its computer is still converting",
      chatId: WORKER_ID,
      chats: [worker({ pendingMove: true })],
    },
  ])("shows no line for $receiver", async ({ chatId, chats }) => {
    dialogState.otherChats = chats;
    const row = await openTriggers(chatId);

    expect(within(row).getByText(/^Answers: /u)).toBeTruthy();
    expect(within(row).queryByText("Goes to")).toBeNull();
    expect(within(row).queryByText(WORKER_NAME)).toBeNull();
  });

  it("leaves another service's receiver in the row's heading", async () => {
    dialogState.otherChats = [worker({})];
    const row = await openTriggersOn({
      ...binding("s1", "all", [{ kind: "issue.resolved", parameters: {} }]),
      ...KEY,
      provider: "sentry",
      installKey: "S1",
      receiverChatId: WORKER_ID,
    });

    expect(await within(row).findByText(WORKER_NAME)).toBeTruthy();
    expect(within(row).queryByText("Goes to")).toBeNull();
    expect(within(row).queryByRole("button", { name: WORKER_NAME })).toBeNull();
  });
});

describe("a trigger the bot gives to another chat", () => {
  const OTHER_ID = "worker-dialog-other";
  const OTHER_NAME = "Second thread";
  const MOVED: DrawnConnectorLine = {
    kind: "receiver",
    provider: "sentry",
    receiver: { chatId: OTHER_ID, name: OTHER_NAME },
  };
  /** With what the chat gets, the line is drawn as that chat's card. */
  const HANDED: DrawnConnectorLine = {
    ...MOVED,
    provider: "pagerduty",
    gets: "all",
  };
  const trigger = (receiverChatId: string): ConnectorBindingDetails => ({
    ...binding("s1", "all", [{ kind: "issue.resolved", parameters: {} }]),
    ...KEY,
    provider: "sentry",
    installKey: "S1",
    receiverChatId,
    paused: false,
    origin: "manual",
  });

  /** Opens Triggers on the bot's one trigger, which `WORKER_NAME` gets. */
  async function openOnTrigger(): Promise<Server> {
    // The app's own: a list read a moment ago is not read again by itself.
    dialogState.queryClient.setDefaultOptions({
      queries: {
        ...dialogState.queryClient.getDefaultOptions().queries,
        staleTime: 60 * 1000,
      },
    });
    dialogState.otherChats = [
      worker({}),
      chatProjection(OTHER_ID, {
        title: OTHER_NAME,
        parentId: BOT_ID,
        userId: OWNER_ID,
        hostId: HOST_ID,
      }),
    ];
    const server = createServer({
      channels: [DISABLED_SLACK],
      bindings: [trigger(WORKER_ID)],
      descriptors: [SENTRY_DESCRIPTOR],
    });
    openDialogAtTab(server, OWNER_ID, false, "triggers");
    await within(triggerRow()).findByText(WORKER_NAME);
    return server;
  }

  function triggerRow(): HTMLElement {
    return screen.getByRole("region", { name: "Triggers" });
  }

  const reads = (server: Server): number =>
    opsOf(server, "bindings.list").length;

  /** The bot's line in its chat, beside the settings. */
  function drawLine(server: Server, line: DrawnConnectorLine): void {
    render(
      <QueryClientProvider client={dialogState.queryClient}>
        <BotConnectorSettingsClientContext value={server.client}>
          <TriggerProposalContext
            value={{
              bot: KEY,
              hostId: HOST_ID,
              canEdit: true,
              publishedCopy: false,
              connecting: false,
              connect: () => undefined,
              confirmation: () => null,
            }}
          >
            <CourierConnectorLine segmentId="moved" line={line} />
          </TriggerProposalContext>
        </BotConnectorSettingsClientContext>
      </QueryClientProvider>,
    );
  }

  it.each([
    { by: "line", line: MOVED },
    { by: "card", line: HANDED },
  ])(
    "switches the row on the bot's $by while the settings are open, and keeps it until then",
    async ({ line }) => {
      const server = await openOnTrigger();
      const before = reads(server);
      const answer = Promise.withResolvers<void>();
      server.state.bindings = [trigger(OTHER_ID)];
      server.state.bindingsGate = answer.promise;
      drawLine(server, line);

      await waitFor(() => expect(reads(server)).toBe(before + 1));
      expect(within(triggerRow()).getByText(WORKER_NAME)).toBeTruthy();
      answer.resolve();

      expect(await within(triggerRow()).findByText(OTHER_NAME)).toBeTruthy();
      expect(within(triggerRow()).queryByText(WORKER_NAME)).toBeNull();
      expect(reads(server)).toBe(before + 1);
    },
  );

  it("reads the list again after one that was under way at the change", async () => {
    const server = await openOnTrigger();
    const before = reads(server);
    const answer = Promise.withResolvers<void>();
    server.state.bindingsGate = answer.promise;
    void dialogState.queryClient.invalidateQueries({
      queryKey: ["bot-connector-settings", "bindings"],
    });
    await waitFor(() => expect(reads(server)).toBe(before + 1));
    server.state.bindings = [trigger(OTHER_ID)];
    server.state.bindingsGate = null;
    drawLine(server, MOVED);
    answer.resolve();

    expect(await within(triggerRow()).findByText(OTHER_NAME)).toBeTruthy();
    expect(reads(server)).toBe(before + 2);
  });

  it("shows the known row when the settings open again, then the new one", async () => {
    const server = await openOnTrigger();
    const before = reads(server);
    act(closeBotSettings);
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    const answer = Promise.withResolvers<void>();
    server.state.bindings = [trigger(OTHER_ID)];
    server.state.bindingsGate = answer.promise;
    act(() => openBotTriggers(KEY, document.body, null));

    expect(await within(triggerRow()).findByText(WORKER_NAME)).toBeTruthy();
    answer.resolve();

    expect(await within(triggerRow()).findByText(OTHER_NAME)).toBeTruthy();
    expect(reads(server)).toBe(before + 1);
  });

  it("keeps the known row, with Retry, when the service is out as the settings open again", async () => {
    const server = await openOnTrigger();
    act(closeBotSettings);
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    server.state.bindingsFailure = { kind: "unavailable" };
    server.state.descriptorsFailure = { kind: "unavailable" };
    act(() => openBotTriggers(KEY, document.body, null));

    const retry = await screen.findByRole("button", { name: "Retry" });
    expect(within(triggerRow()).getByText(WORKER_NAME)).toBeTruthy();

    // Still out: Retry reads the services too, and they fail as well.
    const asked = opsOf(server, "descriptors.list").length;
    fireEvent.click(retry);
    await waitFor(() => {
      expect(opsOf(server, "descriptors.list").length).toBeGreaterThan(asked);
      expect(dialogState.queryClient.isFetching()).toBe(0);
    });
    expect(within(triggerRow()).getByText(WORKER_NAME)).toBeTruthy();

    server.state.bindings = [trigger(OTHER_ID)];
    server.state.bindingsFailure = null;
    server.state.descriptorsFailure = null;
    fireEvent.click(retry);

    expect(await within(triggerRow()).findByText(OTHER_NAME)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Retry" })).toBeNull();
  });
});

describe("opening the receiver over unsaved changes", () => {
  /** Holds a new name in Profile, then presses the receiver. */
  async function pressOverNewName(): Promise<HTMLElement> {
    dialogState.otherChats = [worker({})];
    await openTriggers(WORKER_ID);
    const user = userEvent.setup();
    await user.click(screen.getByRole("tab", { name: "Profile" }));
    fireEvent.change(screen.getByRole("textbox", { name: "Name" }), {
      target: { value: "Release captain" },
    });
    await user.click(screen.getByRole("tab", { name: "Triggers" }));
    await user.click(receiverLink());
    return screen.findByRole("dialog", QUESTION);
  }

  it("asks first, and Discard opens the chat", async () => {
    const question = await pressOverNewName();
    expect(windowOpen()).toBe(true);
    expect(openChats()).toEqual([]);

    await userEvent
      .setup()
      .click(within(question).getByRole("button", { name: "Discard" }));

    expect(windowOpen()).toBe(false);
    expect(host.renames).toEqual([]);
    expect(openChats()).toEqual([WORKER_ID]);
  });

  it("opens the chat once Save has stored the change", async () => {
    const question = await pressOverNewName();

    await userEvent
      .setup()
      .click(within(question).getByRole("button", { name: "Save" }));

    await waitFor(() => expect(windowOpen()).toBe(false));
    expect(host.renames).toEqual(["Release captain"]);
    expect(openChats()).toEqual([WORKER_ID]);
  });

  it("opens no chat when the person cancels and closes the window later", async () => {
    const user = userEvent.setup();
    const question = await pressOverNewName();
    await user.click(within(question).getByRole("button", { name: "Cancel" }));
    expect(windowOpen()).toBe(true);
    expect(openChats()).toEqual([]);

    await user.keyboard("{Escape}");
    const asked = await screen.findByRole("dialog", QUESTION);
    await user.click(within(asked).getByRole("button", { name: "Discard" }));

    expect(windowOpen()).toBe(false);
    expect(openChats()).toEqual([]);
  });
});
