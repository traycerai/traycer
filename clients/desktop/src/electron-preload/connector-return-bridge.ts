import { ipcRenderer } from "electron";
import type {
  ConnectorReturnDelivery,
  ConnectorReturnStore,
} from "../ipc-contracts/auth-types";
import { invokeRunnerHost } from "./runner-host-invoke";
import {
  RunnerHostEvent,
  RunnerHostInvoke,
  RunnerHostSync,
} from "../ipc-contracts/ipc-channels";
import type { Disposable } from "./subscribe";
import { readSyncString } from "./sync-bootstrap";

type Handler = (delivery: ConnectorReturnDelivery) => void;

interface ConnectorReturnBridge {
  readonly connectorReturnScheme: string | null;
  readonly connectorReturnStore: ConnectorReturnStore;
  onConnectorReturn(handler: Handler): Disposable;
  setConnectorReturnOwners(attemptIds: readonly string[]): void;
}

export function buildConnectorReturnBridge(): ConnectorReturnBridge {
  const documentId = crypto.randomUUID();
  let hidden = false;
  let subscriber: { readonly handle: Handler } | null = null;
  let owners: readonly string[] | null = null;
  const publish = (): void => {
    ipcRenderer.sendSync(
      RunnerHostSync.connectorReturnOwners,
      hidden || subscriber === null ? null : owners,
      documentId,
    );
  };
  window.addEventListener("pagehide", () => {
    hidden = true;
    if (subscriber !== null) publish();
  });
  window.addEventListener("pageshow", (event) => {
    if (!event.persisted) return;
    hidden = false;
    if (subscriber !== null) publish();
  });
  ipcRenderer.on(RunnerHostEvent.connectorReturnAvailable, () => {
    while (!hidden && subscriber !== null && owners !== null) {
      const delivery: unknown = ipcRenderer.sendSync(
        RunnerHostSync.takeConnectorReturn,
        documentId,
      );
      if (
        typeof delivery !== "object" ||
        delivery === null ||
        !("attemptId" in delivery) ||
        typeof delivery.attemptId !== "string" ||
        !("receipt" in delivery) ||
        (typeof delivery.receipt !== "string" && delivery.receipt !== null)
      )
        break;
      try {
        subscriber.handle({
          attemptId: delivery.attemptId,
          receipt: delivery.receipt,
        });
      } catch {
        // A handler error may contain proof material. Never log or replay it.
        console.warn("[desktop] connector return handler failed");
      }
    }
  });
  return {
    connectorReturnStore: {
      save: (scope, record) =>
        invokeRunnerHost(RunnerHostInvoke.connectorAttemptSave, scope, record),
      remove: (scope, attemptId) =>
        invokeRunnerHost(
          RunnerHostInvoke.connectorAttemptRemove,
          scope,
          attemptId,
        ),
      restore: (scope) =>
        invokeRunnerHost(RunnerHostInvoke.connectorAttemptRestore, scope),
    },
    connectorReturnScheme:
      readSyncString(RunnerHostSync.connectorReturnScheme, "") || null,
    onConnectorReturn(handler) {
      const current = { handle: handler };
      subscriber = current;
      if (owners !== null) publish();
      return {
        dispose() {
          if (subscriber !== current) return;
          subscriber = null;
          owners = null;
          publish();
        },
      };
    },
    setConnectorReturnOwners(attemptIds) {
      owners = attemptIds;
      if (subscriber !== null) publish();
    },
  };
}
