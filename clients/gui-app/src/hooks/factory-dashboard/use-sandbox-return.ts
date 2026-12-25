import { useEffect, useRef, type RefObject } from "react";

/**
 * Where the focus goes when a sandbox's charge closes: the row that opened
 * it, or `panel` where no list holds that row. Call what it returns as the
 * person goes back.
 */
export function useSandboxReturn(
  panel: RefObject<HTMLElement | null>,
  sandboxId: string | null,
): () => void {
  const left = useRef<string | null>(null);
  useEffect(() => {
    const leftId = left.current;
    if (sandboxId !== null || leftId === null) return;
    left.current = null;
    const rows =
      panel.current?.querySelectorAll<HTMLElement>("[data-sandbox-id]") ?? [];
    // A closed line holds its rows out of sight, where none takes the focus.
    const row = [...rows].find(
      (entry) =>
        entry.dataset.sandboxId === leftId &&
        entry.closest("[hidden]") === null,
    );
    (row ?? panel.current)?.focus();
  }, [panel, sandboxId]);
  return () => {
    left.current = sandboxId;
  };
}
