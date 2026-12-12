import { randomUUID } from "node:crypto";
import { dialog } from "electron";
import { log } from "../app/logger";
import { applyQuitDecision } from "../startup/quit-decision";
import { appIconBadgeWindows } from "../windows/app-icon-badge-windows";
import type {
  QuitDecision,
  UnsyncedEditsSnapshotEntry,
} from "../../ipc-contracts/app-lifecycle-types";
import type {
  IpcManagedWindow,
  IpcWindowRecord,
  RunnerIpcBridge,
  WindowUnsyncedSnapshot,
} from "./runner-ipc-bridge";

type OwnerExit =
  | { readonly kind: "quit"; readonly timeoutMs: number }
  | {
      readonly kind: "close-window";
      readonly windowId: string;
      readonly timeoutMs: number;
      readonly askNatively: () => Promise<boolean>;
    };

type UnsyncedExitScope =
  | OwnerExit
  | {
      readonly kind: "custom";
      readonly windowId: string | null;
      readonly confirm: () => Promise<boolean>;
    };

interface WindowWork {
  readonly record: IpcWindowRecord;
  readonly fresh: boolean;
  readonly rows: readonly {
    readonly row: UnsyncedEditsSnapshotEntry;
    readonly revision: string | number;
  }[];
}

interface AnsweredWork {
  readonly owner: WindowWork;
  readonly decision: QuitDecision | "native-close" | "native-quit";
}

interface DecisionWork {
  readonly owner: WindowWork;
  readonly decision: QuitDecision | "native-close" | "unanswered";
}

interface SealedExit {
  readonly release: () => void;
  readonly nativeClose: boolean;
}
interface UnsyncedExitAttempt {
  run<T>(proceed: () => T | Promise<T>): Promise<T | undefined>;
  seal(): Promise<SealedExit | undefined>;
  restorePresentation(): void;
}

export class UnsyncedExitGate {
  private readonly pendingScopes = new Set<string | null>();

  constructor(private readonly bridge: RunnerIpcBridge) {}

  async run<T>(
    scope: UnsyncedExitScope,
    proceed: () => T | Promise<T>,
  ): Promise<T | undefined> {
    if (scope.kind === "custom") {
      return this.runWithDecision(scope.windowId, scope.confirm, proceed);
    }
    const attempt = this.createAttempt(scope);
    const sealed = await attempt.run(attempt.seal);
    if (sealed === undefined) {
      attempt.restorePresentation();
      return undefined;
    }
    try {
      return await proceed();
    } finally {
      sealed.release();
    }
  }

  createAttempt(scope: OwnerExit): UnsyncedExitAttempt {
    const windowId = scope.kind === "quit" ? null : scope.windowId;
    let approved: readonly AnsweredWork[] | null = null;
    let nativeQuitDecision: Promise<boolean> | null = null;
    const confirmQuitAnyway = (): Promise<boolean> => {
      nativeQuitDecision ??= dialog
        .showMessageBox({
          type: "warning",
          message: "Traycer could not check for unsaved changes.",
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
      return nativeQuitDecision;
    };
    const windows = this.bridge.windowRegistry.records();
    const hidden = windows.filter(({ window }) => !window.isVisible());
    const focused = windows.find(({ window }) => window.isFocused());
    const isStillRegistered = (
      windowId: string,
      window: IpcManagedWindow,
    ): boolean =>
      this.bridge.windowRegistry.getRecordById(windowId)?.window === window &&
      !window.isDestroyed();
    const readWork = (
      snapshots: readonly WindowUnsyncedSnapshot[],
    ): readonly WindowWork[] =>
      snapshots.flatMap(({ record, snapshot, fresh }) => {
        const rows = snapshot
          .filter((row) => row.isDirty)
          .map((row) => ({
            row,
            revision: this.bridge.workRevision(record.windowId, row),
          }));
        return rows.length === 0 ? [] : [{ record, rows, fresh }];
      });
    const read = (fenceId: string | undefined) =>
      this.bridge.requestWindowUnsyncedSnapshots(windowId, scope.timeoutMs, {
        reviewOnly: true,
        ...(scope.kind === "quit" ? { requireHostAck: true } : {}),
        ...(fenceId === undefined ? {} : { fenceId }),
      });
    const askReviewed = async (
      work: readonly WindowWork[],
    ): Promise<readonly AnsweredWork[] | null> => {
      const answers = await this.ask(scope, work);
      if (answers === null) return null;
      const completed: AnsweredWork[] = [];
      let unanswered: WindowWork[] = [];
      const collect = (results: readonly DecisionWork[]) => {
        for (const { owner, decision } of results) {
          if (decision === "unanswered") unanswered.push(owner);
          else completed.push({ owner, decision });
        }
      };
      collect(answers);
      const retried = new Set<IpcManagedWindow>();
      while (unanswered.length > 0) {
        const snapshots = await read(undefined);
        const current = readWork(snapshots);
        unanswered = unanswered.filter(({ record }) => {
          const sample = snapshots.find(
            (entry) => entry.record.window === record.window,
          );
          return (
            sample !== undefined &&
            (!sample.fresh ||
              current.some((entry) => entry.record.window === record.window))
          );
        });
        const retry = current.filter(
          ({ record, fresh }) =>
            fresh &&
            !retried.has(record.window) &&
            unanswered.some((entry) => entry.record.window === record.window),
        );
        if (retry.length === 0) {
          if (unanswered.length === 0) break;
          if (!(await confirmQuitAnyway())) return null;
          completed.push(
            ...unanswered.map((owner): AnsweredWork => ({
              owner,
              decision: "native-quit",
            })),
          );
          break;
        }
        for (const { record } of retry) retried.add(record.window);
        unanswered = unanswered.filter(
          ({ record }) =>
            !retry.some((entry) => entry.record.window === record.window),
        );
        const retriedAnswers = await this.ask(scope, retry);
        if (retriedAnswers === null) return null;
        collect(retriedAnswers);
      }
      return completed;
    };
    const acceptStale = (snapshots: readonly WindowUnsyncedSnapshot[]) =>
      scope.kind !== "quit" || snapshots.every(({ fresh }) => fresh)
        ? Promise.resolve(true)
        : confirmQuitAnyway();
    return {
      run: (proceed) =>
        this.runWithDecision(
          windowId,
          async () => {
            let snapshots = await read(undefined);
            for (;;) {
              const work = readWork(snapshots);
              approved = await askReviewed(work);
              if (approved === null) return false;
              if (
                scope.kind !== "quit" ||
                work.length === 0 ||
                snapshots.every(({ fresh }) => fresh) ||
                approved.some(({ decision }) => decision === "native-quit")
              ) {
                return acceptStale(snapshots);
              }
              // A window can recover while the renderer prompt is open.
              // Decide whether a fallback is still needed from a new sample.
              snapshots = await read(undefined);
              if (coversWork(approved, readWork(snapshots))) {
                return acceptStale(snapshots);
              }
            }
          },
          proceed,
        ),
      seal: async () => {
        const fenceId = randomUUID();
        const release = () =>
          this.bridge.releaseUnsyncedExitFence(windowId, fenceId);
        let nativeClose = false;
        const held = await this.runWithDecision(
          windowId,
          async () => {
            while (approved !== null) {
              // Review without holding input first. The final fenced read
              // also catches edits admitted while this read was in flight.
              const reviewed = await read(undefined);
              const review = readWork(reviewed);
              if (!coversWork(approved, review)) {
                approved = await askReviewed(review);
                continue;
              }
              if (!(await acceptStale(reviewed))) return false;
              const snapshots = await read(fenceId);
              const sampled = new Set(
                snapshots.map(({ record }) => record.window),
              );
              const joined = () =>
                this.bridge.windowRegistry
                  .records()
                  .some(
                    ({ windowId: id, window }) =>
                      (windowId === null || windowId === id) &&
                      (scope.kind === "quit" ||
                        this.bridge.appLifecycleReadyWindowIds.has(id)) &&
                      !sampled.has(window),
                  );
              if (joined()) {
                release();
                continue;
              }
              const work = readWork(snapshots);
              if (!coversWork(approved, work)) {
                release();
                approved = await askReviewed(work);
                continue;
              }
              if (!(await acceptStale(snapshots))) return false;
              if (scope.kind === "quit" && joined()) {
                release();
                continue;
              }

              const unsealed = snapshots.find(
                ({ record, heldFenceId }) =>
                  this.bridge.exitFenceCapableWindowIds.has(record.windowId) &&
                  heldFenceId !== fenceId,
              );
              const nativeApproval = approved.find(
                ({ decision }) => decision === "native-close",
              );
              if (
                scope.kind === "close-window" &&
                nativeApproval !== undefined &&
                snapshots.some(
                  (sample) =>
                    sample.record.window ===
                      nativeApproval.owner.record.window &&
                    (!sample.fresh || sample === unsealed),
                )
              ) {
                nativeClose = true;
                return true;
              }
              if (unsealed === undefined) return true;
              if (scope.kind === "quit") {
                if (!(await confirmQuitAnyway())) return false;
                if (joined()) {
                  release();
                  continue;
                }
                return true;
              }
              release();
              if (!(await scope.askNatively())) return false;
              const owner = work[0] ?? {
                record: unsealed.record,
                fresh: unsealed.fresh,
                rows: [],
              };
              approved = [{ owner, decision: "native-close" }];
            }
            return false;
          },
          () => ({ release, nativeClose }),
        );
        if (held === undefined) release();
        return held;
      },
      restorePresentation: () => {
        for (const { windowId: id, window } of hidden) {
          if (
            (windowId === null || id === windowId) &&
            isStillRegistered(id, window) &&
            window.isVisible() &&
            window.hide !== undefined
          ) {
            window.hide();
            appIconBadgeWindows.hidden(id);
          }
        }
        if (
          focused !== undefined &&
          isStillRegistered(focused.windowId, focused.window) &&
          !focused.window.isFocused()
        ) {
          this.bridge.windowRegistry.focusById(focused.windowId);
        }
      },
    };
  }

  private async runWithDecision<T>(
    windowId: string | null,
    confirm: () => Promise<boolean>,
    proceed: () => T | Promise<T>,
  ): Promise<T | undefined> {
    if (
      this.pendingScopes.has(null) ||
      this.pendingScopes.has(windowId) ||
      (windowId === null && this.pendingScopes.size > 0)
    ) {
      return undefined;
    }

    this.pendingScopes.add(windowId);
    try {
      if (!(await confirm())) return undefined;
    } catch (error) {
      log.warn("[desktop] unsynced exit decision failed", { windowId, error });
      return undefined;
    } finally {
      this.pendingScopes.delete(windowId);
    }
    return proceed();
  }

  private async ask(
    scope: OwnerExit,
    work: readonly WindowWork[],
  ): Promise<readonly DecisionWork[] | null> {
    const cancelled = new Error("Unsynced exit cancelled");
    try {
      const answered = await Promise.all(
        work.map(async (owner) => {
          const { record, rows } = owner;
          const decision = await this.bridge
            .requestQuitDecision(
              record,
              scope.kind,
              rows.map(({ row }) => row),
            )
            .catch(async (error: unknown) => {
              if (error === cancelled) throw error;
              if (scope.kind === "quit") return "unanswered" as const;
              return (await scope.askNatively())
                ? ("native-close" as const)
                : ("userCancelled" as const);
            });
          if (decision !== "native-close" && decision !== "unanswered") {
            applyQuitDecision(decision, {
              authorizeQuitAfterFlush: () => undefined,
              stayOpen: () => {
                throw cancelled;
              },
            });
          }
          return { owner, decision };
        }),
      );
      return answered;
    } catch (error) {
      for (const { record } of work) {
        this.bridge.quitDecisions.rejectWindow(record.windowId, cancelled);
      }
      if (error === cancelled) return null;
      throw error;
    }
  }
}

function coversWork(
  approved: readonly AnsweredWork[],
  current: readonly WindowWork[],
): boolean {
  return current.every(({ record, rows, fresh }) => {
    const covered = approved.find(
      ({ owner, decision }) =>
        owner.record.window === record.window &&
        (!fresh || decision !== "proceed"),
    );
    return rows.every(
      ({ row, revision }) =>
        covered?.owner.rows.some(
          (entry) =>
            entry.row.epicId === row.epicId && entry.revision === revision,
        ) === true,
    );
  });
}
