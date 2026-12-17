/**
 * The icon a listed agent reference wears before its label: the harness of
 * the row the chip is drawn from. Two owners can list the same storage id, so
 * a chip never reads its harness by the bare chat id.
 */
import {
  CHAT_A_ID,
  PUBLIC_A,
  renderMarkdown,
} from "./agent-reference-chip-harness";
import { act, render, screen, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import type {
  ChatRecordSummaryV17,
  CompatibleChatRecordSummary,
} from "@traycer/protocol/host/epic/chat-records";
import {
  HOST_ID,
  OWNER_KEY,
  answerListWith,
  listedRefRow,
  openEpicListing,
  signedInViewerId,
  streamedChatRecord,
} from "@/components/chat/__tests__/agent-reference-chip-support";
import { HarnessIcon } from "@/components/home/pickers/harness-icon";
import { chatListRow } from "@/lib/registries/test-support/record-list-rows";
import type { OpenEpicStoreHandle } from "@/stores/epics/open-epic/store";

const TEAMMATE = "teammate-key";
const PUBLIC_TEAMMATE = "9d8c7b6a-1111-4222-8333-aaaabbbbcccc";
const OTHER_CHAT_ID = "c0ffee00-1111-4222-8333-444455556666";
const OTHER_PUBLIC = "7a6b5c4d-1111-4222-8333-ccccddddeeee";

/**
 * The viewer's chat as the task projects it. Its parent is not in the task,
 * so the task marks it as nothing and a chip wears the harness.
 */
function projectedRow(chatId: string, owner: string): ChatRecordSummaryV17 {
  return {
    ...chatListRow(chatId, "Projected", 1),
    ownerUserId: owner,
    originHostId: HOST_ID,
    parentChatId: "parent-not-in-the-task",
  };
}

/** The mark `HarnessIcon` draws for `harnessId` at the chip's size, as markup. */
function harnessMark(harnessId: string): string {
  const { container } = render(
    <HarnessIcon harnessId={harnessId} className="size-3 shrink-0" />,
  );
  const markup = container.innerHTML;
  container.remove();
  return markup;
}

function drawnMark(chip: HTMLElement): string | null {
  return chip.querySelector("svg.size-3")?.outerHTML ?? null;
}

function chipOf(label: string): Promise<HTMLElement> {
  return screen.findByRole("button", { name: label });
}

function ask(handle: OpenEpicStoreHandle, ...publicIds: string[]): void {
  renderMarkdown(handle, `Ask ${publicIds.join(" and ")} now.`);
}

/** The task lists the viewer's `codex` chat and, under the same id, a teammate's `claude` one. */
function taskListingBothOwners(): OpenEpicStoreHandle {
  const handle = openEpicListing({ chats: [] });
  act(() => {
    handle.store
      .getState()
      .applyChatRecords([projectedRow(CHAT_A_ID, OWNER_KEY)], null);
  });
  answerListWith(handle, [
    listedRefRow({
      chatId: CHAT_A_ID,
      ownerUserId: OWNER_KEY,
      publicId: PUBLIC_A,
      title: "Viewer copy",
      runSettingsSummary: "codex",
    }),
  ]);
  act(() => {
    handle.store.getState().applyChatRecordRefDelta(
      {
        kind: "upsert",
        epicId: handle.epicId,
        record: {
          ...streamedChatRecord(CHAT_A_ID, TEAMMATE, "Teammate copy"),
          visibility: "task",
          origin: "foreign",
          runSettingsSummary: "claude",
          publicId: PUBLIC_TEAMMATE,
        },
      },
      signedInViewerId(),
    );
  });
  return handle;
}

describe("a listed agent reference", () => {
  it("wears the harness of the owner's row it names when two owners list the same chat id", async () => {
    const handle = taskListingBothOwners();
    const codex = harnessMark("codex");
    const claude = harnessMark("claude");

    ask(handle, PUBLIC_A, PUBLIC_TEAMMATE);

    expect(drawnMark(await chipOf("Viewer copy"))).toBe(codex);
    expect(drawnMark(await chipOf("Teammate copy"))).toBe(claude);
  });

  it("wears the harness of a collaborator's chat the viewer has no same-id row for", async () => {
    const handle = openEpicListing({ chats: [] });
    act(() => {
      handle.store
        .getState()
        .applyChatRecords([projectedRow(OTHER_CHAT_ID, TEAMMATE)], null);
    });
    answerListWith(handle, [
      listedRefRow({
        chatId: OTHER_CHAT_ID,
        ownerUserId: TEAMMATE,
        publicId: OTHER_PUBLIC,
        title: "Collaborator chat",
        runSettingsSummary: "cursor",
      }),
    ]);
    const cursor = harnessMark("cursor");

    ask(handle, OTHER_PUBLIC);

    expect(drawnMark(await chipOf("Collaborator chat"))).toBe(cursor);
  });

  it("wears the mark the task gives the chat, not its harness", async () => {
    const handle = openEpicListing({ chats: [] });
    act(() => {
      handle.store.getState().applyChatRecords(
        (
          [
            {
              ...chatListRow("bot-p", "Bot", 1),
              ownerUserId: OWNER_KEY,
              chatKind: "bot",
            },
            {
              ...projectedRow(CHAT_A_ID, OWNER_KEY),
              parentChatId: "bot-p",
              chatKind: "agent",
            },
          ] satisfies CompatibleChatRecordSummary[]
        ).map((row) => ({
          ...row,
          originHostId: HOST_ID,
        })),
        null,
      );
    });
    answerListWith(handle, [
      listedRefRow({
        chatId: CHAT_A_ID,
        ownerUserId: OWNER_KEY,
        publicId: PUBLIC_A,
        title: "Viewer copy",
        runSettingsSummary: "codex",
      }),
    ]);

    ask(handle, PUBLIC_A);

    const chip = await chipOf("Viewer copy");
    expect(within(chip).getByTestId("worker-mark")).not.toBeNull();
    expect(drawnMark(chip)).not.toBe(harnessMark("codex"));
  });

  it("moves to the next harness when a later row of the owner names it", async () => {
    const handle = taskListingBothOwners();
    ask(handle, PUBLIC_TEAMMATE);
    const chip = await chipOf("Teammate copy");
    expect(drawnMark(chip)).toBe(harnessMark("claude"));

    act(() => {
      handle.store.getState().applyChatRecordRefDelta(
        {
          kind: "upsert",
          epicId: handle.epicId,
          record: {
            ...streamedChatRecord(CHAT_A_ID, TEAMMATE, "Teammate copy"),
            visibility: "task",
            origin: "foreign",
            runSettingsSummary: "cursor",
            publicId: PUBLIC_TEAMMATE,
            revision: 2,
          },
        },
        signedInViewerId(),
      );
    });

    expect(drawnMark(chip)).toBe(harnessMark("cursor"));
  });

  it("wears the agent glyph for a harness id this build does not know", async () => {
    const handle = openEpicListing({ chats: [] });
    act(() => {
      handle.store
        .getState()
        .applyChatRecords([projectedRow(CHAT_A_ID, OWNER_KEY)], null);
    });
    answerListWith(handle, [
      listedRefRow({
        chatId: CHAT_A_ID,
        ownerUserId: OWNER_KEY,
        publicId: PUBLIC_A,
        title: "Viewer copy",
        runSettingsSummary: "future-harness",
      }),
    ]);

    ask(handle, PUBLIC_A);

    const chip = await chipOf("Viewer copy");
    expect(chip.querySelector("svg.lucide-bot")).not.toBeNull();
  });
});
