import { useReducer, type ReactNode } from "react";
import { act, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { useStore } from "zustand";
import type { JsonContent } from "@traycer/protocol/common/registry";
import type { ChatSubscribeClientFrame } from "@traycer/protocol/host/agent/gui/subscribe";
import type { ChatMessageEditing } from "@/components/chat/chat-message";
import { TabHostProvider } from "@/components/epic-canvas/tab-host-provider";
import {
  useChatMessageActions,
  type ChatMessageActionsResult,
} from "@/components/epic-canvas/renderers/use-chat-message-actions";
import type { ChatActions } from "@/hooks/chats/use-chat-actions";
import {
  canModifyChatMessages,
  chatTileCanAct,
  chatTileUiReducer,
  createInitialChatTileUiState,
  normalizeInlineEditForSession,
  sessionLetsAct,
} from "@/components/epic-canvas/renderers/chat-tile-session-state";
import {
  checkpointEvent,
  entry,
  manifest,
} from "@/lib/chat/__tests__/checkpoint-event-fixtures";
import {
  commentRecord,
  docWith,
  imageNode,
  paragraphOf,
  pictureOf,
} from "@/lib/composer/__tests__/edited-message-comment-fixtures";
import { createChatSessionStore } from "@/stores/chats/chat-session-store";
import { IMMEDIATE_STREAM_FLUSH_COORDINATOR } from "@/stores/chats/stream-flush-coordinator";
import { CHAT_STORE_TEST_ENVIRONMENT } from "@/stores/chats/test-support/chat-store-test-environment";
import {
  createLegacyChatStream,
  emitLegacySnapshot,
} from "@/stores/chats/__tests__/chat-session-test-support";
import type { ChatMessage as ChatMessageModel } from "@/stores/composer/chat-store";
import {
  fakeChatActions,
  inputWith,
  PROFILE,
  rowFor,
  sentBy,
} from "./use-chat-message-actions-fixtures";

const imageRead = vi.hoisted(() => ({
  resolveDraftImageBytes: vi.fn<() => Promise<Uint8Array>>(),
}));

vi.mock("@/lib/drafts/resolve-draft-image-bytes", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/lib/drafts/resolve-draft-image-bytes")
  >()),
  resolveDraftImageBytes: imageRead.resolveDraftImageBytes,
}));

vi.mock("@/hooks/host/use-tab-host-client", () => ({
  useTabHostClient: () => null,
}));

function wrapper({ children }: { readonly children: ReactNode }): ReactNode {
  return <TabHostProvider hostId="host-1">{children}</TabHostProvider>;
}

const IDENTITY = {
  epicId: "epic-1",
  chatId: "chat-1",
  hostId: "host-1",
  snapshotHostId: "host-1",
  userId: PROFILE.userId,
};

const ONE = commentRecord("one", "a".repeat(64));
const TWO = commentRecord("two", "b".repeat(64));
const AS_SENT = docWith(paragraphOf("hi"), pictureOf(ONE), pictureOf(TWO));
/** The edit with an image added since, whose bytes a send has to read. */
const WITH_ADDED_IMAGE = docWith(
  paragraphOf("hello"),
  imageNode("added", "c".repeat(64)),
);
const REWRITTEN = docWith(paragraphOf("hello"));

const ROW: ChatMessageModel = {
  ...rowFor("mine-after"),
  structuredContent: AS_SENT,
  browserAnnotations: [ONE, TWO],
};

/** A file changed below the edited message, so sending its edit asks first. */
const FILE_CHANGE = checkpointEvent(
  "mine-after",
  manifest("turn-1", [entry({ beforeHash: "x", afterHash: "y" })]),
);

const disposals: Array<() => void> = [];

afterEach(() => {
  disposals.splice(0).forEach((dispose) => dispose());
  imageRead.resolveDraftImageBytes.mockReset();
});

interface Edit {
  editing(): ChatMessageEditing;
  type(content: JsonContent): void;
  submit(): void;
  /** Resolves once the next edit has been handed to the session store. */
  nextHandOver(): Promise<void>;
  question(): ChatMessageActionsResult["revertOnEdit"];
  /** The connection drops, and comes back to a host that drops comments. */
  reconnectsToOlderHost(): void;
  sentEdits(): ReadonlyArray<ChatSubscribeClientFrame>;
}

/**
 * The hook over the real session store, as the tile feeds it, with an edit of
 * the commented message open.
 */
function openEdit(chat: {
  readonly keepsComments: boolean;
  readonly asksToRevert: boolean;
}): Edit {
  const host = { keepsComments: chat.keepsComments };
  const stream = createLegacyChatStream();
  const handle = createChatSessionStore({
    environment: CHAT_STORE_TEST_ENVIRONMENT,
    hostId: IDENTITY.hostId,
    epicId: IDENTITY.epicId,
    chatId: IDENTITY.chatId,
    userId: IDENTITY.userId,
    onAuthError: null,
    onProviderAuthError: null,
    wakeTransport: null,
    streamFlushCoordinator: IMMEDIATE_STREAM_FLUSH_COORDINATOR,
    streamClientFactory: (epicId, chatId, callbacks) => ({
      ...stream.streamClientFactory(epicId, chatId, callbacks),
      editCommentsProtocolSupported: () => host.keepsComments,
    }),
  });
  disposals.push(handle.dispose);
  const connect = (): void => {
    emitLegacySnapshot(stream.callbacks(), IDENTITY, {
      pendingFallback: undefined,
      pendingReturn: undefined,
    });
  };
  connect();

  let handedOver = Promise.withResolvers<void>();
  const editUserMessage: ChatActions["editUserMessage"] = (input) => {
    const sent = handle.store.getState().editUserMessage(input);
    handedOver.resolve();
    return sent;
  };
  const chatActions = fakeChatActions(editUserMessage);
  const messages = [sentBy(PROFILE.userId, "mine-after", 1)];
  const events = chat.asksToRevert ? [FILE_CHANGE] : [];
  const view = renderHook(
    () => {
      const state = useStore(handle.store);
      const [ui, dispatchUi] = useReducer(
        chatTileUiReducer,
        createInitialChatTileUiState(),
      );
      const canAct = chatTileCanAct(
        state.connectionStatus,
        sessionLetsAct(state, IDENTITY.hostId),
        true,
      );
      return useChatMessageActions({
        ...inputWith({ messages, events, chatActions }),
        dispatchUi,
        activeInlineEdit: normalizeInlineEditForSession(ui.inlineEdit, state),
        revertOnEditOpen: ui.revertOnEditOpen,
        revertOnEditRevertArtifacts: ui.revertOnEditRevertArtifacts,
        canAct,
        canModifyMessages: canModifyChatMessages({
          canAct,
          messageInput: true,
          state,
        }),
        editCommentsSupported: state.editCommentsProtocolSupported,
      });
    },
    { wrapper },
  );
  const userActions = () => {
    const actions = view.result.current.messageActionsFor(ROW);
    if (actions?.type !== "user") throw new Error("Expected user actions");
    return actions;
  };
  const editing = () => {
    const open = userActions().editing;
    if (open === null) throw new Error("Expected the open edit");
    return open;
  };
  act(() => userActions().onEdit?.());
  return {
    editing,
    type: (content: JsonContent): void => {
      act(() => editing().onSnapshot(content, { from: 1, to: 1 }));
    },
    submit: (): void => {
      act(() => editing().onSubmit());
    },
    nextHandOver: (): Promise<void> => {
      handedOver = Promise.withResolvers<void>();
      return handedOver.promise;
    },
    question: () => view.result.current.revertOnEdit,
    reconnectsToOlderHost: (): void => {
      act(() => {
        stream.callbacks().onConnectionStatus("reconnecting", null, null, null);
        host.keepsComments = false;
        connect();
      });
    },
    sentEdits: () =>
      stream.sent.filter((frame) => frame.kind === "editUserMessage"),
  };
}

/** The edit is as the person left it, and now says that Send drops comments. */
function expectEditStillOpen(edit: Edit, content: JsonContent): void {
  expect(edit.editing().pending).toBe(false);
  expect(edit.editing().currentContent).toStrictEqual(content);
  expect(edit.editing().comments?.kept).toStrictEqual([TWO]);
  expect(edit.editing().losesComments).toBe(true);
}

describe("sending an edit with comments as the host changes", () => {
  it("sends nothing when an older host takes over while the edit's image is read", async () => {
    const edit = openEdit({ keepsComments: true, asksToRevert: false });
    act(() => edit.editing().onKeepComments([TWO]));
    edit.type(WITH_ADDED_IMAGE);
    const started = Promise.withResolvers<void>();
    const bytes = Promise.withResolvers<Uint8Array>();
    imageRead.resolveDraftImageBytes.mockImplementation(() => {
      started.resolve();
      return bytes.promise;
    });

    edit.submit();
    await started.promise;
    edit.reconnectsToOlderHost();
    const refused = edit.nextHandOver();
    await act(async () => {
      bytes.resolve(new Uint8Array([137, 80, 78, 71]));
      await refused;
    });

    expect(edit.sentEdits()).toEqual([]);
    expectEditStillOpen(edit, WITH_ADDED_IMAGE);

    const accepted = edit.nextHandOver();
    await act(async () => {
      edit.submit();
      await accepted;
    });
    expect(edit.sentEdits()).toHaveLength(1);
  });

  it.each([
    {
      answer: "Revert",
      press: (edit: Edit) => edit.question().onRevert(true),
    },
    {
      answer: "Don't revert",
      press: (edit: Edit) => edit.question().onDontRevert(),
    },
  ])(
    "sends nothing when an older host takes over before $answer is answered",
    ({ press }) => {
      const edit = openEdit({ keepsComments: true, asksToRevert: true });
      act(() => edit.editing().onKeepComments([TWO]));
      edit.type(REWRITTEN);
      edit.submit();
      expect(edit.question().open).toBe(true);

      edit.reconnectsToOlderHost();
      act(() => press(edit));

      expect(edit.sentEdits()).toEqual([]);
      expect(edit.question().open).toBe(false);
      expectEditStillOpen(edit, REWRITTEN);

      edit.submit();
      act(() => press(edit));
      expect(edit.sentEdits()).toHaveLength(1);
    },
  );

  it.each([
    {
      path: "straight away",
      asksToRevert: false,
      answer: (_edit: Edit) => undefined,
    },
    {
      path: "through the revert question",
      asksToRevert: true,
      answer: (edit: Edit) => edit.question().onDontRevert(),
    },
  ])(
    "sends $path when Send was pressed beside the line about comments",
    ({ asksToRevert, answer }) => {
      const edit = openEdit({ keepsComments: false, asksToRevert });
      expect(edit.editing().losesComments).toBe(true);

      edit.submit();
      act(() => answer(edit));

      expect(edit.sentEdits()).toHaveLength(1);
    },
  );
});
