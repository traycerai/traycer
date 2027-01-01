import { useReducer, type ReactNode } from "react";
import { act, renderHook } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { JsonContent } from "@traycer/protocol/common/registry";
import { TabHostProvider } from "@/components/epic-canvas/tab-host-provider";
import { useChatMessageActions } from "@/components/epic-canvas/renderers/use-chat-message-actions";
import {
  chatTileUiReducer,
  createInitialChatTileUiState,
  normalizeInlineEditForSession,
} from "@/components/epic-canvas/renderers/chat-tile-session-state";
import type { ChatActions } from "@/hooks/chats/use-chat-actions";
import type { BrowserAnnotationRecord } from "@/lib/browser-view/annotation/browser-annotation-record";
import {
  commentRecord,
  docWith,
  imageNode,
  paragraphOf,
} from "@/lib/composer/__tests__/edited-message-comment-fixtures";
import { emptyTranscriptWindow } from "@/stores/chats/transcript-window";
import type { PendingChatAction } from "@/stores/chats/chat-session-store";
import type { ChatMessage as ChatMessageModel } from "@/stores/composer/chat-store";
import {
  fakeChatActions,
  inputWith,
  pendingEdit,
  rowFor,
} from "./use-chat-message-actions-fixtures";

vi.mock("@/hooks/host/use-tab-host-client", () => ({
  useTabHostClient: () => null,
}));

function wrapper({ children }: { readonly children: ReactNode }): ReactNode {
  return <TabHostProvider hostId="host-1">{children}</TabHostProvider>;
}

const ONE = commentRecord("one", "a".repeat(64));
const TWO = commentRecord("two", "b".repeat(64));
const PICTURE_ONE = imageNode("picture-one", "a".repeat(64));
const PICTURE_TWO = imageNode("picture-two", "b".repeat(64));

const AS_SENT = docWith(paragraphOf("hi"), PICTURE_ONE, PICTURE_TWO);
const TEXT = docWith(paragraphOf("hi"));
const REWRITTEN = docWith(paragraphOf("hello"));
const NO_TEXT = docWith({ type: "paragraph" });

const ACTION_ID = "action-1";
const DISPATCHED = { clientActionId: ACTION_ID, messageId: "sent-1" };

interface Message {
  readonly content: JsonContent;
  readonly browserAnnotations: BrowserAnnotationRecord[];
  readonly editCommentsSupported: boolean | null;
}

const COMMENTED: Message = {
  content: AS_SENT,
  browserAnnotations: [ONE, TWO],
  editCommentsSupported: true,
};

/** The hook over the tile's own UI state, with an edit of `message` open. */
function openEdit(message: Message) {
  const row: ChatMessageModel = {
    ...rowFor("mine-after"),
    structuredContent: message.content,
    browserAnnotations: message.browserAnnotations,
  };
  const session: { pendingActions: Record<string, PendingChatAction> } = {
    pendingActions: {},
  };
  const editUserMessage = vi.fn<ChatActions["editUserMessage"]>(() => null);
  const chatActions = fakeChatActions(editUserMessage);
  const view = renderHook(
    () => {
      const [ui, dispatchUi] = useReducer(
        chatTileUiReducer,
        createInitialChatTileUiState(),
      );
      const { pendingActions } = session;
      return useChatMessageActions({
        ...inputWith({
          chatActions,
          pendingActions,
          editCommentsSupported: message.editCommentsSupported,
        }),
        dispatchUi,
        activeInlineEdit: normalizeInlineEditForSession(ui.inlineEdit, {
          messages: [],
          pendingActions,
          acceptedActions: {},
          transcriptWindow: emptyTranscriptWindow(),
        }),
      });
    },
    { wrapper },
  );
  const userActions = () => {
    const actions = view.result.current.messageActionsFor(row);
    if (actions?.type !== "user") throw new Error("Expected user actions");
    return actions;
  };
  const editing = () => {
    const open = userActions().editing;
    if (open === null) throw new Error("Expected the open edit");
    return open;
  };
  const begin = (): void => {
    act(() => userActions().onEdit?.());
  };
  begin();
  return {
    editUserMessage,
    editing,
    begin,
    isOpen: () => userActions().editing !== null,
    keep: (kept: BrowserAnnotationRecord[]): void => {
      act(() => editing().onKeepComments(kept));
    },
    type: (content: JsonContent): void => {
      act(() => editing().onSnapshot(content, { from: 1, to: 1 }));
    },
    submit: (): void => {
      act(() => editing().onSubmit());
    },
    sent: () => editUserMessage.mock.calls.map(([input]) => input),
    /** The host has the edit and has not answered it. */
    dispatches: (): void => {
      editUserMessage.mockImplementation(() => {
        session.pendingActions = { [ACTION_ID]: pendingEdit(ACTION_ID) };
        return DISPATCHED;
      });
    },
    /** The host refuses it: its action goes without being accepted. */
    refuses: (): void => {
      session.pendingActions = {};
      view.rerender();
    },
  };
}

describe("editing a message with comments", () => {
  it("starts with the comments beside the text, which has no pictures of theirs", () => {
    const edit = openEdit(COMMENTED);

    expect(edit.editing().initialContent).toStrictEqual(TEXT);
    expect(edit.editing().comments?.kept).toStrictEqual([ONE, TWO]);
    expect(edit.editing().losesComments).toBe(false);
  });

  it.each([
    {
      name: "both comments",
      kept: [ONE, TWO],
      ids: ["one", "two"],
      content: AS_SENT,
    },
    {
      name: "one removed",
      kept: [TWO],
      ids: ["two"],
      content: docWith(paragraphOf("hi"), PICTURE_TWO),
    },
    { name: "all removed", kept: [], ids: [], content: TEXT },
  ])(
    "sends the kept ids and their pictures last, with $name",
    ({ kept, ids, content }) => {
      const edit = openEdit(COMMENTED);

      edit.keep(kept);
      edit.submit();

      expect(edit.sent()).toMatchObject([{ keptAnnotationIds: ids }]);
      expect(edit.sent()[0].content).toStrictEqual(content);
    },
  );

  it("sends a comment with no text left", () => {
    const edit = openEdit(COMMENTED);

    edit.keep([ONE]);
    edit.type(NO_TEXT);

    expect(edit.editing().canSubmit).toBe(true);
    edit.submit();
    expect(edit.sent()).toMatchObject([{ keptAnnotationIds: ["one"] }]);
    expect(edit.sent()[0].content.content).toContainEqual(PICTURE_ONE);
    expect(edit.sent()[0].content.content).not.toContainEqual(PICTURE_TWO);
  });

  it("sends nothing with no text and no comment left", () => {
    const edit = openEdit(COMMENTED);

    edit.keep([]);
    edit.type(NO_TEXT);

    expect(edit.editing().canSubmit).toBe(false);
    edit.submit();
    expect(edit.sent()).toEqual([]);
  });

  it("sends null for a message without comments", () => {
    const edit = openEdit({
      content: TEXT,
      browserAnnotations: [],
      editCommentsSupported: true,
    });

    edit.submit();

    expect(edit.editing().comments).toBeNull();
    expect(edit.sent()).toMatchObject([{ keptAnnotationIds: null }]);
  });

  it.each([
    {
      supported: false,
      browserAnnotations: [ONE, TWO],
      loses: true,
      ids: undefined,
    },
    {
      supported: null,
      browserAnnotations: [ONE, TWO],
      loses: false,
      ids: undefined,
    },
    { supported: false, browserAnnotations: [], loses: false, ids: null },
  ])(
    "leaves the text as sent where support is $supported and the comments are $browserAnnotations.length",
    ({ supported, browserAnnotations, loses, ids }) => {
      const edit = openEdit({
        content: AS_SENT,
        browserAnnotations,
        editCommentsSupported: supported,
      });

      expect(edit.editing().comments).toBeNull();
      expect(edit.editing().initialContent).toStrictEqual(AS_SENT);
      expect(edit.editing().losesComments).toBe(loses);
      edit.submit();

      expect(edit.sent()[0].keptAnnotationIds).toBe(ids);
      expect(edit.sent()[0].content).toStrictEqual(AS_SENT);
    },
  );

  it.each([
    { failure: "the dispatch is rejected", dispatched: false },
    { failure: "the host refuses it", dispatched: true },
  ])(
    "keeps the edit's text and kept comments when $failure",
    ({ dispatched }) => {
      const edit = openEdit(COMMENTED);
      edit.keep([TWO]);
      edit.type(REWRITTEN);
      if (dispatched) edit.dispatches();

      edit.submit();
      expect(edit.editing().pending).toBe(dispatched);
      if (dispatched) edit.refuses();

      expect(edit.editing().pending).toBe(false);
      expect(edit.editing().currentContent).toStrictEqual(REWRITTEN);
      expect(edit.editing().comments?.kept).toStrictEqual([TWO]);
      edit.submit();
      expect(edit.sent()).toHaveLength(2);
      expect(edit.sent()[1]).toStrictEqual(edit.sent()[0]);
    },
  );

  it("has every comment again when cancelled and begun again", () => {
    const edit = openEdit(COMMENTED);
    edit.keep([]);

    act(() => edit.editing().onCancel());
    expect(edit.isOpen()).toBe(false);
    edit.begin();

    expect(edit.editing().comments?.kept).toStrictEqual([ONE, TWO]);
    expect(edit.editing().initialContent).toStrictEqual(TEXT);
  });

  it("takes no change of comments while its send is out", () => {
    const edit = openEdit(COMMENTED);
    edit.dispatches();

    // Before the send's own render, as well as after it.
    act(() => {
      const open = edit.editing();
      open.onSubmit();
      open.onKeepComments([]);
    });
    edit.keep([ONE]);

    expect(edit.editing().pending).toBe(true);
    expect(edit.editing().comments?.kept).toStrictEqual([ONE, TWO]);
  });
});
