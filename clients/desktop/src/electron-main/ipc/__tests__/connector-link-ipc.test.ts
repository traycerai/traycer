import type { ConnectorLink } from "@traycer-clients/shared/platform/connector-link";
import { describe, expect, it, vi } from "vitest";
import {
  RunnerHostEvent,
  RunnerHostSync,
} from "../../../ipc-contracts/ipc-channels";
import { ConnectorLinkInbox } from "../connector-link-ipc";

type SyncHandler = (event: {
  readonly sender: { readonly id: number };
}) => unknown;

const GITLAB: ConnectorLink = { catalogueId: "gitlab", environmentId: "env-a" };
const SLACK: ConnectorLink = { catalogueId: "slack", environmentId: null };

/** The webContents of the one window, and of one that is no window of ours. */
const WINDOW_SENDER = 1;
const STRANGER = 9;

function setup() {
  const inbox = new ConnectorLinkInbox();
  const handlers = new Map<string, SyncHandler>();
  const disposeFns: Array<() => void> = [];
  const safeSendToWindow = vi.fn(
    (_windowId: string, _channel: string, _payload: unknown) => true,
  );
  const bridge = {
    disposeFns,
    safeSendToWindow,
    handleSync: (channel: string, compute: SyncHandler) => {
      handlers.set(channel, compute);
    },
  };
  const open: string[] = [];
  const windows = {
    windowIdsByRecency: (): readonly string[] => open,
    focusById: vi.fn((_windowId: string) => true),
    getRecordByWebContentsId: (id: number) =>
      id === WINDOW_SENDER ? { windowId: "main" } : null,
  };
  const reopen = vi.fn();
  const take = (sender: number): unknown => {
    const handler = handlers.get(RunnerHostSync.takeConnectorLink);
    if (handler === undefined) throw new Error("missing take handler");
    return handler({ sender: { id: sender } });
  };
  return {
    inbox,
    bridge,
    windows,
    open,
    reopen,
    take,
    install: () => inbox.install(bridge, windows, reopen),
  };
}

describe("ConnectorLinkInbox", () => {
  it("keeps a link from before the first window, which takes it once", () => {
    const { inbox, windows, take, install } = setup();

    inbox.receive(GITLAB);
    install();

    expect(take(WINDOW_SENDER)).toEqual(GITLAB);
    expect(windows.focusById).toHaveBeenCalledWith("main");
    expect(take(WINDOW_SENDER)).toBeNull();
  });

  it("focuses the latest window and wakes it", () => {
    const { inbox, bridge, windows, open, reopen, take, install } = setup();
    install();
    open.push("main", "older");

    inbox.receive(GITLAB);

    expect(windows.focusById).toHaveBeenCalledExactlyOnceWith("main");
    expect(bridge.safeSendToWindow).toHaveBeenCalledExactlyOnceWith(
      "main",
      RunnerHostEvent.connectorLinkAvailable,
      undefined,
    );
    expect(reopen).not.toHaveBeenCalled();
    expect(take(WINDOW_SENDER)).toEqual(GITLAB);
  });

  it("opens a window when none is left, and keeps the link for it", () => {
    const { inbox, bridge, reopen, take, install } = setup();
    install();

    inbox.receive(GITLAB);

    expect(reopen).toHaveBeenCalledOnce();
    expect(bridge.safeSendToWindow).not.toHaveBeenCalled();
    expect(take(WINDOW_SENDER)).toEqual(GITLAB);
  });

  it("hands over only the last of two links", () => {
    const { inbox, take, install } = setup();

    inbox.receive(GITLAB);
    inbox.receive(SLACK);
    install();

    expect(take(WINDOW_SENDER)).toEqual(SLACK);
    expect(take(WINDOW_SENDER)).toBeNull();
  });

  it("gives nothing to a sender that is no window of ours", () => {
    const { inbox, take, install } = setup();
    install();

    inbox.receive(GITLAB);

    expect(take(STRANGER)).toBeNull();
    expect(take(WINDOW_SENDER)).toEqual(GITLAB);
  });

  it("wakes nothing once the bridge is disposed", () => {
    const { inbox, bridge, reopen, install } = setup();
    install();
    for (const dispose of bridge.disposeFns) dispose();

    inbox.receive(GITLAB);

    expect(reopen).not.toHaveBeenCalled();
  });
});
