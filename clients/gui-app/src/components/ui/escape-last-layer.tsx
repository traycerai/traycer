import { useEffect, useEffectEvent, useState, type ReactNode } from "react";
import { DismissableLayer } from "radix-ui/internal";
import { isImeComposingKeydown } from "@/lib/ime-composing-keydown";

/** Menus of a message box, which close on Escape before anything around them. */
const EDITOR_MENU = '[data-slot="composer-menu"]';

/** Editors that report every Escape as used, whether or not they used it. */
const EDITOR = "[data-composer-editor], [data-artifact-editor]";

/**
 * Leaves a dialog's Escape to what the dialog holds, and closes the dialog
 * with the presses nothing in it used: a find bar, a menu or a terminal in it
 * has keys of its own. Render it in the dialog's content.
 *
 * A dialog's own layer hears Escape before its content does. A layer above it
 * keeps it from answering, and takes no key itself.
 */
export function EscapeLastLayer(props: {
  readonly onDismiss: () => void;
}): ReactNode {
  // The layer joins only once it is on the page, so after the dialog's own.
  const [mark, setMark] = useState<HTMLElement | null>(null);
  const dismiss = useEffectEvent(props.onDismiss);
  useEffect(() => {
    // Whether something other than an editor has the press: a menu of its box,
    // or a layer over the dialog, which takes a press before the page does.
    let taken = false;
    const beforeContent = (event: KeyboardEvent): void => {
      if (event.key === "Escape") {
        taken =
          event.defaultPrevented ||
          document.querySelector(EDITOR_MENU) !== null;
      }
    };
    const afterContent = (event: KeyboardEvent): void => {
      if (event.key !== "Escape" || isImeComposingKeydown(event)) return;
      const unusedByEditor =
        !taken &&
        event.target instanceof Element &&
        event.target.matches(EDITOR);
      if (!event.defaultPrevented || unusedByEditor) dismiss();
    };
    const page = document.documentElement;
    page.addEventListener("keydown", beforeContent, true);
    window.addEventListener("keydown", afterContent);
    return () => {
      page.removeEventListener("keydown", beforeContent, true);
      window.removeEventListener("keydown", afterContent);
    };
  }, []);
  return (
    <span ref={setMark} hidden>
      {mark === null ? null : <DismissableLayer.Root />}
    </span>
  );
}
