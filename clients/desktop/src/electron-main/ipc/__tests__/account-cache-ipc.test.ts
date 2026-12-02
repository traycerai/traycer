import { afterEach, describe, expect, it } from "vitest";
import {
  RunnerHostEvent,
  RunnerHostInvoke,
} from "../../../ipc-contracts/ipc-channels";
import type { AccountCacheLedger } from "../../account-caches/account-cache-authority";
import {
  registerAccountCacheIpc,
  type AccountCacheIpcBridge,
  type AccountCacheIpcEvent,
} from "../account-cache-ipc";

const ACCOUNT = "account-a";
const WINDOWS = new Map([
  [7, "window-1"],
  [8, "window-2"],
]);

type Handler = (event: AccountCacheIpcEvent, ...args: unknown[]) => unknown;

/** A window's web contents: a renderer process that can die. */
class FakeContents {
  readonly id: number;
  private readonly gone = new Set<() => void>();

  constructor(id: number) {
    this.id = id;
  }

  on(_event: "render-process-gone", listener: () => void): this {
    this.gone.add(listener);
    return this;
  }

  removeListener(_event: "render-process-gone", listener: () => void): this {
    this.gone.delete(listener);
    return this;
  }

  crash(): void {
    for (const listener of [...this.gone]) listener();
  }
}

interface RegisteredIpc {
  /** Window 1's contents, and an invoke its live document sends. */
  readonly contents: FakeContents;
  readonly live: AccountCacheIpcEvent;
  /** A request window 1's document sent before its frame navigated away. */
  readonly navigated: AccountCacheIpcEvent;
  /** An invoke from window 2's live document. */
  readonly otherWindow: AccountCacheIpcEvent;
  /** How many times main asked every window to sweep. */
  sweepsAsked(): number;
  /** The bucket a chat-parts lease names, or `null` when main held it. */
  chatBucket(
    event: AccountCacheIpcEvent,
    documentId: string,
  ): Promise<string | null>;
  retired(
    event: AccountCacheIpcEvent,
    documentId: string,
    names: readonly string[],
  ): unknown;
  /** A Clear retired generation 0 for every account. */
  retireGenerationZero(): void;
}

const disposers: Array<() => void> = [];

afterEach(() => {
  for (const dispose of disposers.splice(0)) dispose();
});

function register(): RegisteredIpc {
  const handlers = new Map<string, Handler>();
  const fanned: string[] = [];
  const ledger = { floor: 0 };
  const changed = new Set<() => void>();
  const bridge: AccountCacheIpcBridge = {
    authTokenStore: undefined,
    disposeFns: [],
    windowRegistry: {
      getRecordById: (windowId) =>
        [...WINDOWS.values()].includes(windowId) ? { windowId } : null,
      getRecordByWebContentsId: (id) => {
        const windowId = WINDOWS.get(id);
        return windowId === undefined ? null : { windowId };
      },
      on: () => undefined,
      off: () => undefined,
    },
    handleInvoke: (channel, handler) => {
      handlers.set(channel, handler);
    },
    fanOut: (channel) => {
      fanned.push(channel);
    },
    safeSendToWindow: () => true,
  };
  const accountLedger: AccountCacheLedger = {
    accountCacheGeneration: () => ledger.floor,
    issuedAccountCacheGeneration: () => ledger.floor,
    provenAccountCacheFloor: () => ledger.floor,
    noteCachedAccount: () => undefined,
    onCacheAuthorityChanged: (listener) => {
      changed.add(listener);
      return () => {
        changed.delete(listener);
      };
    },
  };
  registerAccountCacheIpc(
    bridge,
    accountLedger,
    {
      current: () => ({ admissionId: 1, accountId: ACCOUNT }),
      onAdmission: () => () => undefined,
    },
    {
      sealer: {
        available: () => false,
        seal: (plain) => plain,
        open: (sealed) => sealed,
      },
      files: {
        list: () => Promise.resolve([]),
        read: () => Promise.resolve(null),
        write: () => Promise.resolve(),
        remove: () => Promise.resolve(),
      },
    },
  );
  disposers.push(() => {
    for (const dispose of bridge.disposeFns) dispose();
  });
  const invoke = (
    channel: string,
    event: AccountCacheIpcEvent,
    ...args: unknown[]
  ): unknown => {
    const handler = handlers.get(channel);
    if (handler === undefined) throw new Error(`no handler for ${channel}`);
    return handler(event, ...args);
  };
  const contents = new FakeContents(7);
  return {
    contents,
    live: { sender: contents, senderFrame: {} },
    navigated: { sender: contents, senderFrame: null },
    otherWindow: { sender: new FakeContents(8), senderFrame: {} },
    sweepsAsked: () =>
      fanned.filter(
        (channel) => channel === RunnerHostEvent.accountCachesChanged,
      ).length,
    chatBucket: async (event, documentId) => {
      const result: unknown = await invoke(
        RunnerHostInvoke.accountCachesLease,
        event,
        documentId,
        { purpose: "chat-parts", accountId: ACCOUNT },
      );
      if (typeof result !== "object" || result === null) return null;
      const lease: unknown = Reflect.get(result, "lease");
      if (typeof lease !== "object" || lease === null) return null;
      const bucket: unknown = Reflect.get(lease, "bucket");
      return typeof bucket === "string" ? bucket : null;
    },
    retired: (event, documentId, names) =>
      invoke(
        RunnerHostInvoke.accountCachesRetiredBuckets,
        event,
        documentId,
        names,
      ),
    retireGenerationZero: () => {
      ledger.floor = 1;
      for (const listener of changed) listener();
    },
  };
}

describe("account cache IPC", () => {
  it("refuses a document whose frame navigated away, so it cannot end the document still shown", async () => {
    const ipc = register();
    const bucket = await ipc.chatBucket(ipc.live, "document-1");
    if (bucket === null) throw new Error("lease held");
    ipc.retireGenerationZero();

    expect(await ipc.chatBucket(ipc.navigated, "document-0")).toBeNull();
    expect(ipc.retired(ipc.navigated, "document-0", [bucket])).toEqual([]);
    // Document 1 still holds its lease: the stale requests replaced nothing.
    expect(ipc.retired(ipc.otherWindow, "document-9", [bucket])).toEqual([]);
  });

  it("ends the window's leases when its renderer dies, and asks windows to sweep", async () => {
    const ipc = register();
    const bucket = await ipc.chatBucket(ipc.live, "document-1");
    if (bucket === null) throw new Error("lease held");
    ipc.retireGenerationZero();
    expect(ipc.retired(ipc.otherWindow, "document-9", [bucket])).toEqual([]);
    const asked = ipc.sweepsAsked();

    ipc.contents.crash();

    expect(ipc.sweepsAsked()).toBeGreaterThan(asked);
    expect(ipc.retired(ipc.otherWindow, "document-9", [bucket])).toEqual([
      bucket,
    ]);
  });
});
