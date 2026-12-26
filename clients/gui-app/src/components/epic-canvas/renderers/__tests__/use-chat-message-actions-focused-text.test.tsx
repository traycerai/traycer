import { useReducer, type ReactNode } from "react";
import { act, renderHook } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import type { JsonContent } from "@traycer/protocol/common/registry";
import { personRecordCopy } from "@traycer/protocol/persistence/chat-transcript/focused-copies";
import { TabHostProvider } from "@/components/epic-canvas/tab-host-provider";
import { useChatMessageActions } from "@/components/epic-canvas/renderers/use-chat-message-actions";
import {
  chatTileUiReducer,
  createInitialChatTileUiState,
} from "@/components/epic-canvas/renderers/chat-tile-session-state";
import type { ChatActions } from "@/hooks/chats/use-chat-actions";
import {
  fakeChatActions,
  inputWith,
  rowFor,
  sentBy,
} from "./use-chat-message-actions-fixtures";

vi.mock("@/hooks/host/use-tab-host-client", () => ({
  useTabHostClient: () => null,
}));

function wrapper({ children }: { readonly children: ReactNode }): ReactNode {
  return <TabHostProvider hostId="host-1">{children}</TabHostProvider>;
}

/** Parts of a message no Focused row draws, or draws without all it holds. */
const WRITTEN: JsonContent = {
  type: "doc",
  content: [
    {
      type: "paragraph",
      attrs: { textAlign: "right" },
      content: [
        {
          type: "text",
          text: "see this",
          marks: [
            { type: "link", attrs: { href: "https://a.test", rel: "me" } },
          ],
        },
      ],
    },
    { type: "futureWidget", attrs: { note: "kept" } },
  ],
};

it("sends a message back as it was written when an edit from the Focused view changes nothing", () => {
  const stored = sentBy("me", "edited", 1);
  if (stored.role !== "user" || stored.message.kind !== "user") {
    throw new Error("Expected a person's message");
  }
  const written = {
    ...stored,
    message: { ...stored.message, content: WRITTEN },
  };
  const served = personRecordCopy(written);
  if (served === null) throw new Error("Expected the row Focused is served");
  const editUserMessage = vi.fn<ChatActions["editUserMessage"]>(() => null);
  const { result } = renderHook(
    () => {
      const [ui, dispatchUi] = useReducer(
        chatTileUiReducer,
        createInitialChatTileUiState(),
      );
      return useChatMessageActions({
        ...inputWith({
          messages: [served],
          chatActions: fakeChatActions(editUserMessage),
        }),
        dispatchUi,
        activeInlineEdit: ui.inlineEdit,
      });
    },
    { wrapper },
  );
  const userActions = () => {
    const actions = result.current.messageActionsFor({
      ...rowFor("edited"),
      structuredContent: served.message.content,
    });
    if (actions?.type !== "user") throw new Error("Expected user actions");
    return actions;
  };

  act(() => userActions().onEdit?.());
  act(() => userActions().editing?.onSubmit());

  expect(editUserMessage).toHaveBeenCalledTimes(1);
  expect(editUserMessage.mock.calls[0][0].content).toEqual(WRITTEN);
});
