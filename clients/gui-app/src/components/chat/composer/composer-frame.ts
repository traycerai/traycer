import type { ChatLowerSurfaceTopSpacing } from "@/components/chat/chat-pinned-stack";
import type { ComposerTopJoin } from "@/components/home/composer/composer-top-join-context";
import { PHONE_COMPOSER_EDITOR_CAP_CLASSNAME } from "@/components/home/composer/composer-editor-classnames";
import { cn } from "@/lib/utils";

/**
 * How a chat's message box sits in its tile. A New bot or New thread tab draws
 * its box in the same frame, so the chat it turns into finds the box in place.
 */

/** The column that holds the box and what stands on it, inside the gutter. */
export const COMPOSER_COLUMN_CLASS =
  "pointer-events-auto relative mx-auto w-full bg-canvas after:pointer-events-none after:absolute after:inset-x-0 after:-bottom-px after:h-px after:bg-canvas after:content-['']";

/**
 * Around a box's buttons while its chat starts: those that open a menu are
 * drawn as they will be a moment later, though they cannot be used yet.
 */
export const STARTING_CONTROLS_CLASS =
  "[&_button[aria-haspopup]:disabled]:opacity-100";

/**
 * A desktop grows it to about 12 lines before it scrolls and offers the expand
 * sheet; a phone keeps its keyboard-aware cap.
 */
export const CHAT_EDITOR_CLASS = cn(
  "max-h-[min(38vh,18rem)] min-h-9",
  PHONE_COMPOSER_EDITOR_CAP_CLASSNAME,
);

export const CHAT_PLACEHOLDER =
  "Ask anything, @tag files/folder, or use / to show available commands";
/** The same prompt in a task that has no folders to tag from. */
export const FOLDERLESS_CHAT_PLACEHOLDER =
  "Ask anything, or use / to show available commands";
export const NARROW_CHAT_PLACEHOLDER = "Ask anything…";

const COMPOSER_TOP_PADDING: Readonly<
  Record<ChatLowerSurfaceTopSpacing, string>
> = {
  normal: "pt-4 pb-4",
  close: "pt-2 pb-4",
  connected: "pb-4",
};

/**
 * The padding around the card: 44 tall in all on the focus layout's one row,
 * where a connected dock (including a line without a pill) takes the top half.
 */
export function composerFrame(
  focusLayout: boolean,
  topSpacing: ChatLowerSurfaceTopSpacing,
  topJoin: ComposerTopJoin,
): { readonly gutter: string; readonly block: string } {
  if (focusLayout) {
    return {
      gutter: "px-2",
      block:
        topJoin === null && topSpacing !== "connected" ? "py-0.5" : "pb-0.5",
    };
  }
  return {
    gutter: "px-4",
    block: COMPOSER_TOP_PADDING[topSpacing],
  };
}
