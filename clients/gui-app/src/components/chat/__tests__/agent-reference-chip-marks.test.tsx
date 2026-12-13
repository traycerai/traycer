/**
 * What a listed agent reference draws before its label: the mark its chat
 * wears in the open task, else the harness icon (or the agent glyph when the
 * chat states no harness).
 */
import { renderMarkdown } from "./agent-reference-chip-harness";
import { screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import {
  OWNER_KEY,
  answerListWith,
  chatProjection,
  listedRefRow,
  openEpicListing,
} from "@/components/chat/__tests__/agent-reference-chip-support";
import { PRESTART_SETTINGS } from "@/lib/epics/__tests__/new-chat-prestart-fixtures";
import type { ChatProjection } from "@/stores/epics/open-epic/types";

const BOT_ID = "b1c2d3e4-1111-4222-8333-444455556666";
const BOT_PUBLIC_ID = "0a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d";
const THREAD_ID = "c7d8e9f0-aaaa-4bbb-8ccc-ddddeeeeffff";
const THREAD_PUBLIC_ID = "1a2b3c4d-5e6f-4a7b-8c9d-0e1f2a3b4c5d";
const WORKER_ID = "d3e4f5a6-1111-4222-8333-444455556666";
const WORKER_PUBLIC_ID = "2a3b4c5d-6e7f-4a8b-8c9d-1e2f3a4b5c6d";

function taskChats(overrides: Partial<ChatProjection>): ChatProjection[] {
  return [
    {
      ...chatProjection(BOT_ID, "Fix the build"),
      chatKind: "bot",
      ...overrides,
    },
    {
      ...chatProjection(THREAD_ID, "Fix the build thread"),
      chatKind: "thread",
      threadOf: BOT_ID,
      ...overrides,
    },
    {
      ...chatProjection(WORKER_ID, "Fix the build worker"),
      chatKind: "agent",
      parentId: BOT_ID,
      ...overrides,
    },
  ];
}

function chipNamed(name: string): Promise<HTMLElement> {
  return screen.findByRole("button", { name });
}

function renderReference(chats: ChatProjection[], publicId: string): void {
  const handle = openEpicListing({ chats });
  answerListWith(
    handle,
    [
      [BOT_ID, BOT_PUBLIC_ID, "Fix the build"],
      [THREAD_ID, THREAD_PUBLIC_ID, "Fix the build thread"],
      [WORKER_ID, WORKER_PUBLIC_ID, "Fix the build worker"],
    ].map(([chatId, id, title]) =>
      listedRefRow({
        chatId,
        ownerUserId: OWNER_KEY,
        publicId: id,
        title,
      }),
    ),
  );
  renderMarkdown(handle, `Ask ${publicId} now.`);
}

describe("a listed agent reference of the open task", () => {
  it("draws a bot's mascot in place of its harness icon", async () => {
    renderReference(taskChats({ settings: PRESTART_SETTINGS }), BOT_PUBLIC_ID);
    const chip = await chipNamed("Fix the build");
    expect(chip.querySelector(`[data-testid="bot-mascot-${BOT_ID}"]`)).not.toBe(
      null,
    );
    expect(chip.querySelector("svg.size-3")).toBeNull();
  });

  it("draws a bot's mascot where the chat states no harness", async () => {
    renderReference(taskChats({}), BOT_PUBLIC_ID);
    const chip = await chipNamed("Fix the build");
    expect(chip.querySelector(`[data-testid="bot-mascot-${BOT_ID}"]`)).not.toBe(
      null,
    );
  });

  it("draws a thread's mark", async () => {
    renderReference(
      taskChats({ settings: PRESTART_SETTINGS }),
      THREAD_PUBLIC_ID,
    );
    const chip = await chipNamed("Fix the build thread");
    expect(chip.querySelector('[data-testid="thread-mark"]')).not.toBe(null);
  });

  it("draws a worker's mark", async () => {
    renderReference(
      taskChats({ settings: PRESTART_SETTINGS }),
      WORKER_PUBLIC_ID,
    );
    const chip = await chipNamed("Fix the build worker");
    expect(chip.querySelector('[data-testid="worker-mark"]')).not.toBe(null);
  });

  it("keeps the harness icon when the list's owner is not the projection's owner", async () => {
    const handle = openEpicListing({
      chats: taskChats({ settings: PRESTART_SETTINGS, userId: "owner-key-2" }),
    });
    answerListWith(handle, [
      listedRefRow({
        chatId: BOT_ID,
        ownerUserId: OWNER_KEY,
        publicId: BOT_PUBLIC_ID,
        title: "Fix the build",
      }),
    ]);
    renderMarkdown(handle, `Ask ${BOT_PUBLIC_ID} now.`);
    const chip = await chipNamed("Fix the build");
    expect(chip.querySelector('[data-testid^="bot-mascot-"]')).toBeNull();
    expect(chip.querySelector("svg.size-3")).not.toBeNull();
  });
});
