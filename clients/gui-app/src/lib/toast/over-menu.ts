import { toast } from "sonner";

/**
 * Raises the result of something done to a task. The phone's open menu hides
 * every notice about the page it covers (`index.css`); one raised here while
 * the menu is open answers the menu's own task list, so it shows above it.
 */
export function overMenu(raise: () => void): void {
  if (!document.documentElement.hasAttribute("data-mobile-menu-open")) {
    raise();
    return;
  }
  const before = new Set(toast.getToasts());
  raise();
  for (const raised of toast.getToasts()) {
    if (before.has(raised) || !("title" in raised)) continue;
    // Raised again by its id, a notice keeps all it has and gains the class.
    toast.message(raised.title, { id: raised.id, className: "over-menu" });
  }
}
