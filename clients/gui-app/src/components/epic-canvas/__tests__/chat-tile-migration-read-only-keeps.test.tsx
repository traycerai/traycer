import "./chat-tile-queue-edit-stubs";
import {
  phone,
  NAMED,
  REASONS,
  UNCHECKED_NOTICE,
  liveHandle,
  publishRecord,
  setResult,
  giveReason,
  openTile,
} from "./chat-tile-migration-read-only-harness";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  act,
  fireEvent,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { useDesktopDialogStore } from "@/stores/dialogs/desktop-dialog-store";
import { recordNegotiatedHostManifest } from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import { getEpicSessionHandleHostId } from "@/lib/registries/epic-session-registry";
import { setCourierDetailedView } from "@/stores/courier/courier-detailed-view-store";
import {
  CHAT_ARTIFACT,
  chatHarness,
  cleanUpQueueEditTileTest,
  emitPendingQuestion,
  EPIC_ID,
  hostState,
  resetQueueEditTileTest,
} from "./chat-tile-queue-edit-harness";

// What a chat that carries a reason keeps: its pending question, approval and stop.

beforeEach(() => {
  resetQueueEditTileTest();
  hostState.turnRunning = false;
  phone.layout = false;
  setCourierDetailedView(CHAT_ARTIFACT.id, false);
});
afterEach(cleanUpQueueEditTileTest);

const AGENT_NOTICE =
  "Agents take their work from their bot. Message the bot instead.";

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
