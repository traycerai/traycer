import { dialog } from "electron";
import { log } from "../app/logger";
import { applyQuitDecision } from "../startup/quit-decision";
import { appIconBadgeWindows } from "../windows/app-icon-badge-windows";
import type { UnsyncedEditsSnapshot } from "../../ipc-contracts/app-lifecycle-types";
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

type UnsyncedExitScope = QuitScope | CloseWindowScope | CustomScope;

export type CloseWindowOutcome = "proceed" | "native-close" | "cancelled";

export interface QuitExitAttempt {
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
    scope: UnsyncedExitScope,
    proceed: () => T | Promise<T>,
  ): Promise<T | undefined> {
    if (scope.kind === "custom") {
      return this.runSerialized<T | undefined>(
        scope.windowId,
        async () => ((await scope.confirm()) ? await proceed() : undefined),
        undefined,
      );
    }
    if (scope.kind === "quit") {
      const attempt = this.createQuitAttempt(scope);
      if (!(await attempt.check())) {
        attempt.restorePresentation();
        return undefined;
      }
      return proceed();
    }
    const attempt = this.createCloseWindowAttempt(scope);
    if ((await attempt.check()) === "cancelled") {
      attempt.restorePresentation();
      return undefined;
    }
    return proceed();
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
            if (dirtyWindows.length === 1) {
              const only = dirtyWindows[0];
              return this.askQuitWindow(only.record, only.rows, false);
            }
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
            const aggregatedRows = aggregateUnsyncedSnapshots(
              dirtyWindows.map(({ rows }) => rows),
            );
            const unsubscribe = this.bridge.onUnsyncedSnapshotsChanged(() => {
              if (!this.bridge.hasUnsyncedEdits()) {
                this.bridge.quitDecisions.resolveWindowAndWithdraw(
                  target.record.windowId,
                  "proceed",
                );
              }
            });
            try {
              if (!this.bridge.hasUnsyncedEdits()) return true;
              return await this.askQuitWindow(
                target.record,
                aggregatedRows,
                true,
              );
            } finally {
              unsubscribe();
            }
          },
          false,
        ),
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
  ): Promise<boolean> {
    try {
      const decision = await this.bridge.requestQuitDecision(
        record,
        "quit",
        rows,
        aggregated,
      );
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
      return this.askQuitNatively();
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
