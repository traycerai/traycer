import {
  bodySeam,
  BOT,
  doc,
  endDraftTileCase,
  EPIC,
  mountDraftTile,
  startDraftTileCase,
} from "@/components/epic-canvas/renderers/__tests__/chat-draft-tile-test-support";
import {
  act,
  fireEvent,
  renderHook,
  screen,
  within,
} from "@testing-library/react";
import { untilClockless } from "@/__tests__/until-clockless";
import { useKeptThreadStartMessage } from "@/stores/courier/thread-start-message-store";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ComposerPromptEditorHandle } from "@/components/chat/composer/composer-prompt-editor";
import { NATIVE_QUOTE_REQUEST_EVENT } from "@/components/chat/quote/use-native-quote-request";
import type { ThreadStartMessage } from "@traycer/protocol/host/epic/thread-starts";
import { changeChatDraft } from "@/stores/task-bots/chat-draft-store";

beforeEach(startDraftTileCase);
afterEach(endDraftTileCase);

const REGION = { name: "Message this thread starts from" };

function mountStartedOn(startMessage: ThreadStartMessage | null) {
  return mountDraftTile(
    async (created) => {
      await changeChatDraft(created, (current) => ({
        ...current,
        startMessage,
      }));
    },
    [],
    {},
  );
}

/** A stand-in for the stubbed box's editor, holding "typed already". */
function seatEditor(ready: boolean) {
  const setContent = vi.fn<ComposerPromptEditorHandle["setContent"]>();
  const editorRef = bodySeam.latestProps?.editorRef;
  if (editorRef === undefined) throw new Error("the box is not mounted");
  const editor: Pick<
    ComposerPromptEditorHandle,
    "isReady" | "getJSON" | "setContent"
  > = {
    isReady: () => ready,
    getJSON: () => doc("typed already"),
    setContent,
  };
  editorRef.current = editor as ComposerPromptEditorHandle;
  return setContent;
}

function showEditor(): void {
  act(() => {
    bodySeam.latestProps?.onEditorReady?.();
  });
}

function quoteAllOf(element: HTMLElement): void {
  window.getSelection()?.selectAllChildren(element);
  act(() => {
    window.dispatchEvent(new Event(NATIVE_QUOTE_REQUEST_EVENT));
  });
}

describe("the message a new thread starts from", () => {
  it("shows the bot's message as markdown over the box and quotes a selected part below what is typed", async () => {
    await mountStartedOn({
      from: "bot",
      text: "The **fix** is written.\n\nTests are running.",
    });
    const region = screen.getByRole("region", REGION);
    expect(within(region).getByText("fix").tagName).toBe("STRONG");
    const setContent = seatEditor(true);
    showEditor();

    quoteAllOf(within(region).getByText("Tests are running."));

    expect(setContent).toHaveBeenCalledExactlyOnceWith(
      {
        type: "doc",
        content: [
          ...(doc("typed already").content ?? []),
          {
            type: "blockquote",
            content: doc("Tests are running.").content,
          },
          { type: "paragraph" },
        ],
      },
      null,
    );
    expect(window.getSelection()?.rangeCount).toBe(0);
  });

  it("shows a person's message as they typed it, and quotes it", async () => {
    await mountStartedOn({ from: "person", text: "keep **this** as is" });
    const message = within(screen.getByRole("region", REGION)).getByText(
      "keep **this** as is",
    );
    const setContent = seatEditor(true);
    showEditor();

    quoteAllOf(message);

    expect(setContent).toHaveBeenCalledOnce();
  });

  it("offers no quote until the box has shown its editor", async () => {
    await mountStartedOn({ from: "person", text: "keep this" });
    const setContent = seatEditor(true);

    quoteAllOf(screen.getByText("keep this"));
    expect(setContent).not.toHaveBeenCalled();

    showEditor();
    quoteAllOf(screen.getByText("keep this"));
    expect(setContent).toHaveBeenCalledOnce();
  });

  it("keeps the selection while the box cannot take a quote", async () => {
    await mountStartedOn({ from: "person", text: "keep this" });
    const setContent = seatEditor(false);
    showEditor();

    quoteAllOf(screen.getByText("keep this"));

    expect(setContent).not.toHaveBeenCalled();
    expect(window.getSelection()?.toString()).toBe("keep this");
  });

  it("shows nothing over the box of a thread started on no message", async () => {
    await mountStartedOn(null);

    expect(screen.getByRole("button", { name: "Send" })).not.toBeNull();
    expect(screen.queryByRole("region", REGION)).toBeNull();
  });

  it("keeps it over the first message once sent, and for the thread that opens", async () => {
    const message = { from: "bot", text: "The deploy is green." } as const;
    const { draft } = await mountDraftTile(
      async (created) => {
        await changeChatDraft(created, (current) => ({
          ...current,
          content: doc("sent words"),
          thread: {
            botChatId: BOT,
            anchorMessageId: "anchor-block",
            anchorAt: 1,
          },
          startMessage: message,
        }));
      },
      [],
      { "epic.createChat": () => new Promise(() => undefined) },
    );

    fireEvent.click(screen.getByRole("button", { name: "Send" }));

    expect(screen.getByText("sent words")).toBeDefined();
    expect(screen.getByRole("region", REGION).textContent).toBe(message.text);
    const kept = renderHook(() =>
      useKeptThreadStartMessage(EPIC, draft.chatId),
    );
    await untilClockless(() => kept.result.current !== null);
    expect(kept.result.current).toEqual(message);
  });
});
