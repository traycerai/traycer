import { ipcRenderer } from "electron";
import { RunnerHostEvent, RunnerHostSync } from "../ipc-contracts/ipc-channels";
import { subscribe, type Disposable } from "./subscribe";

interface WebhookLinkBridge {
  onWebhookLink(handler: () => void): Disposable;
}

export function buildWebhookLinkBridge(): WebhookLinkBridge {
  return {
    onWebhookLink(handler) {
      const take = (): void => {
        if (ipcRenderer.sendSync(RunnerHostSync.takeWebhookLink) === true)
          handler();
      };
      const subscription = subscribe(
        RunnerHostEvent.webhookLinkAvailable,
        take,
      );
      take();
      return subscription;
    },
  };
}
