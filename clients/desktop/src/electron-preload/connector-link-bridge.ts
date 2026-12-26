import { ipcRenderer } from "electron";
import type { ConnectorLink } from "../ipc-contracts/auth-types";
import { RunnerHostEvent, RunnerHostSync } from "../ipc-contracts/ipc-channels";
import { subscribe, type Disposable } from "./subscribe";

interface ConnectorLinkBridge {
  onConnectorLink(handler: (link: ConnectorLink) => void): Disposable;
}

export function buildConnectorLinkBridge(): ConnectorLinkBridge {
  return {
    onConnectorLink(handler) {
      const take = (): void => {
        const link: unknown = ipcRenderer.sendSync(
          RunnerHostSync.takeConnectorLink,
        );
        if (
          typeof link !== "object" ||
          link === null ||
          !("catalogueId" in link) ||
          typeof link.catalogueId !== "string" ||
          !("environmentId" in link) ||
          (typeof link.environmentId !== "string" &&
            link.environmentId !== null)
        )
          return;
        handler({
          catalogueId: link.catalogueId,
          environmentId: link.environmentId,
        });
      };
      const subscription = subscribe(
        RunnerHostEvent.connectorLinkAvailable,
        take,
      );
      // One that came before this window could take it is still waiting.
      take();
      return subscription;
    },
  };
}
