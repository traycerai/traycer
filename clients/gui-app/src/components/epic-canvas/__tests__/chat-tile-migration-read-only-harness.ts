// A chat that carries a reason while the task's chats are updated takes no
// person's message from any surface still holding one, keeps the rights that
// do not write a message, and gives way to an agent's chat's own notice once
// its record says so.

import { vi, expect } from "vitest";
import { act, screen, waitFor } from "@testing-library/react";
import { forgetChatCreatedHere } from "@/lib/bots-in-tasks/created-here";
import type {
  ChatKind,
  ChatRecordSummaryV17,
  ChatRecordSummaryV110,
} from "@traycer/protocol/host/epic/chat-records";
import {
  __getOpenEpicRegistryForTests,
  getEpicSessionHandleHostId,
} from "@/lib/registries/epic-session-registry";
import type { ChatMigrationResult } from "@/stores/epics/open-epic/runtime/chat-migration-slice";
import {
  CHAT_ARTIFACT,
  EPIC_ID,
  renderChatTile,
} from "./chat-tile-queue-edit-harness";

const hoistedPhone = vi.hoisted(() => ({ layout: false }));
export const phone = hoistedPhone;
vi.mock("@/hooks/ui/use-mobile-viewport", () => ({
  useIsMobileViewport: () => hoistedPhone.layout,
}));

// The phone's composer draws an options sheet that reads the theme.
vi.mock("@/providers/use-resolved-theme", () => ({
  useResolvedTheme: () => ({ resolvedTheme: "dark", themePreset: "neutral" }),
}));

const UPDATING_NOTICE = "This bot is read-only until its update finishes.";
export const UNCHECKED_NOTICE =
  "We couldn't finish checking this bot. It's read-only for now.";
export const NAMED = [{ ownerUserId: "owner-1", chatId: CHAT_ARTIFACT.id }];

export const REASONS = [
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

export function liveHandle() {
  const handle = __getOpenEpicRegistryForTests().get(EPIC_ID);
  if (handle === null) throw new Error("expected live epic handle");
  return handle;
}

/** The tile's chat on the status lane's host, with the kind it states, if any. */
export function publishRecord(kind: ChatKind | null, revision: number): void {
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

export function giveReason(result: Partial<ChatMigrationResult>): void {
  publishRecord(null, 2);
  setResult(result);
}

export async function openTile(): Promise<void> {
  renderChatTile();
  await waitFor(() => {
    expect(
      document.querySelector('[data-testid^="chat-tile-pre-content-"]'),
    ).toBeNull();
  });
  await screen.findByText("Host chat content");
}
