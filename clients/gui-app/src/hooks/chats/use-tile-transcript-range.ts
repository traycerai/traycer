import { useMemo } from "react";
import type { ChatSessionState } from "@/stores/chats/chat-session-store";
import {
  sameOrdinalDemand,
  type OrdinalRange,
  type TranscriptWindow,
} from "@/stores/chats/transcript-window";

interface TranscriptStore {
  getState(): Pick<
    ChatSessionState,
    "reportVisibleTranscriptRange" | "transcriptWindow"
  >;
}

type Report = (range: OrdinalRange | null) => void;

const lastReporter = new WeakMap<TranscriptStore, Report>();

/** What a report can ask to load from. Reading a row leaves it as it is. */
function rowsOf(window: TranscriptWindow): readonly unknown[] {
  return [
    window.epoch,
    window.skeleton,
    window.turnLayout ? window.records : window.spans,
  ];
}

function sameDemand(a: OrdinalRange | null, b: OrdinalRange | null): boolean {
  return a === null || b === null ? a === b : sameOrdinalDemand(a, b);
}

function tileReporter(store: TranscriptStore): Report {
  let sent: {
    readonly range: OrdinalRange | null;
    readonly rows: readonly unknown[];
  } | null = null;
  const report: Report = (range) => {
    const { reportVisibleTranscriptRange, transcriptWindow } = store.getState();
    const rows = rowsOf(transcriptWindow);
    if (
      sent !== null &&
      lastReporter.get(store) !== report &&
      sameDemand(sent.range, range) &&
      sent.rows.every((part, at) => part === rows[at])
    )
      return;
    lastReporter.set(store, report);
    sent = { range, rows };
    reportVisibleTranscriptRange(range);
  };
  return report;
}

/**
 * Reports what a chat tile shows to its transcript store, which keeps the
 * latest report of any tile. A report redraws every tile of the chat, so two
 * tiles that repeat theirs on each redraw would answer each other forever: a
 * tile repeats one that another tile replaced only once rows load or leave.
 */
export function useTileTranscriptRange(store: TranscriptStore): Report {
  return useMemo(() => tileReporter(store), [store]);
}
