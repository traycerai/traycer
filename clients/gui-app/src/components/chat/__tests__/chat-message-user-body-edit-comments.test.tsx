import { useState, type ReactNode } from "react";
import { cleanup, fireEvent, screen, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  editingUserActions,
  plainUserMessage,
  render,
  stubResizeObserver,
} from "@/components/chat/__tests__/chat-message-user-body-fixtures";
import type { ChatMessageUserActions } from "@/components/chat/chat-message";
import { UserMessageBody } from "@/components/chat/chat-message-user-body";
import { TooltipProvider } from "@/components/ui/tooltip";
import type { BrowserAnnotationRecord } from "@/lib/browser-view/annotation/browser-annotation-record";
import { installFreshIndexedDb } from "@/lib/composer/__tests__/fake-idb";
import {
  commentRecord,
  docWith,
  imageNode,
  paragraphOf,
} from "@/lib/composer/__tests__/edited-message-comment-fixtures";
import { beginMessageEdit } from "@/lib/composer/edited-message-comments";

const host = vi.hoisted(() => ({ name: null as string | null }));

vi.mock("@/hooks/host/use-tab-host-client", () => ({
  useTabHostClient: () => null,
}));

vi.mock("@/providers/use-runner-host", () => ({
  useRunnerHost: () => ({
    fileDrops: {
      resolveDroppedFilePaths: () => Promise.resolve([]),
      copyDroppedFilePaths: () => Promise.resolve([]),
      readNativeClipboardFilePaths: () => Promise.resolve([]),
    },
  }),
}));

vi.mock("@/components/chat/composer/picker/use-composer-picker-items", () => ({
  useComposerPickerItems: () => undefined,
}));

vi.mock("@/hooks/agent/use-host-reachability", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/hooks/agent/use-host-reachability")
  >()),
  useHostReachability: () => ({ status: "checking" }),
}));

vi.mock("@/components/epic-canvas/renderers/use-chat-tile-host-label", () => ({
  useChatTileHostLabel: () => host.name,
}));

const ONE = commentRecord("one", "a".repeat(64));
const TWO = commentRecord("two", "b".repeat(64));

const SENT = docWith(
  paragraphOf("Edit this message"),
  imageNode("own", "c".repeat(64)),
  imageNode("picture-one", "a".repeat(64)),
  imageNode("picture-two", "b".repeat(64)),
);

const onKeepComments =
  vi.fn<(kept: ReadonlyArray<BrowserAnnotationRecord>) => void>();

/** The edit box of a message with `records`, over the comments it keeps. */
function EditBox(props: {
  readonly records: ReadonlyArray<BrowserAnnotationRecord>;
  readonly losesComments: boolean;
}): ReactNode {
  const [begun] = useState(() => beginMessageEdit(SENT, props.records));
  const [kept, setKept] = useState(props.records);
  const [queryClient] = useState(() => new QueryClient());
  const actions = editingUserActions(begun.content);
  if (actions.editing === null) throw new Error("expected an edit");
  const editing: ChatMessageUserActions = {
    ...actions,
    editing: {
      ...actions.editing,
      comments:
        begun.comments === null ? null : { ...begun.comments, kept: [...kept] },
      losesComments: props.losesComments,
      onKeepComments: (next) => {
        onKeepComments(next);
        setKept(next);
      },
    },
  };
  return (
    <QueryClientProvider client={queryClient}>
      <TooltipProvider>
        <UserMessageBody
          actions={editing}
          message={{
            ...plainUserMessage("Edit this message"),
            structuredContent: SENT,
            browserAnnotations: [...props.records],
          }}
        />
      </TooltipProvider>
    </QueryClientProvider>
  );
}

beforeEach(() => {
  stubResizeObserver();
  installFreshIndexedDb();
  onKeepComments.mockClear();
  host.name = null;
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("the edit box of a message with comments", () => {
  it("shows one comment's card above the text, and Remove takes it off", () => {
    render(<EditBox records={[ONE]} losesComments={false} />);
    const card = screen.getByTestId("browser-annotation-card");

    expect(
      card.compareDocumentPosition(screen.getByRole("textbox")) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).not.toBe(0);
    fireEvent.click(
      within(card).getByRole("button", { name: "Remove annotation" }),
    );

    expect(onKeepComments.mock.calls).toEqual([[[]]]);
    expect(screen.queryByTestId("browser-annotation-card")).toBeNull();
  });

  it("shows one card for several, whose list takes one off and brings it back", () => {
    render(<EditBox records={[ONE, TWO]} losesComments={false} />);
    expect(screen.queryByTestId("browser-annotation-card")).toBeNull();
    const group = screen.getByRole("button", { name: /2 comments/ });
    expect(group.textContent).toContain("View");
    expect(group.textContent).not.toContain("Edit");

    fireEvent.click(group);
    const [first] = screen.getAllByRole("button", {
      name: "Remove annotation",
    });
    fireEvent.click(first);

    expect(onKeepComments.mock.calls).toEqual([[[TWO]]]);
    expect(
      screen.getAllByRole("button", { name: "Remove annotation" }),
    ).toHaveLength(1);

    fireEvent.click(screen.getByRole("button", { name: "Undo" }));

    expect(onKeepComments.mock.calls).toEqual([[[TWO]], [[ONE, TWO]]]);
    expect(
      screen.getAllByRole("button", { name: "Remove annotation" }),
    ).toHaveLength(2);
  });

  it("has the person's own image among the image chips, and no comment's picture", () => {
    render(<EditBox records={[ONE, TWO]} losesComments={false} />);

    expect(
      screen
        .getAllByRole("button", { name: /^Remove Image#/ })
        .map((button) => button.getAttribute("aria-label")),
    ).toEqual(["Remove Image#1: own.png"]);
  });

  it.each([
    { name: "Study PC", on: "Study PC" },
    { name: null, on: "the chat's computer" },
  ])(
    "says that sending removes the comments, to be kept by updating $on",
    ({ name, on }) => {
      host.name = name;

      render(<EditBox records={[]} losesComments />);

      expect(
        screen.getByText(
          `Sending this removes the comments. To keep them, update Traycer on ${on}.`,
        ),
      ).toBeTruthy();
    },
  );

  it("says nothing of it where the comments are kept", () => {
    render(<EditBox records={[ONE]} losesComments={false} />);

    expect(screen.queryByText(/Sending this removes the comments/)).toBeNull();
  });
});
