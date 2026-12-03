import { randomUUID } from "node:crypto";
import { log } from "../app/logger";
import { applyQuitDecision } from "../startup/quit-decision";
import { appIconBadgeWindows } from "../windows/app-icon-badge-windows";
import type { IpcManagedWindow, RunnerIpcBridge } from "./runner-ipc-bridge";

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

type ApprovedWork = Map<IpcManagedWindow, Map<string, string | number>>;
interface UnsyncedExitAttempt {
  run<T>(proceed: () => T | Promise<T>): Promise<T | undefined>;
  seal(): Promise<(() => void) | undefined>;
  restorePresentation(): void;
}

export class UnsyncedExitGate {
  private readonly pendingScopes = new Set<string | null>();

  constructor(private readonly bridge: RunnerIpcBridge) {}

  run<T>(
    scope: UnsyncedExitScope,
    proceed: () => T | Promise<T>,
  ): Promise<T | undefined> {
    if (scope.kind === "custom") {
      return this.runWithDecision(scope.windowId, scope.confirm, proceed);
    }
    return this.createAttempt(scope).run(proceed);
  }

  createAttempt(scope: OwnerExit): UnsyncedExitAttempt {
    const windowId = scope.kind === "quit" ? null : scope.windowId;
    const discardApproved: ApprovedWork = new Map();
    const windows = this.bridge.windowRegistry.records();
    const hidden = windows.filter(({ window }) => !window.isVisible());
    const focused = windows.find(({ window }) => window.isFocused());
    const isStillRegistered = (
      windowId: string,
      window: IpcManagedWindow,
    ): boolean =>
      this.bridge.windowRegistry.getRecordById(windowId)?.window === window &&
      !window.isDestroyed();
    return {
      run: (proceed) =>
        this.runWithDecision(
          windowId,
          () => this.confirm(scope, windowId, discardApproved, undefined),
          proceed,
        ),
      seal: async () => {
        const fenceId = randomUUID();
        const release = () =>
          this.bridge.releaseUnsyncedExitFence(windowId, fenceId);
        const held = await this.runWithDecision(
          windowId,
          () => this.confirm(scope, windowId, discardApproved, fenceId),
          () => release,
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

  private async confirm(
    scope: OwnerExit,
    windowId: string | null,
    discardApproved: ApprovedWork,
    fenceId: string | undefined,
  ): Promise<boolean> {
    const synced: ApprovedWork = new Map();
    for (;;) {
      const snapshots = await this.bridge.requestWindowUnsyncedSnapshots(
        windowId,
        scope.timeoutMs,
        { reviewOnly: true, ...(fenceId === undefined ? {} : { fenceId }) },
      );
      const affected = snapshots.flatMap(({ record, snapshot, fresh }) => {
        const consent = discardApproved.get(record.window);
        const supersededCache = fresh ? undefined : synced.get(record.window);
        const pending = snapshot.flatMap((row) => {
          if (!row.isDirty) return [];
          const revision = this.bridge.workRevision(record.windowId, row);
          if (
            consent?.get(row.epicId) === revision ||
            supersededCache?.get(row.epicId) === revision
          )
            return [];
          return [{ row, revision }];
        });
        return pending.length > 0 ? [{ record, pending }] : [];
      });
      if (affected.length === 0) {
        if (fenceId === undefined) return true;
        const sampled = new Set(snapshots.map(({ record }) => record.window));
        const joined = this.bridge.windowRegistry
          .records()
          .some(
            ({ windowId: id, window }) =>
              (windowId === null || windowId === id) &&
              this.bridge.appLifecycleReadyWindowIds.has(id) &&
              !sampled.has(window),
          );
        if (joined) continue;
        return snapshots.every(
          ({ record, heldFenceId }) =>
            !this.bridge.exitFenceCapableWindowIds.has(record.windowId) ||
            heldFenceId === fenceId,
        );
      }

      if (fenceId !== undefined) {
        this.bridge.releaseUnsyncedExitFence(windowId, fenceId);
      }
      const cancelled = new Error("Unsynced exit cancelled");
      try {
        await Promise.all(
          affected.map(async ({ record, pending }) => {
            const decision = await this.bridge
              .requestQuitDecision(
                record,
                scope.kind,
                pending.map(({ row }) => row),
              )
              .catch(async (error: unknown) => {
                if (scope.kind !== "close-window") throw error;
                return (await scope.askNatively())
                  ? "userConfirmedDiscard"
                  : "userCancelled";
              });
            applyQuitDecision(decision, {
              authorizeQuitAfterFlush: () => undefined,
              stayOpen: () => {
                throw cancelled;
              },
            });
            const approvals =
              decision === "userConfirmedDiscard" ? discardApproved : synced;
            const consent =
              approvals.get(record.window) ??
              new Map<string, string | number>();
            for (const { row, revision } of pending) {
              consent.set(row.epicId, revision);
            }
            approvals.set(record.window, consent);
          }),
        );
      } catch (error) {
        for (const { record } of affected) {
          this.bridge.quitDecisions.rejectWindow(record.windowId, cancelled);
        }
        if (error === cancelled) return false;
        throw error;
      }
    }
  }
}
