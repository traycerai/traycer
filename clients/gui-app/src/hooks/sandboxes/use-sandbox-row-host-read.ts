import { useEffect, useEffectEvent, useRef, useState } from "react";
import type { SandboxSummary } from "@traycer/protocol/host/sandbox-control";
import { usePaneVisible } from "@/components/epic-tabs/pane-visibility-context";
import { useSandboxRowSessionReport } from "@/hooks/sandboxes/use-sandbox-session-report";
import {
  createHostReadTurns,
  type HostReadPlace,
  type HostReadTurns,
} from "@/lib/sandboxes/host-read-turns";
import {
  isDocumentVisible,
  subscribeDocumentVisibility,
} from "@/lib/dom/document-visibility";
import {
  sandboxRowAwake,
  type SandboxSessionReport,
} from "@/lib/sandboxes/sandbox-row-lines";

/** What a row's host last said of the sandbox in the state it was in. */
interface KeptAnswer {
  readonly inState: string;
  /** When its last answer from an earlier state came; 0 where none is known. */
  readonly earlierAnswerAt: number;
  /** `null` until it has answered. */
  readonly nothingRunning: boolean | null;
}

/** The turns one list's rows take, which run while the list is on screen. */
export function useHostReadTurns(tabSelected: boolean): HostReadTurns {
  const [turns] = useState(createHostReadTurns);
  const paneVisible = usePaneVisible();
  const drawn = paneVisible && tabSelected;
  useEffect(() => {
    if (!drawn) return;
    const apply = (): void => turns.setRunning(isDocumentVisible());
    apply();
    const stopWatching = subscribeDocumentVisibility(apply);
    return () => {
      stopWatching();
      turns.setRunning(false);
    };
  }, [drawn, turns]);
  return turns;
}

/**
 * A row's read of its host: live while the row is `inUse`, else once per turn.
 * Between turns `nothingRunning` is the last answer, for as long as the
 * sandbox stays in the state it was given in.
 */
export function useSandboxRowHostRead(
  summary: SandboxSummary,
  inUse: boolean,
  turns: HostReadTurns,
) {
  const takesTurns = sandboxRowAwake(summary) && !inUse;
  const inState = `${summary.hostId} ${summary.state} ${summary.lastTransitionAt}`;
  const [hasTurn, setHasTurn] = useState(false);
  const [kept, setKept] = useState<KeptAnswer>({
    inState,
    earlierAnswerAt: 0,
    nothingRunning: null,
  });
  const reading = inUse || (takesTurns && hasTurn);
  const sessions = useSandboxRowSessionReport(summary, reading);
  const heard = nothingRunningOn(summary, sessions);
  let current = kept;
  if (kept.inState !== inState) {
    current = {
      inState,
      earlierAnswerAt: sessions.answeredAt,
      nothingRunning: null,
    };
  }
  const answered =
    sessions.answered && sessions.answeredAt > current.earlierAnswerAt;
  if (
    reading &&
    (answered || sessions.failed) &&
    current.nothingRunning !== heard
  ) {
    current = { ...current, nothingRunning: heard };
  }
  if (current !== kept) setKept(current);
  const last = current.nothingRunning;

  const place = useRef<HostReadPlace | null>(null);
  const join = useEffectEvent(() =>
    turns.join(last !== null, {
      onStart: () => setHasTurn(true),
      onEnd: (gaveUp) => {
        setHasTurn(false);
        // Not known to be idle, as after any failed read.
        if (gaveUp) setKept((now) => ({ ...now, nothingRunning: false }));
      },
    }),
  );
  useEffect(() => {
    if (!takesTurns) return;
    const joined = join();
    place.current = joined;
    return () => {
      joined.leave();
      place.current = null;
      setHasTurn(false);
    };
  }, [inState, takesTurns, turns]);
  useEffect(() => {
    if (hasTurn && answered) place.current?.answered();
  }, [answered, hasTurn]);

  return { sessions, nothingRunning: takesTurns ? last : heard };
}

/**
 * Whether an awake sandbox's host reports no session; `null` until it has
 * answered.
 */
function nothingRunningOn(
  summary: SandboxSummary,
  sessions: { readonly report: SandboxSessionReport; readonly failed: boolean },
): boolean | null {
  if (sessions.report.kind === "live") return sessions.report.count === 0;
  return sandboxRowAwake(summary) && !sessions.failed ? null : false;
}
