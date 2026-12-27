import { ipcRenderer } from "electron";
import type { ConnectorAppLink } from "../ipc-contracts/auth-types";
import { RunnerHostEvent, RunnerHostSync } from "../ipc-contracts/ipc-channels";
import { subscribe, type Disposable } from "./subscribe";

interface ConnectorAppLinkBridge {
  onConnectorAppLink(handler: (link: ConnectorAppLink) => void): Disposable;
}

function heldLink(): ConnectorAppLink | null {
  const held: unknown = ipcRenderer.sendSync(
    RunnerHostSync.takeConnectorAppLink,
  );
  if (typeof held !== "object" || held === null || !("kind" in held))
    return null;
  if (
    held.kind === "discord-new-bot" &&
    "server" in held &&
    (held.server === null || typeof held.server === "string")
  )
    return { kind: held.kind, server: held.server };
  if (held.kind === "telegram-settings") return { kind: held.kind };
  return held.kind === "telegram-ticket" &&
    "ticket" in held &&
    typeof held.ticket === "string"
    ? { kind: held.kind, ticket: held.ticket }
    : null;
}

export function buildConnectorAppLinkBridge(): ConnectorAppLinkBridge {
  return {
    onConnectorAppLink(handler) {
      const take = (): void => {
        const link = heldLink();
        if (link !== null) handler(link);
      };
      const available = subscribe(
        RunnerHostEvent.connectorAppLinkAvailable,
        take,
      );
      take();
      return available;
    },
  };
}
