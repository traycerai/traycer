import { useInsertionEffect, useMemo, useRef } from "react";
import type { OrdinalRange } from "@/stores/chats/transcript-window";

type Report = (range: OrdinalRange | null) => void;

/** The parts of a `TranscriptWindow` that say which rows it has. */
interface WindowRows {
  readonly epoch: number;
  readonly skeleton: object;
  readonly spans: object;
  readonly records: object;
  readonly turnLayout?: object | undefined;
}

interface VisibleRangeReports {
  /** A place the reader moved to, or rows the pane asks for. */
  readonly report: Report;
  /** What a held screen shows, reported again on each redraw. */
  readonly reportHeld: (
    range: OrdinalRange | null,
    window: WindowRows | null,
  ) => void;
}

/** The panes that repeated a report since one of them last had news. */
interface Round {
  readonly repeated: Set<object>;
  last: object | null;
}

const rounds = new WeakMap<object, Round>();
const partIds = new WeakMap<object, number>();
let nextPartId = 0;

// An id, as holding a part would keep rows alive that the window let go.
function partId(part: object): number {
  let id = partIds.get(part);
  if (id === undefined) {
    id = nextPartId++;
    partIds.set(part, id);
  }
  return id;
}

/** Changes with the demand, or with the rows it can load. */
function newsKey(
  range: OrdinalRange | null,
  window: WindowRows | null,
): string {
  return JSON.stringify([
    range,
    window && [
      window.epoch,
      partId(window.skeleton),
      partId(window.turnLayout ? window.records : window.spans),
    ],
  ]);
}

function startRound(transcript: object): Round {
  const round: Round = { repeated: new Set(), last: null };
  rounds.set(transcript, round);
  return round;
}

function mayRepeat(transcript: object, pane: object): boolean {
  const round = rounds.get(transcript) ?? startRound(transcript);
  if (round.last !== pane && round.repeated.has(pane)) return false;
  round.repeated.add(pane);
  round.last = pane;
  return true;
}

/**
 * The panes on one transcript share its one visible range, and a report
 * redraws them all. A held screen reports on every redraw, so two of them
 * would answer each other forever. Each may answer once, which still lets it
 * ask for its rows after another pane reported, and then waits for news: a
 * pane that moves, or rows that load or leave.
 */
export function useVisibleRangeReports(
  transcript: object,
  onChange: Report,
): VisibleRangeReports {
  const transcriptRef = useRef(transcript);
  useInsertionEffect(() => {
    transcriptRef.current = transcript;
    // The panes left behind must not go on waiting for this one.
    return () => {
      startRound(transcript);
    };
  }, [transcript]);
  // The last held report, and by its identity the pane.
  const heldRef = useRef<string | null>(null);
  return useMemo(
    () => ({
      report: (range) => {
        startRound(transcriptRef.current);
        onChange(range);
      },
      reportHeld: (range, window) => {
        const key = newsKey(range, window);
        if (key !== heldRef.current) startRound(transcriptRef.current);
        else if (!mayRepeat(transcriptRef.current, heldRef)) return;
        heldRef.current = key;
        onChange(range);
      },
    }),
    [onChange],
  );
}
