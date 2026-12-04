import { useEffect, useReducer, useRef } from "react";
import { SessionImportScanClient } from "@traycer-clients/shared/host-transport/session-import-scan-client";
import { useRetryOnHostUpdate } from "@/hooks/host/use-retry-on-host-update";
import {
  useStreamHostId,
  useWsStreamClient,
} from "@/lib/host/stream-runtime-context";
import {
  SESSION_IMPORT_INITIAL_STATE,
  sessionImportWizardReducer,
  type SessionImportWizardAction,
  type SessionImportWizardState,
} from "@/components/session-import/session-import-model";

export interface SessionImportScanHandle {
  readonly state: SessionImportWizardState;
  readonly dispatch: (action: SessionImportWizardAction) => void;
}

/**
 * Runs one scan while `active` and folds its frames into the wizard reducer.
 *
 * Subscribing is what makes the host read `~/.claude` and `~/.codex` at all,
 * so the caller decides when that starts: the Settings dialog on open, the
 * tour on its first act so the list is filled in by the time the import act
 * is reached. Nothing reads those folders outside
 * one of those two surfaces. Unlike the run, a dropped scan costs nothing but
 * a re-read, so there is no attach-and-resume story here.
 */
export function useSessionImportScan(active: boolean): SessionImportScanHandle {
  const wsStreamClient = useWsStreamClient();
  // Taken off the same binding as the client above, never from the active-host
  // hook, so the machine named here is the machine this scan is reading (see
  // `StreamRuntimeBinding.hostId`).
  const streamHostId = useStreamHostId();
  const [state, dispatch] = useReducer(
    sessionImportWizardReducer,
    SESSION_IMPORT_INITIAL_STATE,
  );
  // What the live subscription is reading - the machine AND the scan window -
  // or `null` while there is no subscription. It is what tells the two
  // restarts apart, and both halves are load-bearing: a replacement client
  // dialing the SAME machine over the SAME window is the transport coming
  // back under a user halfway through picking rows, so their groups and ticks
  // survive it, while a different machine is a different set of sessions
  // entirely and a different window is a different question - both start
  // clean. An unnameable host falls to the clearing restart on purpose -
  // unable to prove it is the same machine is not evidence that it is.
  const scannedKeyRef = useRef<string | null>(null);
  const scanWindow = state.scanWindow;
  const failedRef = useRef(false);
  const hostUpdateRetries = useRetryOnHostUpdate(
    streamHostId,
    () => failedRef.current,
  );

  useEffect(() => {
    void hostUpdateRetries;
    failedRef.current = false;
    if (!active) {
      scannedKeyRef.current = null;
      return;
    }
    if (wsStreamClient === null) return;

    const scanKey =
      streamHostId === null ? null : `${streamHostId}::${scanWindow ?? "all"}`;
    const sameScan = scanKey !== null && scanKey === scannedKeyRef.current;
    dispatch({
      kind: "scanRestarted",
      reason: sameScan ? "reconnect" : "fresh",
    });
    scannedKeyRef.current = scanKey;
    const client = new SessionImportScanClient({
      wsStreamClient,
      providers: null,
      updatedAfter:
        scanWindow === null ? null : Date.now() - scanWindow * DAY_IN_MS,
      callbacks: {
        onImportedSupport: (support) => {
          dispatch({ kind: "scanImportedSupportChanged", support });
        },
        onStarted: (providers) => {
          // The full provider roster, before any folder lands: it is what
          // keeps the pill row present and stable for the whole scan.
          dispatch({ kind: "scanStarted", providers });
        },
        onGroup: (group) => {
          dispatch({ kind: "scanGroupArrived", group });
        },
        onProviderFailed: (failure) => {
          dispatch({ kind: "scanProviderFailed", failure });
        },
        onComplete: (totals) => {
          dispatch({ kind: "scanCompleted", totals });
        },
        onConnectionStatus: (_status, reason) => {
          // A `caller` close is this effect's own teardown, not a failure.
          if (reason === null || reason.kind !== "fatalError") return;
          failedRef.current = true;
          dispatch({ kind: "scanFailed", detail: reason.details.reason });
        },
      },
    });
    return () => {
      client.close();
    };
  }, [active, wsStreamClient, streamHostId, scanWindow, hostUpdateRetries]);

  return { state, dispatch };
}

const DAY_IN_MS = 24 * 60 * 60 * 1000;
