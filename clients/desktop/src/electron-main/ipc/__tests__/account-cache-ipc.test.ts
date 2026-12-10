import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { StoredCredentials } from "@traycer/protocol/config/credentials";
import {
  RunnerHostEvent,
  RunnerHostInvoke,
} from "../../../ipc-contracts/ipc-channels";
import type { AccountCacheLedger } from "../../account-caches/account-cache-authority";
import {
  electronAccountCacheIo,
  IDENTITY_DIRECTORY,
} from "../../account-caches/electron-account-cache-io";
import { acceptKeyringlessKeystore } from "../../browser-view/storage/browser-saved-logins";
import {
  registerAccountCacheIpc,
  type AccountCacheIo,
  type AccountCacheIpcBridge,
  type AccountCacheIpcEvent,
} from "../account-cache-ipc";

const keystore = vi.hoisted(() => ({
  backend: "gnome_libsecret",
  plainText: false,
}));

vi.mock("electron", () => ({
  app: { getPath: () => tmpdir() },
  safeStorage: {
    // As Electron on Linux: `basic_text` is available only once plain-text
    // encryption is switched on.
    isEncryptionAvailable: () =>
      keystore.backend !== "basic_text" || keystore.plainText,
    setUsePlainTextEncryption: (on: boolean) => {
      keystore.plainText = on;
    },
    getSelectedStorageBackend: () => keystore.backend,
    encryptString: (plain: string) => Buffer.from(`sealed:${plain}`),
    decryptString: (blob: Buffer) =>
      blob.toString("utf8").slice("sealed:".length),
  },
}));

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
  /** Main saves the account's identity, as validated under `token`. */
  saveIdentity(token: string, identity: string): Promise<void>;
}

/** A sealer that never seals, and files that hold nothing. */
const LOCKED_IO: AccountCacheIo = {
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
};

const disposers: Array<() => void> = [];

afterEach(() => {
  for (const dispose of disposers.splice(0)) dispose();
});

function register(
  io: AccountCacheIo,
  credentials: StoredCredentials | null,
): RegisteredIpc {
  const handlers = new Map<string, Handler>();
  const fanned: string[] = [];
  const ledger = { floor: 0 };
  const changed = new Set<() => void>();
  const bridge: AccountCacheIpcBridge = {
    authTokenStore: { get: () => Promise.resolve(credentials) },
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
    io,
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
    saveIdentity: async (token, identity) => {
      const live: AccountCacheIpcEvent = { sender: contents, senderFrame: {} };
      const fence = invoke(RunnerHostInvoke.accountCachesIdentityFence, live);
      await invoke(
        RunnerHostInvoke.accountCachesWriteIdentity,
        live,
        fence,
        token,
        ACCOUNT,
        identity,
      );
    },
  };
}

describe("account cache IPC", () => {
  it("refuses a document whose frame navigated away, so it cannot end the document still shown", async () => {
    const ipc = register(LOCKED_IO, null);
    const bucket = await ipc.chatBucket(ipc.live, "document-1");
    if (bucket === null) throw new Error("lease held");
    ipc.retireGenerationZero();

    expect(await ipc.chatBucket(ipc.navigated, "document-0")).toBeNull();
    expect(ipc.retired(ipc.navigated, "document-0", [bucket])).toEqual([]);
    // Document 1 still holds its lease: the stale requests replaced nothing.
    expect(ipc.retired(ipc.otherWindow, "document-9", [bucket])).toEqual([]);
  });

  it("ends the window's leases when its renderer dies, and asks windows to sweep", async () => {
    const ipc = register(LOCKED_IO, null);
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

  it.each([
    { backend: "basic_text", saved: [] },
    { backend: "gnome_libsecret", saved: [expect.any(String)] },
  ])(
    "saves an identity on a Linux $backend keystore only if it encrypts, though browser saving accepts basic_text",
    async ({ backend, saved }) => {
      const platform = process.platform;
      Object.defineProperty(process, "platform", { value: "linux" });
      const userData = await mkdtemp(join(tmpdir(), "account-caches-"));
      keystore.backend = backend;
      try {
        acceptKeyringlessKeystore();
        const ipc = register(electronAccountCacheIo(userData), {
          token: "token-a",
          refreshToken: "refresh-a",
          savedAt: "2026-12-09T00:00:00.000Z",
          user: { id: ACCOUNT, email: "a@example.com", name: "A" },
        });

        await ipc.saveIdentity("token-a", "{}");

        const written = await readdir(join(userData, IDENTITY_DIRECTORY)).catch(
          () => [],
        );
        expect(written).toEqual(saved);
      } finally {
        keystore.plainText = false;
        Object.defineProperty(process, "platform", { value: platform });
        await rm(userData, { recursive: true, force: true });
      }
    },
  );
});
