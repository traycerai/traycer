/**
 * The chat tile between the text a host sends ahead of a chat's first snapshot
 * and that snapshot: the text is there to be read while the host asks whether
 * the reader may open the chat, and what is typed below it stays. The files
 * `chat-tile-opening-text-*.test.tsx` hold the other cases.
 */
import "./chat-tile-queue-edit-stubs";
import "./chat-tile-opening-text-stubs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, screen, waitFor } from "@testing-library/react";
import { settleLegendList } from "@/components/chat/__tests__/legend-list-test-environment";
import { typeInto } from "@/components/chat/composer/__tests__/composer-editor-dom-support";
import {
  outsideRow,
  priya,
} from "@/components/courier/__tests__/courier-outside-folds-support";
import {
  mountedRow,
  scrollTop,
  skeletonOf,
  wheelTo,
} from "./chat-tile-focused-jump-scene";
import {
  answerAll,
  cleanUpPagedTileTest,
  connect,
  listRows,
  loadingState,
  NEWEST,
  placeholdersOnScreen,
  resetPagedTileTest,
  rowId,
  rowsOnScreen,
  streams,
} from "./chat-tile-paged-scene";
import { toastTitles } from "./chat-tile-queue-edit-harness";
import {
  TYPED,
  VIEWS,
  box,
  open,
  sendText,
  openOnText,
  sayNo,
  sayYes,
} from "./chat-tile-opening-text-scene";

function sendIsOff(): boolean {
  const button = screen.getByRole("button", { name: "Send" });
  return (
    button.hasAttribute("disabled") ||
    button.getAttribute("aria-disabled") === "true"
  );
}

/** What Send says of why it is off, or `null` where it has nothing to say. */
function sendSays(): string | null {
  return (
    document.querySelector('[data-send-off] [role="status"]')?.textContent ??
    null
  );
}

beforeEach(resetPagedTileTest);
afterEach(() => {
  vi.restoreAllMocks();
  cleanUpPagedTileTest();
});

it.each(["ordinary", "outside"])(
  "draws the %s Focused opening tail before the first index chunk",
  async (history) => {
    const { stream, chat } = await open(VIEWS[0], Promise.resolve());
    const outside = history === "outside";
    const messages = chat.messages.map((message, at) =>
      outside && (at === NEWEST - 1 || at === NEWEST - 2)
        ? outsideRow(priya(rowId(at), message.timestamp))
        : message,
    );
    const skeleton: typeof chat.skeleton = skeletonOf(messages).map(
      (entry) => ({ ...entry, focusedClass: "drawn" }),
    );
    const { onSkeletonChunk } = stream.callbacks;
    const chunks = vi.fn<typeof onSkeletonChunk>();
    sendText(
      {
        ...stream,
        callbacks: { ...stream.callbacks, onSkeletonChunk: chunks },
      },
      { ...chat, messages, skeleton },
    );
    await settleLegendList();
    expect(loadingState()).toBeNull();
    expect(rowsOnScreen()).toContain(rowId(NEWEST));
    expect(placeholdersOnScreen()).toBe(0);
    const newest = mountedRow(rowId(NEWEST));
    const line = screen.queryByTestId("outside-fold");
    if (outside) {
      expect(line).not.toBeNull();
      expect(line?.textContent).not.toContain("2 messages");
    }
    const top = scrollTop();
    const [chunk] = chunks.mock.calls[0];
    act(() => onSkeletonChunk(chunk));
    await settleLegendList();
    expect(mountedRow(rowId(NEWEST))).toBe(newest);
    expect(scrollTop()).toBe(top);
    if (outside) {
      expect(screen.getByTestId("outside-fold")).toBe(line);
      expect(line?.textContent).toContain("2 messages");
    }
  },
);

describe.each(VIEWS)(
  "a chat's text ahead of its first snapshot, $view on $on",
  (shown) => {
    it("is drawn at once, and stays as it is at the yes", async () => {
      const { stream, chat } = await openOnText(shown);
      const rows = rowsOnScreen();
      expect(rows).toContain(rowId(NEWEST));
      expect(placeholdersOnScreen()).toBe(0);
      const top = scrollTop();
      const newest = mountedRow(rowId(NEWEST));

      sayYes(stream, chat);

      expect(loadingState()).toBeNull();
      expect(rowsOnScreen()).toEqual(rows);
      expect(mountedRow(rowId(NEWEST))).toBe(newest);
      expect(scrollTop()).toBe(top);
      await answerAll(stream, chat);
      expect(rowsOnScreen()).toEqual(rows);
      expect(scrollTop()).toBe(top);
    });

    it("loads the rows further up for a reader who scrolls there, and moves nothing at the yes", async () => {
      const { stream, chat } = await openOnText(shown);
      const top = 5 * 90;
      await wheelTo(top);
      expect(placeholdersOnScreen()).toBeGreaterThan(0);
      await answerAll(stream, chat);
      expect(placeholdersOnScreen()).toBe(0);
      const rows = rowsOnScreen().toSorted();
      expect(rows).toContain(rowId(5));
      expect(scrollTop()).toBe(top);
      const read = mountedRow(rowId(5));

      sayYes(stream, chat);
      await answerAll(stream, chat);

      expect(rowsOnScreen().toSorted()).toEqual(rows);
      expect(mountedRow(rowId(5))).toBe(read);
      expect(scrollTop()).toBe(top);
    });

    it("keeps what is typed in the box meanwhile, and sends it only after the yes", async () => {
      const { stream, chat } = await openOnText(shown);
      const editor = box();
      expect(sendSays()).toBeNull();
      typeInto(editor, TYPED);
      expect(sendSays()).toBe("");
      typeInto(editor, "{Enter}");
      expect(sendSays()).toBe("Checking access…");
      expect(toastTitles()).toEqual([]);
      expect(sendIsOff()).toBe(true);
      expect(stream.sent).toEqual([]);

      sayYes(stream, chat);
      await answerAll(stream, chat);

      expect(box()).toBe(editor);
      expect(editor.textContent).toContain(TYPED);
      await waitFor(() => expect(sendIsOff()).toBe(false));
      expect(stream.sent.map((frame) => frame.kind)).not.toContain("send");
      fireEvent.click(screen.getByRole("button", { name: "Send" }));
      await waitFor(() =>
        expect(stream.sent.map((frame) => frame.kind)).toContain("send"),
      );
    });

    it("goes when the chat is refused, and what was typed comes back with the chat", async () => {
      const { stream, chat } = await openOnText(shown);
      typeInto(box(), TYPED);

      sayNo(stream);
      await settleLegendList();

      expect(listRows()).toBe(0);
      expect(screen.queryByTestId("composer-editor")).toBeNull();

      fireEvent.click(screen.getByRole("button", { name: /retry|try again/i }));
      await waitFor(() => expect(streams).toHaveLength(2));
      expect(listRows()).toBe(0);
      connect(streams[1]);
      sayYes(streams[1], chat);
      await answerAll(streams[1], chat);

      expect(rowsOnScreen()).toContain(rowId(NEWEST));
      expect(box().textContent).toContain(TYPED);
    });
  },
);
