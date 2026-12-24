import { EventEmitter } from "node:events";
import type { ConnectorReturnDelivery } from "@traycer-clients/shared/platform/connector-return";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  RunnerHostEvent,
  RunnerHostSync,
} from "../../../ipc-contracts/ipc-channels";
import type { ProofDocument } from "../pending-return-proof-slot";
import { ConnectorReturnInbox } from "../connector-return-ipc";

vi.mock("../../auth/deep-link", () => ({
  connectorReturnScheme: () => "traycer",
}));

type SyncHandler = (
  event: {
    readonly sender: ProofDocument;
    readonly senderFrame: object | null | undefined;
  },
  ...args: unknown[]
) => unknown;

class FakeDocument extends EventEmitter implements ProofDocument {
  readonly mainFrame = {};
  crashed = false;

  constructor(readonly id: number) {
    super();
  }

  isDestroyed(): boolean {
    return false;
  }

  isCrashed(): boolean {
    return this.crashed;
  }
}

class FakeWindows {
  ids: string[] = [];
  readonly focusById = vi.fn((_windowId: string) => true);
  private readonly changes = new Set<() => void>();
  private readonly windowByWebContents = new Map<number, string>();
  private readonly documentsByWindow = new Map<string, FakeDocument>();

  windowIdsByRecency(): readonly string[] {
    return this.ids.filter(
      (id) => !this.documentsByWindow.get(id)?.isCrashed(),
    );
  }

  getRecordByWebContentsId(id: number): { readonly windowId: string } | null {
    const windowId = this.windowByWebContents.get(id);
    return windowId === undefined ? null : { windowId };
  }

  attach(windowId: string, document: FakeDocument): void {
    this.windowByWebContents.set(document.id, windowId);
    this.documentsByWindow.set(windowId, document);
  }

  on(_event: "change", listener: () => void): void {
    this.changes.add(listener);
  }

  off(_event: "change", listener: () => void): void {
    this.changes.delete(listener);
  }

  changed(): void {
    for (const listener of this.changes) listener();
  }

  listenerCount(): number {
    return this.changes.size;
  }
}

class FakeBridge {
  readonly disposeFns: Array<() => void> = [];
  readonly authSession = new EventEmitter();
  readonly handlers = new Map<string, SyncHandler>();
  readonly sends: Array<{
    readonly windowId: string;
    readonly channel: string;
    readonly payload: unknown;
  }> = [];
  readonly safeSendToWindow = vi.fn(
    (windowId: string, channel: string, payload: unknown): boolean => {
      this.sends.push({ windowId, channel, payload });
      return true;
    },
  );

  handleSync(channel: string, compute: SyncHandler): void {
    this.handlers.set(channel, compute);
  }

  sync(
    channel: string,
    document: FakeDocument,
    frame: object | null,
    ...args: unknown[]
  ): unknown {
    const handler = this.handlers.get(channel);
    if (handler === undefined) throw new Error("missing recorded IPC handler");
    return handler({ sender: document, senderFrame: frame }, ...args);
  }
}

const ATTEMPT_A = "550e8400-e29b-41d4-a716-446655440000";
const ATTEMPT_B = "2f1c7e10-6d75-4b83-b9f0-1e22a3c4d5e6";
const ATTEMPT_C = "9a2e5510-b1aa-4ea7-8d13-7f29c84e1056";

function delivery(attemptId: string, receipt: string): ConnectorReturnDelivery {
  return { attemptId, receipt };
}

function setup(ids: readonly string[]) {
  const inbox = new ConnectorReturnInbox();
  const bridge = new FakeBridge();
  const windows = new FakeWindows();
  windows.ids = [...ids];
  const docs = new Map<string, FakeDocument>();
  ids.forEach((id, index) => {
    const document = new FakeDocument(index + 1);
    docs.set(id, document);
    windows.attach(id, document);
  });
  const reopen = vi.fn();
  inbox.install(bridge, windows, reopen);
  return { inbox, bridge, windows, docs, reopen };
}

function hydrate(
  bridge: FakeBridge,
  docs: ReadonlyMap<string, FakeDocument>,
  windowId: string,
  owners: readonly string[],
  documentId: string,
): void {
  const document = docs.get(windowId);
  if (document === undefined) throw new Error("missing recorded document");
  bridge.sync(
    RunnerHostSync.connectorReturnOwners,
    document,
    document.mainFrame,
    owners,
    documentId,
  );
}

describe("ConnectorReturnInbox", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it("deduplicates cold and warm delivery while preserving another phase for the same attempt", () => {
    const { inbox, bridge, docs, windows } = setup(["owner"]);
    const document = docs.get("owner");
    if (document === undefined) throw new Error("missing owner fixture");
    hydrate(bridge, docs, "owner", [ATTEMPT_A], "doc-owner");

    const cold = delivery(ATTEMPT_A, "fake-receipt-phase-one");
    const nextPhase = delivery(ATTEMPT_A, "fake-receipt-phase-two");
    inbox.receive(cold);
    inbox.receive(cold);
    inbox.receive(nextPhase);

    expect(bridge.sends).toEqual([
      {
        windowId: "owner",
        channel: RunnerHostEvent.connectorReturnAvailable,
        payload: undefined,
      },
      {
        windowId: "owner",
        channel: RunnerHostEvent.connectorReturnAvailable,
        payload: undefined,
      },
      {
        windowId: "owner",
        channel: RunnerHostEvent.connectorReturnAvailable,
        payload: undefined,
      },
    ]);
    expect(
      bridge.sync(
        RunnerHostSync.takeConnectorReturn,
        document,
        document.mainFrame,
        "doc-owner",
      ),
    ).toEqual(cold);
    expect(
      bridge.sync(
        RunnerHostSync.takeConnectorReturn,
        document,
        document.mainFrame,
        "doc-owner",
      ),
    ).toEqual(nextPhase);
    expect(
      bridge.sync(
        RunnerHostSync.takeConnectorReturn,
        document,
        document.mainFrame,
        "doc-owner",
      ),
    ).toBeNull();
    inbox.receive(cold);
    expect(bridge.sends).toHaveLength(3);
    expect(windows.focusById).toHaveBeenCalledTimes(3);
    expect(
      bridge.sync(
        RunnerHostSync.takeConnectorReturn,
        document,
        document.mainFrame,
        "doc-owner",
      ),
    ).toBeNull();
  });

  it("waits for more recent windows to hydrate and assigns a known attempt to the MRU owner", () => {
    const { inbox, bridge, docs } = setup(["recent", "middle", "old"]);
    inbox.receive(delivery(ATTEMPT_A, "fake-receipt-known"));

    hydrate(bridge, docs, "old", [ATTEMPT_A], "doc-old");
    expect(bridge.sends).toHaveLength(0);
    hydrate(bridge, docs, "middle", [ATTEMPT_A], "doc-middle");
    expect(bridge.sends).toHaveLength(0);
    hydrate(bridge, docs, "recent", [ATTEMPT_A], "doc-recent");

    expect(bridge.sends).toEqual([
      {
        windowId: "recent",
        channel: RunnerHostEvent.connectorReturnAvailable,
        payload: undefined,
      },
    ]);
    const recent = docs.get("recent");
    if (recent === undefined) throw new Error("missing recent fixture");
    expect(
      bridge.sync(
        RunnerHostSync.takeConnectorReturn,
        recent,
        recent.mainFrame,
        "doc-recent",
      ),
    ).toEqual(delivery(ATTEMPT_A, "fake-receipt-known"));
  });

  it("keeps wakeups private and refuses a take by a hydrated nonowner", () => {
    const { inbox, bridge, docs, windows } = setup(["nonowner", "owner"]);
    hydrate(bridge, docs, "nonowner", [ATTEMPT_B], "doc-nonowner");
    hydrate(bridge, docs, "owner", [ATTEMPT_A], "doc-owner");
    inbox.receive(delivery(ATTEMPT_A, "fake-receipt-owner"));

    expect(bridge.sends).toEqual([
      {
        windowId: "owner",
        channel: RunnerHostEvent.connectorReturnAvailable,
        payload: undefined,
      },
    ]);
    const nonowner = docs.get("nonowner");
    if (nonowner === undefined) throw new Error("missing nonowner fixture");
    expect(
      bridge.sync(
        RunnerHostSync.takeConnectorReturn,
        nonowner,
        nonowner.mainFrame,
        "doc-nonowner",
      ),
    ).toBeNull();
    const owner = docs.get("owner");
    if (owner === undefined) throw new Error("missing owner fixture");
    expect(
      bridge.sync(
        RunnerHostSync.takeConnectorReturn,
        owner,
        owner.mainFrame,
        "doc-owner",
      ),
    ).toEqual(delivery(ATTEMPT_A, "fake-receipt-owner"));
    expect(windows.focusById).toHaveBeenCalledExactlyOnceWith("owner");
  });

  it("waits for hydration before assigning an unmatched return to the MRU window", () => {
    const { inbox, bridge, docs } = setup(["recent", "old"]);
    inbox.receive(delivery(ATTEMPT_C, "fake-receipt-unmatched"));

    hydrate(bridge, docs, "old", [], "doc-old");
    expect(bridge.sends).toHaveLength(0);
    hydrate(bridge, docs, "recent", [], "doc-recent");

    expect(bridge.sends).toEqual([
      {
        windowId: "recent",
        channel: RunnerHostEvent.connectorReturnAvailable,
        payload: undefined,
      },
    ]);
    const recent = docs.get("recent");
    if (recent === undefined) throw new Error("missing recent fixture");
    expect(
      bridge.sync(
        RunnerHostSync.takeConnectorReturn,
        recent,
        recent.mainFrame,
        "doc-recent",
      ),
    ).toEqual(delivery(ATTEMPT_C, "fake-receipt-unmatched"));
  });

  it("keeps ownership through cancelled navigation and withdraws it after commit", () => {
    const { inbox, bridge, docs } = setup(["owner"]);
    const document = docs.get("owner");
    if (document === undefined) throw new Error("missing owner fixture");
    hydrate(bridge, docs, "owner", [], "doc-owner");
    inbox.receive(delivery(ATTEMPT_A, "fake-receipt-frame"));

    expect(
      bridge.sync(
        RunnerHostSync.takeConnectorReturn,
        document,
        {},
        "doc-owner",
      ),
    ).toBeNull();
    document.emit(
      "did-start-navigation",
      {},
      "app://renderer/next",
      false,
      true,
    );
    expect(
      bridge.sync(
        RunnerHostSync.takeConnectorReturn,
        document,
        document.mainFrame,
        "doc-owner",
      ),
    ).toEqual(delivery(ATTEMPT_A, "fake-receipt-frame"));
    inbox.receive(delivery(ATTEMPT_B, "fake-receipt-committed"));
    document.emit("did-navigate");
    expect(
      bridge.sync(
        RunnerHostSync.takeConnectorReturn,
        document,
        document.mainFrame,
        "doc-owner",
      ),
    ).toBeNull();

    hydrate(bridge, docs, "owner", [], "doc-successor");
    expect(
      bridge.sync(
        RunnerHostSync.takeConnectorReturn,
        document,
        document.mainFrame,
        "doc-successor",
      ),
    ).toEqual(delivery(ATTEMPT_B, "fake-receipt-committed"));
  });

  it("ignores stale pagehide and take requests after the successor document subscribes", () => {
    const { inbox, bridge, docs } = setup(["owner"]);
    const document = docs.get("owner");
    if (document === undefined) throw new Error("missing owner fixture");
    hydrate(bridge, docs, "owner", [ATTEMPT_A], "doc-old");
    hydrate(bridge, docs, "owner", [ATTEMPT_A], "doc-successor");

    bridge.sync(
      RunnerHostSync.connectorReturnOwners,
      document,
      document.mainFrame,
      null,
      "doc-old",
    );
    inbox.receive(delivery(ATTEMPT_A, "fake-receipt-successor"));

    expect(
      bridge.sync(
        RunnerHostSync.takeConnectorReturn,
        document,
        document.mainFrame,
        "doc-old",
      ),
    ).toBeNull();
    expect(
      bridge.sync(
        RunnerHostSync.takeConnectorReturn,
        document,
        document.mainFrame,
        "doc-successor",
      ),
    ).toEqual(delivery(ATTEMPT_A, "fake-receipt-successor"));
  });

  it("unblocks an MRU sibling when a newer renderer crashes", () => {
    const { inbox, bridge, docs, windows } = setup(["crashed", "sibling"]);
    const crashed = docs.get("crashed");
    const sibling = docs.get("sibling");
    if (crashed === undefined || sibling === undefined) {
      throw new Error("missing renderer fixture");
    }
    hydrate(bridge, docs, "sibling", [], "doc-sibling");
    inbox.receive(delivery(ATTEMPT_C, "fake-receipt-after-crash"));
    expect(bridge.sends).toHaveLength(0);

    hydrate(bridge, docs, "crashed", [ATTEMPT_C], "doc-crashed");
    expect(bridge.sends[0]?.windowId).toBe("crashed");
    crashed.crashed = true;
    crashed.emit("render-process-gone");
    windows.changed();

    expect(bridge.sends.at(-1)?.windowId).toBe("sibling");
    expect(
      bridge.sync(
        RunnerHostSync.takeConnectorReturn,
        sibling,
        sibling.mainFrame,
        "doc-sibling",
      ),
    ).toEqual(delivery(ATTEMPT_C, "fake-receipt-after-crash"));
  });

  it("clears queued returns on sign-out and disposes window hooks", () => {
    const { inbox, bridge, docs, windows } = setup(["owner"]);
    const document = docs.get("owner");
    if (document === undefined) throw new Error("missing owner fixture");
    hydrate(bridge, docs, "owner", [], "doc-owner");
    inbox.receive(delivery(ATTEMPT_A, "fake-receipt-signed-out"));

    bridge.authSession.emit("change", { status: "signed-out" });
    expect(
      bridge.sync(
        RunnerHostSync.takeConnectorReturn,
        document,
        document.mainFrame,
        "doc-owner",
      ),
    ).toBeNull();

    bridge.disposeFns[0]?.();
    expect(document.listenerCount("did-start-navigation")).toBe(0);
    expect(document.listenerCount("did-navigate")).toBe(0);
    expect(windows.listenerCount()).toBe(0);
  });

  it("withdraws a closed window, reopens for a later cold return, and retains both through hydration", () => {
    const { inbox, bridge, windows, docs, reopen } = setup(["closing"]);
    hydrate(bridge, docs, "closing", [ATTEMPT_B], "doc-closing");
    inbox.receive(delivery(ATTEMPT_B, "fake-receipt-before-close"));

    windows.ids = [];
    windows.changed();
    const closing = docs.get("closing");
    if (closing === undefined) throw new Error("missing closing fixture");
    expect(
      bridge.sync(
        RunnerHostSync.takeConnectorReturn,
        closing,
        closing.mainFrame,
        "doc-closing",
      ),
    ).toBeNull();

    inbox.receive(delivery(ATTEMPT_C, "fake-receipt-after-close"));
    expect(reopen).toHaveBeenCalledTimes(1);
    expect(bridge.sends).toEqual([
      {
        windowId: "closing",
        channel: RunnerHostEvent.connectorReturnAvailable,
        payload: undefined,
      },
    ]);

    const document = new FakeDocument(7);
    docs.set("restored", document);
    windows.attach("restored", document);
    windows.ids = ["restored"];
    windows.changed();
    expect(bridge.sends).toHaveLength(1);

    hydrate(bridge, docs, "restored", [ATTEMPT_B], "doc-restored");
    expect(bridge.sends).toEqual([
      {
        windowId: "closing",
        channel: RunnerHostEvent.connectorReturnAvailable,
        payload: undefined,
      },
      {
        windowId: "restored",
        channel: RunnerHostEvent.connectorReturnAvailable,
        payload: undefined,
      },
    ]);
    expect(
      bridge.sync(
        RunnerHostSync.takeConnectorReturn,
        document,
        document.mainFrame,
        "doc-restored",
      ),
    ).toEqual(delivery(ATTEMPT_B, "fake-receipt-before-close"));
    expect(
      bridge.sync(
        RunnerHostSync.takeConnectorReturn,
        document,
        document.mainFrame,
        "doc-restored",
      ),
    ).toEqual(delivery(ATTEMPT_C, "fake-receipt-after-close"));
  });

  it("reopens for a duplicate that is still pending after the last window closed and hands it over once", () => {
    const { inbox, bridge, windows, docs, reopen } = setup(["closing"]);
    hydrate(bridge, docs, "closing", [ATTEMPT_A], "doc-closing");
    const pending = delivery(ATTEMPT_A, "fake-receipt-pending-duplicate");
    inbox.receive(pending);

    windows.ids = [];
    windows.changed();
    expect(reopen).not.toHaveBeenCalled();
    inbox.receive(pending);
    expect(reopen).toHaveBeenCalledTimes(1);

    const document = new FakeDocument(7);
    docs.set("restored", document);
    windows.attach("restored", document);
    windows.ids = ["restored"];
    windows.changed();
    hydrate(bridge, docs, "restored", [ATTEMPT_A], "doc-restored");

    expect(bridge.sends.filter((send) => send.windowId === "restored")).toEqual(
      [
        {
          windowId: "restored",
          channel: RunnerHostEvent.connectorReturnAvailable,
          payload: undefined,
        },
      ],
    );
    expect(
      bridge.sync(
        RunnerHostSync.takeConnectorReturn,
        document,
        document.mainFrame,
        "doc-restored",
      ),
    ).toEqual(pending);
    expect(
      bridge.sync(
        RunnerHostSync.takeConnectorReturn,
        document,
        document.mainFrame,
        "doc-restored",
      ),
    ).toBeNull();
    expect(windows.focusById).toHaveBeenCalledExactlyOnceWith("restored");
    expect(reopen).toHaveBeenCalledTimes(1);
  });

  it("only focuses the owning window for a duplicate of a return it already took", () => {
    const { inbox, bridge, windows, docs, reopen } = setup(["owner"]);
    const document = docs.get("owner");
    if (document === undefined) throw new Error("missing owner fixture");
    hydrate(bridge, docs, "owner", [ATTEMPT_A], "doc-owner");
    const consumed = delivery(ATTEMPT_A, "fake-receipt-consumed-duplicate");
    inbox.receive(consumed);
    expect(
      bridge.sync(
        RunnerHostSync.takeConnectorReturn,
        document,
        document.mainFrame,
        "doc-owner",
      ),
    ).toEqual(consumed);
    windows.focusById.mockClear();
    const sentBefore = bridge.sends.length;

    inbox.receive(consumed);

    expect(windows.focusById).toHaveBeenCalledExactlyOnceWith("owner");
    expect(reopen).not.toHaveBeenCalled();
    expect(bridge.sends).toHaveLength(sentBefore);
    expect(
      bridge.sync(
        RunnerHostSync.takeConnectorReturn,
        document,
        document.mainFrame,
        "doc-owner",
      ),
    ).toBeNull();
  });

  it("brings the app forward for an unknown Try again link and gives one window only its id", () => {
    const { inbox, bridge, docs, windows } = setup(["recent", "old"]);
    hydrate(bridge, docs, "recent", [], "doc-recent");
    hydrate(bridge, docs, "old", [], "doc-old");
    const retry = { attemptId: ATTEMPT_C, receipt: null };
    inbox.receive(retry);

    expect(bridge.sends).toEqual([
      {
        windowId: "recent",
        channel: RunnerHostEvent.connectorReturnAvailable,
        payload: undefined,
      },
    ]);
    const recent = docs.get("recent");
    if (recent === undefined) throw new Error("missing recent fixture");
    const take = (): unknown =>
      bridge.sync(
        RunnerHostSync.takeConnectorReturn,
        recent,
        recent.mainFrame,
        "doc-recent",
      );
    expect(take()).toStrictEqual(retry);
    expect(windows.focusById).toHaveBeenCalledExactlyOnceWith("recent");

    // Opened again: the app comes forward, and nothing is handed out twice.
    inbox.receive(retry);
    expect(windows.focusById).toHaveBeenCalledTimes(2);
    expect(bridge.sends).toHaveLength(1);
    expect(take()).toBeNull();
  });

  it("gives Try again to the window that started the attempt, apart from its return", () => {
    const { inbox, bridge, docs } = setup(["recent", "owner"]);
    hydrate(bridge, docs, "recent", [], "doc-recent");
    hydrate(bridge, docs, "owner", [ATTEMPT_A], "doc-owner");
    const returned = delivery(ATTEMPT_A, "fake-receipt-before-retry");
    const retry = { attemptId: ATTEMPT_A, receipt: null };
    inbox.receive(returned);
    inbox.receive(retry);

    expect(bridge.sends.map((send) => send.windowId)).toEqual([
      "owner",
      "owner",
    ]);
    const owner = docs.get("owner");
    if (owner === undefined) throw new Error("missing owner fixture");
    const take = (): unknown =>
      bridge.sync(
        RunnerHostSync.takeConnectorReturn,
        owner,
        owner.mainFrame,
        "doc-owner",
      );
    expect(take()).toStrictEqual(returned);
    expect(take()).toStrictEqual(retry);
  });
});
