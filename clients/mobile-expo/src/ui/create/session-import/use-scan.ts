import { useEffect, useReducer, useRef } from "react";
import { SessionImportScanClient } from "@traycer-clients/shared/host-transport/session-import-scan-client";
import {
  SESSION_IMPORT_INITIAL_STATE,
  sessionImportWizardReducer,
} from "@/components/session-import/session-import-model";
import type { SessionImportGroup } from "@traycer/protocol/host/session-import/candidate";
import type { Remote } from "../creation";

const DAY_MS = 24 * 60 * 60 * 1000;
/** Folders arrive by the hundred, and each one works the whole list through. */
const GROUPS_MS = 100;

/** Reads the sessions on a computer's disk for as long as `active`. */
export function useScan(remote: Remote | null, active: boolean) {
  const [state, dispatch] = useReducer(
    sessionImportWizardReducer,
    SESSION_IMPORT_INITIAL_STATE,
  );
  const { scanWindow } = state;
  // The same computer and time range again is the connection coming back, and
  // the ticks survive it. Anything else is a new question.
  const scanned = useRef<string | null>(null);
  useEffect(() => {
    if (!active) {
      scanned.current = null;
      return;
    }
    if (remote === null) return;
    const key = `${remote.hostId}::${scanWindow ?? "all"}`;
    dispatch({
      kind: "scanRestarted",
      reason: scanned.current === key ? "reconnect" : "fresh",
    });
    scanned.current = key;
    const groups: SessionImportGroup[] = [];
    let timer: ReturnType<typeof setTimeout> | null = null;
    const flush = () => {
      if (timer !== null) clearTimeout(timer);
      timer = null;
      for (const group of groups.splice(0))
        dispatch({ kind: "scanGroupArrived", group });
    };
    const client = new SessionImportScanClient({
      wsStreamClient: remote.streamClient,
      providers: null,
      updatedAfter:
        scanWindow === null ? null : Date.now() - scanWindow * DAY_MS,
      callbacks: {
        onImportedSupport: (support) =>
          dispatch({ kind: "scanImportedSupportChanged", support }),
        onStarted: (providers) => dispatch({ kind: "scanStarted", providers }),
        onGroup(group) {
          groups.push(group);
          timer ??= setTimeout(flush, GROUPS_MS);
        },
        onProviderFailed: (failure) =>
          dispatch({ kind: "scanProviderFailed", failure }),
        onComplete(totals) {
          flush();
          dispatch({ kind: "scanCompleted", totals });
        },
        onConnectionStatus(_status, reason) {
          if (reason?.kind !== "fatalError") return;
          flush();
          dispatch({ kind: "scanFailed", detail: reason.details.reason });
        },
      },
    });
    return () => {
      if (timer !== null) clearTimeout(timer);
      client.close();
    };
  }, [remote, active, scanWindow]);
  return { state, dispatch };
}
