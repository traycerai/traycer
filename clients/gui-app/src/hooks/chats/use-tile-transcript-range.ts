import { useLayoutEffect, useMemo } from "react";
import type {
  ChatSessionState,
  ViewportRange,
} from "@/stores/chats/chat-session-store";
import type { OrdinalRange } from "@/stores/chats/transcript-window";

interface TranscriptStore {
  getState(): Pick<ChatSessionState, "reportVisibleTranscriptRange">;
}

type Report = ChatSessionState["reportVisibleTranscriptRange"];

interface StoreScreens {
  /** What each tile on screen shows. */
  readonly shown: Map<Report, ViewportRange | null>;
  published: ViewportRange | null | undefined;
}

const screensByStore = new WeakMap<TranscriptStore, StoreScreens>();

function screensOf(store: TranscriptStore): StoreScreens {
  let screens = screensByStore.get(store);
  if (screens === undefined) {
    screens = { shown: new Map(), published: undefined };
    screensByStore.set(store, screens);
  }
  return screens;
}

function combinedRange(shown: StoreScreens["shown"]): ViewportRange | null {
  const views = [...shown.values()].filter((view) => view !== null);
  if (views.length <= 1) return views.at(0) ?? null;
  const ordered = views
    .flatMap((view): readonly OrdinalRange[] => view.runs ?? [view])
    .toSorted((a, b) => a.fromOrdinal - b.fromOrdinal);
  const runs: OrdinalRange[] = [];
  for (const { fromOrdinal, toOrdinal } of ordered) {
    const last = runs.at(-1);
    if (last !== undefined && fromOrdinal <= last.toOrdinal)
      runs[runs.length - 1] = {
        fromOrdinal: last.fromOrdinal,
        toOrdinal: Math.max(last.toOrdinal, toOrdinal),
      };
    else runs.push({ fromOrdinal, toOrdinal });
  }
  return {
    fromOrdinal: runs[0].fromOrdinal,
    toOrdinal: runs[runs.length - 1].toOrdinal,
    runs,
    readerCount: views.length,
  };
}

// A store has one viewport. Publishing two held screens separately makes
// each window change invalidate the other tile's report.
function tileReader(store: TranscriptStore) {
  const screens = screensOf(store);
  let latest: ViewportRange | null | undefined;
  const publish = (range: ViewportRange | null): void => {
    screens.published = range;
    store.getState().reportVisibleTranscriptRange(range);
  };
  const report: Report = (range) => {
    latest = range;
    if (screens.shown.has(report)) {
      screens.shown.set(report, range);
      publish(combinedRange(screens.shown));
    } else if (screens.shown.size === 0) {
      // With no tile on screen, a hidden one keeps its rows.
      publish(range);
    }
  };
  const show = () => {
    screens.shown.set(report, latest ?? null);
    // Its last report may have been held back, or replaced by another tile's.
    if (latest !== undefined && latest !== screens.published)
      publish(combinedRange(screens.shown));
    return () => {
      screens.shown.delete(report);
      if (screens.shown.size > 0) publish(combinedRange(screens.shown));
    };
  };
  return { report, show };
}

/**
 * Reports what a chat tile shows to its transcript store, together with every
 * other tile that shows the same chat. A tile alone reports as it is.
 */
export function useTileTranscriptRange(
  store: TranscriptStore,
  visible: boolean,
): Report {
  const reader = useMemo(() => tileReader(store), [store]);
  useLayoutEffect(() => {
    if (visible) return reader.show();
  }, [reader, visible]);
  return reader.report;
}
