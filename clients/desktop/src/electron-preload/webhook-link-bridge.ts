import { ipcRenderer } from "electron";
import type { OpenedWebhookLink } from "@traycer-clients/shared/platform/runner-host";
import { RunnerHostEvent, RunnerHostSync } from "../ipc-contracts/ipc-channels";
import { subscribe, type Disposable } from "./subscribe";

interface WebhookLinkBridge {
  onWebhookLink(handler: (link: OpenedWebhookLink) => void): Disposable;
}

export function buildWebhookLinkBridge(): WebhookLinkBridge {
  return {
    onWebhookLink(handler) {
      const take = (): void => {
        const link: OpenedWebhookLink | null = ipcRenderer.sendSync(
          RunnerHostSync.takeWebhookLink,
        );
        if (link !== null) handler(link);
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
