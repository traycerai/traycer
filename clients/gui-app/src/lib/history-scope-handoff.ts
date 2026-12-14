import type { HistoryScope } from "@/lib/history-scope";

let modalScope: HistoryScope = "all";
let promotionScope: HistoryScope = "all";
let armedModalScope: HistoryScope = "all";

/**
 * The scope the History modal opens on next: a `/epics` link's, carried into
 * the modal that replaces the page on a wide window. Taken once, by the next
 * modal to mount.
 */
export function armHistoryModalScope(scope: HistoryScope): void {
  armedModalScope = scope;
}

export function takeArmedHistoryModalScope(): HistoryScope {
  const scope = armedModalScope;
  armedModalScope = "all";
  return scope;
}

/** Registered only by the mounted modal; never persisted or read by loaders. */
export function registerHistoryModalScope(scope: HistoryScope): () => void {
  modalScope = scope;
  return () => {
    modalScope = "all";
  };
}

export function prepareHistoryScopeForPromotion(): void {
  promotionScope = modalScope;
}

export function consumeHistoryScopeForPromotion(): HistoryScope {
  const scope = promotionScope;
  promotionScope = "all";
  return scope;
}
