import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { JsonContent } from "@traycer/protocol/common/registry";
import { UserMessageBody } from "@/components/chat/chat-message-user-body";
import { ChatExpansionTestProviders } from "@/components/chat/__tests__/chat-expansion-test-providers";
import { makeMessageAt } from "@/components/chat/__tests__/chat-message-fixtures";
import { TabHostProvider } from "@/components/epic-canvas/tab-host-provider";
import { CourierSkinContext } from "@/components/courier/courier-skin-context";
import { TooltipProvider } from "@/components/ui/tooltip";
import type {
  ChatMessageEditing,
  ChatMessageUserActions,
} from "@/components/chat/chat-message";
import type { ChatMessage } from "@/stores/composer/chat-store";
import { buildSubmittedChatJSONContent } from "@/lib/composer/tiptap-json-content";
import { withCourierReplyTarget } from "@/components/courier/courier-reply-quote";

vi.mock("@/hooks/host/use-tab-host-client", () => ({
  useTabHostClient: () => null,
}));
vi.mock("@/hooks/composer/use-workspace-mention-roots", () => ({
  useWorkspaceMentionRoots: () => [],
}));
vi.mock("@/hooks/composer/use-typed-paths-reach", () => ({
  useTypedPathsReach: () => () => false,
}));
const viewport = vi.hoisted(() => ({ mobile: false }));
vi.mock("@/hooks/ui/use-mobile-viewport", () => ({
  useIsMobileViewport: () => viewport.mobile,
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

const quote: JsonContent = {
  type: "blockquote",
  attrs: { courierReplyTo: { kind: "block", blockId: "gone" } },
  content: [
    {
      type: "paragraph",
      content: [
        { type: "text", text: "Release bot", marks: [{ type: "bold" }] },
      ],
    },
    { type: "paragraph", content: [{ type: "text", text: "**First line**" }] },
    { type: "paragraph", content: [{ type: "text", text: "Second line" }] },
  ],
};
const own: JsonContent = {
  type: "paragraph",
  content: [{ type: "text", text: "My reply" }],
};
const full: JsonContent = { type: "doc", content: [quote, own] };
const hostId = "reply-edit-test-host";
afterEach(() => {
  cleanup();
  viewport.mobile = false;
});

function Harness(props: {
  content?: JsonContent;
  skin?: boolean;
  onCancel?: () => void;
  onSnapshot?: (next: JsonContent) => void;
}) {
  const [current, setCurrent] = useState(props.content ?? full);
  const onSnapshot = vi.fn((next: JsonContent) => {
    setCurrent(next);
    props.onSnapshot?.(next);
  });
  const editing: ChatMessageEditing = {
    isActive: true,
    initialContent: props.content ?? full,
    currentContent: current,
    pending: false,
    canSubmit: true,
    slashProviderId: "claude",
    slashProfileId: null,
    mentionRoots: [],
    fallbackToGlobalMentionRoots: true,
    currentEpicId: "epic-1",
    currentChatId: "chat-1",
    clearsLaterMessages: false,
    comments: null,
    losesComments: false,
    onKeepComments: () => undefined,
    onSnapshot,
    onSubmit: vi.fn(),
    onCancel: props.onCancel ?? vi.fn(),
  };
  const actions: ChatMessageUserActions = {
    type: "user",
    deliveryPhase: null,
    enabled: true,
    confirmingDelete: false,
    editing,
    onEdit: vi.fn(),
    onDeleteRequest: vi.fn(),
    onDeleteConfirm: vi.fn(),
    onDeleteCancel: vi.fn(),
  };
  const message: ChatMessage = {
    ...makeMessageAt(1, "user", 1),
    content: "My reply",
    structuredContent: props.content ?? full,
    persistentMessageId: "record-1",
    senderLabel: "You",
  };
  const body = <UserMessageBody message={message} actions={actions} />;
  return (
    <ChatExpansionTestProviders tileInstanceId="reply-edit-test">
      <TabHostProvider hostId={hostId}>
        <TooltipProvider>
          {props.skin ? (
            <CourierSkinContext value>{body}</CourierSkinContext>
          ) : (
            body
          )}
        </TooltipProvider>
      </TabHostProvider>
    </ChatExpansionTestProviders>
  );
}

function editor(): HTMLElement {
  return document.querySelector('[contenteditable="true"]') as HTMLElement;
}
describe("editing a reply", () => {
  it("shows a plain text quote card and only own words in the bot editor", () => {
    render(<Harness skin />);
    expect(screen.getByTestId("reply-quote-edit-card").textContent).toContain(
      "First line",
    );
    expect(
      screen.getByTestId("reply-quote-edit-card").textContent,
    ).not.toContain("**");
    expect(editor().textContent).toContain("My reply");
    expect(editor().textContent).not.toContain("Release bot");
    expect(editor().textContent).not.toContain("First line");
    expect(editor().textContent).not.toContain("Second line");
  });
  it("keeps the card outside focusable controls", () => {
    render(<Harness skin />);
    const card = screen.getByTestId("reply-quote-edit-card");
    expect(
      card.querySelector(
        "button, a, input, [tabindex], [contenteditable='true']",
      ),
    ).toBeNull();
  });
  it.each([
    { view: "Courier", skin: true },
    { view: "Detailed", skin: false },
  ])(
    "keeps the exact stored quote on every $view edit snapshot",
    async ({ skin }) => {
      const received = vi.fn<(next: JsonContent) => void>();
      render(<Harness skin={skin} onSnapshot={received} />);
      if (!skin)
        expect(screen.getByTestId("reply-quote-edit-card")).toBeTruthy();
      await userEvent.clear(editor());
      await userEvent.type(editor(), "Changed");
      const content = received.mock.calls.at(-1)?.[0];
      if (content === undefined)
        throw new Error("the editor did not send a snapshot");
      expect(JSON.stringify(content.content?.[0])).toBe(JSON.stringify(quote));
      expect(JSON.stringify(content.content?.slice(1))).toContain("Changed");
      const submitted = buildSubmittedChatJSONContent(content, null);
      const restored = withCourierReplyTarget(full, submitted);
      expect(JSON.stringify(restored.content?.[0])).toBe(JSON.stringify(quote));
    },
  );
  it("enables send only when own text is submittable", async () => {
    render(<Harness skin />);
    const send = screen.getByRole("button", { name: "Send edit" });
    expect(send.hasAttribute("disabled")).toBe(false);
    await userEvent.clear(editor());
    expect(send.hasAttribute("disabled")).toBe(true);
    await userEvent.type(editor(), "More text");
    expect(send.hasAttribute("disabled")).toBe(false);
  });
  it("edits a plain message without a quote card", () => {
    render(
      <Harness
        skin
        content={{
          type: "doc",
          content: [
            { type: "paragraph", content: [{ type: "text", text: "Plain" }] },
          ],
        }}
      />,
    );
    expect(screen.queryByTestId("reply-quote-edit-card")).toBeNull();
    expect(editor().textContent).toContain("Plain");
  });
  it("leaves an unmarked leading quote editable", () => {
    render(
      <Harness
        skin
        content={{
          type: "doc",
          content: [{ ...quote, attrs: undefined }, own],
        }}
      />,
    );
    expect(screen.queryByTestId("reply-quote-edit-card")).toBeNull();
    expect(editor().textContent).toContain("Release bot");
  });
  it("shows person replies and stored quotes with missing targets", () => {
    const personQuote = {
      ...quote,
      attrs: { courierReplyTo: { kind: "message", messageId: "missing" } },
      content: [
        {
          type: "paragraph",
          content: [{ type: "text", text: "You", marks: [{ type: "bold" }] }],
        },
        ...(quote.content ?? []).slice(1),
      ],
    };
    render(
      <Harness skin content={{ type: "doc", content: [personQuote, own] }} />,
    );
    expect(screen.getByTestId("reply-quote-edit-card").textContent).toContain(
      "You",
    );
  });
  it("shows the card in detailed view", () => {
    render(<Harness />);
    expect(screen.getByTestId("reply-quote-edit-card")).toBeTruthy();
    expect(editor().textContent).toContain("My reply");
  });
  it("shows the card in the phone courier editor", () => {
    viewport.mobile = true;
    render(<Harness skin />);
    expect(screen.getByTestId("reply-quote-edit-card")).toBeTruthy();
    expect(
      document.querySelector("[data-courier-user-message-editor]"),
    ).not.toBeNull();
  });
  it("cancels on Escape and Cancel without losing the quote in snapshots", async () => {
    const cancel = vi.fn();
    const received = vi.fn<(next: JsonContent) => void>();
    render(<Harness skin onCancel={cancel} onSnapshot={received} />);
    await userEvent.clear(editor());
    expect(received.mock.calls.length).toBeGreaterThan(0);
    expect(
      received.mock.calls.every(
        ([content]) =>
          JSON.stringify(content.content?.[0]) === JSON.stringify(quote),
      ),
    ).toBe(true);
    fireEvent.keyDown(editor(), { key: "Escape" });
    expect(cancel).toHaveBeenCalled();
    expect(
      received.mock.calls.every(
        ([content]) =>
          JSON.stringify(content.content?.[0]) === JSON.stringify(quote),
      ),
    ).toBe(true);
    cancel.mockClear();
    await userEvent.click(screen.getByText("Cancel"));
    expect(cancel).toHaveBeenCalled();
    expect(
      received.mock.calls.every(
        ([content]) =>
          JSON.stringify(content.content?.[0]) === JSON.stringify(quote),
      ),
    ).toBe(true);
  });
});
