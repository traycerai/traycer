import { useEffect, type RefObject } from "react";

/**
 * Makes the task's shell beside a task-surface modal (`modalRootRef`'s
 * parent holds it) inert and hidden from assistive technology while
 * `active`, leaving the rest of the app usable.
 */
export function useInertEpicShell(
  modalRootRef: RefObject<HTMLDivElement | null>,
  active: boolean,
): void {
  useEffect(() => {
    if (!active) {
      return;
    }
    const parent = modalRootRef.current?.parentElement ?? null;
    const shell = parent?.querySelector<HTMLElement>(
      '[data-epic-shell-root="true"]',
    );
    if (shell === null || shell === undefined) {
      return;
    }

    const previousInert = shell.getAttribute("inert");
    const previousAriaHidden = shell.getAttribute("aria-hidden");
    shell.setAttribute("inert", "");
    shell.setAttribute("aria-hidden", "true");

    return () => {
      if (previousInert === null) {
        shell.removeAttribute("inert");
      } else {
        shell.setAttribute("inert", previousInert);
      }
      if (previousAriaHidden === null) {
        shell.removeAttribute("aria-hidden");
      } else {
        shell.setAttribute("aria-hidden", previousAriaHidden);
      }
    };
  }, [active, modalRootRef]);
}
