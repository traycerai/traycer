import "./chat-tile-queue-edit-stubs";
import { forgetChatCreatedHere } from "@/lib/bots-in-tasks/created-here";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  act,
  fireEvent,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import type {
  ChatKind,
  ChatRecordSummaryV17,
  ChatRecordSummaryV110,
} from "@traycer/protocol/host/epic/chat-records";
import type { ChatStreamClientHandle } from "@/stores/chats/chat-session-store";
import {
  recordNegotiatedHostManifest,
  recordNegotiatedHostMethods,
  resetNegotiatedManifests,
} from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import {
  __getOpenEpicRegistryForTests,
  getEpicSessionHandleHostId,
  handleHostIds,
} from "@/lib/registries/epic-session-registry";
import { __setChatStreamClientFactoryForTests } from "@/lib/registries/chat-session-registry";
import { useDesktopDialogStore } from "@/stores/dialogs/desktop-dialog-store";
import { setCourierDetailedView } from "@/stores/courier/courier-detailed-view-store";
import type { ChatMigrationResult } from "@/stores/epics/open-epic/runtime/chat-migration-slice";
import { submitCapture } from "./chat-tile-queue-edit-captures";
import {
  CHAT_ARTIFACT,
  chatHarness,
  cleanUpQueueEditTileTest,
  editRow,
  editPausedRowInBotChat,
  emitChatSnapshot,
  emitPendingQuestion,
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
import {
  BASE_COMPUTER_METHODS,
  BRANCH_COMPUTER_METHODS,
} from "@/lib/bots-in-tasks/test-support/negotiated-methods";

// A chat that carries a reason while the task's chats are updated takes no
// person's message, closed at the same points as an agent's chat; a chat set
// aside does not open and reads nothing.

const UPDATING_NOTICE = "This chat is read-only until its update finishes.";
const UNKNOWN_NOTICE = "This chat is read-only until Traycer has checked it.";
const UNCHECKED_NOTICE =
  "We couldn't finish checking this chat. It's read-only for now.";
const AGENT_NOTICE =
  "Agents take their work from their bot. Message the bot instead.";
const SET_ASIDE_NOTICE =
  "This chat couldn't be updated to the new version. Nothing in it was deleted. Report it so we can fix it.";
const NAMED = [{ ownerUserId: "owner-1", chatId: CHAT_ARTIFACT.id }];

const DONE: ChatMigrationResult = {
  runId: 1,
  quiet: false,
  outcome: "done",
  reason: null,
  kindlessAreUpdating: false,
  exemptChatIds: [],
  uncheckedChatIds: [],
  setAsideChatIds: [],
  counts: { labelled: 0, unchecked: 0, setAside: 0, waiting: 0 },
};

beforeEach(() => {
  resetQueueEditTileTest();
  hostState.turnRunning = false;
});
afterEach(cleanUpQueueEditTileTest);

/** The tile's conversation is open, with its message box. */
async function waitForOpenConversation(): Promise<void> {
  await waitFor(() => {
    expect(
      document.querySelector('[data-testid^="chat-tile-pre-content-"]'),
    ).toBeNull();
  });
  await screen.findByRole("button", { name: "Send" });
}

function liveHandle() {
  const handle = __getOpenEpicRegistryForTests().get(EPIC_ID);
  if (handle === null) throw new Error("expected live epic handle");
  return handle;
}

/** The tile's chat, with no kind, living on the host the status lane is bound to. */
function publishKindlessRecord(): void {
  publishRecord(null);
}

/** The tile's chat, stating `chatKind`, living on the host the status lane is bound to. */
function publishRecord(chatKind: ChatKind | null): void {
  const laneHostId = getEpicSessionHandleHostId(liveHandle());
  if (laneHostId === null) throw new Error("expected the session's host");
  publishRecordOn(chatKind, laneHostId);
}

/** The tile's chat, stating `chatKind`, living on `originHostId`. */
function publishRecordOn(
  chatKind: ChatKind | null,
  originHostId: string,
): void {
  const handle = liveHandle();
  const record: ChatRecordSummaryV17 & Pick<ChatRecordSummaryV110, "chatKind"> =
    {
      chatId: CHAT_ARTIFACT.id,
      ownerUserId: "owner-1",
      originHostId,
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
      ...(chatKind === null ? {} : { chatKind }),
    };
  act(() => {
    handle.store.getState().applyChatRecords([record], null);
  });
}

/** The chat migration's current result on the task's status lane. */
function setResult(result: Partial<ChatMigrationResult>): void {
  act(() => {
    // A chat this window did not make: its host's answer decides.
    forgetChatCreatedHere(CHAT_ARTIFACT.id);
    liveHandle().store.setState({
      chatMigration: {
        generation: "generation-1",
        seq: 1,
        result: { ...DONE, ...result },
        lastFinished: null,
      },
    });
  });
}

describe("a chat with a reason while the task's chats are updated", () => {
  it("shows its notice in place of the message box while it is being updated, and gets the box back in place once its kind is stated", async () => {
    renderChatTile();
    await waitForOpenConversation();
    publishKindlessRecord();
    expect(screen.getByRole("button", { name: "Send" })).not.toBeNull();
    const tile = screen.getByTestId("chat-tile");

    setResult({ kindlessAreUpdating: true });

    expect(screen.getByText(UPDATING_NOTICE)).not.toBeNull();
    expect(screen.queryByRole("button", { name: "Send" })).toBeNull();
    expect(screen.getByTestId("chat-tile")).toBe(tile);

    publishRecord("bot");

    expect(screen.queryByText(UPDATING_NOTICE)).toBeNull();
    expect(screen.getByRole("button", { name: "Send" })).not.toBeNull();
  });

  it("offers Try again and Report on a chat that could not be checked, and Try again asks the task's host", async () => {
    useDesktopDialogStore.setState({ reportIssueAvailable: true });
    renderChatTile();
    await waitForOpenConversation();
    const handle = liveHandle();
    const laneHostId = getEpicSessionHandleHostId(handle);
    if (laneHostId === null) throw new Error("expected the session's host");
    recordNegotiatedHostManifest(laneHostId, {
      "epic.retryChatMigration": { major: 1, minor: 0 },
    });
    const retry = vi.fn();
    act(() => {
      handle.store.setState({ retryChatMigration: retry });
    });
    publishKindlessRecord();

    setResult({ uncheckedChatIds: NAMED });

    expect(screen.getByText(UNCHECKED_NOTICE)).not.toBeNull();
    expect(screen.getByRole("button", { name: "Report issue" })).not.toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(retry).toHaveBeenCalledTimes(1);
  });

  it("says it could not be checked, with Try again and a labelled Report, after an update that stopped early", async () => {
    useDesktopDialogStore.setState({ reportIssueAvailable: true });
    renderChatTile();
    await waitForOpenConversation();
    const laneHostId = getEpicSessionHandleHostId(liveHandle());
    if (laneHostId === null) throw new Error("expected the session's host");
    recordNegotiatedHostManifest(laneHostId, {
      "epic.retryChatMigration": { major: 1, minor: 0 },
    });
    publishKindlessRecord();

    setResult({ outcome: "could-not-finish", reason: "storage" });

    expect(screen.getByText(UNCHECKED_NOTICE)).not.toBeNull();
    expect(screen.getByRole("button", { name: "Try again" })).not.toBeNull();
    expect(
      screen.getByRole("button", { name: "Report issue" }).textContent,
    ).toContain("Report issue");
  });

  it("says it is not ready yet, with Try again, while its host has said nothing of it", async () => {
    renderChatTile();
    await waitForOpenConversation();
    const handle = liveHandle();
    const laneHostId = getEpicSessionHandleHostId(handle);
    if (laneHostId === null) throw new Error("expected the session's host");
    recordNegotiatedHostManifest(laneHostId, {
      "epic.retryChatMigration": { major: 1, minor: 0 },
    });
    const retry = vi.fn();
    act(() => {
      handle.store.setState({ retryChatMigration: retry });
    });

    act(() => {
      // A chat this window did not make, and the lane has no result yet.
      forgetChatCreatedHere(CHAT_ARTIFACT.id);
    });

    expect(screen.getByText(UNKNOWN_NOTICE)).not.toBeNull();
    expect(screen.queryByRole("button", { name: "Send" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(retry).toHaveBeenCalledTimes(1);
  });

  it("saves nothing from a dialog armed on a parked message in a bot's chat before the reason arrived, and says why", async () => {
    hostState.turnRunning = true;
    await editPausedRowInBotChat(null, [SHELL_UNDER_A]);
    pickInEdit(LOCAL_PICK);
    void saveEdit(submitCapture.onSubmitMessage);
    await screen.findByTestId("teardown-commit-dialog");
    publishKindlessRecord();

    setResult({ kindlessAreUpdating: true });
    const toastsBefore = toastTitles().length;
    fireEvent.click(screen.getByTestId("teardown-commit-immediate"));

    expect(queueEditFrames()).toHaveLength(0);
    expect(screen.getByTestId("teardown-commit-dialog")).toBeTruthy();
    expect(toastTitles().slice(toastsBefore)).toContain(UPDATING_NOTICE);
  });

  it("saves nothing from a dialog armed before the reason arrived, and says why", async () => {
    hostState.turnRunning = true;
    await editRow(null, [SHELL_UNDER_A]);
    pickInEdit(LOCAL_PICK);
    void saveEdit(submitCapture.onSubmitMessage);
    await screen.findByTestId("teardown-commit-dialog");
    publishKindlessRecord();

    setResult({ kindlessAreUpdating: true });
    const toastsBefore = toastTitles().length;
    fireEvent.click(screen.getByTestId("teardown-commit-immediate"));

    expect(queueEditFrames()).toHaveLength(0);
    expect(screen.getByTestId("teardown-commit-dialog")).toBeTruthy();
    expect(toastTitles().slice(toastsBefore)).toContain(UPDATING_NOTICE);
  });
});

describe("a chat made on a held file, which the lane names exempt", () => {
  it("made as an agent's agent takes no person's message, as a stated agent", async () => {
    renderChatTile();
    await waitForOpenConversation();
    publishKindlessRecord();

    setResult({
      exemptChatIds: [
        { ownerUserId: "owner-1", chatId: CHAT_ARTIFACT.id, kind: "agent" },
      ],
    });

    expect(screen.getByText(AGENT_NOTICE)).not.toBeNull();
    expect(screen.queryByRole("button", { name: "Send" })).toBeNull();
  });

  it.each([["bot"], [null]] as const)(
    "made as %s, or with no kind said, is open",
    async (kind) => {
      renderChatTile();
      await waitForOpenConversation();
      publishKindlessRecord();

      setResult({
        exemptChatIds: [
          { ownerUserId: "owner-1", chatId: CHAT_ARTIFACT.id, kind },
        ],
      });

      expect(screen.queryByText(AGENT_NOTICE)).toBeNull();
      expect(screen.getByRole("button", { name: "Send" })).not.toBeNull();
    },
  );
});

describe("a chat with no stated kind on the task's own team computer", () => {
  it("stays closed while its host holds an update's state, and opens once that clears", async () => {
    renderChatTile();
    await waitForOpenConversation();
    publishKindlessRecord();

    setResult({ sortsChats: false, kindlessAreUpdating: true });
    expect(screen.getByText(UPDATING_NOTICE)).not.toBeNull();
    expect(screen.queryByRole("button", { name: "Send" })).toBeNull();

    setResult({ sortsChats: false });
    expect(screen.queryByText(UPDATING_NOTICE)).toBeNull();
    expect(screen.getByRole("button", { name: "Send" })).not.toBeNull();
  });

  it("keeps a stated agent read-only throughout", async () => {
    renderChatTile();
    await waitForOpenConversation();
    publishRecord("agent");

    setResult({ sortsChats: false, kindlessAreUpdating: true });
    expect(screen.getByText(AGENT_NOTICE)).not.toBeNull();
    setResult({ sortsChats: false });
    expect(screen.getByText(AGENT_NOTICE)).not.toBeNull();
    expect(screen.queryByRole("button", { name: "Send" })).toBeNull();
  });
});

describe("a chat of the same id on another host", () => {
  it("that states an agent leaves this host's chat open", async () => {
    renderChatTile();
    await waitForOpenConversation();

    publishRecordOn("agent", "host-b");

    expect(screen.queryByText(AGENT_NOTICE)).toBeNull();
    expect(screen.getByRole("button", { name: "Send" })).not.toBeNull();
  });
});

describe("a pending question drawn in full", () => {
  afterEach(() => {
    setCourierDetailedView(CHAT_ARTIFACT.id, false);
  });

  it.each([
    ["being updated", null, { kindlessAreUpdating: true }, UPDATING_NOTICE],
    ["whose stated kind is agent", "agent", {}, AGENT_NOTICE],
  ] as const)(
    "a chat %s says why above the card, and the card's Answer and Skip are closed",
    async (_what, chatKind, result, notice) => {
      setCourierDetailedView(CHAT_ARTIFACT.id, true);
      // A question waits on the person only while its turn runs.
      hostState.turnRunning = true;
      renderChatTile();
      await screen.findByText("Host chat content");
      publishRecord(chatKind);
      setResult(result);

      emitPendingQuestion("Which path should we take?");

      const card = await screen.findByTestId("interview-card");
      expect(screen.getByText(notice)).not.toBeNull();
      // The question stays readable; only the way to answer it is closed.
      expect(
        within(card).getByText("Which path should we take?"),
      ).not.toBeNull();
      fireEvent.click(
        within(card).getByRole("button", { name: "1. Option A" }),
      );
      const submit = within(card).getByRole("button", { name: "Submit" });
      const skip = within(card).getByRole("button", { name: /^Skip/ });
      expect(submit.hasAttribute("disabled")).toBe(true);
      expect(skip.hasAttribute("disabled")).toBe(true);
      fireEvent.click(submit);
      fireEvent.click(skip);
      expect(chatHarness.sent.map((frame) => frame.kind)).toEqual([]);
    },
  );

  it("answers once the chat being updated has been sorted and opens", async () => {
    setCourierDetailedView(CHAT_ARTIFACT.id, true);
    hostState.turnRunning = true;
    renderChatTile();
    await screen.findByText("Host chat content");
    publishRecord(null);
    setResult({ kindlessAreUpdating: true });
    expect(screen.getByText(UPDATING_NOTICE)).not.toBeNull();

    publishRecord("bot");
    setResult({});
    await waitFor(() => {
      expect(screen.queryByText(UPDATING_NOTICE)).toBeNull();
    });
    emitPendingQuestion("Which path should we take?");

    const card = await screen.findByTestId("interview-card");
    fireEvent.click(within(card).getByRole("button", { name: "1. Option A" }));
    expect(
      within(card)
        .getByRole("button", { name: /^Skip/ })
        .hasAttribute("disabled"),
    ).toBe(false);
    fireEvent.click(within(card).getByRole("button", { name: "Submit" }));
    expect(chatHarness.sent.map((frame) => frame.kind)).toEqual([
      "interviewAnswer",
    ]);
  });
});

describe("a chat set aside", () => {
  it.each([
    ["with its row in the task", true],
    ["with no row of it on its host", false],
  ] as const)(
    "%s, closes an open conversation's reader when the reason arrives, shows its card with Report only, and reads nothing more",
    async (_what, withRow) => {
      const streams = { opened: 0, closed: 0 };
      __setChatStreamClientFactoryForTests((_epicId, _chatId, callbacks) => {
        streams.opened += 1;
        setTimeout(() => {
          callbacks.onConnectionStatus("open", null, null, null);
          emitChatSnapshot(callbacks, "owner", []);
        }, 0);
        const client: ChatStreamClientHandle = {
          sendAction: () => undefined,
          sameTurnSteeringProtocolSupported: () => true,
          queuedWorktreeIntentProtocolSupported: () => true,
          draftBlobBridgeSupported: () => true,
          requestTranscriptRange: () => undefined,
          requestResnapshot: () => undefined,
          close: () => {
            streams.closed += 1;
          },
        };
        return client;
      });
      useDesktopDialogStore.setState({ reportIssueAvailable: true });
      renderChatTile();
      await waitForOpenConversation();
      if (withRow) publishKindlessRecord();
      expect(streams).toEqual({ opened: 1, closed: 0 });

      setResult({ setAsideChatIds: NAMED });

      await waitFor(() => {
        expect(streams.closed).toBe(1);
      });
      expect(screen.getByText(SET_ASIDE_NOTICE)).not.toBeNull();
      expect(
        screen.getAllByRole("button").map((button) => button.textContent),
      ).toEqual(["Report issue"]);
      expect(chatHarness.sent).toEqual([]);
      expect(streams.opened).toBe(1);
    },
  );
});

describe("a chat on another computer that runs an older Traycer", () => {
  const OLDER_NOTICE =
    /^This chat is on .+, which runs an older Traycer\. Update Traycer there to use it from here\.$/;

  afterEach(resetNegotiatedManifests);

  /** The task's session is another host's; the chat's host showed `methods`. */
  function chatHostShows(methods: readonly string[]): void {
    act(() => {
      // A chat this window did not make: its host's answer decides.
      forgetChatCreatedHere(CHAT_ARTIFACT.id);
      handleHostIds.set(liveHandle(), "host-task");
      recordNegotiatedHostMethods(CHAT_ARTIFACT.hostId, methods);
    });
  }

  it("shows its notice with Update now in place of the message box; once that computer updates it is not ready, with no Try again, until that computer states its kind", async () => {
    renderChatTile();
    await waitForOpenConversation();

    chatHostShows(BASE_COMPUTER_METHODS);

    expect(screen.getByText(OLDER_NOTICE)).not.toBeNull();
    expect(screen.getByTestId("chat-older-computer-update")).not.toBeNull();
    expect(screen.queryByRole("button", { name: "Send" })).toBeNull();

    // The task's own host offers Try again; it asks that host, not this one.
    act(() => {
      recordNegotiatedHostMethods("host-task", BRANCH_COMPUTER_METHODS);
    });
    chatHostShows(BRANCH_COMPUTER_METHODS);

    expect(screen.queryByText(OLDER_NOTICE)).toBeNull();
    expect(screen.getByText(UNKNOWN_NOTICE)).not.toBeNull();
    expect(screen.queryByRole("button", { name: "Send" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();

    publishRecordOn("bot", CHAT_ARTIFACT.hostId);

    expect(screen.queryByText(UNKNOWN_NOTICE)).toBeNull();
    expect(screen.getByRole("button", { name: "Send" })).not.toBeNull();
  });

  it("sends nothing through a send handler taken before that computer was known to be older", async () => {
    renderChatTile();
    await waitForOpenConversation();
    const sendBefore = submitCapture.onSubmitMessage;

    chatHostShows(BASE_COMPUTER_METHODS);

    expect(await saveEdit(sendBefore)).toBe(false);
    expect(chatHarness.sent).toEqual([]);
  });

  it("saves nothing from a dialog armed on a parked message in a bot's chat before that computer was known to be older, and says why", async () => {
    hostState.turnRunning = true;
    await editPausedRowInBotChat(null, [SHELL_UNDER_A]);
    pickInEdit(LOCAL_PICK);
    void saveEdit(submitCapture.onSubmitMessage);
    await screen.findByTestId("teardown-commit-dialog");

    chatHostShows(BASE_COMPUTER_METHODS);
    const toastsBefore = toastTitles().length;
    fireEvent.click(screen.getByTestId("teardown-commit-immediate"));

    expect(queueEditFrames()).toHaveLength(0);
    expect(
      toastTitles()
        .slice(toastsBefore)
        .some((title) => OLDER_NOTICE.test(title)),
    ).toBe(true);
  });

  it("saves nothing from a dialog armed before that computer was known to be older, and says why", async () => {
    hostState.turnRunning = true;
    await editRow(null, [SHELL_UNDER_A]);
    pickInEdit(LOCAL_PICK);
    void saveEdit(submitCapture.onSubmitMessage);
    await screen.findByTestId("teardown-commit-dialog");

    chatHostShows(BASE_COMPUTER_METHODS);
    const toastsBefore = toastTitles().length;
    fireEvent.click(screen.getByTestId("teardown-commit-immediate"));

    expect(queueEditFrames()).toHaveLength(0);
    expect(
      toastTitles()
        .slice(toastsBefore)
        .some((title) => OLDER_NOTICE.test(title)),
    ).toBe(true);
  });
});
