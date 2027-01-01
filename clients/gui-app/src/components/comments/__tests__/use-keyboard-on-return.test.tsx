// The keyboard a comment's box takes back a frame after its reader returns.
import { act, cleanup, fireEvent, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { useKeyboardOnReturn } from "@/components/comments/use-keyboard-on-return";
import {
  clearCommentEditorRegistryForTests,
  requestCommentThreadAnchorReveal,
} from "@/lib/comments/comment-editor-registry";
import {
  activateTile,
  leaveEveryTile,
} from "@/stores/tile-find/test-support/activate-tile";

afterEach(() => {
  cleanup();
  leaveEveryTile();
  clearCommentEditorRegistryForTests();
  vi.useRealTimers();
  document.body.replaceChildren();
});

describe("a comment's box as its reader comes back to its tile", () => {
  it.each([
    { since: "nothing", run: () => undefined, taken: 1 },
    // A press on it that brings the reader back moves the keyboard there only
    // once the box has asked.
    {
      since: "a field of the same tile focused",
      run: () =>
        document
          .querySelector<HTMLElement>("[data-tile-instance-id] input")
          ?.focus(),
      taken: 0,
    },
    // Focusing the box then would choose its pane for the reader.
    {
      since: "a thread opened in the other pane",
      run: () =>
        requestCommentThreadAnchorReveal(
          {
            epicId: "epic-1",
            artifactId: "canvas-1",
            viewTabId: "tab-1",
            tileInstanceId: "tile-2",
          },
          "thread-a",
        ),
      taken: 0,
    },
  ])(
    "takes the keyboard $taken times in the frame after, with $since in between",
    ({ run: readerDoes, taken }) => {
      vi.useFakeTimers();
      const box = document.createElement("div");
      const field = document.createElement("input");
      box.append(field);
      const tile = document.createElement("div");
      tile.dataset.tileInstanceId = "tile-1";
      tile.append(document.createElement("input"));
      document.body.append(box, tile);
      const focus = vi.fn();
      activateTile("tile-1", "canvas-1");
      renderHook(() =>
        useKeyboardOnReturn({
          boxRef: { current: box },
          draft: { tileId: "tile-1", commentCardId: undefined },
          docked: false,
          focus,
          rememberSelection: vi.fn(),
        }),
      );
      // The keyboard is in the box as a key leads the reader to the other pane.
      act(() => field.focus());
      fireEvent.keyDown(field);
      act(() => {
        field.blur();
        activateTile("tile-2", "canvas-1");
      });

      act(() => activateTile("tile-1", "canvas-1"));
      act(readerDoes);
      act(() => {
        vi.advanceTimersByTime(100);
      });

      expect(focus).toHaveBeenCalledTimes(taken);
    },
  );
});
