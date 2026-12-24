import {
  useCallback,
  useState,
  useSyncExternalStore,
  type RefCallback,
} from "react";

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
 * Whether the editor inside the frame holds more than its capped box shows,
 * and which vertical edges currently have hidden scroll content. Asked through
 * the FRAME, which is the element the shell owns; the editor itself arrives as
 * a slot, and may arrive LATE - the prompt editor renders nothing until its
 * deferred TipTap instance exists - so the frame is watched for the editor
 * appearing or being replaced, and the size + passive scroll observers follow
 * whichever editor is current. Encoding all three booleans into one primitive
 * bitmask lets `useSyncExternalStore` skip re-renders while scrolling inside
 * the middle of a long draft.
 */
export function useComposerEditorOverflow(enabled: boolean): {
  readonly ref: RefCallback<HTMLDivElement>;
  readonly overflows: boolean;
  readonly scrollFade: ComposerScrollFade;
} {
  const [frame, setFrame] = useState<HTMLDivElement | null>(null);
  const ref = useCallback((nextFrame: HTMLDivElement | null) => {
    setFrame((current) => (current === nextFrame ? current : nextFrame));
  }, []);

  const subscribe = useCallback(
    (onStoreChange: () => void) => {
      if (!enabled || frame === null) return () => {};
      const resize = new ResizeObserver(onStoreChange);
      let observed: HTMLElement | null = null;
      const track = (): void => {
        const editor = editorIn(frame);
        if (editor !== observed) {
          if (observed !== null) {
            resize.unobserve(observed);
            observed.removeEventListener("scroll", onStoreChange);
          }
          if (editor !== null) {
            resize.observe(editor);
            editor.addEventListener("scroll", onStoreChange, { passive: true });
          }
          observed = editor;
        }
        onStoreChange();
      };
      const mutation = new MutationObserver(track);
      mutation.observe(frame, {
        childList: true,
        subtree: true,
        characterData: true,
      });
      track();
      return () => {
        mutation.disconnect();
        resize.disconnect();
        if (observed !== null) {
          observed.removeEventListener("scroll", onStoreChange);
        }
      };
    },
    [enabled, frame],
  );
  const getSnapshot = useCallback(
    () => (enabled ? readOverflowMask(editorIn(frame)) : 0),
    [enabled, frame],
  );
  const getServerSnapshot = useCallback(() => 0, []);
  const mask = useSyncExternalStore(subscribe, getSnapshot, getServerSnapshot);

  return {
    ref,
    overflows: (mask & BIT_OVERFLOWS) !== 0,
    scrollFade: scrollFadeFromMask(mask),
  };
}
