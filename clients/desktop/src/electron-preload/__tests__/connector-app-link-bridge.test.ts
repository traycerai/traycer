import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ConnectorAppLink } from "../../ipc-contracts/auth-types";
import {
  RunnerHostEvent,
  RunnerHostSync,
} from "../../ipc-contracts/ipc-channels";

type IpcListener = (event: unknown, payload: unknown) => void;

const fake = vi.hoisted(() => ({
  listeners: new Map<string, Set<IpcListener>>(),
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
    removeListener(channel: string, listener: IpcListener): void {
      fake.listeners.get(channel)?.delete(listener);
    },
    sendSync(channel: string): unknown {
      if (channel === RunnerHostSync.takeConnectorAppLink)
        return fake.takes.shift() ?? null;
      return null;
    },
  },
}));

import { buildConnectorAppLinkBridge } from "../connector-app-link-bridge";

function emitAvailable(): void {
  for (const listener of fake.listeners.get(
    RunnerHostEvent.connectorAppLinkAvailable,
  ) ?? []) {
    listener({}, undefined);
  }
}

const TICKET_LINK: ConnectorAppLink = {
  kind: "telegram-ticket",
  ticket: "ticket_0123456789-abcdef",
};
const SETTINGS_LINK: ConnectorAppLink = { kind: "telegram-settings" };

describe("buildConnectorAppLinkBridge", () => {
  beforeEach(() => {
    fake.listeners.clear();
    fake.takes.length = 0;
  });

  it("takes on subscribe and on every wake-up, until disposed", () => {
    fake.takes.push(TICKET_LINK);
    const observed: ConnectorAppLink[] = [];

    const subscription = buildConnectorAppLinkBridge().onConnectorAppLink(
      (link) => observed.push(link),
    );
    expect(observed).toEqual([TICKET_LINK]);

    fake.takes.push(SETTINGS_LINK);
    emitAvailable();
    expect(observed).toEqual([TICKET_LINK, SETTINGS_LINK]);

    subscription.dispose();
    fake.takes.push(TICKET_LINK);
    emitAvailable();
    expect(observed).toEqual([TICKET_LINK, SETTINGS_LINK]);
  });

  it.each(["Acme & Friends / Support", null])(
    "hands a Discord new-bot link with server %s to the app",
    (server) => {
      fake.takes.push({ kind: "discord-new-bot", server });
      const handler = vi.fn();

      buildConnectorAppLinkBridge().onConnectorAppLink(handler);

      expect(handler).toHaveBeenCalledExactlyOnceWith({
        kind: "discord-new-bot",
        server,
      });
    },
  );

  it.each([
    ["an unknown kind", { kind: "other", ticket: TICKET_LINK.ticket }],
    ["a ticket link without its ticket", { kind: "telegram-ticket" }],
    ["a ticket that isn't text", { kind: "telegram-ticket", ticket: 7 }],
    ["a bare string", "telegram-settings"],
  ])("drops %s", (_name, held) => {
    fake.takes.push(held);
    const handler = vi.fn();

    buildConnectorAppLinkBridge().onConnectorAppLink(handler);

    expect(handler).not.toHaveBeenCalled();
  });
});
