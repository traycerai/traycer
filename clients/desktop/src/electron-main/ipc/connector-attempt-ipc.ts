import {
  connectorAttemptRecordSchema,
  connectorAttemptScopeSchema,
} from "@traycer-clients/shared/platform/connector-return";
import { connectorReturnAttemptIdSchema } from "@traycer/protocol/environment/connector-returns";
import { RunnerHostInvoke } from "../../ipc-contracts/ipc-channels";
import type { DesktopConnectorAttemptStore } from "../auth/connector-attempt-store";
import type { WindowRegistry } from "../windows/window-registry";
import type { PendingLandingReturnIpcEvent } from "./pending-landing-return-ipc";

interface AttemptBridge {
  readonly disposeFns: Array<() => void>;
  handleInvoke(
    channel: string,
    handler: (
      event: PendingLandingReturnIpcEvent,
      ...args: unknown[]
    ) => Promise<unknown>,
  ): void;
}

export function registerConnectorAttemptIpc(
  bridge: AttemptBridge,
  windows: Pick<WindowRegistry, "windowIdsByRecency"> & {
    getRecordByWebContentsId(id: number): { readonly windowId: string } | null;
  },
  store: DesktopConnectorAttemptStore,
): void {
  bridge.disposeFns.push(store.observe());
  for (const [kind, channel] of [
    ["save", RunnerHostInvoke.connectorAttemptSave],
    ["remove", RunnerHostInvoke.connectorAttemptRemove],
    ["restore", RunnerHostInvoke.connectorAttemptRestore],
  ] as const) {
    bridge.handleInvoke(
      channel,
      async ({ sender, senderFrame }, scope, value) => {
        try {
          const id = windows.getRecordByWebContentsId(sender.id)?.windowId;
          if (id === undefined || !senderFrame) throw new Error();
          const current = (): boolean =>
            !sender.isDestroyed() &&
            sender.mainFrame === senderFrame &&
            windows.getRecordByWebContentsId(sender.id)?.windowId === id;
          if (!current()) throw new Error();
          const result = await store.apply(
            {
              id,
              current,
              windowIdsByRecency: () => windows.windowIdsByRecency(),
            },
            connectorAttemptScopeSchema.parse(scope),
            kind === "save"
              ? { kind, record: connectorAttemptRecordSchema.parse(value) }
              : kind === "remove"
                ? {
                    kind,
                    attemptId: connectorReturnAttemptIdSchema.parse(value),
                  }
                : { kind },
          );
          if (!current()) throw new Error();
          return kind === "restore" ? result : undefined;
        } catch {
          // Validation, filesystem and OS errors can contain request data.
          throw new Error("Connector attempt storage unavailable");
        }
      },
    );
  }
}
