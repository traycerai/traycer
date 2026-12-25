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
import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { beforeEach, describe, expect, it } from "vitest";
import { chatProjection } from "@/components/layout/tabs/side-strip/__tests__/warm-epic-fixture";
import {
  binding,
  createServer,
  DISABLED_SLACK,
} from "@/components/task-bots/bot-channels/__tests__/bot-channels-test-fixtures";
import { useBotSettingsDialogStore } from "@/components/task-bots/bot-settings-dialog-store";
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

/** Opens Triggers on one Sentry trigger whose events go to `receiverChatId`. */
async function openTriggers(receiverChatId: string | null): Promise<void> {
  const server = createServer({
    channels: [DISABLED_SLACK],
    bindings: [
      {
        ...binding("s1", "all", [{ kind: "issue.resolved", parameters: {} }]),
        ...KEY,
        provider: "sentry",
        installKey: "S1",
        receiverChatId,
      },
    ],
    descriptors: [SENTRY_DESCRIPTOR],
  });
  openDialogAtTab(server, OWNER_ID, false, "triggers");
  await screen.findByText("Issue resolved");
}

function receiverLink(): HTMLElement {
  return screen.getByRole("button", { name: WORKER_NAME });
}

describe("who gets a trigger's events", () => {
  it("names the worker, and a press opens its chat in the window's place", async () => {
    dialogState.otherChats = [worker({})];
    await openTriggers(WORKER_ID);
    expect(screen.getByText("Goes to")).toBeTruthy();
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
    { receiver: "the bot itself", chatId: null, chats: [worker({})] },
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
    await openTriggers(chatId);

    expect(screen.queryByText("Goes to")).toBeNull();
    expect(screen.queryByRole("button", { name: WORKER_NAME })).toBeNull();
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
