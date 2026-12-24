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
  ChatAccessVerdict,
  ChatRoleFact,
} from "@traycer/protocol/host/agent/gui/chat-subscribe-access-publication";
import type {
  ChatKind,
  CompatibleChatRecordSummary,
} from "@traycer/protocol/host/epic/chat-records";
import {
  __getOpenEpicRegistryForTests,
  getEpicSessionHandleHostId,
} from "@/lib/registries/epic-session-registry";
import {
  recordNegotiatedHostMethods,
  resetNegotiatedManifests,
} from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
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

// A bot's simple question card (the chips above its message box) answers and
// skips only while the chat takes a person's message, as the full card does:
// closed with the box while its host refuses writes as updating, or while the
// connected host does not support access verdicts, and open with it.

beforeEach(() => {
  resetNegotiatedManifests();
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
  const record: CompatibleChatRecordSummary = {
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
    ownerEpoch: 0,
    chatKind: kind,
    oldHistory: { version: 1, state: "new" },
  };
  act(() => {
    handle.store.getState().applyChatRecords([record], null);
  });
}

function emitVerdict(
  chatRole: ChatRoleFact,
  accessVerdict: ChatAccessVerdict,
): void {
  act(() => {
    chatHarness.callbacks().onAccessPublicationChanged({
      kind: "accessPublicationChanged",
      hasBinaryPayload: false,
      epicId: EPIC_ID,
      chatId: CHAT_ARTIFACT.id,
      chatRole,
      accessVerdict,
      publication: { kind: "published" },
    });
  });
}

/** A bot's conversation with a single-choice question pending. */
async function askedBot(): Promise<{ rerender: () => void }> {
  const tile = renderChatTile();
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
  emitPendingQuestion("Which path should we take?");
  await screen.findByRole("region", { name: "Question from the agent" });
  return tile;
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
    emitVerdict({ kind: "bot" }, { kind: "allowed" });

    expect(chip(card(), "Option A").disabled).toBe(false);
    expect(chip(card(), "Skip").disabled).toBe(false);
    fireEvent.click(chip(card(), "Option A"));
    expect(chatHarness.sent.map((frame) => frame.kind)).toContain(
      "interviewAnswer",
    );
  });

  it("is closed while the chat's host says it is being updated, and opens again with the box", async () => {
    await askedBot();
    emitVerdict(
      { kind: "historical", historical: { state: "updating" } },
      { kind: "refused", code: "updating" },
    );

    expect(chip(card(), "Option A").disabled).toBe(true);
    expect(chip(card(), "Option B").disabled).toBe(true);
    expect(chip(card(), "Skip").disabled).toBe(true);
    fireEvent.click(chip(card(), "Option A"));
    expect(chatHarness.sent.map((frame) => frame.kind)).not.toContain(
      "interviewAnswer",
    );

    emitVerdict({ kind: "bot" }, { kind: "allowed" });

    expect(chip(card(), "Option A").disabled).toBe(false);
    expect(chip(card(), "Skip").disabled).toBe(false);
  });

  it("keeps the question while the task's session is made again, and answers once it is back", async () => {
    const tile = await askedBot();
    emitVerdict({ kind: "bot" }, { kind: "allowed" });
    const answered = (): ReadonlyArray<string> =>
      chatHarness.sent
        .map((frame) => frame.kind)
        .filter((kind) => kind.startsWith("interview"));

    hostState.actsHeld = true;
    act(() => tile.rerender());
    fireEvent.click(chip(card(), "Option A"));
    fireEvent.click(chip(card(), "Skip"));
    expect(answered()).toEqual([]);

    hostState.actsHeld = false;
    act(() => tile.rerender());
    fireEvent.click(chip(card(), "Option A"));
    expect(answered()).toEqual(["interviewAnswer"]);
  });

  it("is closed while the chat's computer runs an older Traycer", async () => {
    await askedBot();
    expect(chip(card(), "Option A").disabled).toBe(false);

    hostState.accessPublicationSupported = false;
    recordNegotiatedHostMethods(CHAT_ARTIFACT.hostId, ["epic.listChatRecords"]);
    emitPendingQuestion("Which path should we take?");

    expect(chip(card(), "Option A").disabled).toBe(true);
    expect(chip(card(), "Skip").disabled).toBe(true);
  });
});
