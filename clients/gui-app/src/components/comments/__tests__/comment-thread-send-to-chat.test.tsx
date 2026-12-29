import "../../../../__tests__/test-browser-apis";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ReactNode } from "react";
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { CommentThreadWire } from "@traycer/protocol/host/epic/unary-schemas";

import { CommentThreadSendToChat } from "@/components/comments/comment-thread-send-to-chat";
import type { CommentArtifactKind } from "@/lib/comments/artifact-comment-kind";
import { EpicViewTabContext } from "@/components/epic-canvas/view-tab-context";
import {
  chatProjection,
  coolAllEpics,
} from "@/components/layout/tabs/side-strip/__tests__/warm-epic-fixture";
import { warmSendToTask } from "@/components/task-bots/__tests__/send-to-task";
import { chatDraftKey } from "@/lib/drafts/chat-draft-address";
import { EpicSessionContext } from "@/lib/registries/epic-session-registry";
import { useLastFocusedChatStore } from "@/stores/chat/last-focused-chat-store";
import { useComposerDraftStore } from "@/stores/composer/composer-draft-store";
import { useNewConversationModalOpenStore } from "@/stores/epics/new-conversation-modal-open-store";
import { useNewConversationModalStore } from "@/stores/epics/new-conversation-modal-store";
import type { OpenEpicStoreHandle } from "@/stores/epics/open-epic/store";
import type { ChatProjection } from "@/stores/epics/open-epic/types";

// Showing the chat the discussion went to is a navigation into the canvas,
// which needs a router; the button is what is under test, so the open is
// recorded.
const tileNavigation = vi.hoisted(() => ({
  openTile:
    vi.fn<(intent: { readonly node: { readonly id: string } }) => void>(),
}));
vi.mock("@/hooks/epic/use-epic-tile-navigation", () => ({
  useEpicTileNavigation: () => tileNavigation,
}));

const EPIC_ID = "comments-epic";
const VIEW_TAB_ID = "view-tab";
const ARTIFACT_ID = "html-1";

function bot(id: string, createdAt: number): ChatProjection {
  return chatProjection(id, { chatKind: "bot", title: id, createdAt });
}

function thread(threadId: string, quotedText: string): CommentThreadWire {
  return {
    threadId,
    resolved: false,
    createdAt: 1,
    comments: [
      {
        commentId: "comment-1",
        content: {
          type: "doc",
          content: [
            {
              type: "paragraph",
              content: [{ type: "text", text: `About ${quotedText}` }],
            },
          ],
        },
        createdAt: 1,
        updatedAt: null,
        author: { userId: "user-1", fallbackHandle: "someone" },
      },
    ],
    data: { createdByUserId: "user-1", quotedText },
  };
}

function sendToTree(
  task: OpenEpicStoreHandle,
  artifactKind: CommentArtifactKind,
  threads: readonly CommentThreadWire[],
  onQuoted: (() => void) | null,
): ReactNode {
  return (
    <EpicSessionContext.Provider value={task}>
      <EpicViewTabContext value={VIEW_TAB_ID}>
        <CommentThreadSendToChat
          epicId={EPIC_ID}
          artifactId={ARTIFACT_ID}
          artifactKind={artifactKind}
          threads={threads}
          onQuoted={onQuoted}
        />
      </EpicViewTabContext>
    </EpicSessionContext.Provider>
  );
}

/** Renders the button, and returns how to give it the thread as it changes. */
function renderSendTo(
  task: OpenEpicStoreHandle,
  artifactKind: CommentArtifactKind,
  threads: readonly CommentThreadWire[],
  onQuoted: (() => void) | null,
): { readonly rerenderWith: (next: readonly CommentThreadWire[]) => void } {
  const view = render(sendToTree(task, artifactKind, threads, onQuoted));
  return {
    rerenderWith: (next) =>
      view.rerender(sendToTree(task, artifactKind, next, onQuoted)),
  };
}

/** The thread after someone replied in it. */
function withReply(
  original: CommentThreadWire,
  text: string,
): CommentThreadWire {
  return {
    ...original,
    comments: [
      ...original.comments,
      {
        ...original.comments[0],
        commentId: "comment-2",
        content: {
          type: "doc",
          content: [{ type: "paragraph", content: [{ type: "text", text }] }],
        },
      },
    ],
  };
}

function draftOf(chatId: string): string {
  const draft =
    useComposerDraftStore.getState().drafts[
      chatDraftKey({ epicId: EPIC_ID, chatId })
    ];
  return JSON.stringify(draft?.content ?? null);
}

beforeEach(() => {
  tileNavigation.openTile.mockReset();
  useComposerDraftStore.setState({ drafts: {} });
  useLastFocusedChatStore.setState(
    useLastFocusedChatStore.getInitialState(),
    true,
  );
  useNewConversationModalOpenStore.getState().close();
  useNewConversationModalStore.getState().resetForTests();
});

afterEach(() => {
  cleanup();
  coolAllEpics();
});

describe("a comment thread's Send to", () => {
  it("sends the selected discussion to the bot the main part names, with the thread's file, and shows that chat", async () => {
    const task = warmSendToTask(EPIC_ID, [
      bot("bot-first", 1),
      bot("bot-second", 2),
    ]);
    const onQuoted = vi.fn();
    renderSendTo(task, "html", [thread("thread-1", "the header")], onQuoted);

    await userEvent.click(
      screen.getByRole("button", { name: /^Send 1 to\s*bot-first$/ }),
    );

    const quoted = draftOf("bot-first");
    expect(quoted).toContain("Comments on the header");
    expect(quoted).toContain("someone: About the header");
    expect(quoted).toContain(".comments/thread-1.md");
    expect(draftOf("bot-second")).toBe("null");
    expect(tileNavigation.openTile.mock.calls[0][0].node.id).toBe("bot-first");
    expect(onQuoted).toHaveBeenCalledOnce();
  });

  // A reader of the shared page comments on a page without quoting any of it.
  it("names the whole page for a discussion on none of its text", async () => {
    const task = warmSendToTask(EPIC_ID, [bot("bot-first", 1)]);
    renderSendTo(task, "html", [thread("thread-1", "")], null);

    await userEvent.click(
      screen.getByRole("button", { name: /^Send to\s*bot-first$/ }),
    );

    expect(draftOf("bot-first")).toContain("Comments on Whole page");
  });

  // The host names a file's comment folder, so no path is made up here.
  it("names a file's thread by its id alone", async () => {
    const task = warmSendToTask(EPIC_ID, [bot("bot-first", 1)]);
    renderSendTo(task, "file", [thread("thread-1", "the header")], null);

    await userEvent.click(
      screen.getByRole("button", { name: /^Send to\s*bot-first$/ }),
    );

    const quoted = draftOf("bot-first");
    expect(quoted).toContain("Thread: thread-1");
    expect(quoted).not.toContain(".comments/");
    expect(quoted).not.toContain(".md");
  });

  // Without the item's key or the board's path the bot could not tell which
  // item or board of the canvas the discussion is about.
  it.each([
    { what: "drawn item", key: { noteId: "note-7" }, named: "note-7" },
    {
      what: "board",
      key: { board: "boards/home.html" },
      named: "boards/home.html",
    },
  ])("names the $what a discussion is on", async ({ key, named }) => {
    const task = warmSendToTask(EPIC_ID, [bot("bot-first", 1)]);
    const onItem = thread("thread-1", "rectangle");
    renderSendTo(
      task,
      "html",
      [
        {
          ...onItem,
          data: {
            ...onItem.data,
            anchorKind: "canvas-point",
            page: "page-1",
            ...key,
          },
        },
      ],
      () => undefined,
    );

    await userEvent.click(
      screen.getByRole("button", { name: /^Send 1 to\s*bot-first$/ }),
    );

    expect(draftOf("bot-first")).toContain(
      `Comments on page-1 · ${named} · rectangle`,
    );
  });

  it("counts the selected discussions in its words and sends them all to the recipient picked from the list", async () => {
    const task = warmSendToTask(EPIC_ID, [
      bot("bot-first", 1),
      bot("bot-second", 2),
    ]);
    renderSendTo(
      task,
      "html",
      [
        thread("thread-1", "the header"),
        thread("thread-2", "the footer"),
        thread("thread-3", "the nav"),
      ],
      () => undefined,
    );

    expect(
      screen.getByRole("button", { name: /^Send 3 to\s*bot-first$/ }),
    ).toBeTruthy();
    await userEvent.click(
      screen.getByRole("button", { name: "Choose who to send to" }),
    );
    await userEvent.click(screen.getByRole("menuitem", { name: "bot-second" }));

    const quoted = draftOf("bot-second");
    for (const file of ["thread-1", "thread-2", "thread-3"]) {
      expect(quoted).toContain(`.comments/${file}.md`);
    }
    expect(draftOf("bot-first")).toBe("null");
  });

  it("quotes the discussion as it stands at the click when the main part sends", async () => {
    const task = warmSendToTask(EPIC_ID, [bot("bot-first", 1)]);
    const header = thread("thread-1", "the header");
    const view = renderSendTo(task, "html", [header], () => undefined);

    view.rerenderWith([withReply(header, "a late reply")]);
    await userEvent.click(
      screen.getByRole("button", { name: /^Send 1 to\s*bot-first$/ }),
    );

    expect(draftOf("bot-first")).toContain("someone: a late reply");
  });

  it("quotes the discussion as it stood when the list opened when a pick from the list sends", async () => {
    const task = warmSendToTask(EPIC_ID, [bot("bot-first", 1)]);
    const header = thread("thread-1", "the header");
    const view = renderSendTo(task, "html", [header], () => undefined);

    await userEvent.click(
      screen.getByRole("button", { name: "Choose who to send to" }),
    );
    view.rerenderWith([withReply(header, "a late reply")]);
    await userEvent.click(screen.getByRole("menuitem", { name: "bot-first" }));

    expect(draftOf("bot-first")).toContain("someone: About the header");
    expect(draftOf("bot-first")).not.toContain("a late reply");
  });

  it("reads Send to without a count where nothing is selected", () => {
    const task = warmSendToTask(EPIC_ID, [bot("bot-first", 1)]);
    renderSendTo(task, "html", [thread("thread-1", "the header")], null);

    expect(
      screen.getByRole("button", { name: /^Send to\s*bot-first$/ }),
    ).toBeTruthy();
  });

  it("starts a new bot with the discussion when no bot is in the task", async () => {
    const task = warmSendToTask(EPIC_ID, []);
    const onQuoted = vi.fn();
    renderSendTo(task, "html", [thread("thread-1", "the header")], onQuoted);

    await userEvent.click(screen.getByRole("button", { name: "New bot" }));

    expect(useNewConversationModalOpenStore.getState().request).toMatchObject({
      epicId: EPIC_ID,
      tabId: VIEW_TAB_ID,
      hostId: null,
    });
    expect(
      JSON.stringify(
        useNewConversationModalStore.getState().draftPatchesByEpicId[EPIC_ID]
          ?.content,
      ),
    ).toContain(".comments/thread-1.md");
    expect(onQuoted).toHaveBeenCalledOnce();
  });

  it("is absent when no thread has a comment to send", () => {
    const task = warmSendToTask(EPIC_ID, [bot("bot-first", 1)]);
    renderSendTo(
      task,
      "html",
      [{ ...thread("thread-1", "the header"), comments: [] }],
      null,
    );

    expect(screen.queryByRole("button", { name: /^Send/ })).toBeNull();
  });
});
