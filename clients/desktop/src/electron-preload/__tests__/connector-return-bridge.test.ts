import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ConnectorReturnDelivery } from "../../ipc-contracts/auth-types";
import {
  RunnerHostEvent,
  RunnerHostSync,
} from "../../ipc-contracts/ipc-channels";

type IpcListener = (event: unknown, payload: unknown) => void;
const DOCUMENT_ID = "550e8400-e29b-41d4-a716-446655440001";

const fake = vi.hoisted(() => ({
  listeners: new Map<string, Set<IpcListener>>(),
  syncCalls: [] as Array<{
    readonly channel: string;
    readonly args: readonly unknown[];
  }>,
  takes: [] as unknown[],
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
    sendSync(channel: string, ...args: unknown[]): unknown {
      fake.syncCalls.push({ channel, args });
      if (channel === RunnerHostSync.connectorReturnScheme)
        return "traycer-staging";
      if (channel === RunnerHostSync.takeConnectorReturn)
        return fake.takes.shift() ?? null;
      return null;
    },
  },
}));

import { buildConnectorReturnBridge } from "../connector-return-bridge";

function emitAvailable(): void {
  for (const listener of fake.listeners.get(
    RunnerHostEvent.connectorReturnAvailable,
  ) ?? []) {
    listener({}, undefined);
  }
}

describe("buildConnectorReturnBridge", () => {
  beforeEach(() => {
    fake.listeners.clear();
    fake.syncCalls.length = 0;
    fake.takes.length = 0;
    vi.spyOn(window.crypto, "randomUUID").mockReturnValue(DOCUMENT_ID);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("delivers only the taken proof to the subscriber and withdraws on dispose", () => {
    const bridge = buildConnectorReturnBridge();
    const delivery: ConnectorReturnDelivery = {
      attemptId: "550e8400-e29b-41d4-a716-446655440000",
      receipt: "recorded-fake-receipt",
    };
    const observed: ConnectorReturnDelivery[] = [];
    bridge.setConnectorReturnOwners([delivery.attemptId]);
    const subscription = bridge.onConnectorReturn((value) =>
      observed.push(value),
    );
    fake.takes.push(delivery, null);

    expect(bridge.connectorReturnScheme).toBe("traycer-staging");
    expect(fake.syncCalls).toContainEqual({
      channel: RunnerHostSync.connectorReturnOwners,
      args: [[delivery.attemptId], DOCUMENT_ID],
    });
    emitAvailable();
    expect(observed).toEqual([delivery]);

    subscription.dispose();
    expect(fake.syncCalls.at(-1)).toEqual({
      channel: RunnerHostSync.connectorReturnOwners,
      args: [null, DOCUMENT_ID],
    });
    fake.takes.push(delivery);
    emitAvailable();
    expect(observed).toEqual([delivery]);
  });

  it("passes a Try again on with no receipt, and drops a delivery that names none", () => {
    const bridge = buildConnectorReturnBridge();
    const attemptId = "550e8400-e29b-41d4-a716-446655440000";
    const observed: ConnectorReturnDelivery[] = [];
    bridge.setConnectorReturnOwners([]);
    const subscription = bridge.onConnectorReturn((value) =>
      observed.push(value),
    );

    fake.takes.push({ attemptId, receipt: null }, null);
    emitAvailable();
    expect(observed).toStrictEqual([{ attemptId, receipt: null }]);

    fake.takes.push({ attemptId }, null);
    emitAvailable();
    expect(observed).toHaveLength(1);
    subscription.dispose();
  });

  it("does not log a thrown handler's private error and continues draining", () => {
    const bridge = buildConnectorReturnBridge();
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const delivery: ConnectorReturnDelivery = {
      attemptId: "550e8400-e29b-41d4-a716-446655440000",
      receipt: "recorded-fake-receipt",
    };
    const handler = vi.fn(() => {
      throw new Error("recorded fake code and receipt");
    });
    bridge.setConnectorReturnOwners([delivery.attemptId]);
    const subscription = bridge.onConnectorReturn(handler);
    fake.takes.push(delivery, null);

    emitAvailable();

    expect(handler).toHaveBeenCalledExactlyOnceWith(delivery);
    expect(warn).toHaveBeenCalledExactlyOnceWith(
      "[desktop] connector return handler failed",
    );
    subscription.dispose();
  });

  it("withdraws while hidden and restores persisted pages with their original UUID", () => {
    const bridge = buildConnectorReturnBridge();
    const delivery: ConnectorReturnDelivery = {
      attemptId: "550e8400-e29b-41d4-a716-446655440000",
      receipt: "recorded-fake-receipt",
    };
    const observed: ConnectorReturnDelivery[] = [];
    bridge.setConnectorReturnOwners([delivery.attemptId]);
    const subscription = bridge.onConnectorReturn((value) =>
      observed.push(value),
    );
    const ownerCalls = (): readonly unknown[] =>
      fake.syncCalls
        .filter((call) => call.channel === RunnerHostSync.connectorReturnOwners)
        .map((call) => call.args);

    window.dispatchEvent(new Event("pagehide"));
    expect(ownerCalls()).toEqual([
      [[delivery.attemptId], DOCUMENT_ID],
      [null, DOCUMENT_ID],
    ]);
    fake.takes.push(delivery, null);
    emitAvailable();
    expect(observed).toEqual([]);
    expect(
      fake.syncCalls.filter(
        (call) => call.channel === RunnerHostSync.takeConnectorReturn,
      ),
    ).toEqual([]);

    const persistedPageshow = new Event("pageshow");
    Object.defineProperty(persistedPageshow, "persisted", { value: true });
    window.dispatchEvent(persistedPageshow);
    expect(ownerCalls().at(-1)).toEqual([[delivery.attemptId], DOCUMENT_ID]);
    emitAvailable();

    expect(observed).toEqual([delivery]);
    expect(
      fake.syncCalls.filter(
        (call) => call.channel === RunnerHostSync.takeConnectorReturn,
      ),
    ).toEqual([
      { channel: RunnerHostSync.takeConnectorReturn, args: [DOCUMENT_ID] },
      { channel: RunnerHostSync.takeConnectorReturn, args: [DOCUMENT_ID] },
    ]);
    subscription.dispose();
  });
});
