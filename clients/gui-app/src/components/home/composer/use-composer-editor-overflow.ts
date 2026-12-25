import { useCallback, useState, type RefCallback } from "react";
import { flushSync } from "react-dom";

const EDITOR_SELECTOR = "[data-composer-editor]";
const OVERFLOW_TOLERANCE_PX = 1;
const SCROLL_FADE_THRESHOLD_PX = 4;

const BIT_OVERFLOWS = 1;
const BIT_CAN_SCROLL_UP = 2;
const BIT_CAN_SCROLL_DOWN = 4;

export type ComposerScrollFade = "none" | "top" | "bottom" | "both";

function editorIn(frame: HTMLDivElement | null): HTMLElement | null {
  return frame === null
    ? null
    : frame.querySelector<HTMLElement>(EDITOR_SELECTOR);
}

function readOverflowMask(editor: HTMLElement | null): number {
  if (editor === null) return 0;
  const overflows =
    editor.scrollHeight > editor.clientHeight + OVERFLOW_TOLERANCE_PX;
  if (!overflows) return 0;
  let mask = BIT_OVERFLOWS;
  if (editor.scrollTop > SCROLL_FADE_THRESHOLD_PX) {
    mask |= BIT_CAN_SCROLL_UP;
  }
  const remaining =
    editor.scrollHeight - editor.clientHeight - editor.scrollTop;
  if (remaining > SCROLL_FADE_THRESHOLD_PX) {
    mask |= BIT_CAN_SCROLL_DOWN;
  }
  return mask;
}

function scrollFadeFromMask(mask: number): ComposerScrollFade {
  const up = (mask & BIT_CAN_SCROLL_UP) !== 0;
  const down = (mask & BIT_CAN_SCROLL_DOWN) !== 0;
  if (up && down) return "both";
  if (up) return "top";
  if (down) return "bottom";
  return "none";
}

/**
 * Whether the editor inside the frame holds more than its capped box shows, and
 * which vertical edges currently have hidden scroll content. Asked through the
 * FRAME, which is the element the shell owns; the editor itself arrives as a
 * slot, and may arrive LATE - the prompt editor renders nothing until its
 * deferred TipTap instance exists - so the frame is watched for the editor
 * appearing or being replaced, and the size + passive scroll observers follow
 * whichever editor is current and every block of the draft in it: at its height
 * cap the editor keeps its size, while a new font can wrap one paragraph of the
 * draft and no other. Mask reads happen only in commit/observer callbacks,
 * never during render, so unrelated renders force no synchronous layout.
 * Encoding all three booleans into one primitive bitmask lets React bail out
 * while scrolling inside the middle of a long draft.
 */
export function useComposerEditorOverflow(enabled: boolean): {
  readonly ref: RefCallback<HTMLDivElement>;
  readonly overflows: boolean;
  readonly scrollFade: ComposerScrollFade;
} {
  const [mask, setMask] = useState(0);
  // Attached and measured as React commits the frame, so the first paint has
  // its fade.
  const ref = useCallback(
    (frame: HTMLDivElement | null) => {
      if (!enabled || frame === null) return undefined;
      let observedEditor: HTMLElement | null = null;
      let observedBlocks: ReadonlySet<Element> = new Set();
      let shown = 0;
      let live = true;
      // These callbacks run outside a React event, where a plain set draws in
      // a later task: the frame with the new text would still show the old
      // fade.
      const publish = (): void => {
        const next = readOverflowMask(observedEditor);
        if (next === shown) return;
        shown = next;
        flushSync(() => setMask(next));
      };
      const resize = new ResizeObserver(publish);
      resize.observe(frame);
      const trackBlocks = (): void => {
        const blocks = new Set<Element>(observedEditor?.children ?? []);
        for (const block of observedBlocks) {
          if (!blocks.has(block)) resize.unobserve(block);
        }
        for (const block of blocks) {
          if (!observedBlocks.has(block)) resize.observe(block);
        }
        observedBlocks = blocks;
      };
      const trackEditor = (): void => {
        const editor = editorIn(frame);
        if (editor === observedEditor) return;
        if (observedEditor !== null) {
          resize.unobserve(observedEditor);
          observedEditor.removeEventListener("scroll", publish);
        }
        if (editor !== null) {
          resize.observe(editor);
          editor.addEventListener("scroll", publish, { passive: true });
        }
        observedEditor = editor;
        trackBlocks();
      };
      const mutation = new MutationObserver((records) => {
        trackEditor();
        if (
          records.some(
            (record) =>
              record.type === "childList" && record.target === observedEditor,
          )
        ) {
          trackBlocks();
        }
        // The editor's own observer reads the key that was typed. It is told
        // after this one if the editor was made later than the frame, and a
        // draw must not come between the page and the editor's document.
        queueMicrotask(() => {
          if (live) publish();
        });
      });
      mutation.observe(frame, {
        childList: true,
        subtree: true,
        characterData: true,
      });
      // Not every document has a font set (a test's DOM, an old web view);
      // frame.ownerDocument also follows secondary windows.
      const doc = frame.ownerDocument;
      const fonts = "fonts" in doc ? doc.fonts : null;
      if (fonts !== null) fonts.addEventListener("loadingdone", publish);
      trackEditor();
      shown = readOverflowMask(observedEditor);
      setMask(shown);
      return () => {
        live = false;
        mutation.disconnect();
        resize.disconnect();
        if (observedEditor !== null) {
          observedEditor.removeEventListener("scroll", publish);
        }
        if (fonts !== null) fonts.removeEventListener("loadingdone", publish);
      };
    },
    [enabled],
  );

  const activeMask = enabled ? mask : 0;
  return {
    ref,
    overflows: (activeMask & BIT_OVERFLOWS) !== 0,
    scrollFade: scrollFadeFromMask(activeMask),
  };
}
