import type { IpcMainEvent } from "electron";
import type { ConnectorAppLink } from "@traycer/protocol/environment/connector-app-links";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  RunnerHostEvent,
  RunnerHostSync,
} from "../../../ipc-contracts/ipc-channels";
import { ConnectorAppLinkInbox } from "../connector-app-link-ipc";

const TICKET_LINK: ConnectorAppLink = {
  kind: "telegram-ticket",
  ticket: "ticket_0123456789-abcdef",
};
const SETTINGS_LINK: ConnectorAppLink = { kind: "telegram-settings" };
const TEN_MINUTES_MS = 10 * 60_000;

type SyncCompute = (event: IpcMainEvent, ...args: unknown[]) => unknown;

const SYNC_EVENT = {} as IpcMainEvent;

class FakeBridge {
  readonly disposeFns: Array<() => void> = [];
  readonly handlers = new Map<string, SyncCompute>();
  readonly sends: Array<{
    readonly windowId: string;
    readonly channel: string;
    readonly payload: unknown;
  }> = [];

  handleSync(channel: string, compute: SyncCompute): void {
    this.handlers.set(channel, compute);
  }

  safeSendToWindow(
    windowId: string,
    channel: string,
    payload: unknown,
  ): boolean {
    this.sends.push({ windowId, channel, payload });
    return true;
  }

  take(): unknown {
    const handler = this.handlers.get(RunnerHostSync.takeConnectorAppLink);
    if (handler === undefined) throw new Error("missing recorded IPC handler");
    return handler(SYNC_EVENT);
  }
}

function setup(ids: readonly string[]) {
  const inbox = new ConnectorAppLinkInbox();
  const bridge = new FakeBridge();
  const focusById = vi.fn((_windowId: string) => true);
  const reopen = vi.fn();
  const install = (): void =>
    inbox.install(bridge, { windowIdsByRecency: () => ids, focusById }, reopen);
  return { inbox, bridge, focusById, reopen, install };
}

describe("ConnectorAppLinkInbox", () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["performance"] });
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("holds a link from before install for the first take only", () => {
    const { inbox, bridge, install } = setup(["recent"]);
    inbox.receive(TICKET_LINK);
    install();

    expect(bridge.take()).toEqual(TICKET_LINK);
    expect(bridge.take()).toBeNull();
  });

  it("focuses and wakes only the most recent window for a later link", () => {
    const { inbox, bridge, focusById, reopen, install } = setup([
      "recent",
      "old",
    ]);
    install();

    inbox.receive(SETTINGS_LINK);

    expect(focusById).toHaveBeenCalledExactlyOnceWith("recent");
    expect(bridge.sends).toEqual([
      {
        windowId: "recent",
        channel: RunnerHostEvent.connectorAppLinkAvailable,
        payload: undefined,
      },
    ]);
    expect(reopen).not.toHaveBeenCalled();
    expect(bridge.take()).toEqual(SETTINGS_LINK);
  });

  it("reopens when no window is there, and keeps the link for it", () => {
    const { inbox, bridge, reopen, install } = setup([]);
    install();

    inbox.receive(TICKET_LINK);

    expect(reopen).toHaveBeenCalledTimes(1);
    expect(bridge.sends).toEqual([]);
    expect(bridge.take()).toEqual(TICKET_LINK);
  });

  it("replaces the held link with a newer one", () => {
    const { inbox, bridge, install } = setup(["recent"]);
    install();
    inbox.receive(TICKET_LINK);
    inbox.receive(SETTINGS_LINK);

    expect(bridge.take()).toEqual(SETTINGS_LINK);
    expect(bridge.take()).toBeNull();
  });

  it.each([
    ["just under ten minutes", TEN_MINUTES_MS - 1, TICKET_LINK],
    ["ten minutes", TEN_MINUTES_MS, null],
  ])("answers a take after %s", (_name, later, held) => {
    const { inbox, bridge, install } = setup(["recent"]);
    install();
    inbox.receive(TICKET_LINK);

    vi.advanceTimersByTime(later);

    expect(bridge.take()).toEqual(held);
  });

  it("forgets the link and stops waking windows once disposed", () => {
    const { inbox, bridge, focusById, install } = setup(["recent"]);
    install();
    inbox.receive(TICKET_LINK);

    for (const dispose of bridge.disposeFns) dispose();

    expect(bridge.take()).toBeNull();
    inbox.receive(SETTINGS_LINK);
    expect(focusById).toHaveBeenCalledTimes(1);
  });
});
