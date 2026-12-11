import "./chat-tile-queue-edit-stubs";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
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
import {
  recordNegotiatedHostMethods,
  resetNegotiatedManifests,
} from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import {
  __getOpenEpicRegistryForTests,
  getEpicSessionHandleHostId,
} from "@/lib/registries/epic-session-registry";
import { forgetChatCreatedHere } from "@/lib/bots-in-tasks/created-here";
import { setCourierDetailedView } from "@/stores/courier/courier-detailed-view-store";
import {
  CHAT_ARTIFACT,
  chatHarness,
  cleanUpQueueEditTileTest,
  emitPendingQuestion,
  EPIC_ID,
  hostState,
  renderChatTile,
  resetQueueEditTileTest,
} from "./chat-tile-queue-edit-harness";
import { BASE_COMPUTER_METHODS } from "@/lib/bots-in-tasks/test-support/negotiated-methods";

// A bot's simple question card (the chips above its message box) answers and
// skips only while the chat takes a person's message, as the full card does:
// closed with the box while the chat's own host says it is being updated, or
// while its computer runs an older Traycer, and open with it.

const BEING_UPDATED = { code: "CHAT_BEING_UPDATED", reason: "updating" };

beforeEach(() => {
  resetQueueEditTileTest();
  hostState.turnRunning = true;
  // The bubble view, not Detailed.
  setCourierDetailedView(CHAT_ARTIFACT.id, false);
});
afterEach(() => {
  resetNegotiatedManifests();
  cleanUpQueueEditTileTest();
});

function laneHostId(): string {
  const handle = __getOpenEpicRegistryForTests().get(EPIC_ID);
  if (handle === null) throw new Error("expected live epic handle");
  const host = getEpicSessionHandleHostId(handle);
  if (host === null) throw new Error("expected the session's host");
  return host;
}

/** The tile's chat as a stated bot of the task, which draws as a conversation. */
function publishBot(): void {
  const handle = __getOpenEpicRegistryForTests().get(EPIC_ID);
  if (handle === null) throw new Error("expected live epic handle");
  const kind: ChatKind = "bot";
  const record: ChatRecordSummaryV17 & Pick<ChatRecordSummaryV110, "chatKind"> =
    {
      chatId: CHAT_ARTIFACT.id,
      ownerUserId: "owner-1",
      originHostId: laneHostId(),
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
      chatKind: kind,
    };
  act(() => {
    handle.store.getState().applyChatRecords([record], null);
  });
}

function hostSays(
  personWriteRefusal: { code: string; reason: string } | null,
): void {
  act(() => {
    chatHarness.callbacks().onPersonWriteChanged({
      kind: "personWriteChanged",
      hasBinaryPayload: false,
      epicId: EPIC_ID,
      chatId: CHAT_ARTIFACT.id,
      chatKind: "bot",
      personWriteRefusal,
    });
  });
}

/** A bot's conversation with a single-choice question pending. */
async function askedBot(): Promise<void> {
  renderChatTile();
  await waitFor(() => {
    expect(
      document.querySelector('[data-testid^="chat-tile-pre-content-"]'),
    ).toBeNull();
  });
  await screen.findByText("Host chat content");
  await waitFor(() => {
    expect(__getOpenEpicRegistryForTests().get(EPIC_ID)).not.toBeNull();
  });
  publishBot();
  // A chat this window did not make: what its host says decides.
  act(() => {
    forgetChatCreatedHere(CHAT_ARTIFACT.id);
  });
  emitPendingQuestion("Which path should we take?");
  await screen.findByRole("region", { name: "Question from the agent" });
}

function chip(card: HTMLElement, name: string): HTMLButtonElement {
  return within(card).getByRole("button", {
    name,
  }) as HTMLButtonElement;
}

/** The card as it is drawn now: a state change can redraw it. */
function card(): HTMLElement {
  return screen.getByRole("region", { name: "Question from the agent" });
}

describe("a bot's simple question card", () => {
  it("answers and skips while the chat takes a person's message", async () => {
    await askedBot();
    hostSays(null);

    expect(chip(card(), "Option A").disabled).toBe(false);
    expect(chip(card(), "Skip").disabled).toBe(false);
    fireEvent.click(chip(card(), "Option A"));
    expect(chatHarness.sent.map((frame) => frame.kind)).toContain(
      "interviewAnswer",
    );
  });

  it("is closed while the chat's host says it is being updated, and opens again with the box", async () => {
    await askedBot();
    hostSays(BEING_UPDATED);

    expect(chip(card(), "Option A").disabled).toBe(true);
    expect(chip(card(), "Option B").disabled).toBe(true);
    expect(chip(card(), "Skip").disabled).toBe(true);
    fireEvent.click(chip(card(), "Option A"));
    expect(chatHarness.sent.map((frame) => frame.kind)).not.toContain(
      "interviewAnswer",
    );

    hostSays(null);

    expect(chip(card(), "Option A").disabled).toBe(false);
    expect(chip(card(), "Skip").disabled).toBe(false);
  });

  it("is closed while the chat's computer runs an older Traycer", async () => {
    // An older host states nothing of a person's write, so the task's view
    // of the chat decides.
    await askedBot();
    expect(chip(card(), "Option A").disabled).toBe(false);

    act(() => {
      recordNegotiatedHostMethods(laneHostId(), BASE_COMPUTER_METHODS);
    });

    expect(chip(card(), "Option A").disabled).toBe(true);
    expect(chip(card(), "Skip").disabled).toBe(true);
  });
});
