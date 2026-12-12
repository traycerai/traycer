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

type QuitScope = Extract<OwnerExit, { readonly kind: "quit" }>;
type CloseWindowScope = Extract<OwnerExit, { readonly kind: "close-window" }>;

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

interface AnsweredCloseWork {
  readonly owner: WindowWork;
  readonly decision: QuitDecision | "native-close";
}

interface DecisionWork {
  readonly owner: WindowWork;
  readonly decision: QuitDecision | "unanswered";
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
interface QuitExitAttempt extends UnsyncedExitAttempt {
  /** Whether a window registered after this attempt began. */
  windowJoined(): boolean;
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
    const attempt =
      scope.kind === "quit"
        ? this.createQuitAttempt(scope)
        : this.createCloseWindowAttempt(scope);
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

  createAttempt(scope: QuitScope): QuitExitAttempt;
  createAttempt(scope: CloseWindowScope): UnsyncedExitAttempt;
  createAttempt(scope: OwnerExit): UnsyncedExitAttempt {
    return scope.kind === "quit"
      ? this.createQuitAttempt(scope)
      : this.createCloseWindowAttempt(scope);
  }

  private createQuitAttempt(scope: QuitScope): QuitExitAttempt {
    const windowId = null;
    const confirmCouldNotCheck = (): Promise<boolean> =>
      dialog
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
    const windows = this.bridge.windowRegistry.records();
    const members = new Set(windows.map(({ window }) => window));
    const hidden = windows.filter(({ window }) => !window.isVisible());
    const focused = windows.find(({ window }) => window.isFocused());
    const isStillRegistered = (
      windowId: string,
      window: IpcManagedWindow,
    ): boolean =>
      this.bridge.windowRegistry.getRecordById(windowId)?.window === window &&
      !window.isDestroyed();
    // A window registered after this attempt began was never reviewed. The
    // registration is latched when it happens, even if the window is gone
    // again: pending questions are withdrawn and the attempt is abandoned at
    // once; a repeated Quit starts a new attempt. A registration while the
    // system box is open is covered by its answer.
    const registry = this.bridge.windowRegistry;
    let joined = false;
    let quitAnyway = false;
    let box: Promise<boolean> | null = null;
    const watchRegistrations = (): void => {
      if (joined || box !== null) return;
      if (registry.records().every(({ window }) => members.has(window))) return;
      joined = true;
      for (const { windowId: id } of registry.records()) {
        this.bridge.quitDecisions.rejectWindow(
          id,
          new Error("A window joined the quit"),
        );
      }
    };
    registry.on("change", watchRegistrations);
    const stopWatching = (): void => registry.off("change", watchRegistrations);
    const windowJoined = (): boolean => joined && !quitAnyway;
    // The verdict closes every way a window or a renderer could join or be
    // replaced, in the same step that records it.
    const reachVerdict = (): void => {
      stopWatching();
      this.bridge.closeExitAdmission(true);
    };
    const read = (fenceId: string | undefined) =>
      this.bridge.requestWindowUnsyncedSnapshots(windowId, scope.timeoutMs, {
        reviewOnly: true,
        requireHostAck: true,
        ...(fenceId === undefined ? {} : { fenceId }),
      });
    // A window that closed while a read was in flight is no longer a member.
    const sample = async (
      fenceId: string | undefined,
    ): Promise<readonly WindowUnsyncedSnapshot[]> =>
      (await read(fenceId)).filter(({ record }) =>
        isStillRegistered(record.windowId, record.window),
      );
    const dirtyWork = (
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
    // What a person explicitly discarded, by window and the revision they saw.
    const consented = new Map<IpcManagedWindow, Map<string, string | number>>();
    const consent = ({ record, rows }: WindowWork): void => {
      consented.set(
        record.window,
        new Map(rows.map(({ row, revision }) => [row.epicId, revision])),
      );
    };
    // A sample is checked when every member answered it, holds no dirty row
    // beyond what was discarded at the revision the person saw, and, for the
    // final read, holds this attempt's fence in the renderer that took it.
    const isChecked = (
      snapshots: readonly WindowUnsyncedSnapshot[],
      fence:
        | { readonly id: string; readonly epochs: ReadonlyMap<string, number> }
        | undefined,
    ): boolean =>
      snapshots.every(
        ({ record, fresh, heldFenceId }) =>
          fresh &&
          (fence === undefined ||
            (heldFenceId === fence.id &&
              this.bridge.appLifecycleReadyWindowIds.has(record.windowId) &&
              this.bridge.rendererEpoch(record.windowId) ===
                fence.epochs.get(record.windowId))),
      ) &&
      dirtyWork(snapshots).every(({ record, rows }) =>
        rows.every(
          ({ row, revision }) =>
            consented.get(record.window)?.get(row.epicId) === revision,
        ),
      );
    let reviewed = false;
    let reevaluated = false;
    // Something could not be checked. Nobody is asked again: one fresh look
    // at what is already known, once, and otherwise the one system box.
    const couldNotCheck = async (): Promise<boolean> => {
      if (!reevaluated) {
        reevaluated = true;
        const snapshots = await sample(undefined);
        if (windowJoined()) return false;
        if (isChecked(snapshots, undefined)) return true;
      }
      box ??= confirmCouldNotCheck();
      if (!(await box)) return false;
      quitAnyway = true;
      reachVerdict();
      return true;
    };
    const abandon = (): false => {
      stopWatching();
      return false;
    };
    return {
      run: (proceed) =>
        this.runWithDecision(
          windowId,
          async () => {
            if (windowJoined()) return abandon();
            const snapshots = await sample(undefined);
            if (windowJoined()) return abandon();
            // Every window that answered its sample is asked once, whatever
            // happened to the others.
            const answers = await this.ask(
              scope,
              dirtyWork(snapshots.filter(({ fresh }) => fresh)),
            );
            if (answers === null || windowJoined()) return abandon();
            let unconsented = snapshots.some(({ fresh }) => !fresh);
            for (const { owner, decision } of answers) {
              if (decision === "userConfirmedDiscard") consent(owner);
              else unconsented = true;
            }
            if (!unconsented) {
              reviewed = true;
              return true;
            }
            if (!(await couldNotCheck())) return abandon();
            reviewed = true;
            return true;
          },
          proceed,
        ),
      windowJoined,
      seal: async () => {
        const fenceId = randomUUID();
        const release = () =>
          this.bridge.releaseUnsyncedExitFence(windowId, fenceId);
        const held = await this.runWithDecision(
          windowId,
          async () => {
            while (reviewed) {
              if (quitAnyway) return true;
              if (windowJoined()) return abandon();
              const epochs = new Map(
                registry
                  .records()
                  .map(({ windowId: id }) => [
                    id,
                    this.bridge.rendererEpoch(id),
                  ]),
              );
              const snapshots = await sample(fenceId);
              if (windowJoined()) {
                release();
                return abandon();
              }
              if (isChecked(snapshots, { id: fenceId, epochs })) {
                reachVerdict();
                return true;
              }
              release();
              if (!(await couldNotCheck())) return abandon();
            }
            return false;
          },
          () => ({ release, nativeClose: false }),
        );
        if (held === undefined) release();
        return held;
      },
      restorePresentation: () => {
        stopWatching();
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

  private createCloseWindowAttempt(
    scope: CloseWindowScope,
  ): UnsyncedExitAttempt {
    const windowId = scope.windowId;
    let approved: readonly AnsweredCloseWork[] | null = null;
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
        ...(fenceId === undefined ? {} : { fenceId }),
      });
    return {
      run: (proceed) =>
        this.runWithDecision(
          windowId,
          async () => {
            approved = await this.askClose(
              scope,
              readWork(await read(undefined)),
            );
            return approved !== null;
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
              const review = readWork(await read(undefined));
              if (!coversWork(approved, review)) {
                approved = await this.askClose(scope, review);
                continue;
              }
              const snapshots = await read(fenceId);
              const sampled = new Set(
                snapshots.map(({ record }) => record.window),
              );
              const joined = this.bridge.windowRegistry
                .records()
                .some(
                  ({ windowId: id, window }) =>
                    (windowId === null || windowId === id) &&
                    this.bridge.appLifecycleReadyWindowIds.has(id) &&
                    !sampled.has(window),
                );
              if (joined) {
                release();
                continue;
              }

              const work = readWork(snapshots);
              if (!coversWork(approved, work)) {
                release();
                approved = await this.askClose(scope, work);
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
              release();
              if (scope.kind !== "close-window" || !(await scope.askNatively()))
                return false;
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
    scope: QuitScope,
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
              return "unanswered" as const;
            });
          if (decision !== "unanswered") {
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

  private async askClose(
    scope: CloseWindowScope,
    work: readonly WindowWork[],
  ): Promise<readonly AnsweredCloseWork[] | null> {
    const cancelled = new Error("Unsynced exit cancelled");
    try {
      return await Promise.all(
        work.map(async (owner) => {
          const { record, rows } = owner;
          const decision = await this.bridge
            .requestQuitDecision(
              record,
              scope.kind,
              rows.map(({ row }) => row),
            )
            .catch(async (error: unknown) => {
              return (await scope.askNatively())
                ? "native-close"
                : "userCancelled";
            });
          if (decision !== "native-close") {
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
  approved: readonly AnsweredCloseWork[],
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
