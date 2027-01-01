import {
  BASE_PAD_LEFT,
  INDENT_PX,
} from "@/components/epic-canvas/sidebar/epic-sidebar-tree-shared";

/**
 * The one row metric the dock's list panels share (L-171, L-172).
 *
 * The pills above the composer are a one-at-a-time switcher: clicking another
 * one REPLACES the attached panel (L-141). So a one-line row in Files changed
 * and a one-line row in Background have to measure the same, or every switch
 * between two one-line panels moves the composer's whole upper edge.
 *
 * At the app's 15px root, min-h-8 sets a 2rem (30px) minimum, leaving
 * 26.25px inside the padding. The xs button is 22.5px and the queue's
 * floated toolbar uses -my-0.5 to offset its padding and fit in 24.5px.
 *
 * Use a minimum so long messages can wrap and grow. Text wraps around
 * the leading provenance badge instead of giving it a separate line.
 *
 * Class constants rather than a `DockPanelRow` component, because the rows
 * agree on their box and on nothing else: one is an `li` with a nested button
 * and a dnd ref, one is a `div` with an inline `paddingLeft` for its tree
 * depth, one carries a drag handle and a drop indicator. A component would be
 * a box with five escape hatches through it.
 */

/**
 * The list the rows sit in: the panel's inner top and bottom inset, and the
 * gap between rows. Both are part of the metric - N one-line rows measure the
 * same in all five only if the inset and the gap do too.
 *
 * `py-1.5` (5.625px each side) and `gap-0.5` (1.875px) put a one-row panel at
 * 41.25px and an N-row panel at `N * 30 + (N - 1) * 1.875 + 11.25`. A resting
 * separator between rows has to be drawn OUT of flow for that to keep holding,
 * which is why the queue's returning hairline is a `before:` pseudo-element in
 * the gap rather than the `divide-y` it used to carry.
 */
export const CHAT_DOCK_PANEL_LIST = "flex flex-col gap-0.5 px-2 py-1.5";

/**
 * One row. 30px tall whatever is in it, up to the point where the content
 * itself needs two lines.
 */
export const CHAT_DOCK_PANEL_ROW =
  "flex min-h-8 min-w-0 items-center gap-2 rounded-md px-2 py-0.5";

/**
 * The row's leading cluster - icon, label, trailing badge - as a flex child
 * that takes the row's whole height.
 *
 * `self-stretch` is what keeps a hover fill or a focus ring the size of the
 * row rather than the size of its text, now that the row's height comes from
 * `min-h-8` instead of from padding on this element.
 */
export const CHAT_DOCK_PANEL_ROW_CONTENT =
  "flex min-w-0 flex-1 items-center gap-2 self-stretch text-left";

/** {@link CHAT_DOCK_PANEL_ROW_CONTENT} where the cluster is the row's opener. */
export const CHAT_DOCK_PANEL_ROW_BUTTON = `${CHAT_DOCK_PANEL_ROW_CONTENT} rounded-md focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring`;

/**
 * The row's own text: one size and one line height across the panels (L-171).
 *
 * One exception, and it is a face rather than a size: the changed-files row
 * draws its path and its artifact title in `text-code-sm`, because a path is
 * code, it is the same component the transcript and the diff tile draw, and
 * 12px mono beside 11.25px UI text reads as a different KIND of text rather
 * than as a second size. Its 1.375rem line box is well inside the row's
 * budget, so it cannot move a height. Everything else in that row - the verb,
 * the `+/-` deltas - takes a token from this file or the code ramp beside it.
 */
export const CHAT_DOCK_PANEL_ROW_TEXT = "text-ui-xs";

/**
 * The left inset of a row whose left column is shared with the sidebar's tree
 * guide: the Background panel's three row shapes and the port-forward row.
 *
 * These rows sit under `TreeGroupGuide`, whose rail is positioned from
 * `BASE_PAD_LEFT` and `INDENT_PX` in raw pixels. {@link CHAT_DOCK_PANEL_ROW}'s
 * `px-2` is 7.5px at this app's 15px root, so the two disagree by half a
 * pixel. The rail wins, deliberately: a row that is a rem off the rail drawn
 * through it is a visible break, and half a pixel between two panels is not.
 * Stating it here is what makes it a decision rather than an inline
 * style that silently outranks the recipe.
 *
 * The LENGTH rather than a style object, so each row keeps a literal
 * `style={{ paddingLeft }}` the design linter can still read.
 */
export function chatDockPanelRowTreeInset(depth: number): string {
  return `${String(depth * INDENT_PX + BASE_PAD_LEFT)}px`;
}
