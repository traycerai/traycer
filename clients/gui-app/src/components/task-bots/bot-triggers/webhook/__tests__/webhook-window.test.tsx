import { placeFixtureChat } from "@/__tests__/posted-transcript-jump";
import {
  act,
  fireEvent,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { userEvent, type UserEvent } from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  BOT_ID,
  EPIC_ID,
  HOST_ID,
  KEY,
  OWNER_ID,
  dialogState,
  deferred,
  host,
  openDialogAtTab,
  setupDialogChannelsHooks,
  triggerInput,
} from "@/components/task-bots/__tests__/bot-settings-dialog-channels-support";
import {
  G1_ROW,
  GITHUB_DESCRIPTOR,
} from "@/components/task-bots/__tests__/bot-settings-dialog-trigger-support";
import {
  ENABLED_SLACK,
  createServer,
  opsOf,
  type Server,
} from "@/components/task-bots/bot-channels/__tests__/bot-channels-test-fixtures";
import {
  placeRow,
  placesPage,
} from "@/components/task-bots/bot-channels/__tests__/bot-places-fixtures";
import {
  openBotTriggers,
  useBotSettingsDialogStore,
} from "@/components/task-bots/bot-settings-dialog-store";
import {
  ALERTS,
  ALERTS_ID,
  webhookServer,
} from "@/components/task-bots/bot-triggers/webhook/__tests__/webhook-server";
import { useWebhookPressStore } from "@/components/task-bots/bot-triggers/webhook/webhook-press-store";
import { chatProjection } from "@/components/layout/tabs/side-strip/__tests__/warm-epic-fixture";
import { __getOpenEpicRegistryForTests } from "@/lib/registries/epic-session-registry";
import { useChatTranscriptJumpStore } from "@/stores/chats/chat-tab-transcript-jump-store";

const panel = vi.hoisted(() => ({
  openTaskChat: vi.fn((taskId: string, chatId: string, _mobileTarget: null) =>
    placeFixtureChat(taskId, chatId, HOST_ID),
  ),
}));
vi.mock(
  "@/components/task-bots/task-panel/task-panel-open",
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import("@/components/task-bots/task-panel/task-panel-open")
    >()),
    openTaskChat: panel.openTaskChat,
  }),
);

setupDialogChannelsHooks();

const jump = vi.fn();

beforeEach(() => {
  useWebhookPressStore.setState(useWebhookPressStore.getInitialState(), true);
  useChatTranscriptJumpStore.setState({ requestJump: jump });
  jump.mockClear();
  panel.openTaskChat.mockClear();
});

const SAVE_QUESTION = "Save changes to Triage Bot?";
const DISCARD_QUESTION = "Discard changes?";
const WORKER_ID = "worker-dialog-channels";
const OTHER_BOT_ID = "bot-dialog-other";

function isOpen(): boolean {
  return useBotSettingsDialogStore.getState().target !== null;
}

function windowDialog(): HTMLElement {
  return screen.getByRole("dialog", { name: /settings$/ });
}

function saveQuestion(): HTMLElement | null {
  return screen.queryByRole("dialog", { name: SAVE_QUESTION });
}

function discardQuestion(): HTMLElement | null {
  return screen.queryByRole("dialog", { name: DISCARD_QUESTION });
}

function pressX(user: UserEvent): Promise<void> {
  return user.click(
    within(windowDialog()).getByRole("button", { name: "Close" }),
  );
}

function tab(name: "Profile" | "Channels" | "Triggers"): HTMLElement {
  return screen.getByRole("tab", { name: new RegExp(`^${name}`) });
}

function selected(name: "Profile" | "Channels" | "Triggers"): boolean {
  return tab(name).getAttribute("aria-selected") === "true";
}

async function settled(): Promise<void> {
  await waitFor(() => {
    expect(dialogState.queryClient.isMutating()).toBe(0);
    expect(dialogState.queryClient.isFetching()).toBe(0);
  });
}

function alertsRow(): Promise<HTMLElement> {
  return screen.findByRole("region", { name: "Alerts" });
}

function whatToDo(row: HTMLElement): HTMLTextAreaElement {
  const field = within(row).getByRole("textbox", { name: "What to do" });
  if (!(field instanceof HTMLTextAreaElement)) throw new Error("What to do");
  return field;
}

async function openAlertsRow(user: UserEvent): Promise<HTMLElement> {
  const row = await alertsRow();
  await user.click(within(row).getByRole("button", { name: "Alerts" }));
  return row;
}

async function typeInAlerts(user: UserEvent): Promise<HTMLElement> {
  const row = await openAlertsRow(user);
  fireEvent.change(whatToDo(row), { target: { value: "Half typed" } });
  return row;
}

async function typeName(user: UserEvent): Promise<void> {
  await user.click(tab("Profile"));
  fireEvent.change(screen.getByRole("textbox", { name: "Name" }), {
    target: { value: "Release Bot" },
  });
}

function nameValue(): string {
  const field = screen.getByRole("textbox", { name: "Name" });
  if (!(field instanceof HTMLInputElement)) throw new Error("Name");
  return field.value;
}

/** The bot's settings on Triggers, holding Alerts. */
function openOnTriggers(server: Server): UserEvent {
  openDialogAtTab(server, OWNER_ID, false, "triggers");
  return userEvent.setup();
}

function alertsServer(): Server {
  return createServer({ channels: [], webhooks: webhookServer([ALERTS]) });
}

/** Webhook text and a changed Profile name, then X. */
async function closeOverBoth(server: Server): Promise<{
  readonly user: UserEvent;
  readonly asked: HTMLElement;
}> {
  const user = openOnTriggers(server);
  await typeInAlerts(user);
  await typeName(user);
  await pressX(user);
  const asked = await screen.findByRole("dialog", { name: SAVE_QUESTION });
  return { user, asked };
}

describe("X over webhook text and a changed name", () => {
  it("asks one question, and Discard closes having sent nothing", async () => {
    const server = alertsServer();
    const { user, asked } = await closeOverBoth(server);

    expect(screen.getAllByRole("dialog", { hidden: true })).toHaveLength(2);
    expect(discardQuestion()).toBeNull();
    await user.click(within(asked).getByRole("button", { name: "Discard" }));

    expect(isOpen()).toBe(false);
    await settled();
    expect(host.renames).toEqual([]);
    expect(opsOf(server, "webhooks.update")).toEqual([]);
  });

  it("saves the name on Save and stays on Triggers with the text, to be asked about next", async () => {
    const server = alertsServer();
    const { user, asked } = await closeOverBoth(server);

    await user.click(within(asked).getByRole("button", { name: "Save" }));

    await waitFor(() => expect(saveQuestion()).toBeNull());
    await settled();
    expect(host.renames).toEqual(["Release Bot"]);
    expect(isOpen()).toBe(true);
    expect(selected("Triggers")).toBe(true);
    const row = await alertsRow();
    expect(whatToDo(row).value).toBe("Half typed");
    expect(within(row).getByRole("button", { name: "Save" })).not.toBeNull();
    expect(opsOf(server, "webhooks.update")).toEqual([]);

    await pressX(user);

    await screen.findByRole("dialog", { name: DISCARD_QUESTION });
    expect(saveQuestion()).toBeNull();
  });

  it("saves a held change to another trigger and stays on Triggers with the text", async () => {
    const server = createServer({
      channels: [],
      bindings: [G1_ROW],
      descriptors: [GITHUB_DESCRIPTOR],
      options: [{ key: "repo:1", label: "Repo One" }],
      webhooks: webhookServer([ALERTS]),
    });
    const user = openOnTriggers(server);
    await typeInAlerts(user);
    await user.click(
      await screen.findByRole("button", { name: /^Edit GitHub / }),
    );
    fireEvent.change(triggerInput("bot-trigger-param-g1-push-branch"), {
      target: { value: "release" },
    });
    await user.click(tab("Profile"));
    await pressX(user);
    const asked = await screen.findByRole("dialog", { name: SAVE_QUESTION });

    await user.click(within(asked).getByRole("button", { name: "Save" }));

    await waitFor(() => expect(saveQuestion()).toBeNull());
    await settled();
    expect(opsOf(server, "bindings.update")).toHaveLength(1);
    expect(isOpen()).toBe(true);
    expect(selected("Triggers")).toBe(true);
    expect(whatToDo(await alertsRow()).value).toBe("Half typed");
    expect(opsOf(server, "webhooks.update")).toEqual([]);
  });
});

describe("pressing who hears a Slack channel, over webhook text", () => {
  async function pressedOverText(): Promise<{
    readonly user: UserEvent;
    readonly asked: HTMLElement;
  }> {
    const user = openOnTriggers(
      createServer({
        channels: [],
        webhooks: webhookServer([ALERTS]),
        places: placesPage({
          places: [
            placeRow({
              place: "C1",
              name: "#eng",
              level: "everything",
              posts: { count: 2, more: false },
            }),
          ],
        }),
      }),
    );
    await typeInAlerts(user);
    const heard = await screen.findByRole("group", {
      name: "Listening in Slack",
    });
    await user.click(within(heard).getByRole("button", { name: "Triage Bot" }));
    const asked = await screen.findByRole("dialog", { name: DISCARD_QUESTION });
    expect(panel.openTaskChat).not.toHaveBeenCalled();
    return { user, asked };
  }

  it("closes the window and opens the chat on Discard", async () => {
    const { user, asked } = await pressedOverText();

    await user.click(within(asked).getByRole("button", { name: "Discard" }));

    expect(isOpen()).toBe(false);
    expect(panel.openTaskChat).toHaveBeenCalledExactlyOnceWith(
      EPIC_ID,
      BOT_ID,
      null,
    );
  });

  it("keeps the window and the text on Keep editing", async () => {
    const { user, asked } = await pressedOverText();

    await user.click(
      within(asked).getByRole("button", { name: "Keep editing" }),
    );

    expect(whatToDo(await alertsRow()).value).toBe("Half typed");
    expect(panel.openTaskChat).not.toHaveBeenCalled();
  });
});

/** Alerts goes to a worker of this task. */
async function openWithWorker(): Promise<{
  readonly server: Server;
  readonly user: UserEvent;
  readonly pressWorker: () => Promise<void>;
}> {
  const server = createServer({
    channels: [],
    webhooks: webhookServer([{ ...ALERTS, receiverChatId: WORKER_ID }]),
  });
  const user = openOnTriggers(server);
  act(() => {
    __getOpenEpicRegistryForTests()
      .peek(EPIC_ID)
      ?.store.setState(({ chats }) => ({
        chats: {
          allIds: [...chats.allIds, WORKER_ID],
          byId: {
            ...chats.byId,
            [WORKER_ID]: chatProjection(WORKER_ID, {
              title: "Log Worker",
              parentId: BOT_ID,
              hostId: HOST_ID,
            }),
          },
        },
      }));
  });
  await screen.findByRole("button", { name: "Log Worker" });
  return {
    server,
    user,
    pressWorker: () =>
      user.click(screen.getByRole("button", { name: "Log Worker" })),
  };
}

describe("pressing the worker a webhook goes to", () => {
  async function pressedWithNameChanged(): Promise<{
    readonly user: UserEvent;
    readonly asked: HTMLElement;
  }> {
    const { user, pressWorker } = await openWithWorker();
    await typeName(user);
    await user.click(tab("Triggers"));
    await pressWorker();
    const asked = await screen.findByRole("dialog", { name: SAVE_QUESTION });
    expect(panel.openTaskChat).not.toHaveBeenCalled();
    return { user, asked };
  }

  it("asks first, and Cancel keeps the window and the name", async () => {
    const { user, asked } = await pressedWithNameChanged();

    await user.click(within(asked).getByRole("button", { name: "Cancel" }));

    expect(saveQuestion()).toBeNull();
    expect(isOpen()).toBe(true);
    expect(panel.openTaskChat).not.toHaveBeenCalled();
    await user.click(tab("Profile"));
    expect(nameValue()).toBe("Release Bot");
  });

  it("opens the chat and closes on Discard, sending no rename", async () => {
    const { user, asked } = await pressedWithNameChanged();

    await user.click(within(asked).getByRole("button", { name: "Discard" }));

    expect(panel.openTaskChat).toHaveBeenCalledWith(EPIC_ID, WORKER_ID, null);
    expect(isOpen()).toBe(false);
    expect(host.renames).toEqual([]);
  });

  it("sends the rename on Save, then opens the chat and closes", async () => {
    const { user, asked } = await pressedWithNameChanged();
    let renamedBeforeOpening: ReadonlyArray<string> = [];
    panel.openTaskChat.mockImplementationOnce((taskId, chatId) => {
      renamedBeforeOpening = [...host.renames];
      return placeFixtureChat(taskId, chatId, HOST_ID);
    });

    await user.click(within(asked).getByRole("button", { name: "Save" }));

    await waitFor(() => expect(isOpen()).toBe(false));
    expect(panel.openTaskChat).toHaveBeenCalledWith(EPIC_ID, WORKER_ID, null);
    expect(renamedBeforeOpening).toEqual(["Release Bot"]);
  });

  it("opens the chat and closes without asking when nothing is unsaved", async () => {
    const { pressWorker } = await openWithWorker();

    await pressWorker();

    expect(panel.openTaskChat).toHaveBeenCalledWith(EPIC_ID, WORKER_ID, null);
    expect(isOpen()).toBe(false);
  });

  it("asks to discard when only webhook text is typed", async () => {
    const { user, pressWorker } = await openWithWorker();
    await typeInAlerts(user);

    await pressWorker();

    await screen.findByRole("dialog", { name: DISCARD_QUESTION });
    expect(saveQuestion()).toBeNull();
    expect(panel.openTaskChat).not.toHaveBeenCalled();
    expect(isOpen()).toBe(true);
  });
});

describe("pressing where a recent request landed", () => {
  it("asks about a changed name, and Discard opens the chat and closes", async () => {
    const webhooks = webhookServer([ALERTS]);
    webhooks.requests = {
      [ALERTS_ID]: [
        {
          id: "r-1",
          at: "2026-12-20T09:00:00.000Z",
          title: "One",
          outcome: "delivered",
          reason: null,
          count: 1,
          cut: false,
          landed: { chatId: BOT_ID, messageId: "message-1" },
          canSend: false,
        },
      ],
    };
    const user = openOnTriggers(createServer({ channels: [], webhooks }));
    await alertsRow();
    await typeName(user);
    await user.click(tab("Triggers"));
    await user.click(screen.getByRole("button", { name: "More for Alerts" }));
    await user.click(screen.getByRole("menuitem", { name: "Recent requests" }));
    const list = await screen.findByRole("region", {
      name: "Alerts: recent requests",
    });

    await user.click(
      await within(list).findByRole("button", { name: /One.*Delivered/ }),
    );

    const asked = await screen.findByRole("dialog", { name: SAVE_QUESTION });
    expect(panel.openTaskChat).not.toHaveBeenCalled();
    await user.click(within(asked).getByRole("button", { name: "Discard" }));

    expect(panel.openTaskChat).toHaveBeenCalledWith(EPIC_ID, BOT_ID, null);
    expect(jump).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        chatId: BOT_ID,
        target: { kind: "message", messageId: "message-1" },
      }),
    );
    expect(isOpen()).toBe(false);
  });
});

describe("X while a Channels change is being sent", () => {
  it("asks to discard the webhook text once it lands, and a later change does not ask again", async () => {
    const first = deferred();
    const server = createServer({
      channels: [ENABLED_SLACK],
      channelUpdateGate: first.promise,
      webhooks: webhookServer([ALERTS]),
    });
    const user = openOnTriggers(server);
    await typeInAlerts(user);
    await user.click(tab("Channels"));
    const slack = await screen.findByRole("switch", { name: "Slack" });
    await user.click(slack);
    await waitFor(() =>
      expect(opsOf(server, "channels.update")).toHaveLength(1),
    );

    await pressX(user);
    expect(isOpen()).toBe(true);
    expect(discardQuestion()).toBeNull();
    expect(saveQuestion()).toBeNull();
    first.resolve();

    const asked = await screen.findByRole("dialog", { name: DISCARD_QUESTION });
    await user.click(
      within(asked).getByRole("button", { name: "Keep editing" }),
    );
    await waitFor(() => expect(discardQuestion()).toBeNull());

    const second = deferred();
    server.state.channelUpdateGate = second.promise;
    await user.click(slack);
    await waitFor(() =>
      expect(opsOf(server, "channels.update")).toHaveLength(2),
    );
    second.resolve();
    await settled();
    await waitFor(() => expect(slack.hasAttribute("disabled")).toBe(false));

    expect(discardQuestion()).toBeNull();
    expect(saveQuestion()).toBeNull();
    expect(isOpen()).toBe(true);
  });
});

describe("X with no webhook text typed", () => {
  it("closes without asking over an open row", async () => {
    const user = openOnTriggers(alertsServer());
    const row = await openAlertsRow(user);
    expect(whatToDo(row).value).toBe(ALERTS.instruction);

    await pressX(user);

    expect(isOpen()).toBe(false);
  });

  it("closes over an unanswered add, and another bot can add one at once", async () => {
    dialogState.secondBot = true;
    const gate = deferred();
    const server = createServer({ channels: [], webhooks: webhookServer([]) });
    server.state.webhooks.holds["webhooks.create"] = gate.promise;
    const user = openOnTriggers(server);
    const addWebhook = async (): Promise<void> => {
      await user.click(
        await screen.findByRole("button", { name: "Add by hand" }),
      );
      await user.click(await screen.findByRole("button", { name: "Webhook" }));
    };
    await addWebhook();
    await waitFor(() =>
      expect(opsOf(server, "webhooks.create")).toHaveLength(1),
    );

    await pressX(user);
    expect(isOpen()).toBe(false);

    delete server.state.webhooks.holds["webhooks.create"];
    act(() => {
      openBotTriggers(
        { ...KEY, botChatId: OTHER_BOT_ID },
        document.createElement("button"),
        null,
      );
    });
    await addWebhook();

    await screen.findByRole("region", { name: "Webhook" });
    expect(
      opsOf(server, "webhooks.create").map((call) => call.write.botChatId),
    ).toEqual([BOT_ID, OTHER_BOT_ID]);
    gate.resolve();
    await settled();
  });
});
