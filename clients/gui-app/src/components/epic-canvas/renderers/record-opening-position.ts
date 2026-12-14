import {
  createContext,
  use,
  useLayoutEffect,
  useRef,
  type RefObject,
} from "react";
import type { Editor } from "@tiptap/core";
import { recordPosition, rememberPosition } from "./record-opening-resource";

export const RecordOpeningContext = createContext<{
  readonly key: string;
  readonly anchor: string;
  readonly live: boolean;
  readonly paint: () => void;
} | null>(null);

function visibleBlock(container: HTMLElement, blocks: HTMLCollection) {
  const top = container.getBoundingClientRect().top;
  let start = 0,
    end = blocks.length;
  while (start < end) {
    const mid = Math.floor((start + end) / 2);
    const block = blocks.item(mid);
    if (block && block.getBoundingClientRect().bottom <= top) start = mid + 1;
    else end = mid;
  }
  const first = blocks.item(start);
  return first
    ? { index: start, offset: top - first.getBoundingClientRect().top }
    : null;
}

export function rememberPreviewScroll(
  key: string,
  anchor: string,
  container: HTMLElement,
) {
  const match = anchor.match(/^([a-f0-9]{64})\/block:(\d+)$/u);
  const block = visibleBlock(container, container.children);
  if (!match || !block) return;
  rememberPosition(key, {
    anchor: match[1] + "/block:" + (Number(match[2]) + block.index),
    offset: block.offset,
  });
}

// Restore in the editor's first layout. A ProseMirror ordinal belongs to the
// shadow that named it. After a change the editor keeps its own native anchor.
export function useOpeningBlock(
  editor: Editor | null,
  root: RefObject<HTMLDivElement | null>,
) {
  const context = use(RecordOpeningContext);
  const applied = useRef<Editor | null>(null);
  useLayoutEffect(() => {
    const container = root.current;
    if (!editor || !context || !container || editor.isDestroyed) return;
    const { anchor, key, live, paint } = context;
    const revision = anchor.match(/^([a-f0-9]{64})\/block:\d+$/u)?.[1];
    const saved = recordPosition(key);
    if (applied.current !== editor) {
      applied.current = editor;
      if (revision && saved?.anchor.startsWith(revision + "/block:")) {
        const block = editor.view.dom.children.item(
          Number(saved.anchor.split(":")[1]),
        );
        const top = block
          ? container.scrollTop +
            block.getBoundingClientRect().top -
            container.getBoundingClientRect().top +
            saved.offset
          : 0;
        container.scrollTo({ top, behavior: "instant" });
      } else if (revision && saved)
        container.scrollTo({ top: 0, behavior: "instant" });
    }
    if (!live) paint();
    if (!revision) return;
    const scroll = () => {
      const first = visibleBlock(container, editor.view.dom.children);
      if (first)
        rememberPosition(key, {
          anchor: revision + "/block:" + first.index,
          offset: first.offset,
        });
    };
    const invalidate = () => container.removeEventListener("scroll", scroll);
    container.addEventListener("scroll", scroll);
    editor.on("update", invalidate);
    return () => {
      invalidate();
      editor.off("update", invalidate);
    };
  }, [editor, root, context]);
}
