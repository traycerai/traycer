// The browser's remembered computer keys, through the real pin check, approval
// and runner host. One "tab" is one fresh module graph over the same database.
import { Buffer } from "node:buffer";
import { IDBFactory, IDBKeyRange, IDBObjectStore } from "fake-indexeddb";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { HostListItem } from "@traycer/protocol/host/host-status";
import {
  pqKeyWire,
  staticKeyHex,
} from "@traycer-clients/shared/test-fixtures/pq-public-keys";
import { installWebLocks } from "@traycer-clients/shared/auth/web-session/__tests__/web-page";
import { WEB_RUNNER_HOST_OPTIONS } from "./web-runner-host-options";

vi.mock("@traycer-clients/gui-app", () => ({
  showHostKeyPinMismatch: vi.fn(),
}));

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

function codeFor(tab: Tab, row: HostListItem): string {
  return tab.keys.hostVerificationCode(
    row.hostId,
    row.publicKey,
    row.pqPublicKey ?? null,
  );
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

  it.each([
    ["the person's computer", {}],
    ["the person's own sandbox", { kind: "sandbox" as const }],
  ])("replaces the key of %s on the right code only", async (_, overrides) => {
    const before = { ...original, ...overrides };
    const after = { ...changed, ...overrides };
    const tab = await openTab();
    await tab.keys.applyHostKeyPins([before]);
    const host = await signedInHost(tab, [after], async () => undefined);

    await expect(host.verifyHostKey("host-1", "wrong")).resolves.toBe(false);
    await expect(tab.keys.applyHostKeyPins([after])).resolves.toEqual([]);

    await expect(
      host.verifyHostKey("host-1", codeFor(tab, after)),
    ).resolves.toBe(true);
    const reloaded = await openTab();
    await expect(reloaded.keys.applyHostKeyPins([after])).resolves.toEqual([
      after,
    ]);
    await expect(reloaded.keys.applyHostKeyPins([before])).resolves.toEqual([]);
  });

  it.each([
    [
      "a team's sandbox",
      [
        {
          ...changed,
          kind: "sandbox" as const,
          owner: { kind: "team" as const, id: "team-1", name: "Team" },
        },
      ],
    ],
    [
      "another person's computer",
      [{ ...changed, owner: { kind: "user" as const, id: "user-2" } }],
    ],
    ["a computer with no known owner", [{ ...changed, owner: undefined }]],
    ["an id listed twice", [changed, changed]],
    // The post-quantum key it had must not be dropped by approving.
    ["new keys with no post-quantum key", [{ ...changed, pqPublicKey: null }]],
  ])("changes nothing for %s", async (_, rows) => {
    const tab = await openTab();
    await tab.keys.applyHostKeyPins([original]);
    const host = await signedInHost(tab, rows, async () => undefined);

    // The right code for the keys offered, so only the rule in the name refuses.
    await expect(
      host.verifyHostKey("host-1", codeFor(tab, rows[0])),
    ).resolves.toBe(false);
    await expect(tab.pins.read("host-1")).resolves.toBe(original.publicKey);
  });

  it("changes nothing when the sign-in changes while it runs", async () => {
    const tab = await openTab();
    await tab.keys.applyHostKeyPins([original]);
    let replaceSignIn = async (): Promise<void> => undefined;
    const host = await signedInHost(tab, [changed], () => replaceSignIn());
    replaceSignIn = async () => {
      replaceSignIn = async () => undefined;
      await host.tokenStore.signIn(
        { token: "other-token", refreshToken: "other-refresh" },
        { id: "user-2", email: "user-2@example.com", name: "User 2" },
      );
    };

    await expect(
      host.verifyHostKey("host-1", codeFor(tab, changed)),
    ).resolves.toBe(false);
    await expect(tab.pins.read("host-1")).resolves.toBe(original.publicKey);
  });

  it("names a refused computer in the list it answers", async () => {
    const tab = await openTab();
    await tab.keys.applyHostKeyPins([original]);
    const host = await signedInHost(tab, [changed], async () => undefined);

    await expect(
      host.listRegisteredHosts("access-token"),
    ).resolves.toMatchObject({
      kind: "ok",
      response: {
        hosts: [],
        blockedHosts: [{ hostId: "host-1", staging: true, canVerify: true }],
      },
    });
  });

  function blockPinDatabase(): () => void {
    const open = indexedDB.open.bind(indexedDB);
    const blocked = vi
      .spyOn(indexedDB, "open")
      .mockImplementation((name, version) => {
        if (name === "traycer-host-key-pins")
          throw new DOMException("denied", "SecurityError");
        return open(name, version);
      });
    return () => blocked.mockRestore();
  }

  it("requires the computer's code when both keys change without a pin database", async () => {
    blockPinDatabase();
    const tab = await openTab();
    const { ensureBrowserKey } =
      await import("@traycer-clients/shared/auth/web-session/browser-key");
    await ensureBrowserKey();
    const rows = [original];
    const host = await signedInHost(tab, rows, async () => undefined);
    const list = () => host.listRegisteredHosts("access-token");
    await expect(list()).resolves.toMatchObject({
      kind: "ok",
      response: { hosts: [{ hostId: original.hostId }] },
    });

    rows[0] = changed;
    const refused = {
      kind: "ok",
      response: {
        hosts: [],
        blockedHosts: [{ hostId: original.hostId, canVerify: true }],
      },
    };
    await expect(list()).resolves.toMatchObject(refused);
    const { showHostKeyPinMismatch } = await import("@traycer-clients/gui-app");
    expect(showHostKeyPinMismatch).toHaveBeenCalledWith(original.hostId);
    await expect(host.verifyHostKey(original.hostId, "wrong")).resolves.toBe(
      false,
    );
    await expect(list()).resolves.toMatchObject(refused);
    await expect(
      host.verifyHostKey(original.hostId, codeFor(tab, changed)),
    ).resolves.toBe(true);
    await expect(list()).resolves.toMatchObject({
      kind: "ok",
      response: { hosts: [{ hostId: changed.hostId }] },
    });
  });

  it("keeps temporary approvals in the page and uses the saved pin when storage returns", async () => {
    const saved = await openTab();
    await saved.keys.applyHostKeyPins([original]);
    const restore = blockPinDatabase();
    const temporary = await openTab();
    await temporary.keys.applyHostKeyPins([original]);
    const host = await signedInHost(
      temporary,
      [changed],
      async () => undefined,
    );
    await expect(
      host.verifyHostKey(original.hostId, codeFor(temporary, changed)),
    ).resolves.toBe(true);
    const reloaded = await openTab();
    await expect(reloaded.pins.read(original.hostId)).resolves.toBeNull();
    restore();
    const recovered = await openTab();
    await expect(recovered.keys.applyHostKeyPins([changed])).resolves.toEqual(
      [],
    );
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
    const first = await openTab();
    await first.pins.pin(original.hostId, original.publicKey);
    await first.pins.pinPq(
      original.hostId,
      original.publicKey,
      pqKeyWire("first"),
    );
    const { keys } = await openTab();
    const get = IDBObjectStore.prototype.get;
    let reads = 0;
    vi.spyOn(IDBObjectStore.prototype, "get").mockImplementation(
      function (this: IDBObjectStore, key) {
        if (++reads === 2) throw new DOMException("denied", "SecurityError");
        return get.call(this, key);
      },
    );
    const offered = { ...original, pqPublicKey: changed.pqPublicKey };
    const admitted = await keys.applyHostKeyPins([offered]);
    expect(admitted).toHaveLength(0);
    await expect(keys.applyHostKeyPins([original])).resolves.toEqual([
      original,
    ]);
  });
});
