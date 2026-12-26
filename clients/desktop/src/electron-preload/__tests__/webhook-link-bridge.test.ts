import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  RunnerHostEvent,
  RunnerHostSync,
} from "../../ipc-contracts/ipc-channels";

type IpcListener = (event: unknown, payload: unknown) => void;

const fake = vi.hoisted(() => ({
  listeners: new Map<string, Set<IpcListener>>(),
  takes: [] as Array<{ environmentId: string | null }>,
}));

vi.mock("electron", () => ({
  ipcRenderer: {
    on(channel: string, listener: IpcListener): void {
      let listeners = fake.listeners.get(channel);
      if (listeners === undefined) {
        listeners = new Set();
        fake.listeners.set(channel, listeners);
      }
      listeners.add(listener);
    },
    removeListener(channel: string, listener: IpcListener): void {
      fake.listeners.get(channel)?.delete(listener);
    },
    sendSync(channel: string): unknown {
      if (channel === RunnerHostSync.takeWebhookLink)
        return fake.takes.shift() ?? null;
      return null;
    },
  },
}));

import { buildWebhookLinkBridge } from "../webhook-link-bridge";

function emitAvailable(): void {
  for (const listener of fake.listeners.get(
    RunnerHostEvent.webhookLinkAvailable,
  ) ?? []) {
    listener({}, undefined);
  }
}

describe("buildWebhookLinkBridge", () => {
  beforeEach(() => {
    fake.listeners.clear();
    fake.takes.length = 0;
  });

  it("passes on a link that was already waiting", () => {
    const handler = vi.fn();
    fake.takes.push({ environmentId: "env-1" });

    buildWebhookLinkBridge().onWebhookLink(handler);

    expect(handler).toHaveBeenCalledExactlyOnceWith({
      environmentId: "env-1",
    });
  });

  it("takes a link when told of one, only if it is still there, until disposed", () => {
    const handler = vi.fn();
    const subscription = buildWebhookLinkBridge().onWebhookLink(handler);
    expect(handler).not.toHaveBeenCalled();

    fake.takes.push({ environmentId: null });
    emitAvailable();
    emitAvailable();
    expect(handler).toHaveBeenCalledTimes(1);

    subscription.dispose();
    fake.takes.push({ environmentId: null });
    emitAvailable();
    expect(handler).toHaveBeenCalledTimes(1);
  });
});
