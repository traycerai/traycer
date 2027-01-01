import { useReducer, type ReactNode } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { JsonContent } from "@traycer/protocol/common/registry";

import { ChatExpansionTestProviders } from "@/components/chat/__tests__/chat-expansion-test-providers";
import { UserMessageBody } from "@/components/chat/chat-message-user-body";
import {
  chatTileUiReducer,
  createInitialChatTileUiState,
} from "@/components/epic-canvas/renderers/chat-tile-session-state";
import { useChatMessageActions } from "@/components/epic-canvas/renderers/use-chat-message-actions";
import { TabHostProvider } from "@/components/epic-canvas/tab-host-provider";
import { TooltipProvider } from "@/components/ui/tooltip";
import type { HostReachability } from "@/hooks/agent/use-host-reachability";
import type { ChatActions } from "@/hooks/chats/use-chat-actions";
import type { BrowserAnnotationRecord } from "@/lib/browser-view/annotation/browser-annotation-record";
import { CANVAS_COMMENT } from "@/lib/comments/__tests__/attached-comment-test-support";
import type { ChatMessage } from "@/stores/composer/chat-store";
import {
  fakeChatActions,
  inputWith,
  rowFor,
} from "./use-chat-message-actions-fixtures";

vi.mock("@/hooks/host/use-tab-host-client", () => ({
  useTabHostClient: () => null,
}));
vi.mock("@/hooks/composer/use-workspace-mention-roots", () => ({
  useWorkspaceMentionRoots: () => [],
}));
vi.mock("@/hooks/composer/use-typed-paths-reach", () => ({
  useTypedPathsReach: () => () => false,
}));
vi.mock("@/hooks/ui/use-mobile-viewport", () => ({
  useIsMobileViewport: () => false,
}));
vi.mock("@/providers/use-runner-host", () => ({
  useRunnerHost: () => ({
    fileDrops: {
      resolveDroppedFilePaths: () => Promise.resolve([]),
      copyDroppedFilePaths: (paths: string[]) => Promise.resolve(paths),
      readNativeClipboardFilePaths: () => Promise.resolve([]),
    },
  }),
}));
vi.mock("@/components/chat/composer/picker/use-composer-picker-items", () => ({
  useComposerPickerItems: () => undefined,
}));

const host = vi.hoisted(() => ({ name: null as string | null }));
vi.mock("@/hooks/agent/use-host-reachability", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/hooks/agent/use-host-reachability")
  >()),
  useHostReachability: (): HostReachability => ({
    status: host.name === null ? "checking" : "reachable",
    hostLabel: host.name ?? "",
    unavailability: null,
    basis: "directory",
    hostKind: "local",
  }),
}));

afterEach(() => {
  cleanup();
  host.name = null;
});

const COMMENTS: ReadonlyArray<BrowserAnnotationRecord> = [1, 2].map(
  (number) => ({
    ...CANVAS_COMMENT,
    annotationId: `comment-${String(number)}`,
    comment: `Note ${String(number)}`,
    imageHash: String(number).repeat(64),
  }),
);

function picture(hash: string): JsonContent {
  return {
    type: "imageAttachment",
    attrs: {
      id: `picture-${hash[0]}`,
      fileName: `${hash[0]}.png`,
      mimeType: "image/png",
      size: 9,
      byHashEligible: true,
      hash,
    },
  };
}

const COMMENT_PICTURES = COMMENTS.map(({ imageHash }) =>
  picture(imageHash ?? ""),
);
const WORDS: ReadonlyArray<JsonContent> = [
  { type: "paragraph", content: [{ type: "text", text: "hi" }] },
];

function sentMessage(words: ReadonlyArray<JsonContent>): ChatMessage {
  return {
    ...rowFor("mine-after"),
    structuredContent: {
      type: "doc",
      content: [...words, ...COMMENT_PICTURES],
    },
    browserAnnotations: COMMENTS,
  };
}

const queryClient = new QueryClient();

/** The sent message as the chat draws it, over the tile's own edit state. */
function openEdit(input: {
  readonly message: ChatMessage;
  readonly supported: () => boolean;
}) {
  const editUserMessage = vi.fn<ChatActions["editUserMessage"]>(() => null);
  function Message(): ReactNode {
    const [ui, dispatchUi] = useReducer(
      chatTileUiReducer,
      createInitialChatTileUiState(),
    );
    const { messageActionsFor } = useChatMessageActions(
      inputWith({
        dispatchUi,
        activeInlineEdit: ui.inlineEdit,
        chatActions: fakeChatActions(editUserMessage),
        getEditCommentsSupported: input.supported,
      }),
    );
    const actions = messageActionsFor(input.message);
    if (actions?.type !== "user") throw new Error("Expected user actions");
    return (
      <>
        <button type="button" onClick={() => actions.onEdit?.()}>
          Start edit
        </button>
        <UserMessageBody message={input.message} actions={actions} />
      </>
    );
  }
  render(
    <QueryClientProvider client={queryClient}>
      <ChatExpansionTestProviders tileInstanceId="edit-keeps-comments">
        <TabHostProvider hostId="host-1">
          <TooltipProvider>
            <Message />
          </TooltipProvider>
        </TabHostProvider>
      </ChatExpansionTestProviders>
    </QueryClientProvider>,
  );
  fireEvent.click(screen.getByRole("button", { name: "Start edit" }));
  return {
    sent: () => {
      fireEvent.click(screen.getByRole("button", { name: "Send edit" }));
      return editUserMessage.mock.lastCall?.[0] ?? null;
    },
  };
}

function openList(): HTMLElement {
  fireEvent.click(screen.getByRole("button", { name: /2 comments on/ }));
  return screen.getByRole("group", { name: "Attachments" });
}

it("keeps a message's comments as one card, and sends them with their pictures", () => {
  const edit = openEdit({
    message: sentMessage(WORDS),
    supported: () => true,
  });

  expect(screen.getByRole("button", { name: /2 comments on/ })).toBeTruthy();
  expect(screen.queryByRole("button", { name: /^Open Image#/ })).toBeNull();

  expect(edit.sent()).toMatchObject({
    keptAnnotationIds: ["comment-1", "comment-2"],
    content: { type: "doc", content: [...WORDS, ...COMMENT_PICTURES] },
  });
});

it("leaves out a comment taken off the edit, with its picture", () => {
  const edit = openEdit({
    message: sentMessage(WORDS),
    supported: () => true,
  });
  const list = openList();

  fireEvent.click(
    within(list).getAllByRole("button", { name: "Remove annotation" })[0],
  );
  expect(within(list).queryByText("Note 1")).toBeNull();

  expect(edit.sent()).toMatchObject({
    keptAnnotationIds: ["comment-2"],
    content: { type: "doc", content: [...WORDS, COMMENT_PICTURES[1]] },
  });
});

it("keeps an attached image with the same bytes as a removed comment's picture", () => {
  const attached = picture("1".repeat(64));
  const edit = openEdit({
    message: sentMessage([...WORDS, attached]),
    supported: () => true,
  });
  expect(screen.getAllByRole("button", { name: /^Open Image#/ })).toHaveLength(
    1,
  );

  fireEvent.click(
    within(openList()).getAllByRole("button", { name: "Remove annotation" })[0],
  );

  expect(edit.sent()).toMatchObject({
    keptAnnotationIds: ["comment-2"],
    content: {
      type: "doc",
      content: [...WORDS, attached, COMMENT_PICTURES[1]],
    },
  });
});

it("puts a removed comment back in its place", () => {
  const edit = openEdit({
    message: sentMessage(WORDS),
    supported: () => true,
  });
  const list = openList();

  fireEvent.click(
    within(list).getAllByRole("button", { name: "Remove annotation" })[0],
  );
  fireEvent.click(within(list).getByRole("button", { name: "Undo" }));

  expect(edit.sent()?.keptAnnotationIds).toEqual(["comment-1", "comment-2"]);
});

it("sends an edit that holds only comments, and nothing once they are gone", () => {
  const edit = openEdit({
    message: sentMessage([{ type: "paragraph" }]),
    supported: () => true,
  });
  const send = screen.getByRole("button", { name: "Send edit" });
  expect(send).toHaveProperty("disabled", false);

  fireEvent.click(
    within(openList()).getByRole("button", { name: "Remove all" }),
  );

  expect(send).toHaveProperty("disabled", true);
  expect(edit.sent()).toBeNull();
});

it("edits as before on a host that keeps no comments", () => {
  const edit = openEdit({
    message: sentMessage(WORDS),
    supported: () => false,
  });

  expect(screen.queryByRole("button", { name: /comments on/ })).toBeNull();
  expect(screen.getAllByRole("button", { name: /^Open Image#/ })).toHaveLength(
    2,
  );
  expect(edit.sent()?.keptAnnotationIds).toBeNull();
});

const LOSES_COMMENTS = /^Sending this removes the comments\./;

it.each([
  { name: "Study PC", on: "Study PC" },
  { name: null, on: "the chat's computer" },
])(
  "says that the comments go unless Traycer is updated on $on",
  ({ name, on }) => {
    host.name = name;

    openEdit({ message: sentMessage(WORDS), supported: () => false });

    expect(screen.getByText(LOSES_COMMENTS).textContent).toBe(
      `Sending this removes the comments. To keep them, update Traycer on ${on}.`,
    );
  },
);

it.each([
  {
    edited: "a message whose comments stay",
    supported: true,
    comments: COMMENTS,
  },
  { edited: "a message without comments", supported: false, comments: [] },
])("says nothing of it for $edited", ({ supported, comments }) => {
  openEdit({
    message: { ...sentMessage(WORDS), browserAnnotations: comments },
    supported: () => supported,
  });

  expect(screen.getByRole("button", { name: "Send edit" })).toBeTruthy();
  expect(screen.queryByText(LOSES_COMMENTS)).toBeNull();
});

it("holds the edit when the host stops keeping comments before it is sent", () => {
  let supported = true;
  const edit = openEdit({
    message: sentMessage(WORDS),
    supported: () => supported,
  });

  supported = false;

  expect(edit.sent()).toBeNull();
  expect(screen.getByRole("button", { name: /2 comments on/ })).toBeTruthy();
});
