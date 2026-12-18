import { create } from "zustand";
import type { HistoryScope } from "@/lib/history-scope";

/**
 * The History modal's scope (All, Tasks, Messages). A store rather than the
 * modal's own state so an `/epics` link can set it whether or not the modal is
 * already open: the link's scope reaches the open modal too.
 */
export const useHistoryModalScopeStore = create<{
  readonly scope: HistoryScope;
}>(() => ({ scope: "all" }));

/**
 * Sets the History modal's scope: a plain open resets it to All, an `/epics`
 * link carries its own into the modal that replaces the page on a wide window.
 */
export function armHistoryModalScope(scope: HistoryScope): void {
  useHistoryModalScopeStore.setState({ scope });
}
