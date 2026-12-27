import {
  openDialogAtTab,
  saveButton,
  setupDialogChannelsHooks,
  EPIC_ID,
  BOT_ID,
  OWNER_ID,
  writesSettled,
} from "./bot-settings-dialog-channels-support";
import { screen, waitFor, within } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { CloudChatSummaryV16 } from "@traycer/protocol/host/epic/cloud-chat-kind";
import type { SidebarChatSharingValue } from "@/components/epic-canvas/sidebar/chat-row-actions";
import { createServer } from "@/components/task-bots/bot-channels/__tests__/bot-channels-test-fixtures";
import { useAuthStore } from "@/stores/auth/auth-store";

const privacy = vi.hoisted(() => ({
  setVisibility: vi.fn(),
  rows: [] as CloudChatSummaryV16[],
}));

vi.mock("sonner", () => ({
  toast: Object.assign(vi.fn(), { error: vi.fn(), success: vi.fn() }),
}));

vi.mock(
  "@/hooks/epic/use-epic-chat-visibility-mutations",
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import("@/hooks/epic/use-epic-chat-visibility-mutations")
    >()),
    useEpicSetCloudChatVisibility: () => ({
      mutateAsync: privacy.setVisibility,
      isPending: false,
    }),
  }),
);

// What the task's cloud list and host say about sharing.
vi.mock(
  "@/components/epic-canvas/sidebar/chat-row-actions",
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import("@/components/epic-canvas/sidebar/chat-row-actions")
    >()),
    useChatSharingValue: (): SidebarChatSharingValue => {
      const byId = new Map(
        privacy.rows.map((row) => [row.identity.chatId, row]),
      );
      return {
        visibilitySupport: "hidden",
        ownCloudChatByLocalId: byId,
        ownCloudChatByCloudId: byId,
        privacyHierarchy: true,
        hasCollaborators: true,
        publishedIdOf: () => undefined,
      };
    },
  }),
);

setupDialogChannelsHooks();

const SHARED = "Collaborators on this task can view and clone this bot.";
const PRIVATE = "Only you can see this bot and its threads.";

function cloudRow(
  chatId: string,
  fields: Partial<CloudChatSummaryV16>,
): CloudChatSummaryV16 {
  return {
    identity: { taskId: EPIC_ID, chatId, ownerUserId: OWNER_ID },
    ownerHostId: "host-1",
    createdAt: 1,
    visibility: "task",
    ownVisibility: "task",
    title: chatId,
    isTitleEditedByUser: false,
    parentChatId: null,
    isArchived: false,
    runSettingsSummary: null,
    metadataUpdatedAt: 1,
    headSha256: null,
    publishedAt: 1,
    throughRecordSeq: null,
    isOwnedByViewer: true,
    ...fields,
  };
}

beforeEach(() => {
  privacy.setVisibility.mockReset().mockResolvedValue({});
  privacy.rows = [
    cloudRow(BOT_ID, { chatKind: "bot" }),
    cloudRow("thread-1", { chatKind: "thread", threadOf: BOT_ID }),
  ];
  useAuthStore.setState({ status: "signed-in" });
});

async function openProfile(): Promise<HTMLElement> {
  openDialogAtTab(createServer({}), OWNER_ID, false, "profile");
  return screen.findByRole("dialog");
}

function unsavedMark(dialog: HTMLElement): HTMLElement | null {
  return within(dialog).queryByRole("img", { name: "Unsaved" });
}

describe("Privacy on Edit bot's Profile", () => {
  it("is a draft until Save, saying what goes private with the bot", async () => {
    const user = userEvent.setup();
    const dialog = await openProfile();
    expect(within(dialog).getByText(SHARED)).not.toBeNull();

    await user.click(
      within(dialog).getByRole("button", { name: "Make private" }),
    );

    expect(privacy.setVisibility).not.toHaveBeenCalled();
    expect(unsavedMark(dialog)).not.toBeNull();
    expect(
      within(dialog).getByRole("button", { name: "Share with task" }),
    ).not.toBeNull();
    expect(
      within(dialog).getByText(
        `${PRIVATE} Its 1 thread will also become private. Collaborators keep any copies they already cloned.`,
      ),
    ).not.toBeNull();

    await user.click(saveButton());

    await waitFor(() => {
      expect(privacy.setVisibility).toHaveBeenCalledTimes(1);
    });
    expect(privacy.setVisibility.mock.calls[0]?.[0]).toEqual({
      taskId: EPIC_ID,
      chatId: BOT_ID,
      visibility: "private",
    });
  });

  it("is put back by Cancel, with nothing written", async () => {
    const user = userEvent.setup();
    const dialog = await openProfile();
    await user.click(
      within(dialog).getByRole("button", { name: "Make private" }),
    );

    await user.click(within(dialog).getByRole("button", { name: "Cancel" }));

    expect(within(dialog).getByText(SHARED)).not.toBeNull();
    expect(
      within(dialog).getByRole("button", { name: "Make private" }),
    ).not.toBeNull();
    expect(unsavedMark(dialog)).toBeNull();
    expect(privacy.setVisibility).not.toHaveBeenCalled();
  });

  it("says a failed write and keeps the draft to save again", async () => {
    privacy.setVisibility.mockRejectedValue(new Error("no"));
    const user = userEvent.setup();
    const dialog = await openProfile();
    await user.click(
      within(dialog).getByRole("button", { name: "Make private" }),
    );

    await user.click(saveButton());

    expect(
      await screen.findByText("Couldn't save Privacy. Save again to retry."),
    ).not.toBeNull();
    await writesSettled();
    expect(
      within(dialog).getByRole("button", { name: "Share with task" }),
    ).not.toBeNull();
    expect(unsavedMark(dialog)).not.toBeNull();
  });
});
