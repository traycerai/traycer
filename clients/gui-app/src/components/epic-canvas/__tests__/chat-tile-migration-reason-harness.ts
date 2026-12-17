import { forgetChatCreatedHere } from "@/lib/bots-in-tasks/created-here";
import { act, screen, waitFor } from "@testing-library/react";
import { expect } from "vitest";
import type {
  ChatKind,
  ChatRecordSummaryV17,
  ChatRecordSummaryV110,
} from "@traycer/protocol/host/epic/chat-records";
import {
  __getOpenEpicRegistryForTests,
  getEpicSessionHandleHostId,
} from "@/lib/registries/epic-session-registry";
import type {
  ChatAccessVerdict,
  ChatPublicationFact,
  ChatRoleFact,
} from "@traycer/protocol/host/agent/gui/chat-subscribe-access-publication";
import type { ChatMigrationResult } from "@/stores/epics/open-epic/runtime/chat-migration-slice";
import {
  CHAT_ARTIFACT,
  chatHarness,
  EPIC_ID,
} from "./chat-tile-queue-edit-harness";

// What the chat tile's migration-reason tests share: the words a chat's notice
// says, the lane's result, and the steps that put a tile in a state: its
// conversation open, its record published, the lane's answer set. The
// migration-read-only tests take the words and the lane's answer from here.

export const UPDATING_NOTICE =
  "This bot is read-only until its update finishes.";
export const UNKNOWN_NOTICE =
  "This bot is read-only until Traycer has checked it.";
export const UNCHECKED_NOTICE =
  "We couldn't finish checking this bot. It's read-only for now.";
export const AGENT_NOTICE =
  "Workers take their work from their bot. Message the bot instead.";
export const SET_ASIDE_NOTICE =
  "This bot couldn't be updated to the new version. Nothing in it was deleted. Report it so we can fix it.";
export const NAMED = [{ ownerUserId: "owner-1", chatId: CHAT_ARTIFACT.id }];
export function namedUnchecked(
  reason: "team" | "no-evidence" | "unreachable",
): ChatMigrationResult["uncheckedChatIds"] {
  return [{ ownerUserId: "owner-1", chatId: CHAT_ARTIFACT.id, reason }];
}
export const NAMED_UNCHECKED = namedUnchecked("no-evidence");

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

/** The tile's conversation is open, with its message box. */
export async function waitForOpenConversation(): Promise<void> {
  await waitFor(() => {
    expect(
      document.querySelector('[data-testid^="chat-tile-pre-content-"]'),
    ).toBeNull();
  });
  await screen.findByRole("button", { name: "Send" });
}

export function liveHandle() {
  const handle = __getOpenEpicRegistryForTests().get(EPIC_ID);
  if (handle === null) throw new Error("expected live epic handle");
  return handle;
}

/** The tile's chat, with no kind, living on the host the status lane is bound to. */
export function publishKindlessRecord(): void {
  publishRecord(null);
}

/** The tile's chat, stating `chatKind`, living on the host the status lane is bound to. */
export function publishRecord(chatKind: ChatKind | null): void {
  const laneHostId = getEpicSessionHandleHostId(liveHandle());
  if (laneHostId === null) throw new Error("expected the session's host");
  publishRecordOn(chatKind, laneHostId);
}

/** The tile's chat, stating `chatKind`, living on `originHostId`. */
export function publishRecordOn(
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
export function setResult(result: Partial<ChatMigrationResult>): void {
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

/** Delivers an `accessPublicationChanged` verdict frame on the tile's active stream. */
export function emitAccessPublication(
  chatRole: ChatRoleFact,
  accessVerdict: ChatAccessVerdict,
  publication: ChatPublicationFact,
): void {
  act(() => {
    chatHarness.callbacks().onAccessPublicationChanged({
      kind: "accessPublicationChanged",
      hasBinaryPayload: false,
      epicId: EPIC_ID,
      chatId: CHAT_ARTIFACT.id,
      chatRole,
      accessVerdict,
      publication,
    });
  });
}

/** Delivers a published host verdict frame for the tile's chat. */
export function emitHostVerdict(
  chatRole: ChatRoleFact,
  accessVerdict: ChatAccessVerdict,
): void {
  emitAccessPublication(chatRole, accessVerdict, { kind: "published" });
}
