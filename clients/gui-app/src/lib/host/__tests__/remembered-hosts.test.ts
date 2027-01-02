import {
  pqKeyWire,
  staticKeyHex,
} from "@traycer-clients/shared/test-fixtures/pq-public-keys";
import { hostListItemSchemaV13 } from "@traycer/protocol/host/host-status";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { HostListItem } from "@traycer/protocol/host/host-status";
import {
  type PhoneDirectory,
  readPhoneTargets,
  savePhoneTargets,
  readRememberedHosts,
  rememberHosts,
} from "@/lib/host/remembered-hosts";
import {
  phoneTargetsKey,
  phoneRegistrationKey,
  rememberedHostsKey,
} from "@/lib/persist";
import { phoneRegistrations } from "../phone-registrations";
import { forgetAccountPreferenceBuckets } from "@/lib/persist/preference-storage";
import { requireAccountStorageLock } from "@/lib/persist/account-storage-lock";
import { installFakeWebLocks } from "@/lib/persist/test-support/fake-web-locks";

const registry = "https://service.invalid/api/v3/hosts";

function host(
  hostId: string,
  kind: HostListItem["kind"],
  connectivity: HostListItem["status"]["connectivity"],
): HostListItem {
  return {
    hostId,
    displayName: hostId,
    platform: "Linux",
    kind,
    publicKey: `key-${hostId}`,
    createdAt: "2026-08-01T00:00:00.000Z",
    updatePolicy: "manual",
    status: {
      connectivity,
      viewerReachability: "unknown",
      clientCloud: "ok",
      updateState: "current",
      appVersion: "1.0.0",
      lastSeenAt: "2026-08-01T00:00:00.000Z",
    },
  };
}

const row = {
  ...host("linux", "personal", "connectable"),
  publicKey: staticKeyHex("linux"),
  pqPublicKey: pqKeyWire("linux"),
  registrationRevision: "7",
};

function openDirectory(): PhoneDirectory {
  return { registry, store: phoneRegistrations() };
}

async function save(
  directory: PhoneDirectory,
  revision: string,
  pqPublicKey: string | null,
) {
  const receipts = await directory.store.settle(
    directory.registry,
    [
      {
        hostId: row.hostId,
        minimum: null,
        current: () => true,
        value: {
          registrationRevision: revision,
          publicKey:
            revision === "7" ? row.publicKey : staticKeyHex("replacement"),
          pqPublicKey,
        },
      },
    ],
    vi.fn(),
    vi.fn(),
    undefined,
  );
  return receipts.get(row.hostId)?.kind;
}

afterEach(() => {
  window.localStorage.removeItem(phoneTargetsKey("user-a"));
  window.localStorage.removeItem(phoneRegistrationKey(registry, "linux"));
  window.localStorage.removeItem(rememberedHostsKey("user-a"));
  window.localStorage.removeItem(rememberedHostsKey("user-b"));
});

describe("remembered host rows", () => {
  it("scopes rows by account and keeps only computers that were not listed offline", () => {
    rememberHosts("user-a", [
      host("online", "personal", "connectable"),
      host("unsure", "personal", "unknown"),
      host("retired", "personal", "offline"),
      host("sandbox", "sandbox", "connectable"),
    ]);

    expect(
      readRememberedHosts("user-a")?.map((row) => [
        row.hostId,
        row.status.connectivity,
      ]),
    ).toEqual([
      ["online", "connectable"],
      ["unsure", "unknown"],
    ]);
    expect(readRememberedHosts("user-b")).toBeNull();
  });

  it.each([
    ["newer list", "conflict"],
    ["sign-out", "retired"],
    ["pending zero", "unnumbered"],
  ])(
    "checks for a %s while an unnumbered replacement waits for storage",
    async (kind, expected) => {
      const locks = installFakeWebLocks();
      try {
        const directory = openDirectory();
        const { store } = directory;
        const old = { ...row, registrationRevision: undefined };
        const changed = {
          ...old,
          publicKey: staticKeyHex("other"),
          pqPublicKey: pqKeyWire("other"),
        };
        let current = true;
        let latest = true;
        const send = (value: typeof old) =>
          store.settle(
            registry,
            [
              {
                hostId: row.hostId,
                value,
                minimum: null,
                current: () => current,
                latestListing: () => latest,
              },
            ],
            vi.fn(),
            vi.fn(),
            undefined,
          );
        await send(old);
        expect(store.canSeed(registry, changed, true)).toBe(false);
        const grant = locks.holdGrants();
        const writing = send(changed);
        expect(store.legacy(registry, row.hostId)?.publicKey).toBe(
          old.publicKey,
        );
        if (kind === "sign-out") current = false;
        if (kind === "newer list") latest = false;
        const zero =
          kind === "pending zero" ? save(directory, "0", null) : null;
        grant();
        await zero;
        expect((await writing).get(row.hostId)?.kind).toBe(expected);
        const restarted = openDirectory().store;
        if (zero)
          expect(
            restarted.get(registry, row.hostId)?.pending?.registrationRevision,
          ).toBe("0");
        else
          expect(restarted.legacy(registry, row.hostId)?.publicKey).toBe(
            old.publicKey,
          );
      } finally {
        locks.restore();
      }
    },
  );

  it("keeps a numbered target across restart without leaking its revision to a released phone", async () => {
    const locks = installFakeWebLocks();
    const first = openDirectory();
    try {
      expect(await save(first, "7", row.pqPublicKey)).toBe("accepted");
      await savePhoneTargets(first, "user-a", [row], () => true);
      const raw = window.localStorage.getItem(rememberedHostsKey("user-a"));
      const legacy = hostListItemSchemaV13
        .array()
        .parse(JSON.parse(raw ?? "null"));
      expect(legacy).toMatchObject([
        {
          hostId: "linux",
          publicKey: row.publicKey,
          pqPublicKey: row.pqPublicKey,
        },
      ]);
      const other = openDirectory();
      expect(readPhoneTargets(other, "user-a")).toMatchObject([
        { hostId: "linux", registrationRevision: "7" },
      ]);
      const grant = locks.holdGrants();
      const higher = save(other, "15", null);
      const late = save(first, "11", row.pqPublicKey);
      grant();
      expect(await higher).toBe("missing-key");
      expect(await late).toBe("stale");
      const restarted = openDirectory();
      expect(readPhoneTargets(restarted, "user-a")).toEqual([]);
      forgetAccountPreferenceBuckets({
        accountId: "user-a",
        legacyEmail: null,
      });
      expect(readPhoneTargets(restarted, "user-a")).toBeNull();
      expect(
        restarted.store.get(registry, "linux")?.pending?.registrationRevision,
      ).toBe("15");
      expect(await save(restarted, "15", pqKeyWire("replacement"))).toBe(
        "accepted",
      );
    } finally {
      locks.restore();
    }
  });

  it("keeps a failed refusal in memory and saves it on the next live read", async () => {
    const directory = openDirectory();
    await save(directory, "7", row.pqPublicKey);
    const write = vi
      .spyOn(Storage.prototype, "setItem")
      .mockImplementation(() => {
        throw new DOMException("quota", "QuotaExceededError");
      });
    try {
      expect(await save(directory, "15", null)).toBe("missing-key");
      expect(await save(directory, "11", row.pqPublicKey)).toBe("stale");
      expect(
        openDirectory().store.get(registry, row.hostId)?.pending,
      ).toBeNull();
    } finally {
      write.mockRestore();
    }
    expect(await save(directory, "15", null)).toBe("missing-key");
    const restarted = openDirectory();
    expect(restarted.store.get(registry, row.hostId)).toMatchObject({
      accepted: { registrationRevision: "7", pqPublicKey: row.pqPublicKey },
      pending: {
        registrationRevision: "15",
        publicKey: staticKeyHex("replacement"),
      },
    });
    expect(await save(restarted, "11", row.pqPublicKey)).toBe("stale");
  });

  it("refuses saved 11 through a failed projection and a released rewrite", async () => {
    const directory = openDirectory();
    const old = {
      ...row,
      registrationRevision: "11",
      publicKey: staticKeyHex("replacement"),
    };
    await save(directory, "11", old.pqPublicKey);
    await savePhoneTargets(directory, "user-a", [old], () => true);
    expect(readPhoneTargets(openDirectory(), "user-a")).toMatchObject([
      { registrationRevision: "11" },
    ]);

    // The same pair at a later registration still retires a saved dial.
    await save(directory, "15", old.pqPublicKey);
    expect(readPhoneTargets(openDirectory(), "user-a")).toEqual([]);
    const fail = vi
      .spyOn(Storage.prototype, "setItem")
      .mockImplementationOnce(() => {
        throw new DOMException("quota", "QuotaExceededError");
      });
    try {
      await savePhoneTargets(
        directory,
        "user-a",
        [{ ...old, registrationRevision: "15" }],
        () => true,
      );
    } finally {
      fail.mockRestore();
    }
    expect(readPhoneTargets(openDirectory(), "user-a")).toBeNull();
    rememberHosts("user-a", [old]);
    const restarted = openDirectory();
    expect(readPhoneTargets(restarted, "user-a")).toEqual([]);
    expect(await save(restarted, "11", old.pqPublicKey)).toBe("stale");
  });

  it("does not start from a computer whose newest registration could not be saved", async () => {
    const directory = openDirectory();
    await save(directory, "7", row.pqPublicKey);
    await savePhoneTargets(directory, "user-a", [row], () => true);
    const full = vi
      .spyOn(Storage.prototype, "setItem")
      .mockImplementationOnce(() => {
        throw new DOMException("quota", "QuotaExceededError");
      });
    try {
      expect(await save(directory, "15", row.pqPublicKey)).toBe("dirty");
      const renewed = {
        ...row,
        registrationRevision: "15",
        publicKey: staticKeyHex("replacement"),
      };
      await savePhoneTargets(directory, "user-a", [renewed], () => true);
    } finally {
      full.mockRestore();
    }
    expect(readPhoneTargets(openDirectory(), "user-a")).toEqual([]);
  });

  it("keeps a first key fill through sign-out while a queued projection loses its caller", async () => {
    const locks = installFakeWebLocks();
    try {
      const directory = openDirectory();
      await save(directory, "7", null);
      await savePhoneTargets(
        directory,
        "user-a",
        [{ ...row, pqPublicKey: null }],
        () => true,
      );
      await save(directory, "7", row.pqPublicKey);
      expect(readPhoneTargets(openDirectory(), "user-a")).toEqual([]);
      const resume = locks.holdGrants();
      let current = true;
      const queued = savePhoneTargets(
        directory,
        "user-a",
        [row],
        () => current,
      );
      current = false;
      forgetAccountPreferenceBuckets({
        accountId: "user-a",
        legacyEmail: null,
      });
      resume();
      await queued;
      expect(window.localStorage.getItem(phoneTargetsKey("user-a"))).toBeNull();
      expect(
        window.localStorage.getItem(rememberedHostsKey("user-a")),
      ).toBeNull();
      const restarted = openDirectory();
      expect(await save(restarted, "7", null)).toBe("missing-key");
      expect(
        restarted.store.get("https://other.invalid/api/v3/hosts", row.hostId),
      ).toBeNull();
    } finally {
      locks.restore();
    }
  });

  it.each([true, false])(
    "keeps the complete keys when two accounts saved one computer (complete first: %s)",
    async (completeFirst) => {
      const locks = installFakeWebLocks();
      try {
        const bare = { ...row, registrationRevision: undefined };
        const keyless = { ...bare, pqPublicKey: null };
        const store = phoneRegistrations();
        store.keepReleased(
          registry,
          completeFirst ? [bare, keyless] : [keyless, bare],
        );
        await requireAccountStorageLock(() => {
          expect(
            JSON.parse(
              window.localStorage.getItem(
                phoneRegistrationKey(registry, "linux"),
              ) ?? "null",
            ),
          ).toMatchObject({ released: { pqPublicKey: row.pqPublicKey } });
        });
        expect(store.canSeed(registry, bare, true)).toBe(true);
        expect(store.canSeed(registry, keyless, true)).toBe(false);
      } finally {
        locks.restore();
      }
    },
  );

  it("ignores corrupt stored rows", () => {
    window.localStorage.setItem(rememberedHostsKey("user-a"), "not-json");
    expect(readRememberedHosts("user-a")).toBeNull();
  });

  it("removes the previous list before a storage write fails", () => {
    rememberHosts("user-a", [host("old", "personal", "connectable")]);
    const write = vi
      .spyOn(Storage.prototype, "setItem")
      .mockImplementation(() => {
        throw new DOMException("quota", "QuotaExceededError");
      });
    try {
      rememberHosts("user-a", [host("new", "personal", "connectable")]);
      expect(readRememberedHosts("user-a")).toBeNull();
    } finally {
      write.mockRestore();
    }
  });
});
