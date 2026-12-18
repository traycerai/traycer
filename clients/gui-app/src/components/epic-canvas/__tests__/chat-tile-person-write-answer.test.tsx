import "./chat-tile-queue-edit-stubs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, screen, waitFor } from "@testing-library/react";
import type {
  ChatKind,
  ChatRecordSummaryV17,
  ChatRecordSummaryV110,
} from "@traycer/protocol/host/epic/chat-records";
import {
  recordNegotiatedHostMethods,
  resetNegotiatedManifests,
} from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import {
  __getOpenEpicRegistryForTests,
  getEpicSessionHandleHostId,
  handleHostIds,
} from "@/lib/registries/epic-session-registry";
import { forgetChatCreatedHere } from "@/lib/bots-in-tasks/created-here";
import { useDesktopDialogStore } from "@/stores/dialogs/desktop-dialog-store";
import type { ChatMigrationResult } from "@/stores/epics/open-epic/runtime/chat-migration-slice";
import { submitCapture } from "./chat-tile-queue-edit-captures";
import {
  CHAT_ARTIFACT,
  chatHarness,
  cleanUpQueueEditTileTest,
  editRow,
  editPausedRowInBotChat,
  EPIC_ID,
  hostState,
  LOCAL_PICK,
  pickInEdit,
  queueEditFrames,
  renderChatTile,
  resetQueueEditTileTest,
  saveEdit,
  SHELL_UNDER_A,
  toastTitles,
} from "./chat-tile-queue-edit-harness";
import { BRANCH_COMPUTER_METHODS } from "@/lib/bots-in-tasks/test-support/negotiated-methods";

// What a chat's own host says of a person's write on its stream
// (`chat.subscribe@1.52`) decides the tile's message box, over the task's view
// of the chat, short of a chat the task's host set aside. A chat whose host
// says nothing is as it was.

const NEUTRAL_NOTICE = "This bot is read-only until Traycer has checked it.";
const UPDATING_NOTICE = "This bot is read-only until its update finishes.";
const UNCHECKED_NOTICE =
  "We couldn't finish checking this bot. It's read-only for now.";
const AGENT_NOTICE =
  "Workers take their work from their bot. Message the bot instead.";
const OWNER = "owner-1";

const DONE: ChatMigrationResult = {
  runId: 1,
  quiet: false,
  outcome: "done",
  reason: null,
  kindlessAreUpdating: false,
  chatCreateReadiness: "ready",
  uncheckedChatIds: [],
  setAsideChatIds: [],
  counts: { labelled: 0, unchecked: 0, setAside: 0, waiting: 0 },
};

const BEING_UPDATED = { code: "CHAT_BEING_UPDATED", reason: "updating" };
const NOT_CHECKED = { code: "CHAT_NOT_CHECKED", reason: "unchecked" };
const AGENT_READ_ONLY = { code: "AGENT_CHAT_READ_ONLY", reason: "agent" };

beforeEach(() => {
  resetQueueEditTileTest();
  hostState.turnRunning = false;
  useDesktopDialogStore.setState({ reportIssueAvailable: true });
});
afterEach(() => {
  resetNegotiatedManifests();
  cleanUpQueueEditTileTest();
});

function liveHandle() {
  const handle = __getOpenEpicRegistryForTests().get(EPIC_ID);
  if (handle === null) throw new Error("expected live epic handle");
  return handle;
}

function laneHostId(): string {
  const host = getEpicSessionHandleHostId(liveHandle());
  if (host === null) throw new Error("expected the session's host");
  return host;
}

function sendBox(): HTMLElement | null {
  return screen.queryByRole("button", { name: "Send" });
}

async function waitForOpenConversation(): Promise<void> {
  await waitFor(() => {
    expect(
      document.querySelector('[data-testid^="chat-tile-pre-content-"]'),
    ).toBeNull();
  });
  await screen.findByRole("button", { name: "Send" });
}

function publishRecord(input: {
  readonly chatKind: ChatKind | null;
  readonly originHostId: string;
}): void {
  const record: ChatRecordSummaryV17 & Pick<ChatRecordSummaryV110, "chatKind"> =
    {
      chatId: CHAT_ARTIFACT.id,
      ownerUserId: OWNER,
      originHostId: input.originHostId,
      title: CHAT_ARTIFACT.name,
      isTitleEditedByUser: false,
      parentChatId: null,
      createdAt: 0,
      updatedAt: 0,
      archived: false,
      archivedAt: null,
      runSettingsSummary: null,
      revision: 2,
      visibility: "private",
      origin: "own",
      docResident: false,
      head: null,
      evicted: false,
      pendingMove: false,
      ...(input.chatKind === null ? {} : { chatKind: input.chatKind }),
    };
  act(() => {
    liveHandle().store.getState().applyChatRecords([record], null);
  });
}

function setResult(result: Partial<ChatMigrationResult> | null): void {
  act(() => {
    liveHandle().store.setState({
      chatMigration:
        result === null
          ? { generation: null, seq: null, result: null, lastFinished: null }
          : {
              generation: "generation-1",
              seq: 1,
              result: { ...DONE, ...result },
              lastFinished: null,
            },
    });
  });
}

/** The chat's host restates its answer, as `personWriteChanged` does. */
function hostSays(
  chatKind: ChatKind | null,
  personWriteRefusal: { code: string; reason: string } | null,
): void {
  act(() => {
    chatHarness.callbacks().onPersonWriteChanged({
      kind: "personWriteChanged",
      hasBinaryPayload: false,
      epicId: EPIC_ID,
      chatId: CHAT_ARTIFACT.id,
      chatKind,
      personWriteRefusal,
    });
  });
}

/** A kind-less chat of the task's own host that no run has answered for: read neutral. */
async function neutralLaneChat(): Promise<void> {
  renderChatTile();
  await waitForOpenConversation();
  act(() => {
    forgetChatCreatedHere(CHAT_ARTIFACT.id);
  });
  publishRecord({ chatKind: null, originHostId: laneHostId() });
  setResult(null);
}

/** The same chat after the task's host moved elsewhere: the chat is another computer's. */
async function chatOnAnotherHost(): Promise<void> {
  renderChatTile();
  await waitForOpenConversation();
  act(() => {
    forgetChatCreatedHere(CHAT_ARTIFACT.id);
  });
  const chatHost = laneHostId();
  act(() => {
    handleHostIds.set(liveHandle(), "host-after-repoint");
  });
  publishRecord({ chatKind: null, originHostId: chatHost });
}

describe("a kind-less chat of the task's own host that reads neutral", () => {
  it("opens when its host says it takes a person's write, and closes again when it says the chat is being updated", async () => {
    await neutralLaneChat();
    expect(screen.getByText(NEUTRAL_NOTICE)).not.toBeNull();
    expect(sendBox()).toBeNull();

    hostSays("bot", null);

    expect(sendBox()).not.toBeNull();
    expect(screen.queryByText(NEUTRAL_NOTICE)).toBeNull();

    hostSays(null, BEING_UPDATED);

    expect(sendBox()).toBeNull();
    expect(screen.getByText(UPDATING_NOTICE)).not.toBeNull();
  });

  it("stays as it was while its host has said nothing", async () => {
    await neutralLaneChat();

    expect(screen.getByText(NEUTRAL_NOTICE)).not.toBeNull();
    expect(sendBox()).toBeNull();
    expect(screen.queryByText(UPDATING_NOTICE)).toBeNull();
  });
});

describe("a chat of another computer", () => {
  it("opens when its host says it takes a person's write", async () => {
    await chatOnAnotherHost();
    expect(sendBox()).toBeNull();

    hostSays("bot", null);

    expect(sendBox()).not.toBeNull();
  });

  it("not checked: the notice and Report, and no Try again, which asks the task's own host", async () => {
    recordNegotiatedHostMethods("host-after-repoint", BRANCH_COMPUTER_METHODS);
    await chatOnAnotherHost();

    hostSays(null, NOT_CHECKED);

    expect(screen.getByText(UNCHECKED_NOTICE)).not.toBeNull();
    expect(screen.getByRole("button", { name: "Report issue" })).not.toBeNull();
    expect(screen.queryByTestId("chat-migration-retry")).toBeNull();
    expect(sendBox()).toBeNull();
  });
});

describe("a chat of the task's own host that its host says was not checked", () => {
  it("shows the notice and Report with no Try again, even where the host serves it", async () => {
    await neutralLaneChat();
    const retry = vi.fn();
    act(() => {
      recordNegotiatedHostMethods(laneHostId(), BRANCH_COMPUTER_METHODS);
      liveHandle().store.setState({ retryChatMigration: retry });
    });

    hostSays(null, NOT_CHECKED);

    expect(screen.getByText(UNCHECKED_NOTICE)).not.toBeNull();
    expect(screen.queryByTestId("chat-migration-retry")).toBeNull();
    expect(screen.getByRole("button", { name: "Report issue" })).not.toBeNull();
    expect(sendBox()).toBeNull();
  });

  it("reports itself as the kind its tile names it", async () => {
    await neutralLaneChat();

    hostSays(null, NOT_CHECKED);
    fireEvent.click(screen.getByRole("button", { name: "Report issue" }));

    expect(useDesktopDialogStore.getState().reportIssueContext).toMatchObject({
      title: "Couldn't finish checking this bot",
      message: UNCHECKED_NOTICE,
    });
  });
});

describe("a chat its host answers as an agent's", () => {
  it.each([
    ["by its refusal", null, AGENT_READ_ONLY],
    ["by the kind it states", "agent" as const, null],
  ])("shows the agent notice and no Send, %s", async (_how, kind, refusal) => {
    await neutralLaneChat();

    hostSays(kind, refusal);

    await waitFor(() => {
      expect(screen.getByText(AGENT_NOTICE)).not.toBeNull();
    });
    expect(sendBox()).toBeNull();
    expect(screen.queryByText(NEUTRAL_NOTICE)).toBeNull();
  });
});

describe("a code the app cannot name", () => {
  it("reads as unknown, never as open: the neutral notice, closed", async () => {
    await neutralLaneChat();
    hostSays("bot", null);
    expect(sendBox()).not.toBeNull();

    hostSays(null, { code: "SOMETHING_NEW", reason: "new" });

    expect(screen.getByText(NEUTRAL_NOTICE)).not.toBeNull();
    expect(sendBox()).toBeNull();
  });
});

describe("a chat the task's host set aside", () => {
  it("stays set aside when its host says it takes a person's write", async () => {
    await neutralLaneChat();
    setResult({
      setAsideChatIds: [{ ownerUserId: OWNER, chatId: CHAT_ARTIFACT.id }],
    });
    await waitFor(() => {
      expect(
        screen.getByTestId(`chat-tile-set-aside-${CHAT_ARTIFACT.id}`),
      ).not.toBeNull();
    });

    hostSays("bot", null);

    expect(
      screen.getByTestId(`chat-tile-set-aside-${CHAT_ARTIFACT.id}`),
    ).not.toBeNull();
    expect(sendBox()).toBeNull();
  });
});

describe("a write armed before the host's answer changed", () => {
  /**
   * A queued message's save waits on the folder dialog, armed while the chat
   * took a write. The answer then changes, and the click that confirms is
   * the write.
   */
  async function armedSave(): Promise<void> {
    hostState.turnRunning = true;
    await editRow(null, [SHELL_UNDER_A]);
    pickInEdit(LOCAL_PICK);
    hostSays("bot", null);
    void saveEdit(submitCapture.onSubmitMessage);
    await screen.findByTestId("teardown-commit-dialog");
  }

  /** The same, in a bot's chat, where the message that can be edited is her parked one. */
  async function armedSaveOfParkedMessage(): Promise<void> {
    hostState.turnRunning = true;
    await editPausedRowInBotChat(null, [SHELL_UNDER_A]);
    pickInEdit(LOCAL_PICK);
    hostSays("bot", null);
    void saveEdit(submitCapture.onSubmitMessage);
    await screen.findByTestId("teardown-commit-dialog");
  }

  it("a send handler taken before CHAT_BEING_UPDATED arrived sends nothing, and nothing is saved from the dialog; the being-updated sentence is said", async () => {
    await armedSave();
    const toastsBefore = toastTitles().length;

    hostSays(null, BEING_UPDATED);
    fireEvent.click(screen.getByTestId("teardown-commit-immediate"));

    expect(queueEditFrames()).toHaveLength(0);
    expect(screen.getByTestId("teardown-commit-dialog")).toBeTruthy();
    expect(toastTitles().slice(toastsBefore)).toContain(UPDATING_NOTICE);
  });

  it("the same when the host says the chat is an agent's: the agent sentence", async () => {
    await armedSave();
    const toastsBefore = toastTitles().length;

    hostSays("agent", null);
    fireEvent.click(screen.getByTestId("teardown-commit-immediate"));

    expect(queueEditFrames()).toHaveLength(0);
    expect(toastTitles().slice(toastsBefore)).toContain(AGENT_NOTICE);
  });

  it("in a bot's chat, a parked message's save armed before CHAT_BEING_UPDATED arrived sends nothing from the dialog; the being-updated sentence is said", async () => {
    await armedSaveOfParkedMessage();
    const toastsBefore = toastTitles().length;

    hostSays(null, BEING_UPDATED);
    fireEvent.click(screen.getByTestId("teardown-commit-immediate"));

    expect(queueEditFrames()).toHaveLength(0);
    expect(screen.getByTestId("teardown-commit-dialog")).toBeTruthy();
    expect(toastTitles().slice(toastsBefore)).toContain(UPDATING_NOTICE);
  });

  it("in a bot's chat, the same when the host says the chat is an agent's: the agent sentence", async () => {
    await armedSaveOfParkedMessage();
    const toastsBefore = toastTitles().length;

    hostSays("agent", null);
    fireEvent.click(screen.getByTestId("teardown-commit-immediate"));

    expect(queueEditFrames()).toHaveLength(0);
    expect(toastTitles().slice(toastsBefore)).toContain(AGENT_NOTICE);
  });

  it("a plain send handler taken while the box was open sends no frame once the host has said the chat is being updated", async () => {
    await neutralLaneChat();
    hostSays("bot", null);
    expect(sendBox()).not.toBeNull();
    const sendBefore = submitCapture.onSubmitMessage;

    hostSays(null, BEING_UPDATED);

    expect(await saveEdit(sendBefore)).toBe(false);
    expect(chatHarness.sent.map((frame) => frame.kind)).toEqual([]);
  });
});
