import type { ComponentProps, ReactNode } from "react";
import { Slot } from "radix-ui";
import { usePaneFocused } from "@/components/epic-tabs/pane-visibility-context";

/**
 * The child every modal-family overlay hands its Radix `Portal`, around the
 * content (and the overlay behind it), so that only a focused pane presents it.
 *
 * An open modal overlay drives `hideOthers` and a scroll lock over the whole
 * document, so a background split pane un-presents it by unmounting the
 * content; the root stays open and presents it again on refocus. The restore
 * of focus that unmount runs is `usePaneCloseAutoFocusGuard`'s to stop.
 *
 * Inside the portal, not around it: Radix mounts a portal's child only while
 * its overlay is open, so a closed one reads nothing of its pane and is not
 * drawn each time a pane or a task is switched. The ref and props are those
 * Radix gives the portal's child, `Presence`'s own ref among them, which reads
 * the exit animation off the content's node.
 */
export function PaneFocusedContent(
  props: ComponentProps<typeof Slot.Root>,
): ReactNode {
  const paneFocused = usePaneFocused();
  return paneFocused ? <Slot.Root {...props} /> : null;
}
