import {
  holdUnsyncedExitFence,
  releaseUnsyncedExitFence,
  settleAdmittedEpicWrites,
} from "@/lib/windows/unsynced-exit-fence";
import { flushTabRecoveryHistory } from "@/lib/tab-recovery/history";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { UnsyncedCloseDialog } from "@/components/layout/dialogs/unsynced-close-dialog";
import { getOpenEpicRegistry } from "@/lib/registries/epic-session-registry";
import {
  useRegistryUnsyncedEdits,
  type UnsyncedEditsEntry,
} from "@/stores/epics/open-epic/session-registry";
import { flushActiveDesktopPerWindowProjection } from "@/lib/windows/per-window-projection-debounce";
import { drainDesktopTabsPersistence } from "@/stores/tabs/desktop-tabs-persistence";
import { appLogger } from "@/lib/logger";
import { flushLiveReadingPositions } from "@/lib/reading-position";
import { fileEditRuntimeRegistry } from "@/lib/workspace/file-edit-runtime-registry";
import { HELD_BODY_RESTORE_HOLD_MS } from "@/stores/epics/open-epic/held-body-restore-hold";

/**
 * Terminal decision returned by the renderer to the Electron main process
 * after the quit-intercept modal resolves.
 *
 * `userCancelled` abandons the quit and leaves the app running. It exists
 * because the other two both quit, and the modal's termination guarantee used
 * to be "waiting always ends" - which stopped being true once a dirty session
 * could be retained across a host re-point with no transport to sync through
 * (F10). Without a third verb the only way out of that state is "Quit and
 * discard", i.e. destroying the work the retention exists to preserve.
 */
type QuitDecision = "proceed" | "userConfirmedDiscard" | "userCancelled";

interface AppLifecycleUnsyncedEditsEntry {
  readonly epicId: string;
  readonly title: string;
  readonly queueSize: number;
  readonly isDirty?: boolean;
  /**
   * Optional for the same reason `isDirty` is: this is a STRUCTURAL mirror of
   * what an Electron shell sends, feature-detected at runtime, so it describes
   * what may arrive rather than what this build emits. The live registry rows
   * merged against it always carry the field.
   */
  readonly unsyncable?: boolean;
}

interface FreshUnsyncedSnapshotResponse {
  readonly requestId: string;
  readonly supportsExitFence?: boolean;
  readonly heldFenceId?: string;
  readonly snapshot: ReadonlyArray<UnsyncedEditsEntry>;
}

interface QuitRequest {
  /**
   * The registry's disposal generation when the question arrived. A sign-out
   * or an account switch moves it, and the question belongs to the person who
   * was there.
   */
  readonly generation: number;
  readonly requestId: string | null;
  readonly kind: "quit" | "close-window" | null;
  readonly snapshot: ReadonlyArray<AppLifecycleUnsyncedEditsEntry>;
}

interface QuitDecisionResponse {
  readonly requestId: string;
  readonly decision: QuitDecision;
}

type QuitDecisionPayload = QuitDecision | QuitDecisionResponse;

/**
 * Structural shape of the desktop-only `appLifecycle` namespace installed on
 * `window.runnerHost` by the Electron preload. Typed locally so gui-app does
 * not depend on the desktop package and can feature-detect at runtime -
 * mobile / gui-app-dev shells leave this undefined.
 */
interface AppLifecycleWindowBridge {
  setUnsyncedEditsSnapshot(
    snapshot: ReadonlyArray<UnsyncedEditsEntry>,
  ): Promise<void>;
  onQuitRequested(handler: (request: unknown) => void): { dispose: () => void };
  onQuitRequestWithdrawn?: (
    handler: (withdrawal: { readonly requestId: string }) => void,
  ) => { dispose: () => void };
  acknowledgeQuitRequest?: (requestId: string) => Promise<void>;
  respondToQuitRequest(decision: QuitDecisionPayload): Promise<void>;
  onGetFreshUnsyncedSnapshot?: (
    handler: (request: {
      readonly requestId: string;
      readonly fenceId?: string;
      readonly reviewOnly?: boolean;
      readonly requireHostAck?: boolean;
    }) => void,
  ) => { dispose: () => void };
  onReleaseUnsyncedExitFence?: (handler: (fenceId: string) => void) => {
    dispose: () => void;
  };
  respondFreshUnsyncedSnapshot?: (
    reply: FreshUnsyncedSnapshotResponse,
  ) => Promise<void>;
}

interface RunnerHostWindowShape {
  readonly appLifecycle?: AppLifecycleWindowBridge;
}

interface WindowWithRunnerHost {
  runnerHost?: RunnerHostWindowShape;
}

function readAppLifecycle(): AppLifecycleWindowBridge | null {
  if (typeof window === "undefined") return null;
  const host = (window as WindowWithRunnerHost).runnerHost;
  if (host === undefined) return null;
  const lifecycle = host.appLifecycle;
  if (lifecycle === undefined) return null;
  return lifecycle;
}

const SNAPSHOT_DEBOUNCE_MS = 100;

/**
 * Bridges the renderer's live Open-Epic registry with the Electron main
 * process so Cmd+Q / "Quit Traycer" can block on unsynced Tiptap edits and
 * the user can opt to wait-for-sync or quit-and-discard. Mounts once per
 * window in `RootSurface`, above the split between `AppShell` and the
 * standalone shell (sign-in and the onboarding tour), so every window answers
 * Quit from its live registry and keeps its fence across a move between them.
 *
 * Outside Electron the component is a no-op: `window.runnerHost.appLifecycle`
 * is not installed by mobile or gui-app-dev shells, so the feature-detect
 * below bails before any IPC work.
 */
export function QuitInterceptBridge(): null | React.ReactElement {
  const registry = getOpenEpicRegistry();
  const liveUnsynced = useRegistryUnsyncedEdits(registry);
  const appLifecycle = useMemo(() => readAppLifecycle(), []);
  const currentRequest = useRef<QuitRequest | null>(null);
  const cancelButtonRef = useRef<HTMLButtonElement | null>(null);

  // Freeze the snapshot that was in flight when `quitRequested` fired. The
  // dialog renders a union of this set with the live registry so titles do
  // not vanish mid-dialog if the underlying session disposes.
  const [quitRequest, setQuitRequest] = useState<QuitRequest | null>(null);

  const cancelAmbientPushRef = useRef<() => void>(() => undefined);
  // The open Quit's own check, run again whenever the ordinary rows change, so
  // a Quit that has come to wait only on the host is seen without another event.
  const checkQuitWait = useRef<(() => void) | null>(null);
  useEffect(() => {
    checkQuitWait.current?.();
  }, [liveUnsynced]);

  useDebouncedPushSnapshot(appLifecycle, liveUnsynced, cancelAmbientPushRef);
  useEffect(() => {
    if (appLifecycle?.onReleaseUnsyncedExitFence === undefined) return;
    let timer: number | undefined;
    const cancel = () => window.clearTimeout(timer);
    cancelAmbientPushRef.current = cancel;
    const stop = registry.subscribe(() => {
      clearTimeout(timer);
      timer = window.setTimeout(() => {
        void appLifecycle.setUnsyncedEditsSnapshot(
          registry.getUnsyncedExitSnapshot(),
        );
      }, SNAPSHOT_DEBOUNCE_MS);
    });
    return () => {
      stop();
      cancel();
      cancelAmbientPushRef.current = () => undefined;
    };
  }, [appLifecycle, registry]);

  // Respond to main's fresh-snapshot query from the live registry. This is the
  // authoritative source of truth during `before-quit` - cancel any in-flight
  // ambient debounce so main does not observe a stale push right after our fresh
  // reply.
  //
  // Crucially, AWAIT both projection and file-recovery flushes before replying.
  // The projection resolves only after its `perWindowState.update` IPC reaches
  // main; the recovery flush resolves only after the latest editor draft is in
  // IndexedDB. Reply even if either rejects so main does not wait out its fresh
  // snapshot timeout and fall back to stale state.
  //
  // The registry is read INSIDE `reply`, after those flushes have settled,
  // rather than when the request arrives. Reading it up front opened a window
  // with the same shape as the ambient-cache staleness this whole round trip
  // exists to close, only narrower: a re-point in this window that retains a
  // buffer while the flushes are in flight would be absent from a reply main
  // then treats as CURRENT - and the update door, which reads that reply to
  // decide whether destroying work is authorized, would install over it. The
  // captured-early value was never load-bearing; nothing between here and the
  // reply depends on the two agreeing, so the later read is strictly more
  // current and answers the question actually being asked.
  useEffect(() => {
    if (appLifecycle === null) return;
    const onGet = appLifecycle.onGetFreshUnsyncedSnapshot;
    const respond = appLifecycle.respondFreshUnsyncedSnapshot;
    if (onGet === undefined || respond === undefined) return;
    const onRelease = appLifecycle.onReleaseUnsyncedExitFence;
    const subscription = onGet((request) => {
      // Sign-in can replace this bridge while main is quitting. The seal and
      // its release listener belong to the window until main releases them.
      const fence =
        request.fenceId !== undefined && onRelease !== undefined
          ? holdUnsyncedExitFence(request.fenceId)
          : null;
      if (fence?.subscription === null && onRelease) {
        fence.subscription = onRelease(releaseUnsyncedExitFence);
      }
      cancelAmbientPushRef.current();
      const reply = (): Promise<void> => {
        if (onRelease === undefined && request.requireHostAck !== true) {
          return respond({
            requestId: request.requestId,
            snapshot: registry.getUnsyncedEdits(),
          });
        }
        const held = fence?.subscription ? fence : null;
        const rows =
          held?.snapshot ??
          (request.requireHostAck === true
            ? registry.getUnsyncedQuitSnapshot()
            : registry.getUnsyncedExitSnapshot());
        if (held) held.snapshot = rows;
        return respond({
          requestId: request.requestId,
          ...(onRelease === undefined ? {} : { supportsExitFence: true }),
          ...(held ? { heldFenceId: request.fenceId } : {}),
          snapshot: rows,
        });
      };
      if (request.reviewOnly === true) {
        const settled = Promise.all([
          request.requireHostAck === true
            ? registry.waitForHeldBodyReads()
            : Promise.resolve(),
          request.fenceId === undefined
            ? Promise.resolve()
            : settleAdmittedEpicWrites(),
        ]);
        void settled.then(reply).catch((error: unknown) => {
          appLogger.error(
            "[quit-intercept] exit review reply failed",
            { requestId: request.requestId },
            error,
          );
        });
        return;
      }
      flushLiveReadingPositions(null);
      void Promise.allSettled([
        flushActiveDesktopPerWindowProjection(),
        drainDesktopTabsPersistence(),
        flushTabRecoveryHistory(),
        fileEditRuntimeRegistry.flushRecovery(),
      ])
        .then(reply)
        .catch((error: unknown) => {
          // `reply()` itself is an `ipcRenderer.invoke` that can reject (main
          // handler removed / sender gone). Never rethrow - main's own
          // fresh-snapshot timeout is the fallback.
          appLogger.error(
            "[quit-intercept] fresh-snapshot reply failed",
            { requestId: request.requestId },
            error,
          );
        });
    });
    return () => subscription.dispose();
  }, [appLifecycle, registry]);

  const clearRequest = useCallback(() => {
    currentRequest.current = null;
    setQuitRequest(null);
  }, []);

  useEffect(() => {
    if (appLifecycle === null) return;
    const subscription = appLifecycle.onQuitRequested((incoming) => {
      const request: QuitRequest = {
        ...parseQuitRequest(incoming),
        generation: registry.getDisposalGeneration(),
      };
      if (request.requestId !== null) {
        void appLifecycle.acknowledgeQuitRequest?.(request.requestId);
      }
      if (
        (request.kind !== "quit" || !registry.hasUnresolvedHeldBodyReads()) &&
        (request.snapshot.length === 0 ||
          (request.kind !== null &&
            (request.kind === "quit"
              ? registry.getUnsyncedQuitSnapshot()
              : registry.getUnsyncedEdits()
            ).length === 0))
      ) {
        void appLifecycle.respondToQuitRequest(
          buildQuitDecisionPayload(request.requestId, "proceed"),
        );
        return;
      }
      currentRequest.current = request;
      setQuitRequest(request);
    });
    const withdrawn = appLifecycle.onQuitRequestWithdrawn?.(({ requestId }) => {
      if (currentRequest.current?.requestId === requestId) clearRequest();
    });
    if (withdrawn !== undefined) {
      // Advertising readiness after the first debounce leaves a newly
      // mounted bridge out of quit's fresh query.
      cancelAmbientPushRef.current();
      void appLifecycle.setUnsyncedEditsSnapshot(
        appLifecycle.onReleaseUnsyncedExitFence === undefined
          ? registry.getUnsyncedEdits()
          : registry.getUnsyncedExitSnapshot(),
      );
    }
    return () => {
      subscription.dispose();
      withdrawn?.dispose();
    };
  }, [appLifecycle, clearRequest, registry]);

  const respond = useCallback(
    (decision: QuitDecision) => {
      const request = currentRequest.current;
      if (appLifecycle === null || request === null) return;
      clearRequest();
      // Legacy main processes expect the renderer to discard immediately.
      // A scoped request is consent only: another window can still veto.
      if (decision === "userConfirmedDiscard" && request.kind === null) {
        for (const entry of registry.getUnsyncedEdits()) {
          try {
            registry.drainUnsyncedEdits(entry.epicId);
          } catch {
            // Continue discarding other Epic rows.
          }
        }
      }
      void appLifecycle.respondToQuitRequest(
        buildQuitDecisionPayload(request.requestId, decision),
      );
    },
    [appLifecycle, clearRequest, registry],
  );

  useEffect(() => {
    if (quitRequest === null) return;
    // Words that are safe on this device and only wait for the host to take
    // them can stall for good if the host went away first. While that is all a
    // Quit waits for, the dialog keeps the app open once nothing has moved for
    // the bound the restore of such words already uses. The timer exists only
    // while the Quit waits on nothing else, and any change re-arms or drops it.
    let stall: { readonly cuts: number; readonly timer: number } | null = null;
    const clearStall = (): void => {
      if (stall !== null) window.clearTimeout(stall.timer);
      stall = null;
    };
    const check = (): void => {
      if (currentRequest.current !== quitRequest) return;
      // The registry was emptied by a sign-out or an account switch, which is
      // not the work having synced: keep the app open and drop the question
      // with the previous person's titles. Cancelling is answered by main as
      // a decision, where a withdrawn request would be asked about again.
      if (
        quitRequest.kind === "quit" &&
        registry.getDisposalGeneration() !== quitRequest.generation
      ) {
        clearStall();
        respond("userCancelled");
        return;
      }
      if (
        quitRequest.kind === "quit" &&
        registry.hasUnresolvedHeldBodyReads()
      ) {
        clearStall();
        return;
      }
      const rows =
        quitRequest.kind === "quit"
          ? registry.getUnsyncedQuitSnapshot()
          : registry.getUnsyncedEdits();
      if (rows.length === 0) {
        clearStall();
        respond("proceed");
        return;
      }
      // Only a write already handed to the host can go unacknowledged: words
      // still waiting for a place in an editor are not waited out here, and
      // unrelated traffic does not move the bound. A cut the host takes is
      // progress, and the rest get a full interval of their own.
      const cuts =
        quitRequest.kind === "quit" &&
        registry.getUnsyncedExitSnapshot().length === 0
          ? registry.countHostBoundCuts()
          : 0;
      if (cuts === 0) {
        clearStall();
        return;
      }
      if (stall?.cuts === cuts) return;
      clearStall();
      stall = {
        cuts,
        timer: window.setTimeout(() => {
          stall = null;
          if (currentRequest.current === quitRequest) respond("userCancelled");
        }, HELD_BODY_RESTORE_HOLD_MS),
      };
    };
    const unsubscribe = registry.subscribe(check);
    checkQuitWait.current = check;
    check();
    return () => {
      unsubscribe();
      checkQuitWait.current = null;
      clearStall();
    };
  }, [quitRequest, registry, respond]);

  const handleDiscard = (): void => respond("userConfirmedDiscard");
  const handleCancel = (): void => respond("userCancelled");

  if (appLifecycle === null || quitRequest === null) return null;
  if (quitRequest.kind === "close-window") {
    return (
      <UnsyncedCloseDialog
        open
        epicId={null}
        mode="close-window"
        onWait={handleCancel}
        onDiscard={handleDiscard}
      />
    );
  }

  const displayedEntries = mergeEntries(quitRequest.snapshot, liveUnsynced);
  const epicCount = displayedEntries.length;

  return (
    <Dialog
      open
      onOpenChange={(next) => {
        // Escape, the close button and an overlay dismissal all land here.
        // They now abandon the quit instead of being swallowed: refusing every
        // close was correct only while both available decisions quit the app,
        // and `userCancelled` is what retires that premise.
        if (!next) {
          handleCancel();
        }
      }}
    >
      <DialogContent
        data-testid="quit-intercept-dialog"
        onOpenAutoFocus={(event) => {
          // Radix's `FocusScope` focuses the first tabbable descendant, and in
          // this footer that is "Quit and discard". Measured in the browser
          // regression before this existed:
          //
          //   FOCUS_ON_OPEN = quit-intercept-discard
          //   TAB_ORDER     = discard > cancel > wait > close-x
          //
          // This dialog opens in response to a KEYBOARD gesture (Cmd+Q), so
          // the hand that summoned it is already on the keys: one Enter or
          // Space destroyed every unsynced edit, retained buffers included. A
          // destructive confirmation must not default to its destructive
          // control, and adding a safe exit does not help a keyboard user if
          // the focused control is still the unsafe one.
          //
          // DO NOT DELETE THIS AS REDUNDANT once the footer's order is read.
          // The footer has since been reordered - but only its two
          // non-destructive controls, to put the acting safe action rightmost.
          // "Quit and discard" is deliberately still FIRST in DOM order, so the
          // first tabbable descendant is still the destructive one and this
          // handler is the only thing standing between Cmd+Q and data loss. The
          // reorder made it more load-bearing, not less.
          const cancel = cancelButtonRef.current;
          // Fail safe: with nothing to move focus to, let Radix's own default
          // run rather than preventing it and leaving focus outside the trap.
          if (cancel === null) return;
          event.preventDefault();
          cancel.focus();
        }}
      >
        <DialogHeader>
          {/*
            Not "Saving - please wait", which this said until the retained
            buffer arrived and made it false twice over: nothing may be saving
            (a buffer retained across a host re-point has no transport at all,
            so it can never sync), and the user is no longer required to wait
            (`userCancelled` is a real exit). Wording follows the rest of the
            unsynced-edits family - `unsynced-close-dialog` and
            `unsynced-epic-move-dialog` both open "You have unsynced changes".
          */}
          <DialogTitle>You have unsynced changes.</DialogTitle>
          <DialogDescription>
            {`${epicCount} ${epicCount === 1 ? "task has" : "tasks have"} not finished syncing. Quitting continues on its own if they do, but some never will. Cancel to stay in the app, or quit and discard them.`}
          </DialogDescription>
        </DialogHeader>
        {displayedEntries.length > 0 ? (
          <ul
            data-testid="quit-intercept-epic-list"
            className="max-h-40 list-disc overflow-y-auto pl-5 text-ui-sm text-muted-foreground"
          >
            {displayedEntries.map((entry) => (
              <li key={entry.epicId}>{entry.title}</li>
            ))}
          </ul>
        ) : null}
        <DialogFooter>
          <Button
            variant="destructive"
            onClick={handleDiscard}
            data-testid="quit-intercept-discard"
          >
            Quit and discard
          </Button>
          {/*
            Inert by design - it carries no `onClick` at all. The dialog closes
            from the auto-proceed gate above once every affected session drains,
            so there is nothing for a click to do. It stays a distinct
            affordance from Cancel because the two mean opposite things about
            the quit: Wait keeps it pending, Cancel abandons it.

            `ghost`, and ranked below Cancel, because "keeps it pending" is not
            an outcome on the path that matters: a RETAINED buffer never drains,
            so the gate above holds open for ever by construction and waiting
            resolves nothing. This control used to carry `variant="default"` -
            the strongest weight in the footer on the one action that cannot
            complete.
          */}
          <Button variant="ghost" data-testid="quit-intercept-wait">
            Wait
          </Button>
          {/*
            Unconditional, and not a function of whether anything can still
            sync: a quit confirmation should always let the user not quit. Its
            absence is what made every other exit from this dialog destructive.

            Primary weight and last in DOM order - so it paints rightmost on
            `sm:` - because it is the only non-destructive action that acts.
            That is where this dialog family already puts the safe action:
            `unsynced-close-dialog` and `unsynced-epic-move-dialog` both order
            [destructive, safe] for exactly this reason, and
            `ui/confirm-destructive-dialog.tsx:69-98` reserves the same slot for
            the action its dialog is asking about.
          */}
          <Button
            ref={cancelButtonRef}
            variant="default"
            onClick={handleCancel}
            data-testid="quit-intercept-cancel"
          >
            Cancel
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function toRecord(value: unknown): Record<string, unknown> | null {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    return null;
  }
  return { ...value };
}

function parseQuitRequest(value: unknown): Omit<QuitRequest, "generation"> {
  if (Array.isArray(value)) {
    return { requestId: null, kind: null, snapshot: parseQuitSnapshot(value) };
  }
  const obj = toRecord(value);
  if (obj === null) {
    return { requestId: null, kind: null, snapshot: [] };
  }
  if (!Array.isArray(obj.snapshot)) {
    return { requestId: null, kind: null, snapshot: [] };
  }
  return {
    requestId:
      typeof obj.requestId === "string" && obj.requestId.length > 0
        ? obj.requestId
        : null,
    kind: obj.kind === "quit" || obj.kind === "close-window" ? obj.kind : null,
    snapshot: parseQuitSnapshot(obj.snapshot),
  };
}

function parseQuitSnapshot(
  value: unknown,
): ReadonlyArray<AppLifecycleUnsyncedEditsEntry> {
  if (!Array.isArray(value)) {
    return [];
  }
  return value.flatMap((entry) => {
    const obj = toRecord(entry);
    if (obj === null) {
      return [];
    }
    if (
      typeof obj.epicId !== "string" ||
      typeof obj.title !== "string" ||
      typeof obj.queueSize !== "number"
    ) {
      return [];
    }
    return [
      {
        epicId: obj.epicId,
        title: obj.title,
        queueSize: obj.queueSize,
        isDirty: typeof obj.isDirty === "boolean" ? obj.isDirty : undefined,
        // An absent field is an unknown durability, not a known-safe one -
        // main (ipc-parsers.ts parseUnsyncedSnapshot) refuses to answer for
        // it either, dropping the whole row rather than guessing. `true`
        // ("cannot claim it is safe to destroy") is the only reading that
        // can't be wrong in the direction that loses work.
        unsyncable: typeof obj.unsyncable === "boolean" ? obj.unsyncable : true,
      },
    ];
  });
}

/**
 * Test-only escape hatch onto `parseQuitSnapshot`. The dialog never renders
 * `unsyncable` on its own - it only reaches `mergeEntries` and, from there,
 * whatever later consumes `quitSnapshot` - so a DOM-level assertion in this
 * component's tests cannot see the exact defect this parser fixes (the field
 * being declared but always dropped).
 */
// eslint-disable-next-line react-refresh/only-export-components -- test-only parser export; see the doc comment above for why a DOM assertion can't reach this field.
export function __parseQuitSnapshotForTests(
  value: unknown,
): ReadonlyArray<AppLifecycleUnsyncedEditsEntry> {
  return parseQuitSnapshot(value);
}

function buildQuitDecisionPayload(
  requestId: string | null,
  decision: QuitDecision,
): QuitDecisionPayload {
  return requestId === null ? decision : { requestId, decision };
}

function mergeEntries(
  frozen: ReadonlyArray<AppLifecycleUnsyncedEditsEntry>,
  live: ReadonlyArray<UnsyncedEditsEntry>,
): ReadonlyArray<AppLifecycleUnsyncedEditsEntry> {
  const byId = new Map<string, AppLifecycleUnsyncedEditsEntry>();
  for (const entry of frozen) byId.set(entry.epicId, entry);
  // Prefer live values when both sides carry the same Epic - titles may have
  // been edited since the quit intercept fired, and queue sizes shift as
  // flushes land.
  for (const entry of live) byId.set(entry.epicId, entry);
  return Array.from(byId.values());
}

/**
 * Pushes the latest unsynced snapshot to main, debounced to avoid saturating
 * the IPC channel during rapid Y.Doc bursts. Fires on mount (100ms after the
 * provider wires up) and on every registry change. Exposes a cancellation
 * hook via `cancelRef` so the fresh-query responder can drop any in-flight
 * ambient push before replying - otherwise a debounced push firing right
 * after the fresh reply would overwrite the authoritative snapshot in main.
 */
function useDebouncedPushSnapshot(
  appLifecycle: AppLifecycleWindowBridge | null,
  snapshot: ReadonlyArray<UnsyncedEditsEntry>,
  cancelRef: React.RefObject<() => void>,
): void {
  const pendingRef = useRef<ReadonlyArray<UnsyncedEditsEntry>>(snapshot);

  useEffect(() => {
    pendingRef.current = snapshot;
  }, [snapshot]);

  useEffect(() => {
    if (appLifecycle?.onReleaseUnsyncedExitFence !== undefined) return;
    if (appLifecycle === null) {
      cancelRef.current = () => undefined;
      return;
    }
    const timer = setTimeout(() => {
      void appLifecycle.setUnsyncedEditsSnapshot(pendingRef.current);
    }, SNAPSHOT_DEBOUNCE_MS);
    cancelRef.current = () => {
      clearTimeout(timer);
    };
    return () => {
      clearTimeout(timer);
      cancelRef.current = () => undefined;
    };
  }, [appLifecycle, snapshot, cancelRef]);
}
