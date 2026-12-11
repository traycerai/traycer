/**
 * Pins "Mention in Chat" for a file tree row:
 *
 * - Picking a chat appends the row's chip to THAT chat's draft and brings the
 *   chat forward; nothing is sent.
 * - A chat bound to another host is listed but cannot be picked: its agent
 *   could not resolve a path that exists on the row's host only.
 * - New chat seeds the new-conversation draft and names the row's host, so
 *   the chat is created where the path exists.
 */
import "../../../../../__tests__/test-browser-apis";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { createStore } from "zustand";
import { mentionAttachmentFromDragSource } from "@/components/chat/composer/composer-drag-attachment";
import { WORKSPACE_FILE_DND_TYPE } from "@/components/epic-canvas/dnd/dnd";
import { workspaceFileRefFromTreePath } from "@/components/epic-canvas/workspace-file/workspace-file-ref";
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuTrigger,
} from "@/components/ui/context-menu";
import type { TileOpenIntent } from "@/lib/canvas/tile-open/intent";
import { mentionAttachmentFromAttrs } from "@/lib/composer/tiptap-json-content";
import type { MentionAttachment } from "@/lib/composer/types";
import type { NestedFocusProvenance } from "@/lib/epic-nested-focus-navigation";
import {
  readComposerDraftSnapshot,
  useComposerDraftStore,
} from "@/stores/composer/composer-draft-store";
import { useNewConversationModalOpenStore } from "@/stores/epics/new-conversation-modal-open-store";
import { useNewConversationModalStore } from "@/stores/epics/new-conversation-modal-store";
import type {
  ChatProjection,
  ChatsSlice,
} from "@/stores/epics/open-epic/types";
import { FileTreeRowMentionSubmenu } from "../file-tree-row-mention-submenu";

const ROW_HOST = "host-row";
const OTHER_HOST = "host-elsewhere";

function chat(fields: {
  readonly id: string;
  readonly title: string;
  readonly hostId: string | null;
}): ChatProjection {
  return {
    id: fields.id,
    title: fields.title,
    parentId: null,
    createdAt: 0,
    updatedAt: 0,
    userId: null,
    ownedByViewer: true,
    hostId: fields.hostId,
    docResident: false,
    isTitleEditedByUser: false,
    archivedAt: null,
    settings: null,
  };
}

const CHATS: ChatsSlice = {
  byId: {
    "chat-here": chat({ id: "chat-here", title: "Kickoff", hostId: ROW_HOST }),
    "chat-away": chat({ id: "chat-away", title: "Docs", hostId: OTHER_HOST }),
  },
  allIds: ["chat-here", "chat-away"],
};

const state = vi.hoisted(() => ({
  openTile:
    vi.fn<
      (intent: TileOpenIntent, provenance: NestedFocusProvenance) => null
    >(),
}));

const epicStore = createStore(() => ({ chats: CHATS }));

vi.mock("@/providers/use-open-epic-handle", () => ({
  useOpenEpicHandle: () => ({ epicId: "epic-1", store: epicStore }),
}));

vi.mock("@/components/epic-canvas/sidebar/epic-sidebar-selection", () => ({
  useSidebarChatOrder: () => ["chat-here", "chat-away"],
}));

vi.mock("@/stores/epics/canvas/store", () => ({
  useOpenTileContentIds: () => new Set<string>(),
}));

vi.mock("@/hooks/epic/use-epic-tile-navigation", () => ({
  useEpicTileNavigation: () => ({ openTile: state.openTile }),
}));

function rowMention(): MentionAttachment {
  const ref = workspaceFileRefFromTreePath(
    ROW_HOST,
    "/repo",
    "src/index.ts",
    "index.ts",
  );
  if (ref === null) throw new Error("expected a file ref");
  const mention = mentionAttachmentFromDragSource(
    {
      kind: WORKSPACE_FILE_DND_TYPE,
      epicId: "epic-1",
      viewTabId: "tab-1",
      ref,
    },
    ROW_HOST,
  );
  if (mention === null) throw new Error("expected a file mention");
  return mention;
}

function openSubmenu() {
  render(
    <ContextMenu>
      <ContextMenuTrigger asChild>
        <div data-testid="trigger" />
      </ContextMenuTrigger>
      <ContextMenuContent>
        <FileTreeRowMentionSubmenu
          epicId="epic-1"
          tabId="tab-1"
          hostId={ROW_HOST}
          mention={rowMention()}
        />
      </ContextMenuContent>
    </ContextMenu>,
  );
  fireEvent.contextMenu(screen.getByTestId("trigger"));
  // Radix opens a submenu from the keyboard as well as from hover.
  fireEvent.keyDown(screen.getByRole("menuitem", { name: "Mention in Chat" }), {
    key: "ArrowRight",
  });
}

describe("<FileTreeRowMentionSubmenu />", () => {
  beforeEach(() => {
    state.openTile.mockReset();
  });

  afterEach(() => {
    cleanup();
    useComposerDraftStore.setState({ drafts: {} });
    useNewConversationModalStore.setState({ draftPatchesByEpicId: {} });
    useNewConversationModalOpenStore.setState({ request: null });
  });

  it("appends the row's chip to the picked chat's draft and brings the chat forward", () => {
    openSubmenu();

    fireEvent.click(screen.getByRole("menuitem", { name: "Kickoff" }));

    const blocks =
      readComposerDraftSnapshot({ epicId: "epic-1", chatId: "chat-here" })
        .content.content ?? [];
    expect(
      mentionAttachmentFromAttrs(blocks.at(-1)?.content?.[0]?.attrs),
    ).toMatchObject({ contextType: "file", relPath: "src/index.ts" });
    expect(state.openTile.mock.calls[0]?.[0]).toMatchObject({
      node: { id: "chat-here", type: "chat", hostId: ROW_HOST },
      target: { tabId: "tab-1" },
      gesture: "explicit",
    });
  });

  it("lists a chat on another host but does not let it be picked", () => {
    openSubmenu();

    const away = screen.getByRole("menuitem", { name: /^Docs/ });
    expect(away.textContent).toContain("On a different host");
    expect(away.getAttribute("aria-disabled")).toBe("true");
  });

  it("starts a new chat on the row's host with the chip already in its draft", () => {
    openSubmenu();

    fireEvent.click(screen.getByRole("menuitem", { name: "New chat" }));

    const draft =
      useNewConversationModalStore.getState().draftPatchesByEpicId["epic-1"]
        ?.content;
    expect(
      mentionAttachmentFromAttrs(draft?.content?.at(-1)?.content?.[0]?.attrs),
    ).toMatchObject({ contextType: "file", relPath: "src/index.ts" });
    expect(useNewConversationModalOpenStore.getState().request).toEqual({
      epicId: "epic-1",
      tabId: "tab-1",
      placement: null,
      parentId: null,
      hostId: ROW_HOST,
    });
  });
});
