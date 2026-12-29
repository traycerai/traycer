import { describe, expect, it, vi } from "vitest";
import { WebhookLinkPresses } from "@traycer-clients/shared/platform/webhook-link";
import {
  RunnerHostEvent,
  RunnerHostSync,
} from "../../../ipc-contracts/ipc-channels";
import { WebhookLinkInbox } from "../webhook-link-ipc";

interface Sender {
  readonly id: number;
  readonly mainFrame: object;
  isDestroyed(): boolean;
}

type SyncHandler = (event: {
  readonly sender: Sender;
  readonly senderFrame: object | null | undefined;
}) => unknown;

class FakeDocument implements Sender {
  readonly mainFrame = {};
  destroyed = false;

  constructor(readonly id: number) {}

  isDestroyed(): boolean {
    return this.destroyed;
  }
}

class FakeBridge {
  readonly disposeFns: Array<() => void> = [];
  readonly handlers = new Map<string, SyncHandler>();
  readonly safeSendToWindow = vi.fn(
    (_windowId: string, _channel: string, _payload: unknown): boolean => true,
  );

  handleSync(channel: string, compute: SyncHandler): void {
    this.handlers.set(channel, compute);
  }

  take(document: Sender, frame: object | null): unknown {
    const handler = this.handlers.get(RunnerHostSync.takeWebhookLink);
    if (handler === undefined) throw new Error("missing recorded IPC handler");
    return handler({ sender: document, senderFrame: frame });
  }
}

const LINK = { press: "press-1", environmentId: "env-1" };
const TAKEN = { environmentId: "env-1" };

/** Windows in most-recent-first order, each with a document of its own. */
function setup(windowIds: readonly string[]) {
  const documents = windowIds.map((_id, index) => new FakeDocument(index + 1));
  const windows = {
    windowIdsByRecency: () => windowIds,
    focusById: vi.fn((_windowId: string) => true),
    getRecordByWebContentsId: (id: number) => {
      const windowId = windowIds[id - 1];
      return windowId === undefined ? null : { windowId };
    },
  };
  const bridge = new FakeBridge();
  const reopen = vi.fn();
  let stored: string | null = null;
  const presses = new WebhookLinkPresses({
    read: () => stored,
    write: (text) => {
      stored = text;
    },
  });
  return {
    inbox: new WebhookLinkInbox(),
    bridge,
    windows,
    documents,
    reopen,
    presses,
  };
}

describe("WebhookLinkInbox", () => {
  it("keeps a link from before the bridge for the first window to ask, once", () => {
    const { inbox, bridge, windows, documents, reopen, presses } = setup([
      "recent",
      "old",
    ]);
    const [recent, old] = documents;
    inbox.receive(LINK, false);
    inbox.install(bridge, windows, reopen, presses);

    expect(bridge.take(old, old.mainFrame)).toEqual(TAKEN);
    expect(windows.focusById).toHaveBeenCalledWith("old");
    expect(bridge.take(recent, recent.mainFrame)).toBeNull();
  });

  it("focuses the most recent window and tells it", () => {
    const { inbox, bridge, windows, reopen, presses } = setup([
      "recent",
      "old",
    ]);
    inbox.install(bridge, windows, reopen, presses);

    inbox.receive(LINK, true);

    expect(windows.focusById).toHaveBeenCalledWith("recent");
    expect(bridge.safeSendToWindow).toHaveBeenCalledWith(
      "recent",
      RunnerHostEvent.webhookLinkAvailable,
      undefined,
    );
    expect(reopen).not.toHaveBeenCalled();
  });

  it("opens a window when there is none, and keeps the link for it", () => {
    const windowIds: string[] = [];
    const { inbox, bridge, windows, reopen, presses } = setup(windowIds);
    inbox.install(bridge, windows, reopen, presses);

    inbox.receive(LINK, true);

    expect(reopen).toHaveBeenCalledTimes(1);
    expect(bridge.safeSendToWindow).not.toHaveBeenCalled();
    windowIds.push("reopened");
    const reopened = new FakeDocument(1);
    expect(bridge.take(reopened, reopened.mainFrame)).toEqual(TAKEN);
    expect(bridge.take(reopened, reopened.mainFrame)).toBeNull();
  });

  it("gives nothing to a destroyed window or a sub-frame", () => {
    const { inbox, bridge, windows, documents, reopen, presses } = setup([
      "only",
    ]);
    const [only] = documents;
    inbox.install(bridge, windows, reopen, presses);
    inbox.receive(LINK, true);

    expect(bridge.take(only, {})).toBeNull();
    only.destroyed = true;
    expect(bridge.take(only, only.mainFrame)).toBeNull();

    only.destroyed = false;
    expect(bridge.take(only, only.mainFrame)).toEqual(TAKEN);
  });

  it("neither moves a window nor hands out a press already taken", () => {
    const { inbox, bridge, windows, documents, reopen, presses } = setup([
      "only",
    ]);
    const [only] = documents;
    inbox.install(bridge, windows, reopen, presses);
    inbox.receive(LINK, true);
    bridge.take(only, only.mainFrame);
    windows.focusById.mockClear();
    bridge.safeSendToWindow.mockClear();

    inbox.receive(LINK, true);

    expect(windows.focusById).not.toHaveBeenCalled();
    expect(bridge.safeSendToWindow).not.toHaveBeenCalled();
    expect(bridge.take(only, only.mainFrame)).toBeNull();
  });

  it("opens nothing for an address without a press among the starting arguments", () => {
    const { inbox, bridge, windows, documents, reopen, presses } = setup([
      "only",
    ]);
    const [only] = documents;
    inbox.install(bridge, windows, reopen, presses);

    inbox.receive({ press: null, environmentId: null }, false);

    expect(windows.focusById).not.toHaveBeenCalled();
    expect(bridge.safeSendToWindow).not.toHaveBeenCalled();
    expect(bridge.take(only, only.mainFrame)).toBeNull();
  });
});
