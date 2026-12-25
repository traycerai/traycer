import { createHash } from "node:crypto";
import type { ConnectorReturnDelivery } from "@traycer-clients/shared/platform/connector-return";
import { connectorReturnAttemptIdSchema } from "@traycer/protocol/environment/connector-returns";
import {
  RunnerHostEvent,
  RunnerHostSync,
} from "../../ipc-contracts/ipc-channels";
import { connectorReturnScheme } from "../auth/deep-link";
import type { WindowRegistry } from "../windows/window-registry";
import type { ProofDocument } from "./pending-return-proof-slot";
import type { RunnerIpcBridge } from "./runner-ipc-bridge";

// A receipt can never be live for longer than this. The OS is an untrusted
// source, so bound memory even while no renderer can drain the queue.
const MAX_LIFETIME_MS = 180_000;
const MAX_PENDING = 128;

interface Subscription {
  readonly attempts: ReadonlySet<string>;
  readonly frame: object;
  readonly documentId: string;
  readonly stop: () => void;
}

interface ConnectorReturnBridge {
  readonly disposeFns: Array<() => void>;
  readonly authSession: Pick<RunnerIpcBridge["authSession"], "on" | "off">;
  handleSync(
    channel: string,
    compute: (
      event: {
        readonly sender: ProofDocument;
        readonly senderFrame: object | null | undefined;
      },
      ...args: unknown[]
    ) => unknown,
  ): void;
  safeSendToWindow(
    windowId: string,
    channel: string,
    payload: unknown,
  ): boolean;
}

type Windows = Pick<
  WindowRegistry,
  "windowIdsByRecency" | "focusById" | "on" | "off"
> & {
  getRecordByWebContentsId(id: number): { readonly windowId: string } | null;
};

/**
 * One process-local inbox from pre-ready through window restoration. Only a
 * wake-up crosses the event channel. A synchronous take rechecks the current
 * document and owner, so a reload or close cannot steal another window's turn.
 */
export class ConnectorReturnInbox {
  private readonly pending = new Map<string, ConnectorReturnDelivery>();
  private readonly seen = new Map<string, number>();
  private wake: ((duplicateAttempt: string | null) => void) | null = null;

  receive(delivery: ConnectorReturnDelivery): void {
    this.prune();
    const key = createHash("sha256")
      .update(delivery.attemptId)
      .update(delivery.receipt ?? "retry")
      .digest("hex");
    if (this.seen.has(key)) {
      this.wake?.(this.pending.has(key) ? null : delivery.attemptId);
      return;
    }
    if (this.pending.size >= MAX_PENDING) return;
    this.seen.set(key, performance.now() + MAX_LIFETIME_MS);
    this.pending.set(key, delivery);
    this.wake?.(null);
  }

  private prune(): void {
    const now = performance.now();
    for (const [key, deadline] of this.seen) {
      if (deadline > now) break;
      this.pending.delete(key);
      this.seen.delete(key);
    }
  }

  install(
    bridge: ConnectorReturnBridge,
    windows: Windows,
    reopen: () => void,
  ): void {
    const subscriptions = new Map<string, Subscription>();
    const owner = (attemptId: string): string | null => {
      const ids = windows.windowIdsByRecency();
      // A restoring window may still own the attempt. Never turn a slow
      // hydration into an unmatched notice in an unrelated window.
      for (const id of ids) {
        const subscription = subscriptions.get(id);
        if (subscription === undefined) return null;
        if (subscription.attempts.has(attemptId)) return id;
      }
      return ids[0] ?? null;
    };
    const notify = (): void => {
      if (this.pending.size === 0) return;
      this.prune();
      const notified = new Set<string>();
      for (const delivery of this.pending.values()) {
        const id = owner(delivery.attemptId);
        if (id !== null && !notified.has(id)) {
          notified.add(id);
          bridge.safeSendToWindow(
            id,
            RunnerHostEvent.connectorReturnAvailable,
            undefined,
          );
        }
      }
    };
    this.wake = (duplicateAttempt) => {
      const ids = windows.windowIdsByRecency();
      if (ids.length === 0) reopen();
      if (duplicateAttempt !== null) {
        // A second Open Traycer gesture brings the app back even after a
        // lost reply. Retrying a write is never the OS handler's decision.
        const target = owner(duplicateAttempt) ?? ids[0];
        if (target !== undefined) windows.focusById(target);
        return;
      }
      notify();
    };

    bridge.handleSync(RunnerHostSync.connectorReturnScheme, () =>
      connectorReturnScheme(),
    );
    bridge.handleSync(
      RunnerHostSync.connectorReturnOwners,
      ({ sender, senderFrame }, raw, documentId) => {
        const id = windows.getRecordByWebContentsId(sender.id)?.windowId;
        if (
          id === undefined ||
          sender.isDestroyed() ||
          !senderFrame ||
          senderFrame !== sender.mainFrame ||
          typeof documentId !== "string" ||
          documentId.length === 0
        )
          return null;
        const previous = subscriptions.get(id);
        // A late pagehide from a replaced document cannot withdraw the
        // successor, even if Electron reused the same main frame.
        if (raw === null) {
          if (previous?.documentId === documentId) previous.stop();
          return null;
        }
        // [] means hydrated with no local proof.
        if (
          !Array.isArray(raw) ||
          !raw.every(
            (value: unknown): value is string =>
              connectorReturnAttemptIdSchema.safeParse(value).success,
          )
        ) {
          return null;
        }
        previous?.stop();
        // Cancelled navigation leaves the same document in charge.
        const stop = (): void => {
          if (subscriptions.get(id)?.stop !== stop) return;
          subscriptions.delete(id);
          if (!sender.isDestroyed()) {
            sender.removeListener("did-navigate", stop);
            sender.removeListener("render-process-gone", stop);
            sender.removeListener("destroyed", stop);
          }
        };
        subscriptions.set(id, {
          attempts: new Set(raw),
          frame: senderFrame,
          documentId,
          stop,
        });
        sender.on("did-navigate", stop);
        sender.on("render-process-gone", stop);
        sender.on("destroyed", stop);
        notify();
        return null;
      },
    );
    bridge.handleSync(
      RunnerHostSync.takeConnectorReturn,
      ({ sender, senderFrame }, documentId) => {
        const id = windows.getRecordByWebContentsId(sender.id)?.windowId;
        if (
          id === undefined ||
          sender.isDestroyed() ||
          !senderFrame ||
          senderFrame !== sender.mainFrame ||
          subscriptions.get(id)?.frame !== senderFrame ||
          subscriptions.get(id)?.documentId !== documentId
        )
          return null;
        this.prune();
        for (const [key, delivery] of this.pending) {
          if (owner(delivery.attemptId) !== id) continue;
          this.pending.delete(key);
          windows.focusById(id);
          return delivery;
        }
        return null;
      },
    );

    const changed = (): void => {
      const live = new Set(windows.windowIdsByRecency());
      for (const [id, subscription] of subscriptions) {
        if (!live.has(id)) subscription.stop();
      }
      notify();
    };
    windows.on("change", changed);
    const clear = (): void => {
      for (const subscription of subscriptions.values()) subscription.stop();
      this.pending.clear();
    };
    const signOut = (session: { readonly status: string }): void => {
      if (session.status === "signed-out") clear();
    };
    bridge.authSession.on("change", signOut);
    bridge.disposeFns.push(() => {
      this.wake = null;
      windows.off("change", changed);
      bridge.authSession.off("change", signOut);
      clear();
      this.seen.clear();
    });
  }
}
