import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type RefObject,
} from "react";
import type { DashboardFormStart } from "@/components/factory-dashboard/dashboard-selection";

/** The form that asks an agent for a change, and the chart picked in it. */
export interface AskForm {
  /** `null` while the form is closed. */
  readonly start: DashboardFormStart | null;
  /** Another each time the form is begun, for its field to start over. */
  readonly opened: number;
  /**
   * What the person typed. Kept while the form is closed, so closing it takes
   * no words with it, and apart from the state, so typing redraws no chart.
   */
  readonly note: RefObject<string>;
  /**
   * Counts the openings and closings, so an answer that comes late can tell
   * whether the form that waits for it is still the one on screen.
   */
  readonly life: RefObject<number>;
  readonly begin: (start: DashboardFormStart) => void;
  readonly change: (
    patch: Partial<Pick<DashboardFormStart, "about" | "agentId">>,
  ) => void;
  readonly cancel: () => void;
  /** Closes the form once its request is made, and forgets its words. */
  readonly finish: () => void;
}

interface Opened {
  readonly start: DashboardFormStart | null;
  readonly opened: number;
}

export function useAskForm(): AskForm {
  const [state, setState] = useState<Opened>({ start: null, opened: 0 });
  const note = useRef("");
  const life = useRef(0);
  // Leaving the dashboard cancels a request that is still being made.
  useEffect(
    () => () => {
      life.current += 1;
    },
    [],
  );
  const begin = useCallback((start: DashboardFormStart) => {
    life.current += 1;
    if (start.note !== null) note.current = start.note;
    setState(({ opened }) => ({ start, opened: opened + 1 }));
  }, []);
  const change = useCallback(
    (patch: Partial<Pick<DashboardFormStart, "about" | "agentId">>) =>
      setState(({ start, opened }) => ({
        start: start === null ? null : { ...start, ...patch },
        opened,
      })),
    [],
  );
  const cancel = useCallback(() => {
    life.current += 1;
    setState(({ opened }) => ({ start: null, opened }));
  }, []);
  const finish = useCallback(() => {
    note.current = "";
    cancel();
  }, [cancel]);
  return useMemo(
    () => ({ ...state, note, life, begin, change, cancel, finish }),
    [begin, cancel, change, finish, state],
  );
}
