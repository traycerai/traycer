/**
 * The tile with a reason given to its chat, for the
 * `chat-tile-migration-read-only-*` suites. Import it right after
 * `./chat-tile-queue-edit-stubs`, before anything that imports the tile, so
 * its stubs are registered first.
 */
import { act, screen, waitFor } from "@testing-library/react";
import { expect, vi } from "vitest";
import { forgetChatCreatedHere } from "@/lib/bots-in-tasks/created-here";
import type { ChatRoleFact } from "@traycer/protocol/host/agent/gui/chat-subscribe-access-publication";
import type {
  ChatKind,
  ChatRecordSummaryV17,
  ChatRecordSummaryV110,
} from "@traycer/protocol/host/epic/chat-records";
import { getEpicSessionHandleHostId } from "@/lib/registries/epic-session-registry";
import { setCourierDetailedView } from "@/stores/courier/courier-detailed-view-store";
import {
  CHAT_ARTIFACT,
  hostState,
  renderChatTile,
  resetQueueEditTileTest,
} from "./chat-tile-queue-edit-harness";
import {
  emitHostVerdict,
  liveHandle,
  UNCHECKED_NOTICE,
  UPDATING_NOTICE,
} from "./chat-tile-migration-reason-harness";

/** Whether the tile lays out for a phone. */
const phone = vi.hoisted(() => ({ layout: false }));
vi.mock("@/hooks/ui/use-mobile-viewport", () => ({
  useIsMobileViewport: () => phone.layout,
}));
export { phone };

// The phone's composer draws an options sheet that reads the theme.
vi.mock("@/providers/use-resolved-theme", () => ({
  useResolvedTheme: () => ({ resolvedTheme: "dark", themePreset: "neutral" }),
}));

export const REASONS = [
  ["being updated", "updating", UPDATING_NOTICE],
  ["not checked", "unchecked-no-evidence", UNCHECKED_NOTICE],
] as const;

/** Before each case: the harness put back, with no turn under way, on a desktop layout, in the classic view. */
export function resetMigrationReadOnlyTile(): void {
  resetQueueEditTileTest();
  hostState.turnRunning = false;
  phone.layout = false;
  setCourierDetailedView(CHAT_ARTIFACT.id, false);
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

export function giveReason(
  code: "updating" | "unchecked-no-evidence" | "unchecked-unreachable",
): void {
  act(() => {
    forgetChatCreatedHere(CHAT_ARTIFACT.id);
  });
  publishRecord(null, 2);
  const roleByCode: Record<
    "updating" | "unchecked-no-evidence" | "unchecked-unreachable",
    ChatRoleFact
  > = {
    updating: { kind: "historical", historical: { state: "updating" } },
    "unchecked-unreachable": {
      kind: "historical",
      historical: { state: "unchecked", reason: "unreachable" },
    },
    "unchecked-no-evidence": {
      kind: "historical",
      historical: { state: "unchecked", reason: "no-evidence" },
    },
  };
  emitHostVerdict(roleByCode[code], { kind: "refused", code });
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
