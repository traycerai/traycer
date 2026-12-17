/**
 * The icon a listed agent reference wears before its label, when the only
 * thing the open task knows of the chat's harness is the host's own list row.
 */
import {
  CHAT_A_ID,
  PUBLIC_A,
  renderMarkdown,
} from "./agent-reference-chip-harness";
import { act, render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import type { ChatRecordSummaryV17 } from "@traycer/protocol/host/epic/chat-records";
import {
  HOST_ID,
  OWNER_KEY,
  answerListWith,
  listedRefRow,
  openEpicListing,
  streamedChatRecord,
} from "@/components/chat/__tests__/agent-reference-chip-support";
import { HarnessIcon } from "@/components/home/pickers/harness-icon";
import { chatListRow } from "@/lib/registries/test-support/record-list-rows";
import type { OpenEpicStoreHandle } from "@/stores/epics/open-epic/store";

function listedRow(harness: string): ChatRecordSummaryV17 {
  return {
    ...chatListRow(CHAT_A_ID, "Fix the build", 1),
    ownerUserId: OWNER_KEY,
    originHostId: HOST_ID,
    runSettingsSummary: harness,
  };
}

/**
 * The chip, drawn from a list whose owner is not the projection's: a chat the
 * task cannot mark as a bot, thread or worker wears its harness icon.
 */
async function drawnChip(handle: OpenEpicStoreHandle): Promise<HTMLElement> {
  answerListWith(handle, [
    listedRefRow({
      chatId: CHAT_A_ID,
      ownerUserId: "owner-key-2",
      publicId: PUBLIC_A,
      title: "Fix the build",
    }),
  ]);
  renderMarkdown(handle, `Ask ${PUBLIC_A} now.`);
  return screen.findByRole("button", { name: "Fix the build" });
}

/** The mark `HarnessIcon` draws for `harnessId`, as markup. */
function harnessMark(harnessId: string): string {
  const { container } = render(
    <HarnessIcon harnessId={harnessId} className="size-3 shrink-0" />,
  );
  return container.innerHTML;
}

function drawnMark(chip: HTMLElement): string | null {
  return chip.querySelector("svg.size-3")?.outerHTML ?? null;
}

describe("a listed agent reference whose harness only the list row names", () => {
  it("draws that harness's icon, and the next harness's once a later row names it", async () => {
    const handle = openEpicListing({ chats: [] });
    act(() => {
      handle.store.getState().applyChatRecords([listedRow("codex")], null);
    });
    const codexMark = harnessMark("codex");
    const cursorMark = harnessMark("cursor");
    const chip = await drawnChip(handle);
    await waitFor(() => {
      expect(drawnMark(chip)).toBe(codexMark);
    });

    act(() => {
      handle.store.getState().applyChatRecordDelta({
        kind: "upsert",
        epicId: handle.epicId,
        record: {
          ...streamedChatRecord(CHAT_A_ID, OWNER_KEY, "Fix the build"),
          runSettingsSummary: "cursor",
          revision: 2,
        },
      });
    });

    await waitFor(() => {
      expect(drawnMark(chip)).toBe(cursorMark);
    });
  });

  it("draws the agent glyph for a harness id this build does not know", async () => {
    const handle = openEpicListing({ chats: [] });
    act(() => {
      handle.store
        .getState()
        .applyChatRecords([listedRow("future-harness")], null);
    });
    const chip = await drawnChip(handle);

    await waitFor(() => {
      expect(chip.querySelector("svg.lucide-bot")).not.toBeNull();
    });
    expect(chip.querySelector("svg.size-3:not(.lucide-bot)")).toBeNull();
  });
});
