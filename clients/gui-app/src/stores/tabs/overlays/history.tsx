import { History } from "lucide-react";
import { DelayedRoutePendingScreen } from "@/components/loading/route-pending-screen";
import { deferredComponent } from "@/lib/deferred-component";
import type { SystemOverlayModule } from "@/stores/tabs/system-overlay-registry";

const historyModalContent = deferredComponent(
  () =>
    import("@/components/epics/history-modal-content").then(
      (module) => module.HistoryModalContent,
    ),
  DelayedRoutePendingScreen,
);

export const preloadHistoryModalContent = historyModalContent.preload;

export const historyOverlayModule: SystemOverlayModule<"history"> = {
  kind: "history",
  label: "History",
  Icon: History,
  renderBody: (_active, onClose) => (
    <historyModalContent.Component onSelectEpic={onClose} />
  ),
  // Radix captures Escape before the input receives it. Keep the modal open
  // for the focused desktop search; the input alone clears and consumes it.
  consumeEscape: () => {
    const input = document.activeElement;
    return (
      input instanceof HTMLInputElement &&
      input.hasAttribute("data-history-search-clear-on-escape") &&
      input.value.length > 0
    );
  },
  // The search and filters live in a store that outlives the modal, and the
  // promotion carries them into the tab's address: nothing to hand over.
  promotion: {
    prepare: () => undefined,
    abandon: () => undefined,
  },
};
