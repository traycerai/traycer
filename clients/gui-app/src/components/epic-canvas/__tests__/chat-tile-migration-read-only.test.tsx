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
import type { ChatSubscribeClientFrame } from "@traycer/protocol/host/agent/gui/subscribe";
import {
  __getOpenEpicRegistryForTests,
  getEpicSessionHandleHostId,
} from "@/lib/registries/epic-session-registry";
import { recordNegotiatedHostManifest } from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import { useDesktopDialogStore } from "@/stores/dialogs/desktop-dialog-store";
import { setCourierDetailedView } from "@/stores/courier/courier-detailed-view-store";
import type { ChatMigrationResult } from "@/stores/epics/open-epic/runtime/chat-migration-slice";
import { submitCapture } from "./chat-tile-queue-edit-captures";
import {
  BOUND_TO_A,
  CHAT_ARTIFACT,
  chatHarness,
  cleanUpQueueEditTileTest,
  emitPendingQuestion,
  EPIC_ID,
  hostState,
  renderChatTile,
  renderRow,
  resetQueueEditTileTest,
  renderPausedRowInBotChat,
  renderWaitingRowInBotChat,
  saveEdit,
} from "./chat-tile-queue-edit-harness";

// A chat that carries a reason while the task's chats are updated takes no
// person's message from any surface still holding one, keeps the rights that
// do not write a message, and gives way to an agent's chat's own notice once
// its record says so.

const phone = vi.hoisted(() => ({ layout: false }));
vi.mock("@/hooks/ui/use-mobile-viewport", () => ({
  useIsMobileViewport: () => phone.layout,
}));

// The phone's composer draws an options sheet that reads the theme.
vi.mock("@/providers/use-resolved-theme", () => ({
  useResolvedTheme: () => ({ resolvedTheme: "dark", themePreset: "neutral" }),
}));

const UPDATING_NOTICE = "This chat is read-only until its update finishes.";
const UNCHECKED_NOTICE =
  "We couldn't finish checking this chat. It's read-only for now.";
const AGENT_NOTICE =
  "Agents take their work from their bot. Message the bot instead.";
const NAMED = [{ ownerUserId: "owner-1", chatId: CHAT_ARTIFACT.id }];

/** The frames the host refuses for a chat with a transient reason. */
const PERSON_WRITES: ReadonlyArray<ChatSubscribeClientFrame["kind"]> = [
  "send",
  "editUserMessage",
  "deleteMessageSuffix",
  "queueEdit",
  "queueSteerNow",
];

const REASONS = [
  ["being updated", { kindlessAreUpdating: true }, UPDATING_NOTICE],
  ["not checked", { uncheckedChatIds: NAMED }, UNCHECKED_NOTICE],
] as const;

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
  phone.layout = false;
  setCourierDetailedView(CHAT_ARTIFACT.id, false);
});
afterEach(cleanUpQueueEditTileTest);

function liveHandle() {
  const handle = __getOpenEpicRegistryForTests().get(EPIC_ID);
  if (handle === null) throw new Error("expected live epic handle");
  return handle;
}

/** The tile's chat on the status lane's host, with the kind it states, if any. */
function publishRecord(kind: ChatKind | null, revision: number): void {
  const handle = liveHandle();
  const laneHostId = getEpicSessionHandleHostId(handle);
  if (laneHostId === null) throw new Error("expected the session's host");
  const record: ChatRecordSummaryV17 & Pick<ChatRecordSummaryV110, "chatKind"> =
    {
      chatId: CHAT_ARTIFACT.id,
      ownerUserId: "owner-1",
      originHostId: laneHostId,
      title: CHAT_ARTIFACT.name,
      isTitleEditedByUser: false,
      parentChatId: null,
      createdAt: 0,
      updatedAt: 0,
      archived: false,
      archivedAt: null,
      runSettingsSummary: null,
      revision,
      visibility: "private",
      origin: "own",
      docResident: false,
      head: null,
      evicted: false,
      pendingMove: false,
      ...(kind === null ? {} : { chatKind: kind }),
    };
  act(() => {
    handle.store.getState().applyChatRecords([record], null);
  });
}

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

function giveReason(result: Partial<ChatMigrationResult>): void {
  publishRecord(null, 2);
  setResult(result);
}

async function openTile(): Promise<void> {
  renderChatTile();
  await waitFor(() => {
    expect(
      document.querySelector('[data-testid^="chat-tile-pre-content-"]'),
    ).toBeNull();
  });
  await screen.findByText("Host chat content");
}

function personWritesSent() {
  return chatHarness.sent.filter((frame) => PERSON_WRITES.includes(frame.kind));
}

async function openMessageMenu(): Promise<void> {
  const trigger = await waitFor(() => {
    const found = Array.from(
      document.querySelectorAll<HTMLElement>('[data-message-id="message-1"]'),
    )
      .flatMap((element) =>
        within(element).queryAllByRole("button", { name: "Message actions" }),
      )
      .at(0);
    if (found === undefined) throw new Error("expected the message menu");
    return found;
  });
  // Radix's DropdownMenuTrigger opens on pointerdown, not the click event.
  fireEvent.pointerDown(trigger, { button: 0 });
}

describe("what a chat with a reason refuses", () => {
  it.each(REASONS)(
    "closes an edit open in the Detailed view when a chat %s gets its reason, and sends nothing",
    async (_name, result) => {
      setCourierDetailedView(CHAT_ARTIFACT.id, true);
      await openTile();
      await openMessageMenu();
      fireEvent.keyDown(screen.getByRole("menuitem", { name: "Edit" }), {
        key: "Enter",
      });
      expect(screen.getByRole("button", { name: "Send edit" })).not.toBeNull();

      giveReason(result);

      await waitFor(() => {
        expect(screen.queryByRole("button", { name: "Send edit" })).toBeNull();
      });
      expect(personWritesSent()).toEqual([]);
    },
  );

  it.each(REASONS)(
    "sends nothing through a send handler taken before a chat %s got its reason, and sends again once its kind is stated",
    async (_name, result) => {
      await openTile();
      const sendBefore = submitCapture.onSubmitMessage;

      giveReason(result);

      expect(await saveEdit(sendBefore)).toBe(false);
      expect(personWritesSent()).toEqual([]);

      publishRecord("bot", 2);

      expect(await saveEdit(submitCapture.onSubmitMessage)).toBe(true);
      expect(personWritesSent().map((frame) => frame.kind)).toEqual(["send"]);
    },
  );

  it.each(REASONS)(
    "takes Edit and Steer off a queued message of a chat %s, and still cancels it",
    async (_name, result) => {
      hostState.turnRunning = true;
      await renderRow(BOUND_TO_A, null, []);
      expect(
        screen.getByRole("button", { name: "Edit queued message" }),
      ).not.toBeNull();
      expect(
        screen.getByRole("button", { name: "Steer queued message now" }),
      ).not.toBeNull();

      giveReason(result);

      expect(
        screen.queryByRole("button", { name: "Edit queued message" }),
      ).toBeNull();
      expect(
        screen.queryByRole("button", { name: "Steer queued message now" }),
      ).toBeNull();
      fireEvent.click(
        screen.getByRole("button", { name: "Delete queued message" }),
      );
      expect(chatHarness.sent.map((frame) => frame.kind)).toEqual([
        "queueCancel",
      ]);
    },
  );
});

describe("a bot's chat, a message of the person's waiting for its turn", () => {
  it.each(REASONS)(
    "takes Edit and Steer off a message parked in a bot's chat once the chat is %s, and still cancels it",
    async (_name, result) => {
      hostState.turnRunning = true;
      await renderPausedRowInBotChat(BOUND_TO_A, null, []);
      expect(
        screen.getByRole("button", { name: "Edit queued message" }),
      ).not.toBeNull();

      giveReason(result);

      expect(
        screen.queryByRole("button", { name: "Edit queued message" }),
      ).toBeNull();
      expect(
        screen.queryByRole("button", { name: "Steer queued message now" }),
      ).toBeNull();
      fireEvent.click(
        screen.getByRole("button", { name: "Delete queued message" }),
      );
      expect(chatHarness.sent.map((frame) => frame.kind)).toEqual([
        "queueCancel",
      ]);
    },
  );

  it("draws a waiting message of a bot's chat as a sent message that offers Copy and no Edit, no Steer and no Cancel", async () => {
    hostState.turnRunning = true;
    await renderWaitingRowInBotChat();

    expect(screen.queryByTestId("queued-message-rows")).toBeNull();
    for (const name of [
      "Edit queued message",
      "Steer queued message now",
      "Delete queued message",
    ]) {
      expect(screen.queryByRole("button", { name })).toBeNull();
    }
    const row = screen
      .getByText("edited queue item")
      .closest("[data-message-id]");
    if (!(row instanceof HTMLElement)) throw new Error("expected the row");
    fireEvent.pointerDown(within(row).getByRole("button", { name: "More" }), {
      button: 0,
    });
    const items = await screen.findAllByRole("menuitem");
    expect(items.map((item) => item.textContent)).toEqual(["Copy text"]);
    expect(personWritesSent()).toEqual([]);
  });
});

function requestApproval(): void {
  act(() => {
    chatHarness.callbacks().onApprovalRequested({
      kind: "approvalRequested",
      hasBinaryPayload: false,
      epicId: EPIC_ID,
      chatId: CHAT_ARTIFACT.id,
      approval: {
        kind: "tool",
        approvalId: "approval-1",
        toolName: "bash",
        description: "Review action",
        input: null,
        planId: null,
        actions: [],
        requestedAt: 4,
        reason: null,
        reviewing: null,
      },
    });
  });
}

function stopThroughPhoneConfirmation(): void {
  fireEvent.click(screen.getByTestId("chat-stop-button"));
  const dialog = screen.getByRole("dialog");
  fireEvent.click(within(dialog).getByRole("button", { name: /^Stop/ }));
}

describe("what a chat with a reason keeps", () => {
  it.each(REASONS)(
    "shows its notice beside a pending question in a chat %s, drawn in full in the classic view, with Answer and Skip closed until the chat opens",
    async (_name, result, notice) => {
      hostState.turnRunning = true;
      await openTile();
      giveReason(result);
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

  it.each(REASONS)(
    "answers a pending question once a chat %s has been sorted and opens",
    async (_name, result, notice) => {
      setCourierDetailedView(CHAT_ARTIFACT.id, true);
      hostState.turnRunning = true;
      await openTile();
      giveReason(result);
      publishRecord("bot", 3);
      setResult({});
      await waitFor(() => {
        expect(screen.queryByText(notice)).toBeNull();
      });
      emitPendingQuestion("Which path should we take?");

      const card = await screen.findByTestId("interview-card");
      fireEvent.click(
        within(card).getByRole("button", { name: "1. Option A" }),
      );
      expect(
        within(card)
          .getByRole("button", { name: /^Skip/ })
          .hasAttribute("disabled"),
      ).toBe(false);
      fireEvent.click(within(card).getByRole("button", { name: "Submit" }));

      expect(chatHarness.sent.map((frame) => frame.kind)).toEqual([
        "interviewAnswer",
      ]);
    },
  );

  it("keeps Try again and Report above a question drawn in full on a chat not checked", async () => {
    useDesktopDialogStore.setState({ reportIssueAvailable: true });
    setCourierDetailedView(CHAT_ARTIFACT.id, true);
    hostState.turnRunning = true;
    await openTile();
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
    giveReason({ uncheckedChatIds: NAMED });

    emitPendingQuestion("Which path should we take?");

    await screen.findByTestId("interview-card");
    expect(screen.getByText(UNCHECKED_NOTICE)).not.toBeNull();
    expect(screen.getByRole("button", { name: "Report issue" })).not.toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(retry).toHaveBeenCalledTimes(1);
  });

  it.each(REASONS)(
    "decides a pending approval of a chat %s",
    async (_name, result) => {
      hostState.turnRunning = true;
      await openTile();
      giveReason(result);
      requestApproval();

      fireEvent.click(screen.getByRole("button", { name: "Approve" }));

      expect(chatHarness.sent.map((frame) => frame.kind)).toEqual([
        "approvalDecision",
      ]);
    },
  );

  it.each(REASONS)(
    "stops the turn of a chat %s through the phone's confirmation, and shows the agent's notice once the same chat is labelled an agent's",
    async (_name, result, notice) => {
      phone.layout = true;
      hostState.turnRunning = true;
      await openTile();
      giveReason(result);

      stopThroughPhoneConfirmation();

      expect(chatHarness.sent.map((frame) => frame.kind)).toEqual(["stop"]);

      publishRecord("agent", 3);

      await waitFor(() => {
        expect(screen.getByText(AGENT_NOTICE)).not.toBeNull();
      });
      expect(screen.queryByText(notice)).toBeNull();
      expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
      expect(screen.queryByRole("button", { name: "Send" })).toBeNull();
    },
  );
});
