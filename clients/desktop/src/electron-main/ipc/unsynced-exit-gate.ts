import { dialog } from "electron";
import { log } from "../app/logger";
import { applyQuitDecision } from "../startup/quit-decision";
import { appIconBadgeWindows } from "../windows/app-icon-badge-windows";
import type { UnsyncedEditsSnapshot } from "../../ipc-contracts/app-lifecycle-types";
import { RunnerHostEvent } from "../../ipc-contracts/ipc-channels";
import { aggregateUnsyncedSnapshots } from "./lifecycle-ipc";
import type {
  IpcManagedWindow,
  IpcWindowRecord,
  RunnerIpcBridge,
} from "./runner-ipc-bridge";

type QuitScope = { readonly kind: "quit"; readonly timeoutMs: number };

type CloseWindowScope = {
  readonly kind: "close-window";
  readonly windowId: string;
  readonly timeoutMs: number;
  readonly askNatively: () => Promise<boolean>;
};

type CustomScope = {
  readonly kind: "custom";
  readonly windowId: string | null;
  readonly confirm: () => Promise<boolean>;
};

export type CloseWindowOutcome = "proceed" | "native-close" | "cancelled";

// The prompt combines tasks, but discard only covers the contributing
// windows. A zero queue can still hold text that has nowhere to sync.
interface UnsavedRow {
  readonly window: IpcManagedWindow;
  readonly row: UnsyncedEditsSnapshot[number];
}

function includesRow(
  rows: readonly UnsavedRow[],
  { window, row }: UnsavedRow,
): boolean {
  return rows.some(
    ({ window: source, row: seen }) =>
      source === window &&
      seen.epicId === row.epicId &&
      seen.queueSize === row.queueSize &&
      seen.title === row.title,
  );
}

function currentUnsaved(bridge: RunnerIpcBridge): UnsavedRow[] {
  return bridge.windowRegistry
    .records()
    .flatMap(({ windowId, window }) =>
      window.isDestroyed()
        ? []
        : (bridge.unsyncedEditsSnapshots.get(windowId) ?? [])
            .filter((row) => row.isDirty && row.unsyncable)
            .map((row) => ({ window, row })),
    );
}

export interface QuitExitAttempt {
  allowsCommit(): boolean;
  dispose(): void;
  check(): Promise<boolean>;
  restorePresentation(): void;
}

export interface CloseWindowExitAttempt {
  check(): Promise<CloseWindowOutcome>;
  restorePresentation(): void;
}

function capturePresentation(
  bridge: RunnerIpcBridge,
  scopeWindowId: string | null,
): () => void {
  const windows = bridge.windowRegistry.records();
  const hidden = windows.filter(({ window }) => !window.isVisible());
  const focused = windows.find(({ window }) => window.isFocused());
  const isStillRegistered = (
    windowId: string,
    window: IpcManagedWindow,
  ): boolean =>
    bridge.windowRegistry.getRecordById(windowId)?.window === window &&
    !window.isDestroyed();
  return () => {
    for (const { windowId, window } of hidden) {
      if (
        (scopeWindowId === null || windowId === scopeWindowId) &&
        isStillRegistered(windowId, window) &&
        window.isVisible() &&
        window.hide !== undefined
      ) {
        window.hide();
        appIconBadgeWindows.hidden(windowId);
      }
    }
    if (
      focused !== undefined &&
      isStillRegistered(focused.windowId, focused.window) &&
      !focused.window.isFocused()
    ) {
      bridge.windowRegistry.focusById(focused.windowId);
    }
  };
}

export class UnsyncedExitGate {
  private readonly pendingScopes = new Set<string | null>();

  constructor(private readonly bridge: RunnerIpcBridge) {}

  async run<T>(
    scope: CustomScope,
    proceed: () => T | Promise<T>,
  ): Promise<T | undefined> {
    return this.runSerialized<T | undefined>(
      scope.windowId,
      async () => ((await scope.confirm()) ? await proceed() : undefined),
      undefined,
    );
  }

  createAttempt(scope: QuitScope): QuitExitAttempt;
  createAttempt(scope: CloseWindowScope): CloseWindowExitAttempt;
  createAttempt(
    scope: QuitScope | CloseWindowScope,
  ): QuitExitAttempt | CloseWindowExitAttempt {
    return scope.kind === "quit"
      ? this.createQuitAttempt(scope)
      : this.createCloseWindowAttempt(scope);
  }

  private createQuitAttempt(scope: QuitScope): QuitExitAttempt {
    const restorePresentation = capturePresentation(this.bridge, null);
    let shown: UnsavedRow[] = [];
    let discarded = false;
    let stop: (() => void) | undefined;
    // Once a row clears or changes, a later edit cannot inherit its consent.
    // Identical uninterrupted rows carry no edit revision on this wire.
    const narrow = () => {
      const live = currentUnsaved(this.bridge);
      shown = shown.filter((entry) => includesRow(live, entry));
    };
    return {
      check: () =>
        this.runSerialized(
          null,
          async () => {
            const snapshots = await this.bridge.requestWindowUnsyncedSnapshots(
              null,
              scope.timeoutMs,
              { reviewOnly: true },
            );
            const dirtyWindows = snapshots.flatMap(({ record, snapshot }) => {
              if (
                this.bridge.windowRegistry.getRecordById(record.windowId)
                  ?.window !== record.window ||
                record.window.isDestroyed()
              ) {
                return [];
              }
              const rows = snapshot.filter((row) => row.isDirty);
              return rows.length === 0 ? [] : [{ record, rows }];
            });
            if (dirtyWindows.length === 0) return true;
            const dirtyById = new Map(
              dirtyWindows.map(
                (entry) => [entry.record.windowId, entry] as const,
              ),
            );
            const recency =
              this.bridge.windowRegistry.windowIdsByRecency?.() ?? [];
            const mruDirty = recency
              .map((id) => dirtyById.get(id))
              .find((entry) => entry !== undefined);
            const mruId = this.bridge.windowRegistry.mostRecentlyFocusedId();
            const target =
              mruDirty ??
              (mruId === null ? undefined : dirtyById.get(mruId)) ??
              dirtyWindows[0];
            shown = dirtyWindows.flatMap(({ record, rows }) =>
              rows
                .filter((row) => row.unsyncable)
                .map((row) => ({ window: record.window, row })),
            );
            stop = this.bridge.onUnsyncedSnapshotsChanged(narrow);
            const aggregatedRows = aggregateUnsyncedSnapshots(
              dirtyWindows.map(({ rows }) => rows),
            );
            let previousDirtyEpicIds = new Set(
              aggregatedRows.map((row) => row.epicId),
            );
            let snapshotRevision = 0;
            let lastSnapshotKey = JSON.stringify(aggregatedRows);
            const unsubscribe = this.bridge.onUnsyncedSnapshotsChanged(() => {
              const currentDirty = this.bridge
                .getUnsyncedEditsSnapshot()
                .filter((row) => row.isDirty);
              if (currentDirty.length === 0) {
                this.bridge.quitDecisions.resolveWindowAndWithdraw(
                  target.record.windowId,
                  "proceed",
                );
                return;
              }
              const nextKey = JSON.stringify(currentDirty);
              if (nextKey === lastSnapshotKey) return;
              lastSnapshotKey = nextKey;
              const requestId = this.bridge.quitDecisions.activeRequestId(
                target.record.windowId,
              );
              if (requestId !== null) {
                snapshotRevision += 1;
                const addedEpic = currentDirty.some(
                  (row) => !previousDirtyEpicIds.has(row.epicId),
                );
                previousDirtyEpicIds = new Set(
                  currentDirty.map((row) => row.epicId),
                );
                const updated = currentUnsaved(this.bridge);
                if (
                  addedEpic ||
                  updated.some((entry) => !includesRow(shown, entry))
                ) {
                  this.bridge.quitDecisions.setRequiredSnapshotRevision(
                    target.record.windowId,
                    requestId,
                    snapshotRevision,
                  );
                }
                shown = updated;
                this.bridge.safeSendToWindow(
                  target.record.windowId,
                  RunnerHostEvent.quitRequested,
                  {
                    requestId,
                    kind: "quit",
                    aggregated: true,
                    snapshot: currentDirty,
                    refresh: true,
                    snapshotRevision,
                  },
                );
              }
            });
            try {
              if (!this.bridge.hasUnsyncedEdits()) return true;
              return await this.askQuitWindow(
                target.record,
                aggregatedRows,
                true,
                () => {
                  discarded = true;
                },
              );
            } finally {
              unsubscribe();
            }
          },
          false,
        ),
      // The existing final drain records each window before aggregating.
      // Read those rows at commit, including pushes during browser capture.
      allowsCommit: () =>
        currentUnsaved(this.bridge).every(
          (entry) => discarded && includesRow(shown, entry),
        ),
      dispose: () => stop?.(),
      restorePresentation,
    };
  }

  private createCloseWindowAttempt(
    scope: CloseWindowScope,
  ): CloseWindowExitAttempt {
    const restorePresentation = capturePresentation(
      this.bridge,
      scope.windowId,
    );
    return {
      check: () =>
        this.runSerialized<CloseWindowOutcome>(
          scope.windowId,
          async () => {
            const snapshots = await this.bridge.requestWindowUnsyncedSnapshots(
              scope.windowId,
              scope.timeoutMs,
              { reviewOnly: true },
            );
            const entry = snapshots[0];
            if (entry === undefined) return "proceed";
            const dirtyRows = entry.snapshot.filter((row) => row.isDirty);
            if (dirtyRows.length === 0) return "proceed";
            try {
              const decision = await this.bridge.requestQuitDecision(
                entry.record,
                "close-window",
                dirtyRows,
                false,
              );
              let outcome: CloseWindowOutcome = "cancelled";
              applyQuitDecision(decision, {
                authorizeQuitAfterFlush: () => {
                  outcome = "proceed";
                },
                stayOpen: () => {
                  outcome = "cancelled";
                },
              });
              return outcome;
            } catch {
              if (
                this.bridge.isDisposed() ||
                entry.record.window.isDestroyed()
              ) {
                return "cancelled";
              }
              const remaining = this.bridge.unsyncedEditsSnapshots.get(
                scope.windowId,
              );
              if (!remaining?.some((row) => row.isDirty)) {
                return this.bridge.appLifecycleReadyWindowIds.has(
                  scope.windowId,
                )
                  ? "proceed"
                  : "native-close";
              }
              return (await scope.askNatively()) ? "native-close" : "cancelled";
            }
          },
          "cancelled",
        ),
      restorePresentation,
    };
  }

  private async askQuitWindow(
    record: IpcWindowRecord,
    rows: UnsyncedEditsSnapshot,
    aggregated: boolean,
    confirmDiscard: () => void,
  ): Promise<boolean> {
    try {
      const decision = await this.bridge.requestQuitDecision(
        record,
        "quit",
        rows,
        aggregated,
      );
      if (decision === "proceed" && this.bridge.hasUnsyncedEdits()) {
        return false;
      }
      if (decision === "userConfirmedDiscard") confirmDiscard();
      let proceed = false;
      applyQuitDecision(decision, {
        authorizeQuitAfterFlush: () => {
          proceed = true;
        },
        stayOpen: () => {
          proceed = false;
        },
      });
      return proceed;
    } catch {
      if (this.bridge.isDisposed()) return false;
      if (!this.bridge.hasUnsyncedEdits()) return true;
      const accepted = await this.askQuitNatively();
      if (accepted) confirmDiscard();
      return accepted;
    }
  }

  private askQuitNatively(): Promise<boolean> {
    return dialog
      .showMessageBox({
        type: "warning",
        message: "You have unsynced changes.",
        buttons: ["Quit anyway", "Cancel"],
        defaultId: 1,
        cancelId: 1,
        noLink: true,
      })
      .then(({ response }) => response === 0)
      .catch((error: unknown) => {
        log.warn("[desktop] unsynced quit message failed", { error });
        return false;
      });
  }

  private async runSerialized<T>(
    windowId: string | null,
    work: () => Promise<T>,
    rejectedValue: T,
  ): Promise<T> {
    if (
      this.pendingScopes.has(null) ||
      this.pendingScopes.has(windowId) ||
      (windowId === null && this.pendingScopes.size > 0)
    ) {
      return rejectedValue;
    }
    this.pendingScopes.add(windowId);
    try {
      return await work();
    } catch (error: unknown) {
      log.warn("[desktop] unsynced exit decision failed", { windowId, error });
      return rejectedValue;
    } finally {
      this.pendingScopes.delete(windowId);
    }
  }
}
