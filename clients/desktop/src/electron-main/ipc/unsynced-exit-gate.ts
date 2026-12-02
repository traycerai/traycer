import { log } from "../app/logger";
import { applyQuitDecision } from "../startup/quit-decision";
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

interface UnsyncedExitAttempt {
  run<T>(proceed: () => T | Promise<T>): Promise<T | undefined>;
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
    const discardApproved = new Map<IpcManagedWindow, Set<string>>();
    return {
      run: (proceed) =>
        this.runWithDecision(
          windowId,
          () => this.confirm(scope, windowId, discardApproved),
          proceed,
        ),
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
    discardApproved: Map<IpcManagedWindow, Set<string>>,
  ): Promise<boolean> {
    const synced = new Map<IpcManagedWindow, ReadonlySet<string>>();
    for (;;) {
      const snapshots = await this.bridge.requestWindowUnsyncedSnapshots(
        windowId,
        scope.timeoutMs,
      );
      const affected = snapshots.flatMap(({ record, snapshot, fresh }) => {
        const consent = discardApproved.get(record.window);
        const supersededCache = fresh ? undefined : synced.get(record.window);
        const pending = snapshot.filter(
          (row) =>
            row.isDirty &&
            consent?.has(row.epicId) !== true &&
            supersededCache?.has(row.epicId) !== true,
        );
        return pending.length > 0 ? [{ record, pending }] : [];
      });
      if (affected.length === 0) return true;

      const cancelled = new Error("Unsynced exit cancelled");
      try {
        await Promise.all(
          affected.map(async ({ record, pending }) => {
            const decision = await this.bridge
              .requestQuitDecision(record, scope.kind, pending)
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
            if (decision === "userConfirmedDiscard") {
              const consent =
                discardApproved.get(record.window) ?? new Set<string>();
              for (const row of pending) consent.add(row.epicId);
              discardApproved.set(record.window, consent);
            } else {
              synced.set(
                record.window,
                new Set(pending.map((row) => row.epicId)),
              );
            }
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
