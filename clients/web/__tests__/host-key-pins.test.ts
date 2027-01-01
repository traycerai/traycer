// The browser's remembered computer keys, through the real pin check, ordering
// and runner host. One "tab" is one fresh module graph over the same database.

import { IDBFactory, IDBKeyRange, IDBObjectStore } from "fake-indexeddb";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { HostListItem } from "@traycer/protocol/host/host-status";
import {
  pqKeyWire,
  staticKeyHex,
} from "@traycer-clients/shared/test-fixtures/pq-public-keys";
import { installWebLocks } from "@traycer-clients/shared/auth/web-session/__tests__/web-page";
import { WEB_RUNNER_HOST_OPTIONS } from "./web-runner-host-options";

const ME = { id: "user-1", email: "user-1@example.com", name: "User 1" };
const MINE = { kind: "user", id: ME.id } as const;

function hostRow(overrides: Partial<HostListItem>): HostListItem {
  return {
    hostId: "host-1",
    displayName: "Computer",
    platform: "Ubuntu",
    kind: "personal",
    publicKey: staticKeyHex("first"),
    pqPublicKey: pqKeyWire("first"),
    createdAt: "2026-12-11T00:00:00.000Z",
    updatePolicy: "manual",
    owner: MINE,
    status: {
      connectivity: "connectable",
      viewerReachability: "ok",
      clientCloud: "ok",
      updateState: "current",
      appVersion: "2.0.0",
      lastSeenAt: null,
    },
    ...overrides,
  };
}

const original = hostRow({});
const changed = hostRow({
  publicKey: staticKeyHex("second"),
  pqPublicKey: pqKeyWire("second"),
});

interface Tab {
  readonly keys: typeof import("@traycer-clients/shared/host-client/host-key-pin");
  readonly pins: import("../src/host-key-pins").HostKeyPins;
  readonly WebRunnerHost: typeof import("../src/web-runner-host").WebRunnerHost;
}

async function openTab(): Promise<Tab> {
  vi.resetModules();
  const keys = await import("@traycer-clients/shared/host-client/host-key-pin");
  const { installHostKeyPins } = await import("../src/host-key-pins");
  const { WebRunnerHost } = await import("../src/web-runner-host");
  const pins = await installHostKeyPins();
  return { keys, pins, WebRunnerHost };
}

/** A signed-in host whose account lists `rows`; `onList` runs on each read. */
async function signedInHost(
  tab: Tab,
  rows: readonly HostListItem[],
  onList: () => Promise<void>,
) {
  vi.stubGlobal(
    "fetch",
    vi.fn<typeof fetch>(async () => {
      await onList();
      return Response.json({ hosts: rows });
    }),
  );
  const host = new tab.WebRunnerHost({
    ...WEB_RUNNER_HOST_OPTIONS,
    staging: true,
    hostKeyPins: tab.pins,
  });
  await host.tokenStore.signIn(
    { token: "access-token", refreshToken: "refresh-token" },
    ME,
  );
  return host;
}

describe("the browser's computer keys", () => {
  beforeEach(() => {
    vi.stubGlobal("indexedDB", new IDBFactory());
    vi.stubGlobal("IDBKeyRange", IDBKeyRange);
    installWebLocks();
    localStorage.clear();
    sessionStorage.clear();
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
  });

  afterEach(() => {
    vi.clearAllMocks();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it("refuses a changed key after a reload", async () => {
    await (await openTab()).keys.applyHostKeyPins([original]);

    const reloaded = await openTab();

    await expect(reloaded.keys.applyHostKeyPins([changed])).resolves.toEqual(
      [],
    );
    await expect(reloaded.keys.applyHostKeyPins([original])).resolves.toEqual([
      original,
    ]);
  });

  it("keeps one key when two tabs see a computer first at once", async () => {
    const first = await openTab();
    const second = await openTab();

    const admitted = await Promise.all([
      first.keys.applyHostKeyPins([original]),
      second.keys.applyHostKeyPins([changed]),
    ]);

    expect(admitted.flat()).toHaveLength(1);
  });

  it.each([false, true])(
    "replaces an older pair silently and keeps it across reload (pending first: %s)",
    async (pending) => {
      const tab = await openTab();
      const rows: HostListItem[] = [{ ...original, registrationRevision: "4" }];
      const host = await signedInHost(tab, rows, async () => undefined);
      const list = () => host.listRegisteredHosts("access-token");
      await expect(list()).resolves.toMatchObject({
        kind: "ok",
        response: { hosts: rows },
      });
      if (pending) {
        rows[0] = { ...changed, registrationRevision: "5", pqPublicKey: null };
        await expect(list()).resolves.toMatchObject({
          response: { hosts: [] },
        });
      }
      rows[0] = { ...changed, registrationRevision: "5" };
      await expect(list()).resolves.toEqual({
        kind: "ok",
        response: { hosts: rows },
      });
      expect(console.error).not.toHaveBeenCalled();
      const reload = await openTab();
      expect(await reload.pins.read(original.hostId)).toBe(changed.publicKey);
      expect(await reload.pins.readPq(original.hostId, changed.publicKey)).toBe(
        changed.pqPublicKey,
      );
    },
  );

  it.each(["4", "3", undefined])(
    "refuses a different key at %s after revision four",
    async (revision) => {
      const tab = await openTab();
      const rows: HostListItem[] = [{ ...original, registrationRevision: "4" }];
      const host = await signedInHost(tab, rows, async () => undefined);
      await expect(
        host.listRegisteredHosts("access-token"),
      ).resolves.toMatchObject({ kind: "ok", response: { hosts: rows } });
      rows[0] = { ...changed, registrationRevision: revision };
      const answer = await host.listRegisteredHosts("access-token");
      expect(answer).toMatchObject({ kind: "ok", response: { hosts: [] } });
      if (revision === "4")
        expect(answer).toMatchObject({
          response: {
            blockedHosts: [{ hostId: original.hostId, canVerify: false }],
          },
        });
      expect(await (await openTab()).pins.read(original.hostId)).toBe(
        original.publicKey,
      );
    },
  );

  async function writeLegacyPair({
    hostId,
    publicKey,
    pqPublicKey,
  }: HostListItem) {
    await new Promise<void>((resolve, reject) => {
      const request = indexedDB.open("traycer-host-key-pins", 1);
      request.onupgradeneeded = () =>
        request.result.createObjectStore("hosts", { keyPath: "hostId" });
      request.onerror = () => reject(request.error);
      request.onsuccess = () => {
        const database = request.result;
        const transaction = database.transaction("hosts", "readwrite");
        transaction
          .objectStore("hosts")
          .put({ hostId, publicKey, pqPublicKey, verified: true });
        transaction.oncomplete = () => resolve();
        transaction.onabort = () => reject(transaction.error);
        database.close();
      };
    });
  }

  it.each([false, true])(
    "an old tab cannot erase a newer registration across reload (pending=%s)",
    async (pending) => {
      const rows: HostListItem[] = [{ ...original, registrationRevision: "4" }];
      const host = await signedInHost(
        await openTab(),
        rows,
        async () => undefined,
      );
      await expect(
        host.listRegisteredHosts("access-token"),
      ).resolves.toMatchObject({ response: { hosts: rows } });
      rows[0] = {
        ...changed,
        registrationRevision: "6",
        pqPublicKey: pending ? null : changed.pqPublicKey,
      };
      await expect(
        host.listRegisteredHosts("access-token"),
      ).resolves.toMatchObject({ response: { hosts: pending ? [] : rows } });
      await writeLegacyPair(original);
      const fresh = await openTab();
      rows[0] = { ...original, registrationRevision: "5" };
      const reopened = await signedInHost(fresh, rows, async () => undefined);
      await expect(
        reopened.listRegisteredHosts("access-token"),
      ).resolves.toMatchObject({ response: { hosts: [] } });
      rows[0] = { ...changed, registrationRevision: "6" };
      await expect(
        reopened.listRegisteredHosts("access-token"),
      ).resolves.toMatchObject({ response: { hosts: rows } });
      expect(await fresh.pins.read(original.hostId)).toBe(changed.publicKey);
    },
  );

  it("a released pin is revision zero and survives an unnumbered answer", async () => {
    const tab = await openTab();
    await writeLegacyPair(original);
    expect(await tab.pins.read(original.hostId)).toBe(original.publicKey);
    const rows = [original];
    const host = await signedInHost(tab, rows, async () => undefined);
    const list = () => host.listRegisteredHosts("access-token");
    await expect(list()).resolves.toMatchObject({
      kind: "ok",
      response: { hosts: rows },
    });
    rows[0] = { ...changed, registrationRevision: "0" };
    await expect(list()).resolves.toMatchObject({
      kind: "ok",
      response: { hosts: [] },
    });
    expect(await tab.pins.read(original.hostId)).toBe(original.publicKey);
    rows[0] = { ...original, registrationRevision: "0" };
    await expect(list()).resolves.toMatchObject({
      kind: "ok",
      response: { hosts: rows },
    });
  });

  it("fences a higher pair after a failed write until that exact pair is saved", async () => {
    const log = vi.spyOn(console, "info").mockImplementation(() => undefined);
    const tab = await openTab();
    const hostId = "computer/one";
    const rows: HostListItem[] = [
      { ...original, hostId, registrationRevision: "7" },
    ];
    const host = await signedInHost(tab, rows, async () => undefined);
    const list = () => host.listRegisteredHosts("access-token");
    await expect(list()).resolves.toMatchObject({ response: { hosts: rows } });
    const put = vi
      .spyOn(IDBObjectStore.prototype, "put")
      .mockImplementation(() => {
        throw new DOMException("full", "QuotaExceededError");
      });
    rows[0] = { ...changed, hostId, registrationRevision: "15" };
    await expect(list()).resolves.toMatchObject({ response: { hosts: [] } });
    put.mockRestore();
    expect(await tab.pins.read(hostId)).toBe(original.publicKey);
    for (const row of [
      { ...original, registrationRevision: "11" },
      {
        ...changed,
        pqPublicKey: original.pqPublicKey,
        registrationRevision: "15",
      },
    ]) {
      rows[0] = { ...row, hostId };
      await expect(list()).resolves.toMatchObject({ response: { hosts: [] } });
    }
    expect(log).not.toHaveBeenCalled();
    rows[0] = { ...changed, hostId, registrationRevision: "15" };
    await expect(list()).resolves.toMatchObject({ response: { hosts: rows } });
    expect(log).toHaveBeenCalledExactlyOnceWith(
      "[host-key-pin] accepted changed key host=computer_one",
    );
    expect(await (await openTab()).pins.read(hostId)).toBe(changed.publicKey);
  });

  it("keeps a numbered pair when only the old database is unavailable", async () => {
    const host = await signedInHost(
      await openTab(),
      [{ ...original, registrationRevision: "15" }],
      async () => undefined,
    );
    await expect(
      host.listRegisteredHosts("access-token"),
    ).resolves.toMatchObject({ response: { hosts: [original] } });
    const open = indexedDB.open.bind(indexedDB);
    vi.spyOn(indexedDB, "open").mockImplementation((name, version) => {
      if (name === "traycer-host-key-pins")
        throw new DOMException("unavailable", "UnknownError");
      return open(name, version);
    });
    const rows = [
      { ...changed, registrationRevision: "11" },
      { ...original, hostId: "unimported", registrationRevision: "1" },
    ];
    const fresh = await openTab();
    const next = await signedInHost(fresh, rows, async () => undefined);
    await expect(
      next.listRegisteredHosts("access-token"),
    ).resolves.toMatchObject({ response: { hosts: [] } });
    expect(await fresh.pins.read(original.hostId)).toBe(original.publicKey);
  });

  async function offer(
    tab: Tab,
    row: HostListItem,
    registrationRevision: string,
  ) {
    return tab.pins.registrations.settle(
      "web",
      [
        {
          hostId: row.hostId,
          value: {
            publicKey: row.publicKey,
            pqPublicKey: row.pqPublicKey ?? null,
            registrationRevision,
          },
          minimum: null,
          current: () => true,
        },
      ],
      () => undefined,
      () => undefined,
      undefined,
    );
  }
  it.each([false, true])(
    "keeps a required second key after a failed first fill (another tab saved the next static key: %s)",
    async (savedElsewhere) => {
      const tab = await openTab();
      const bare = { ...original, pqPublicKey: null };
      await offer(tab, bare, "7");
      const put = vi
        .spyOn(IDBObjectStore.prototype, "put")
        .mockImplementation(() => {
          throw new DOMException("full", "QuotaExceededError");
        });
      expect((await offer(tab, changed, "15")).get(original.hostId)?.kind).toBe(
        "save-failed",
      );
      put.mockRestore();
      if (savedElsewhere)
        expect(
          (await offer(await openTab(), bare, "16")).get(original.hostId)?.kind,
        ).toBe("accepted");
      expect((await offer(tab, bare, "16")).get(original.hostId)?.kind).toBe(
        "missing-key",
      );
      const next = await openTab();
      expect(
        (await offer(savedElsewhere ? tab : next, bare, "16")).get(
          original.hostId,
        )?.kind,
      ).toBe("missing-key");
      expect(
        (await offer(next, original, "16")).get(original.hostId)?.kind,
      ).toBe("accepted");
    },
  );

  it("fences the current admission before storage answers", async () => {
    const tab = await openTab();
    const host = await signedInHost(
      tab,
      [{ ...original, registrationRevision: "7" }],
      async () => undefined,
    );
    const result = await host.listRegisteredHosts("access-token");
    if (result.kind !== "ok") throw new Error("expected a listing");
    const previous = host.nativeHostListings
      .directoryFor?.(result.response)
      ?.lookup(original.hostId);
    if (previous?.kind !== "present") throw new Error("expected an admission");
    expect(previous.status()).toBe("current");
    const pending = offer(tab, changed, "15");
    const during = previous.status();
    await pending;
    expect(during).toBe("stale");
  });

  it("a failed save cannot displace another tab's winner at the same number", async () => {
    const a = await openTab(),
      b = await openTab();
    const put = vi
      .spyOn(IDBObjectStore.prototype, "put")
      .mockImplementation(() => {
        throw new DOMException("full", "QuotaExceededError");
      });
    expect((await offer(a, original, "15")).get(original.hostId)?.kind).toBe(
      "save-failed",
    );
    put.mockRestore();
    expect((await offer(b, changed, "15")).get(original.hostId)?.kind).toBe(
      "accepted",
    );
    expect((await offer(a, original, "15")).get(original.hostId)?.kind).toBe(
      "conflict",
    );
    expect(await (await openTab()).pins.read(original.hostId)).toBe(
      changed.publicKey,
    );
  });

  it("two concurrent tab writes cannot lower the saved revision", async () => {
    const first = await openTab(),
      second = await openTab();
    await Promise.all([
      offer(first, changed, "10"),
      offer(second, original, "9"),
    ]);
    expect(
      (await offer(second, original, "9")).get(original.hostId)?.kind,
    ).toBe("stale");
    expect(await (await openTab()).pins.read(original.hostId)).toBe(
      changed.publicKey,
    );
  });

  function blockPinDatabase(): () => void {
    const open = indexedDB.open.bind(indexedDB);
    const blocked = vi
      .spyOn(indexedDB, "open")
      .mockImplementation((name, version) => {
        if (name === "traycer-host-registrations")
          throw new DOMException("denied", "SecurityError");
        return open(name, version);
      });
    return () => blocked.mockRestore();
  }

  async function deletePinDatabase(): Promise<void> {
    await new Promise<void>((resolve, reject) => {
      const request = indexedDB.deleteDatabase("traycer-host-registrations");
      request.onsuccess = () => resolve();
      request.onerror = () => reject(request.error);
    });
  }

  async function savePair(tab: Tab): Promise<void> {
    await tab.pins.pin(original.hostId, original.publicKey);
    await tab.pins.pinPq(
      original.hostId,
      original.publicKey,
      pqKeyWire("first"),
    );
  }

  it("remembers a saved pair even if another tab sees a different pair first in the new database", async () => {
    await savePair(await openTab());
    const live = await openTab();
    await expect(live.keys.applyHostKeyPins([original])).resolves.toEqual([
      original,
    ]);
    await deletePinDatabase();
    const fresh = await openTab();
    await expect(fresh.keys.applyHostKeyPins([changed])).resolves.toEqual([
      changed,
    ]);

    await expect(live.keys.applyHostKeyPins([changed])).resolves.toEqual([]);
    await expect(live.keys.applyHostKeyPins([original])).resolves.toEqual([
      original,
    ]);
  });
  it("refuses a new second key if the saved one is corrupt", async () => {
    const saved = await openTab();
    await saved.pins.pin(original.hostId, original.publicKey);
    await saved.pins.pinPq(original.hostId, original.publicKey, "");
    const tab = await openTab();
    await expect(tab.keys.applyHostKeyPins([original])).resolves.toEqual([]);
  });

  it("keeps one winner for concurrent first sightings in a tab without storage", async () => {
    blockPinDatabase();
    const { keys } = await openTab();
    const admitted = await Promise.all([
      keys.applyHostKeyPins([original]),
      keys.applyHostKeyPins([changed]),
    ]);
    expect(admitted.flat()).toHaveLength(1);
    const [winner] = admitted.flat();
    await expect(
      keys.applyHostKeyPins([{ ...winner, pqPublicKey: null }]),
    ).resolves.toEqual([]);
    await expect(keys.applyHostKeyPins([winner])).resolves.toEqual([winner]);
  });

  it("refuses a new computer when its first pin write fails and keeps the saved ones", async () => {
    const { keys } = await openTab();
    const known = hostRow({ hostId: "known", pqPublicKey: null });
    await keys.applyHostKeyPins([known]);
    const put = vi
      .spyOn(IDBObjectStore.prototype, "put")
      .mockImplementation(() => {
        throw new DOMException("full", "QuotaExceededError");
      });
    const admitted = await keys.applyHostKeyPins([original, known]);
    expect(admitted.map((row) => row.hostId)).toEqual([known.hostId]);
    expect(
      keys.isHostKeyRowAdmitted(
        original.hostId,
        original.publicKey,
        original.pqPublicKey ?? null,
      ),
    ).toBe(false);
    put.mockRestore();
    await expect(keys.applyHostKeyPins([original])).resolves.toEqual([
      original,
    ]);
  });

  it("refuses a host if its saved second key becomes unreadable after the static key check", async () => {
    await savePair(await openTab());
    const { keys } = await openTab();
    const get = IDBObjectStore.prototype.get;
    let reads = 0;
    vi.spyOn(IDBObjectStore.prototype, "get").mockImplementation(function (
      this: IDBObjectStore,
      key,
    ) {
      if (++reads === 2) throw new DOMException("denied", "SecurityError");
      return get.call(this, key);
    });
    const offered = { ...original, pqPublicKey: changed.pqPublicKey };
    const admitted = await keys.applyHostKeyPins([offered]);
    expect(admitted).toHaveLength(0);
    await expect(keys.applyHostKeyPins([original])).resolves.toEqual([
      original,
    ]);
  });
});
