// @vitest-environment node
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { browserCookieValueDigest } from "@traycer/protocol/host/browser/cookie-value-digest";
import type { BrowserRemovedCookieKey } from "@traycer/protocol/host/browser/contracts";
import type { HostListItem } from "@traycer/protocol/host/host-status";
import type { HostDirectoryEntry } from "@traycer-clients/shared/host-client/host-directory";
import {
  hostListItemToDirectoryEntry,
  type RemoteHostDirectoryEntry,
} from "@traycer-clients/shared/host-client/remote-fetcher";
import type {
  Cookie,
  CookiesGetFilter,
  CookiesSetDetails,
  ProxyConfig,
} from "electron";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { FakeTunnelSessionPort } from "./tunnel-test-helpers";
import {
  makeCookie,
  makeSessionCookie,
  matchesDomainFilter,
  type CookieChangeListener,
} from "../../storage/__tests__/cookie-jar-fixture";

class FakePartitionCookieJar {
  private readonly jar: Cookie[] = [];
  private readonly listeners = new Set<CookieChangeListener>();
  readonly proxyConfigs: ProxyConfig[] = [];
  clearStorageDataCalls = 0;
  readonly localStorageClears: string[] = [];
  /** A site clear's localStorage half rejects, after its cookies went. */
  localStorageClearFails = false;
  /** Runs as a site clear empties one origin's localStorage. */
  onLocalStorageClear: () => void = () => undefined;

  setCertificateVerifyProc(): void {}

  async setProxy(config: ProxyConfig): Promise<void> {
    this.proxyConfigs.push(config);
  }

  async clearCache(): Promise<void> {}

  async clearStorageData(
    options:
      | { readonly origin: string; readonly storages: readonly string[] }
      | undefined,
  ): Promise<void> {
    // One origin's localStorage, as a site clear asks for it: no cookie goes.
    if (
      options !== undefined &&
      options.storages.length === 1 &&
      options.storages[0] === "localstorage"
    ) {
      if (this.localStorageClearFails) {
        throw new Error("localStorage clear failed");
      }
      this.onLocalStorageClear();
      this.localStorageClears.push(options.origin);
      return;
    }
    this.clearStorageDataCalls += 1;
    const removed = this.jar.splice(0);
    for (const cookie of removed) {
      this.emit(cookie, "explicit", true);
    }
  }

  registerPreloadScript(): string {
    return "preload";
  }

  readonly webRequest = {
    onHeadersReceived: (): void => undefined,
  };

  seed(cookie: Cookie): void {
    this.upsert(cookie);
  }

  setLocal(cookie: Cookie): void {
    this.upsert(cookie);
    this.emit(cookie, "explicit", false);
  }

  removeLocalWithCause(cookie: Cookie, cause: string): void {
    const index = this.indexOf(cookie);
    if (index !== -1) this.jar.splice(index, 1);
    this.emit(cookie, cause, true);
  }

  readonly cookies = {
    get: async (filter: CookiesGetFilter): Promise<Cookie[]> => {
      if (filter.domain === undefined) return [...this.jar];
      const domain = filter.domain;
      return this.jar.filter((cookie) =>
        matchesDomainFilter(cookie.domain ?? "", domain),
      );
    },
    set: async (details: CookiesSetDetails): Promise<void> => {
      const url = new URL(details.url);
      const name = details.name ?? "";
      const domain = details.domain ?? url.hostname;
      const path = details.path ?? url.pathname;
      const cookie: Cookie = {
        name,
        value: details.value ?? "",
        domain,
        hostOnly: !domain.startsWith("."),
        path,
        secure: details.secure === true,
        httpOnly: details.httpOnly === true,
        session: details.expirationDate === undefined,
        sameSite: "lax",
        ...(details.expirationDate !== undefined
          ? { expirationDate: details.expirationDate }
          : {}),
      };
      if (
        details.expirationDate !== undefined &&
        details.expirationDate * 1_000 <= Date.now()
      ) {
        const index = this.indexOf(cookie);
        if (index !== -1) this.jar.splice(index, 1);
        this.emit(cookie, "expired-overwrite", true);
        return;
      }
      const existing = this.indexOf(cookie);
      if (existing !== -1) {
        this.emit(this.jar[existing] ?? cookie, "overwrite", true);
      }
      this.upsert(cookie);
      this.emit(cookie, "explicit", false);
    },
    remove: async (url: string, name: string): Promise<void> => {
      const parsed = new URL(url);
      const path = parsed.pathname === "" ? "/" : parsed.pathname;
      const index = this.jar.findIndex((cookie) => {
        const cookieDomain = (cookie.domain ?? "").replace(/^\./, "");
        return (
          cookie.name === name &&
          cookieDomain === parsed.hostname &&
          cookie.path === path
        );
      });
      if (index === -1) return;
      const [removed] = this.jar.splice(index, 1);
      if (removed !== undefined) {
        this.emit(removed, "explicit", true);
      }
    },
    flushStore: async (): Promise<void> => {},
    on: (_event: "changed", listener: CookieChangeListener): void => {
      this.listeners.add(listener);
    },
    off: (_event: "changed", listener: CookieChangeListener): void => {
      this.listeners.delete(listener);
    },
  };

  private upsert(cookie: Cookie): void {
    const index = this.indexOf(cookie);
    if (index === -1) this.jar.push(cookie);
    else this.jar[index] = cookie;
  }

  private indexOf(cookie: Cookie): number {
    return this.jar.findIndex(
      (existing) =>
        existing.name === cookie.name &&
        existing.domain === cookie.domain &&
        existing.path === cookie.path,
    );
  }

  private emit(cookie: Cookie, cause: string, removed: boolean): void {
    for (const listener of [...this.listeners]) {
      listener({}, cookie, cause, removed);
    }
  }
}

const state = vi.hoisted(() => ({
  userDataDir: "",
  sessions: new Map<string, FakePartitionCookieJar>(),
}));

function getOrCreateSession(partition: string): FakePartitionCookieJar {
  const existing = state.sessions.get(partition);
  if (existing !== undefined) return existing;
  const created = new FakePartitionCookieJar();
  state.sessions.set(partition, created);
  return created;
}

vi.mock("electron", () => ({
  app: {
    getPath: (): string => state.userDataDir,
  },
  session: {
    fromPartition: (partition: string) => getOrCreateSession(partition),
  },
  safeStorage: {
    encryptString: (text: string) => Buffer.from(text, "utf8"),
    decryptString: (buf: Buffer) => buf.toString("utf8"),
  },
}));

const loggerMocks = vi.hoisted(() => ({
  debug: vi.fn(),
  info: vi.fn(),
  warn: vi.fn(),
  error: vi.fn(),
}));

vi.mock("../../../app/logger", () => ({
  log: loggerMocks,
  describeLogError: (error: unknown) => String(error),
  isDebugEnabled: () => true,
  sanitizeLogFields: (fields: Record<string, unknown>) => fields,
}));

vi.mock("../../browser-session", () => ({
  ensureBrowserViewSessionForPartition: (partition: string) =>
    getOrCreateSession(partition),
}));

import { log } from "../../../app/logger";
import { BROWSER_COOKIE_DELTA_WINDOW_MS } from "../../storage/browser-cookie-change-observer";
import {
  initBrowserSavedLogins,
  setBrowserSavedLoginsEnabled,
} from "../../storage/browser-saved-logins";
import {
  browserRemotePartitionsFilePath,
  flushPendingRemotePartitionWriteBack,
  initRemotePartitionStore,
  recordPendingRemotePartitionForget,
  recordRemotePartition,
  remotePartitionEntryFor,
  remotePartitionFor,
  removeRemotePartitions,
  setRemotePartitionRemovalHook,
} from "../remote-partition-store";
import {
  clearRemoteSiteForUser,
  forgetRemoteLoginsForUser,
  RemoteNetworks,
  type RemotePartitionObservedDelta,
} from "../remote-networks";

function makeRemoteEntry(options: {
  readonly hostId: string;
  readonly label: string;
  readonly kind: "personal" | "sandbox";
  readonly ownerId: string;
  readonly ownerKind: "user" | "team";
}): RemoteHostDirectoryEntry {
  const item: HostListItem = {
    hostId: options.hostId,
    displayName: options.label,
    platform: "linux",
    kind: options.kind,
    publicKey: `key-${options.hostId}`,
    createdAt: "2026-01-01T00:00:00.000Z",
    updatePolicy: "auto",
    status: {
      connectivity: "connectable",
      viewerReachability: "ok",
      clientCloud: "ok",
      updateState: "current",
      appVersion: "2.5.0",
      lastSeenAt: null,
    },
    ...(options.kind === "sandbox"
      ? {
          sandboxState: "awake",
          sandboxFrozen: false,
          profile: "agent",
          owner:
            options.ownerKind === "team"
              ? { kind: "team", id: options.ownerId, name: "Team One" }
              : { kind: "user", id: options.ownerId },
        }
      : {
          owner:
            options.ownerKind === "team"
              ? { kind: "team", id: options.ownerId, name: "Team One" }
              : { kind: "user", id: options.ownerId },
        }),
  };
  return hostListItemToDirectoryEntry(
    item,
    `wss://relay.test/${options.hostId}`,
  );
}

describe("RemoteNetworks cookie observation, write-back, clear, forget, and disposal (RT-5B)", () => {
  const activeNetworks: RemoteNetworks[] = [];

  beforeEach(async () => {
    vi.useFakeTimers({
      toFake: ["setTimeout", "clearTimeout", "Date", "performance"],
    });
    vi.clearAllMocks();
    state.userDataDir = await mkdtemp(
      join(tmpdir(), "remote-networks-observer-"),
    );
    state.sessions.clear();
    await initBrowserSavedLogins(join(state.userDataDir, "logins.json"));
    await initRemotePartitionStore(browserRemotePartitionsFilePath());
  });

  afterEach(async () => {
    vi.useRealTimers();
    for (const networks of activeNetworks.splice(0)) networks.dispose();
    await removeRemotePartitions(() => true);
    await rm(state.userDataDir, { recursive: true, force: true });
  });

  function makeNetworks(options: {
    readonly userId: () => string | null;
    readonly entries: Map<string, HostDirectoryEntry>;
    readonly delivered: RemotePartitionObservedDelta[];
    readonly online: () => boolean;
    readonly onPortOpen: (hostId: string, port: FakeTunnelSessionPort) => void;
    readonly closeGuests?: (partitionSession: object) => Promise<void>;
    /** Every delta offered to the home, online or not. */
    readonly offered?: RemotePartitionObservedDelta[];
  }): RemoteNetworks {
    const networks = new RemoteNetworks({
      userId: options.userId,
      directory: {
        resolve: async (hostId) => options.entries.get(hostId) ?? null,
        peek: (hostId) => options.entries.get(hostId) ?? null,
      },
      openSession: (target) => {
        const port = new FakeTunnelSessionPort(true, "supported");
        port.egress = target.sandbox === null ? "unsupported" : "supported";
        options.onPortOpen(target.hostId, port);
        return port;
      },
      closeGuests: options.closeGuests ?? (async () => undefined),
      lookup: async () => [],
      fetchTrustAnchor: async () => null,
      onPartitionDelta: (event) => {
        options.offered?.push(event);
        if (!options.online()) return false;
        options.delivered.push(event);
        return true;
      },
    });
    activeNetworks.push(networks);
    return networks;
  }

  it("observes persisted personal homes and personal sandboxes, while never observing team homes, team sandboxes, isolated, or in-memory partitions", async () => {
    const entries = new Map<string, HostDirectoryEntry>([
      [
        "personal-home",
        makeRemoteEntry({
          hostId: "personal-home",
          label: "Personal Home",
          kind: "personal",
          ownerId: "user-a",
          ownerKind: "user",
        }),
      ],
      [
        "personal-sandbox",
        makeRemoteEntry({
          hostId: "personal-sandbox",
          label: "Personal Sandbox",
          kind: "sandbox",
          ownerId: "user-a",
          ownerKind: "user",
        }),
      ],
      [
        "team-home",
        makeRemoteEntry({
          hostId: "team-home",
          label: "Team Home",
          kind: "personal",
          ownerId: "team-1",
          ownerKind: "team",
        }),
      ],
      [
        "team-sandbox",
        makeRemoteEntry({
          hostId: "team-sandbox",
          label: "Team Sandbox",
          kind: "sandbox",
          ownerId: "team-1",
          ownerKind: "team",
        }),
      ],
    ]);
    const delivered: RemotePartitionObservedDelta[] = [];
    const networks = makeNetworks({
      userId: () => "user-a",
      entries,
      delivered,
      online: () => true,
      onPortOpen: () => undefined,
    });

    const personal = await networks.ensure("personal-home");
    const sandbox = await networks.ensure("personal-sandbox");
    const teamHome = await networks.ensure("team-home");
    const teamSandbox = await networks.ensure("team-sandbox");
    const isolated = await networks.ensureIsolated("personal-home", "sess-1");

    if (
      personal.kind !== "ready" ||
      sandbox.kind !== "ready" ||
      teamHome.kind !== "ready" ||
      teamSandbox.kind !== "ready" ||
      isolated.kind !== "ready"
    ) {
      throw new Error("expected all answers to be ready");
    }

    expect(networks.hasObserver(personal.partition)).toBe(true);
    expect(
      networks.isObservedSession(getOrCreateSession(personal.partition)),
    ).toBe(true);
    expect(networks.hasObserver(sandbox.partition)).toBe(true);
    expect(
      networks.isObservedSession(getOrCreateSession(sandbox.partition)),
    ).toBe(true);

    expect(networks.hasObserver(teamHome.partition)).toBe(false);
    expect(
      networks.isObservedSession(getOrCreateSession(teamHome.partition)),
    ).toBe(false);
    expect(networks.hasObserver(teamSandbox.partition)).toBe(false);
    expect(
      networks.isObservedSession(getOrCreateSession(teamSandbox.partition)),
    ).toBe(false);
    expect(networks.hasObserver(isolated.partition)).toBe(false);
    expect(
      networks.isObservedSession(getOrCreateSession(isolated.partition)),
    ).toBe(false);

    // Mutate cookies in every partition and advance past coalescing window.
    getOrCreateSession(personal.partition).setLocal(
      makeSessionCookie({ name: "p_tok", domain: "personal.test" }),
    );
    getOrCreateSession(sandbox.partition).setLocal(
      makeSessionCookie({ name: "sb_tok", domain: "sandbox.test" }),
    );
    getOrCreateSession(teamHome.partition).setLocal(
      makeCookie({ name: "team_tok", domain: "team.test" }),
    );
    getOrCreateSession(teamSandbox.partition).setLocal(
      makeCookie({ name: "tsb_tok", domain: "teamsandbox.test" }),
    );
    getOrCreateSession(isolated.partition).setLocal(
      makeCookie({ name: "iso_tok", domain: "isolated.test" }),
    );

    await vi.advanceTimersByTimeAsync(BROWSER_COOKIE_DELTA_WINDOW_MS);

    expect(delivered.map((d) => [d.hostId, d.delta.domain])).toEqual([
      ["personal-home", "personal.test"],
      ["personal-sandbox", "sandbox.test"],
    ]);
    expect(
      await networks.capturePersistedPartitionCookies("user-a", "team-home"),
    ).toBeNull();
    expect(
      await networks.capturePersistedPartitionCookies("user-a", "team-sandbox"),
    ).toBeNull();

    // Saved-logins off in-memory partitions are never observed either.
    await setBrowserSavedLoginsEnabled(false);
    const memHost = makeRemoteEntry({
      hostId: "personal-mem",
      label: "Personal Mem",
      kind: "personal",
      ownerId: "user-a",
      ownerKind: "user",
    });
    entries.set("personal-mem", memHost);
    const memAnswer = await networks.ensure("personal-mem");
    if (memAnswer.kind !== "ready") throw new Error("expected mem ready");
    expect(memAnswer.partition.startsWith("traycer-remote-mem-")).toBe(true);
    expect(networks.hasObserver(memAnswer.partition)).toBe(false);

    getOrCreateSession(memAnswer.partition).setLocal(
      makeCookie({ name: "mem_tok", domain: "mem.test" }),
    );
    await vi.advanceTimersByTimeAsync(BROWSER_COOKIE_DELTA_WINDOW_MS);
    expect(delivered.filter((d) => d.hostId === "personal-mem")).toEqual([]);
  });

  it("removes every partition while another one's observer queues a removal offline mid-removal, instead of waiting on that queued write forever", async () => {
    const entries = new Map<string, HostDirectoryEntry>(
      ["home-first", "home-second"].map((hostId) => [
        hostId,
        makeRemoteEntry({
          hostId,
          label: hostId,
          kind: "personal",
          ownerId: "user-a",
          ownerKind: "user",
        }),
      ]),
    );
    const firstPartition = remotePartitionFor("user-a", "home-first");
    const secondPartition = remotePartitionFor("user-a", "home-second");
    const doomed = makeCookie({ name: "second_sid", domain: "second.test" });
    const holder: { networks: RemoteNetworks | null } = { networks: null };
    const networks = makeNetworks({
      userId: () => "user-a",
      entries,
      delivered: [],
      online: () => false,
      onPortOpen: () => undefined,
      // The real wiring: a partition's last tab closing flushes it.
      closeGuests: async (partitionSession) => {
        if (partitionSession === getOrCreateSession(firstPartition)) {
          // While the first partition is being removed, the second one's
          // observer sees a removal and, offline, queues it in the index.
          getOrCreateSession(secondPartition).removeLocalWithCause(
            doomed,
            "explicit",
          );
          await vi.advanceTimersByTimeAsync(BROWSER_COOKIE_DELTA_WINDOW_MS);
          await holder.networks?.flushPartition(firstPartition);
          return;
        }
        await holder.networks?.flushPartition(secondPartition);
      },
    });
    holder.networks = networks;
    setRemotePartitionRemovalHook((partition) =>
      networks.removePartition(partition),
    );
    try {
      for (const hostId of ["home-first", "home-second"]) {
        const answer = await networks.ensure(hostId);
        if (answer.kind !== "ready") throw new Error("expected ready");
      }
      getOrCreateSession(secondPartition).seed(doomed);

      let settled = false;
      const removal = removeRemotePartitions(
        (entry) => entry.userId === "user-a",
      ).then(() => {
        settled = true;
      });
      // Bounded in real time: the index writes are real file IO.
      await vi.waitFor(() => expect(settled).toBe(true), { timeout: 3_000 });
      await removal;
      expect(remotePartitionEntryFor("user-a", "home-first")).toBeNull();
      expect(remotePartitionEntryFor("user-a", "home-second")).toBeNull();
      expect(networks.hasObserver(secondPartition)).toBe(false);
    } finally {
      setRemotePartitionRemovalHook(async () => undefined);
    }
  });

  it("queues removals offline in browser-remote-partitions.json when onPartitionDelta returns false, and suppresses self-seed echo", async () => {
    const entries = new Map<string, HostDirectoryEntry>([
      [
        "home-1",
        makeRemoteEntry({
          hostId: "home-1",
          label: "Home One",
          kind: "personal",
          ownerId: "user-a",
          ownerKind: "user",
        }),
      ],
    ]);
    const delivered: RemotePartitionObservedDelta[] = [];
    const offered: RemotePartitionObservedDelta[] = [];
    let isOnline = false;
    const networks = makeNetworks({
      userId: () => "user-a",
      entries,
      delivered,
      online: () => isOnline,
      onPortOpen: () => undefined,
      offered,
    });

    const answer = await networks.ensure("home-1");
    if (answer.kind !== "ready") throw new Error("expected ready");
    const sess = getOrCreateSession(answer.partition);

    // Announced seed does not bounce back.
    const seededKey = { domain: "seed.test", name: "seeded_sid", path: "/" };
    networks.noteAppliedKeysForSession(sess, [seededKey]);
    await sess.cookies.set({
      url: "https://seed.test/",
      name: "seeded_sid",
      value: "seed-secret-value",
      domain: "seed.test",
      path: "/",
    });
    await vi.advanceTimersByTimeAsync(BROWSER_COOKIE_DELTA_WINDOW_MS);
    // Never offered at all, not merely refused because the home is offline.
    expect(offered).toEqual([]);
    expect(delivered).toEqual([]);

    // Remove a session cookie while offline.
    const sessionCookie = makeSessionCookie({
      name: "offline_logout_sid",
      domain: "logout.test",
    });
    sess.seed(sessionCookie);
    sess.removeLocalWithCause(sessionCookie, "explicit");
    await vi.advanceTimersByTimeAsync(BROWSER_COOKIE_DELTA_WINDOW_MS);
    await networks.flushPartition(answer.partition);

    expect(delivered).toEqual([]);
    const persisted = z
      .object({
        entries: z.array(
          z.object({
            hostId: z.string(),
            pendingRemovals: z.array(
              z.object({
                domain: z.string(),
                key: z.object({
                  domain: z.string(),
                  name: z.string(),
                  path: z.string(),
                }),
              }),
            ),
          }),
        ),
      })
      .parse(
        JSON.parse(await readFile(browserRemotePartitionsFilePath(), "utf8")),
      );
    expect(persisted.entries[0]?.pendingRemovals).toEqual([
      expect.objectContaining({
        domain: "logout.test",
        key: { domain: "logout.test", name: "offline_logout_sid", path: "/" },
      }),
    ]);

    isOnline = true;
    const failedSeedKey = {
      domain: "retry.test",
      name: "retry_sid",
      path: "/",
    };
    networks.noteAppliedKeysForSession(sess, [failedSeedKey]);
    networks.forgetAppliedKeysForSession(sess, [failedSeedKey]);
    sess.setLocal(makeCookie({ name: "retry_sid", domain: "retry.test" }));
    await networks.flushPartitionByHost("user-a", "home-1");

    expect(delivered).toHaveLength(1);
    expect(delivered[0]?.delta.domain).toBe("retry.test");
    expect(offered.map((event) => event.delta.domain)).not.toContain(
      "seed.test",
    );
  });

  it("queues offline a sign-out after a rotation in one window naming exactly the two copies it ended, across a restart", async () => {
    const entries = new Map<string, HostDirectoryEntry>([
      [
        "home-1",
        makeRemoteEntry({
          hostId: "home-1",
          label: "Home One",
          kind: "personal",
          ownerId: "user-a",
          ownerKind: "user",
        }),
      ],
    ]);
    const delivered: RemotePartitionObservedDelta[] = [];
    const networks = makeNetworks({
      userId: () => "user-a",
      entries,
      delivered,
      online: () => false,
      onPortOpen: () => undefined,
      offered: [],
    });
    const answer = await networks.ensure("home-1");
    if (answer.kind !== "ready") throw new Error("expected ready");
    const sess = getOrCreateSession(answer.partition);
    // The home was given "session-a" and never "session-b".
    const before = {
      ...makeCookie({ name: "sid", domain: "rotate.test" }),
      value: "session-a",
    };
    const rotated = { ...before, value: "session-b" };
    sess.seed(before);

    sess.removeLocalWithCause(before, "overwrite");
    sess.setLocal(rotated);
    sess.removeLocalWithCause(rotated, "explicit");
    await vi.advanceTimersByTimeAsync(BROWSER_COOKIE_DELTA_WINDOW_MS);
    await networks.flushPartition(answer.partition);
    expect(delivered).toEqual([]);
    // An older desktop reads the index rows strictly: their shape is unchanged.
    const olderIndex = z.object({
      entries: z.array(
        z.object({
          pendingRemovals: z.array(
            z.strictObject({
              domain: z.string(),
              key: z.strictObject({
                domain: z.string(),
                name: z.string(),
                path: z.string(),
              }),
              capturedAt: z.number(),
            }),
          ),
        }),
      ),
    });
    expect(
      olderIndex.parse(
        JSON.parse(await readFile(browserRemotePartitionsFilePath(), "utf8")),
      ).entries[0]?.pendingRemovals,
    ).toHaveLength(1);
    await initRemotePartitionStore(browserRemotePartitionsFilePath());

    const sent: BrowserRemovedCookieKey[] = [];
    await flushPendingRemotePartitionWriteBack(
      "user-a",
      "home-1",
      (pending) => {
        for (const delta of pending.pendingRemovalDeltas) {
          sent.push(...delta.removedKeys);
        }
        return true;
      },
    );
    // Naming each value it ended, and nothing that names no value: a home
    // still holding "session-a" ends it, and one whose own page has since
    // written another session keeps that one.
    expect(
      sent
        .filter((key) => key.name === "sid")
        .map((key) => key.valueDigest)
        .sort(),
    ).toEqual(
      [
        browserCookieValueDigest("session-a"),
        browserCookieValueDigest("session-b"),
      ].sort(),
    );
  });

  it("witnesses a page's sign-out right after saving is turned back on, once the partition's first minute is over", async () => {
    const entries = new Map<string, HostDirectoryEntry>([
      [
        "home-1",
        makeRemoteEntry({
          hostId: "home-1",
          label: "Home One",
          kind: "personal",
          ownerId: "user-a",
          ownerKind: "user",
        }),
      ],
    ]);
    const delivered: RemotePartitionObservedDelta[] = [];
    const networks = makeNetworks({
      userId: () => "user-a",
      entries,
      delivered,
      online: () => true,
      onPortOpen: () => undefined,
    });
    const first = await networks.ensure("home-1");
    if (first.kind !== "ready") throw new Error("expected ready");

    // Saving off ends the persisted network and its observer; saving on
    // builds both again over the same, already-loaded partition Session.
    await setBrowserSavedLoginsEnabled(false);
    await networks.endNetworksOffCurrentPartition();
    await setBrowserSavedLoginsEnabled(true);
    const again = await networks.ensure("home-1");
    if (again.kind !== "ready") throw new Error("expected ready");
    expect(again.partition).toBe(first.partition);

    const sess = getOrCreateSession(again.partition);
    const signedIn = makeCookie({ name: "e2e_persist", domain: "login.test" });
    sess.seed(signedIn);
    sess.removeLocalWithCause(signedIn, "explicit");
    await vi.advanceTimersByTimeAsync(BROWSER_COOKIE_DELTA_WINDOW_MS);

    expect(delivered.map((event) => event.delta.removedKeys)).toEqual([
      [
        {
          domain: "login.test",
          name: "e2e_persist",
          path: "/",
          valueDigest: browserCookieValueDigest("e2e_persist-value"),
        },
      ],
    ]);
  });

  it("witnesses a page's sign-out straight after a partition's first attach, and still no boot-time expiry or eviction", async () => {
    const entries = new Map<string, HostDirectoryEntry>([
      [
        "home-1",
        makeRemoteEntry({
          hostId: "home-1",
          label: "Home One",
          kind: "personal",
          ownerId: "user-a",
          ownerKind: "user",
        }),
      ],
    ]);
    const delivered: RemotePartitionObservedDelta[] = [];
    const networks = makeNetworks({
      userId: () => "user-a",
      entries,
      delivered,
      online: () => true,
      onPortOpen: () => undefined,
    });
    const ready = await networks.ensure("home-1");
    if (ready.kind !== "ready") throw new Error("expected ready");

    // The store's first load cleans up now: its sweep and its eviction stay
    // housekeeping, and the page's sign-out beside them is a sign-out.
    const sess = getOrCreateSession(ready.partition);
    const stale = makeCookie({ name: "stale", domain: "login.test" });
    const crowded = makeCookie({ name: "crowded", domain: "login.test" });
    const signedIn = makeCookie({ name: "e2e_persist", domain: "login.test" });
    sess.seed(stale);
    sess.seed(crowded);
    sess.seed(signedIn);
    sess.removeLocalWithCause(stale, "expired");
    sess.removeLocalWithCause(crowded, "evicted");
    sess.removeLocalWithCause(signedIn, "explicit");
    await vi.advanceTimersByTimeAsync(BROWSER_COOKIE_DELTA_WINDOW_MS);

    expect(delivered.map((event) => event.delta.removedKeys)).toEqual([
      [
        {
          domain: "login.test",
          name: "e2e_persist",
          path: "/",
          valueDigest: browserCookieValueDigest("e2e_persist-value"),
        },
      ],
    ]);
  });

  it("carries a clear's removals home once, naming no value, on clearSiteInTab and clearRemoteSiteForUser (including cold persisted entries and session cookies)", async () => {
    const entries = new Map<string, HostDirectoryEntry>([
      [
        "live-home",
        makeRemoteEntry({
          hostId: "live-home",
          label: "Live Home",
          kind: "personal",
          ownerId: "user-a",
          ownerKind: "user",
        }),
      ],
      [
        "team-home",
        makeRemoteEntry({
          hostId: "team-home",
          label: "Team Home",
          kind: "personal",
          ownerId: "team-1",
          ownerKind: "team",
        }),
      ],
    ]);
    const delivered: RemotePartitionObservedDelta[] = [];
    const networks = makeNetworks({
      userId: () => "user-a",
      entries,
      delivered,
      online: () => true,
      onPortOpen: () => undefined,
    });

    const live = await networks.ensure("live-home");
    const team = await networks.ensure("team-home");
    if (live.kind !== "ready" || team.kind !== "ready") {
      throw new Error("expected ready");
    }

    // Seed a cold persisted partition from a previous run (not opened via ensure()).
    const coldPartition = remotePartitionFor("user-a", "cold-home");
    await recordRemotePartition({
      userId: "user-a",
      hostId: "cold-home",
      partition: coldPartition,
    });
    const coldSession = getOrCreateSession(coldPartition);
    coldSession.seed(
      makeSessionCookie({ name: "cold_sess", domain: "clear-me.test" }),
    );
    coldSession.seed(makeCookie({ name: "cold_keep", domain: "keep-me.test" }));

    const liveSession = getOrCreateSession(live.partition);
    liveSession.seed(
      makeSessionCookie({ name: "live_sess", domain: "tab-clear.test" }),
    );
    const teamSession = getOrCreateSession(team.partition);
    teamSession.seed(
      makeCookie({ name: "team_sess", domain: "clear-me.test" }),
    );

    await networks.clearSiteInTab("tab-clear.test", liveSession);
    await networks.flushPartition(live.partition);

    // Once: the partition's observer, muted for the clear, adds no witnessed
    // copy naming the partition's own value.
    expect(delivered).toHaveLength(1);
    expect(delivered[0]).toMatchObject({
      hostId: "live-home",
      delta: {
        domain: "tab-clear.test",
        cookies: [],
        removedKeys: [
          {
            domain: "tab-clear.test",
            name: "live_sess",
            path: "/",
            valueDigest: null,
          },
        ],
      },
    });

    delivered.length = 0;
    await clearRemoteSiteForUser("user-a", "clear-me.test");
    await networks.flushAllPartitions();

    expect(delivered).toHaveLength(1);
    expect(delivered[0]).toMatchObject({
      hostId: "cold-home",
      delta: {
        domain: "clear-me.test",
        cookies: [],
        removedKeys: [
          {
            domain: "clear-me.test",
            name: "cold_sess",
            path: "/",
            valueDigest: null,
          },
        ],
      },
    });
    expect(await coldSession.cookies.get({})).toHaveLength(1);
  });

  it("clears the localStorage of the in-scope origins a remote partition's pages showed this run, on clearSiteInTab and clearRemoteSiteForUser", async () => {
    const entries = new Map<string, HostDirectoryEntry>([
      [
        "live-home",
        makeRemoteEntry({
          hostId: "live-home",
          label: "Live Home",
          kind: "personal",
          ownerId: "user-a",
          ownerKind: "user",
        }),
      ],
    ]);
    const networks = makeNetworks({
      userId: () => "user-a",
      entries,
      delivered: [],
      online: () => true,
      onPortOpen: () => undefined,
    });
    const live = await networks.ensure("live-home");
    if (live.kind !== "ready") throw new Error("expected ready");
    const liveSession = getOrCreateSession(live.partition);

    networks.noteVisitedOrigin(liveSession, "https://app.tab-clear.test/login");
    networks.noteVisitedOrigin(liveSession, "https://keep-me.test/");
    networks.noteVisitedOrigin(liveSession, "about:blank");
    // A page outside any remote partition is not this module's to name.
    const notRemote = getOrCreateSession("persist:traycer-browser");
    networks.noteVisitedOrigin(notRemote, "https://app.tab-clear.test/");

    await networks.clearSiteInTab("tab-clear.test", liveSession);
    expect(liveSession.localStorageClears).toEqual([
      "https://app.tab-clear.test",
    ]);

    networks.noteVisitedOrigin(liveSession, "https://www.clear-me.test/home");
    await clearRemoteSiteForUser("user-a", "clear-me.test");
    expect(liveSession.localStorageClears).toEqual([
      "https://app.tab-clear.test",
      "https://www.clear-me.test",
    ]);
    expect(networks.visitedOriginsOf(notRemote)).toEqual([]);
  });

  it("carries home the removals a clear made before it failed, so a retry that finds the jar empty has not lost them", async () => {
    const entries = new Map<string, HostDirectoryEntry>([
      [
        "live-home",
        makeRemoteEntry({
          hostId: "live-home",
          label: "Live Home",
          kind: "personal",
          ownerId: "user-a",
          ownerKind: "user",
        }),
      ],
    ]);
    const delivered: RemotePartitionObservedDelta[] = [];
    const networks = makeNetworks({
      userId: () => "user-a",
      entries,
      delivered,
      online: () => true,
      onPortOpen: () => undefined,
    });
    const live = await networks.ensure("live-home");
    if (live.kind !== "ready") throw new Error("expected ready");
    const liveSession = getOrCreateSession(live.partition);
    liveSession.seed(
      makeCookie({ name: "live_sid", domain: "tab-clear.test" }),
    );
    networks.noteVisitedOrigin(liveSession, "https://tab-clear.test/");
    liveSession.localStorageClearFails = true;

    await expect(
      networks.clearSiteInTab("tab-clear.test", liveSession),
    ).rejects.toThrow("localStorage clear failed");
    expect(await liveSession.cookies.get({})).toEqual([]);

    liveSession.localStorageClearFails = false;
    await networks.clearSiteInTab("tab-clear.test", liveSession);
    await networks.flushPartition(live.partition);

    expect(delivered.map((event) => event.delta.removedKeys)).toEqual([
      [
        {
          domain: "tab-clear.test",
          name: "live_sid",
          path: "/",
          valueDigest: null,
        },
      ],
    ]);
  });

  it("clears an IPv6-literal site in a cold partition and carries its removal home, the jar spelling the host in brackets", async () => {
    const delivered: RemotePartitionObservedDelta[] = [];
    makeNetworks({
      userId: () => "user-a",
      entries: new Map(),
      delivered,
      online: () => true,
      onPortOpen: () => undefined,
    });
    const coldPartition = remotePartitionFor("user-a", "cold-home");
    await recordRemotePartition({
      userId: "user-a",
      hostId: "cold-home",
      partition: coldPartition,
    });
    const coldSession = getOrCreateSession(coldPartition);
    coldSession.seed(makeCookie({ name: "dev_sid", domain: "[::1]" }));
    coldSession.seed(makeCookie({ name: "dev_live", domain: "[::1]" }));
    coldSession.seed(makeCookie({ name: "cold_keep", domain: "keep-me.test" }));
    // A page that writes `dev_live` straight back: it is still there after
    // the clear, so the home must hear it is present, not that it went.
    const remove = coldSession.cookies.remove;
    coldSession.cookies.remove = async (url, name) => {
      if (name !== "dev_live") await remove(url, name);
    };

    await clearRemoteSiteForUser("user-a", "::1");

    expect(delivered).toHaveLength(1);
    expect(delivered[0]).toMatchObject({
      hostId: "cold-home",
      delta: {
        domain: "::1",
        cookies: [{ domain: "[::1]", name: "dev_live" }],
        removedKeys: [{ domain: "[::1]", name: "dev_sid", path: "/" }],
      },
    });
    expect(
      (await coldSession.cookies.get({})).map((cookie) => cookie.name).sort(),
    ).toEqual(["cold_keep", "dev_live"]);
  });

  it("clears a site's cookies on the hosts under it and carries their removal home", async () => {
    const delivered: RemotePartitionObservedDelta[] = [];
    makeNetworks({
      userId: () => "user-a",
      entries: new Map(),
      delivered,
      online: () => true,
      onPortOpen: () => undefined,
    });
    const coldPartition = remotePartitionFor("user-a", "cold-home");
    await recordRemotePartition({
      userId: "user-a",
      hostId: "cold-home",
      partition: coldPartition,
    });
    const coldSession = getOrCreateSession(coldPartition);
    coldSession.seed(
      makeCookie({ name: "www_sid", domain: "www.clear-me.test" }),
    );
    coldSession.seed(
      makeCookie({ name: "www_live", domain: "www.clear-me.test" }),
    );
    // A page that writes `www_live` straight back, as above.
    const remove = coldSession.cookies.remove;
    coldSession.cookies.remove = async (url, name) => {
      if (name !== "www_live") await remove(url, name);
    };

    await clearRemoteSiteForUser("user-a", "clear-me.test");

    expect(delivered).toMatchObject([
      {
        hostId: "cold-home",
        delta: {
          domain: "clear-me.test",
          cookies: [{ domain: "www.clear-me.test", name: "www_live" }],
          removedKeys: [
            {
              domain: "www.clear-me.test",
              name: "www_sid",
              path: "/",
              valueDigest: null,
            },
          ],
        },
      },
    ]);
    expect(
      (await coldSession.cookies.get({})).map((cookie) => cookie.name),
    ).toEqual(["www_live"]);
  });

  it("carries a clear's removals to the home straight after the partition's first attach, once and naming no value", async () => {
    const entries = new Map<string, HostDirectoryEntry>([
      [
        "fresh-home",
        makeRemoteEntry({
          hostId: "fresh-home",
          label: "Fresh Home",
          kind: "personal",
          ownerId: "user-a",
          ownerKind: "user",
        }),
      ],
    ]);
    const delivered: RemotePartitionObservedDelta[] = [];
    const networks = makeNetworks({
      userId: () => "user-a",
      entries,
      delivered,
      online: () => true,
      onPortOpen: () => undefined,
    });
    const fresh = await networks.ensure("fresh-home");
    if (fresh.kind !== "ready") throw new Error("expected ready");
    const freshSession = getOrCreateSession(fresh.partition);
    freshSession.seed(
      makeCookie({ name: "tab_sid", domain: "tab-clear.test" }),
    );
    freshSession.seed(
      makeSessionCookie({
        name: "settings_sid",
        domain: "settings-clear.test",
      }),
    );

    const removalsFor = (domain: string): readonly unknown[] =>
      delivered
        .filter((event) => event.delta.domain === domain)
        .flatMap((event) => event.delta.removedKeys);

    await networks.clearSiteInTab("tab-clear.test", freshSession);
    await networks.flushPartition(fresh.partition);
    expect(removalsFor("tab-clear.test")).toEqual([
      {
        domain: "tab-clear.test",
        name: "tab_sid",
        path: "/",
        valueDigest: null,
      },
    ]);

    await clearRemoteSiteForUser("user-a", "settings-clear.test");
    await networks.flushAllPartitions();
    expect(removalsFor("settings-clear.test")).toEqual([
      {
        domain: "settings-clear.test",
        name: "settings_sid",
        path: "/",
        valueDigest: null,
      },
    ]);
    expect(delivered.every((event) => event.hostId === "fresh-home")).toBe(
      true,
    );
    expect(await freshSession.cookies.get({})).toEqual([]);
  });

  it("never sends home the session a clear removes, still carries a sign-out just before it, and sends another site's change first", async () => {
    const entries = new Map<string, HostDirectoryEntry>([
      [
        "live-home",
        makeRemoteEntry({
          hostId: "live-home",
          label: "Live Home",
          kind: "personal",
          ownerId: "user-a",
          ownerKind: "user",
        }),
      ],
    ]);
    const delivered: RemotePartitionObservedDelta[] = [];
    const networks = makeNetworks({
      userId: () => "user-a",
      entries,
      delivered,
      online: () => true,
      onPortOpen: () => undefined,
    });
    const live = await networks.ensure("live-home");
    if (live.kind !== "ready") throw new Error("expected ready");
    const sess = getOrCreateSession(live.partition);
    const signedOut = makeCookie({ name: "old_sid", domain: "clear-me.test" });
    sess.seed(signedOut);

    // All inside one coalescing window: a sign-in and a sign-out on the site
    // about to be cleared, and a sign-in on another site.
    sess.setLocal(makeCookie({ name: "fresh", domain: "clear-me.test" }));
    sess.removeLocalWithCause(signedOut, "explicit");
    sess.setLocal(makeCookie({ name: "elsewhere", domain: "keep-me.test" }));
    await clearRemoteSiteForUser("user-a", "clear-me.test");
    await networks.flushAllPartitions();

    expect(
      delivered.map((event) => ({
        domain: event.delta.domain,
        cookies: event.delta.cookies.map((cookie) => cookie.name),
        removedKeys: event.delta.removedKeys.toSorted((left, right) =>
          left.name.localeCompare(right.name),
        ),
      })),
    ).toEqual([
      { domain: "keep-me.test", cookies: ["elsewhere"], removedKeys: [] },
      {
        domain: "clear-me.test",
        cookies: [],
        removedKeys: [
          {
            domain: "clear-me.test",
            name: "fresh",
            path: "/",
            valueDigest: null,
          },
          {
            domain: "clear-me.test",
            name: "old_sid",
            path: "/",
            valueDigest: null,
          },
        ],
      },
    ]);
  });

  it("suppresses per-key removals on forgetRemoteLoginsForUser, sends forget to each personal home (or queues offline), and skips team homes", async () => {
    const entries = new Map<string, HostDirectoryEntry>([
      [
        "online-home",
        makeRemoteEntry({
          hostId: "online-home",
          label: "Online Home",
          kind: "personal",
          ownerId: "user-a",
          ownerKind: "user",
        }),
      ],
      [
        "offline-sandbox",
        makeRemoteEntry({
          hostId: "offline-sandbox",
          label: "Offline Sandbox",
          kind: "sandbox",
          ownerId: "user-a",
          ownerKind: "user",
        }),
      ],
      [
        "team-home",
        makeRemoteEntry({
          hostId: "team-home",
          label: "Team Home",
          kind: "personal",
          ownerId: "team-1",
          ownerKind: "team",
        }),
      ],
    ]);
    const delivered: RemotePartitionObservedDelta[] = [];
    const networks = makeNetworks({
      userId: () => "user-a",
      entries,
      delivered,
      online: () => true,
      onPortOpen: () => undefined,
    });

    const online = await networks.ensure("online-home");
    const offline = await networks.ensure("offline-sandbox");
    const team = await networks.ensure("team-home");
    if (
      online.kind !== "ready" ||
      offline.kind !== "ready" ||
      team.kind !== "ready"
    ) {
      throw new Error("expected ready");
    }

    getOrCreateSession(online.partition).seed(
      makeCookie({ name: "online_sid", domain: "example.com" }),
    );
    getOrCreateSession(offline.partition).seed(
      makeSessionCookie({ name: "offline_sid", domain: "example.com" }),
    );
    getOrCreateSession(team.partition).seed(
      makeCookie({ name: "team_sid", domain: "example.com" }),
    );

    const forgetCalls: Array<{
      readonly hostId: string;
      readonly forgottenAt: number;
      readonly pendingAtSend: number | null;
    }> = [];
    const holds: Array<{
      readonly hostId: string;
      readonly forgottenAt: number;
      readonly clearsBefore: number;
    }> = [];
    const partitionOf = new Map([
      ["online-home", online.partition],
      ["offline-sandbox", offline.partition],
      ["team-home", team.partition],
    ]);
    await forgetRemoteLoginsForUser(
      "user-a",
      (hostId, forgottenAt) => {
        forgetCalls.push({
          hostId,
          forgottenAt,
          pendingAtSend:
            remotePartitionEntryFor("user-a", hostId)?.pendingForgetAt ?? null,
        });
        return hostId === "online-home";
      },
      (hostId, forgottenAt) => {
        holds.push({
          hostId,
          forgottenAt,
          clearsBefore: getOrCreateSession(partitionOf.get(hostId) ?? "")
            .clearStorageDataCalls,
        });
      },
    );
    await networks.flushAllPartitions();

    // No per-key removal deltas emitted for the emptied partitions.
    expect(delivered).toEqual([]);
    expect(forgetCalls.map((c) => c.hostId)).toEqual([
      "online-home",
      "offline-sandbox",
    ]);
    expect(networks.forgetEpoch("user-a", "online-home")).toBe(1);
    expect(networks.forgetEpoch("user-a", "offline-sandbox")).toBe(1);

    // Recorded before it is sent, and kept whether or not the frame was
    // written: only the home's answer retires it.
    for (const call of forgetCalls) {
      expect(call.pendingAtSend).toBe(call.forgottenAt);
      expect(
        remotePartitionEntryFor("user-a", call.hostId)?.pendingForgetAt,
      ).toBe(call.forgottenAt);
    }
    expect(getOrCreateSession(team.partition).clearStorageDataCalls).toBe(1);
    // Each home's live connections hold the forget from before its partition
    // is touched.
    const forgottenAt = forgetCalls[0]?.forgottenAt;
    expect(holds).toEqual(
      ["online-home", "offline-sandbox", "team-home"].map((hostId) => ({
        hostId,
        forgottenAt,
        clearsBefore: 0,
      })),
    );
  });

  it("marks a site removed from a home's partition as its removal is carried home, and no other site or home", async () => {
    const entries = new Map<string, HostDirectoryEntry>([
      [
        "live-home",
        makeRemoteEntry({
          hostId: "live-home",
          label: "Live Home",
          kind: "personal",
          ownerId: "user-a",
          ownerKind: "user",
        }),
      ],
    ]);
    const networks = makeNetworks({
      userId: () => "user-a",
      entries,
      delivered: [],
      online: () => true,
      onPortOpen: () => undefined,
    });
    const live = await networks.ensure("live-home");
    if (live.kind !== "ready") throw new Error("expected ready");
    const coldPartition = remotePartitionFor("user-a", "cold-home");
    await recordRemotePartition({
      userId: "user-a",
      hostId: "cold-home",
      partition: coldPartition,
    });
    getOrCreateSession(coldPartition).seed(
      makeCookie({ name: "cold_sid", domain: "clear-me.test" }),
    );
    const liveSession = getOrCreateSession(live.partition);
    liveSession.seed(
      makeCookie({ name: "live_sid", domain: "tab-clear.test" }),
    );
    const before = networks.removalGeneration();

    await networks.clearSiteInTab("tab-clear.test", liveSession);
    await clearRemoteSiteForUser("user-a", "clear-me.test");

    const removedSince = (hostId: string, site: string): boolean =>
      networks.siteRemovedSince("user-a", hostId, site, before);
    expect(removedSince("live-home", "tab-clear.test")).toBe(true);
    expect(removedSince("cold-home", "clear-me.test")).toBe(true);
    // Settings' clear empties the site's localStorage in every partition,
    // cookies of it there or not.
    expect(removedSince("live-home", "clear-me.test")).toBe(true);
    expect(removedSince("live-home", "other.test")).toBe(false);
    expect(removedSince("cold-home", "tab-clear.test")).toBe(false);
    expect(
      networks.siteRemovedSince(
        "user-a",
        "live-home",
        "tab-clear.test",
        networks.removalGeneration(),
      ),
    ).toBe(false);
  });

  it("marks a sign-out in a home's partition as the jar performs it, before its window closes", async () => {
    const networks = makeNetworks({
      userId: () => "user-a",
      entries: new Map<string, HostDirectoryEntry>([
        [
          "live-home",
          makeRemoteEntry({
            hostId: "live-home",
            label: "Live Home",
            kind: "personal",
            ownerId: "user-a",
            ownerKind: "user",
          }),
        ],
      ]),
      delivered: [],
      online: () => true,
      onPortOpen: () => undefined,
    });
    const live = await networks.ensure("live-home");
    if (live.kind !== "ready") throw new Error("expected ready");
    const liveSession = getOrCreateSession(live.partition);
    const signedIn = makeCookie({ name: "sid", domain: "signed-out.test" });
    liveSession.seed(signedIn);
    const before = networks.removalGeneration();

    liveSession.removeLocalWithCause(signedIn, "expired-overwrite");

    // Its delta goes home only when the window closes; a seed applied
    // meanwhile already sees it.
    const removedSince = (site: string): boolean =>
      networks.siteRemovedSince("user-a", "live-home", site, before);
    expect(removedSince("signed-out.test")).toBe(true);
    expect(removedSince("other.test")).toBe(false);
    await networks.flushAllPartitions();
  });

  it("marks a site cleared in an observed home's partition before the clear empties its localStorage, so a seed committing meanwhile is already stale", async () => {
    const networks = makeNetworks({
      userId: () => "user-a",
      entries: new Map<string, HostDirectoryEntry>([
        [
          "live-home",
          makeRemoteEntry({
            hostId: "live-home",
            label: "Live Home",
            kind: "personal",
            ownerId: "user-a",
            ownerKind: "user",
          }),
        ],
      ]),
      delivered: [],
      online: () => true,
      onPortOpen: () => undefined,
    });
    const live = await networks.ensure("live-home");
    if (live.kind !== "ready") throw new Error("expected ready");
    const liveSession = getOrCreateSession(live.partition);
    liveSession.seed(
      makeCookie({ name: "live_sid", domain: "tab-clear.test" }),
    );
    networks.noteVisitedOrigin(liveSession, "https://app.tab-clear.test/");
    const before = networks.removalGeneration();
    const staleAtLocalStorageClear: boolean[] = [];
    liveSession.onLocalStorageClear = () => {
      staleAtLocalStorageClear.push(
        networks.siteRemovedSince(
          "user-a",
          "live-home",
          "tab-clear.test",
          before,
        ),
      );
    };

    await networks.clearSiteInTab("tab-clear.test", liveSession);

    expect(staleAtLocalStorageClear).toEqual([true]);
  });

  it("holds a sign-out in a home's partition as unsent from when the jar performs it until it goes home, queued offline included", async () => {
    let online = false;
    const delivered: RemotePartitionObservedDelta[] = [];
    const networks = makeNetworks({
      userId: () => "user-a",
      entries: new Map<string, HostDirectoryEntry>([
        [
          "live-home",
          makeRemoteEntry({
            hostId: "live-home",
            label: "Live Home",
            kind: "personal",
            ownerId: "user-a",
            ownerKind: "user",
          }),
        ],
      ]),
      delivered,
      online: () => online,
      onPortOpen: () => undefined,
    });
    const live = await networks.ensure("live-home");
    if (live.kind !== "ready") throw new Error("expected ready");
    const liveSession = getOrCreateSession(live.partition);
    const signedIn = makeCookie({ name: "sid", domain: "signed-out.test" });
    const otherSignIn = makeCookie({ name: "sid", domain: "other.test" });
    liveSession.seed(signedIn);
    liveSession.seed(otherSignIn);
    const unsent = (): readonly string[] =>
      networks.unsentRemovalSites("user-a", "live-home");

    liveSession.removeLocalWithCause(signedIn, "expired-overwrite");
    expect(unsent()).toEqual(["signed-out.test"]);
    expect(networks.unsentRemovalSites("user-a", "another-home")).toEqual([]);

    // With the home unreachable it waits queued, until a connection sends it.
    await networks.flushAllPartitions();
    expect(delivered).toEqual([]);
    expect(unsent()).toEqual(["signed-out.test"]);
    await flushPendingRemotePartitionWriteBack(
      "user-a",
      "live-home",
      () => true,
    );
    expect(unsent()).toEqual([]);

    online = true;
    liveSession.removeLocalWithCause(otherSignIn, "expired-overwrite");
    expect(unsent()).toEqual(["other.test"]);
    await networks.flushAllPartitions();
    expect(delivered).toHaveLength(1);
    expect(unsent()).toEqual([]);
  });

  it("reports a Remove all of a home's partition pending from its start until a connection hears it answered, and one an earlier run left pending", async () => {
    const makeHomeNetworks = (): RemoteNetworks =>
      makeNetworks({
        userId: () => "user-a",
        entries: new Map(),
        delivered: [],
        online: () => true,
        onPortOpen: () => undefined,
      });
    const networks = makeHomeNetworks();
    const pending = (): number | null =>
      networks.pendingForgetAt("user-a", "home");

    expect(pending()).toBeNull();
    networks.bumpForgetEpoch("user-a", "home", 1_000);
    expect(pending()).toBe(1_000);
    networks.noteForgetAnswered("user-a", "home", 999);
    expect(pending()).toBe(1_000);
    networks.noteForgetAnswered("user-a", "home", 1_000);
    expect(pending()).toBeNull();
    networks.bumpForgetEpoch("user-a", "home", 2_000);
    expect(pending()).toBe(2_000);

    await recordRemotePartition({
      userId: "user-a",
      hostId: "cold-home",
      partition: remotePartitionFor("user-a", "cold-home"),
    });
    await recordPendingRemotePartitionForget("user-a", "cold-home", 500);
    const restarted = makeHomeNetworks();
    expect(restarted.pendingForgetAt("user-a", "cold-home")).toBe(500);
    restarted.noteForgetAnswered("user-a", "cold-home", 500);
    expect(restarted.pendingForgetAt("user-a", "cold-home")).toBeNull();
  });

  it("disposes observers on removePartition, endNetworksExcept, retireListener, followDirectory (removed/owner/team), and dispose", async () => {
    let activeUser: string | null = "user-a";
    const entries = new Map<string, HostDirectoryEntry>([
      [
        "h-remove",
        makeRemoteEntry({
          hostId: "h-remove",
          label: "Remove",
          kind: "personal",
          ownerId: "user-a",
          ownerKind: "user",
        }),
      ],
      [
        "h-account",
        makeRemoteEntry({
          hostId: "h-account",
          label: "Account",
          kind: "personal",
          ownerId: "user-a",
          ownerKind: "user",
        }),
      ],
      [
        "h-retire",
        makeRemoteEntry({
          hostId: "h-retire",
          label: "Retire",
          kind: "personal",
          ownerId: "user-a",
          ownerKind: "user",
        }),
      ],
      [
        "h-follow-drop",
        makeRemoteEntry({
          hostId: "h-follow-drop",
          label: "Follow Drop",
          kind: "personal",
          ownerId: "user-a",
          ownerKind: "user",
        }),
      ],
      [
        "h-follow-team",
        makeRemoteEntry({
          hostId: "h-follow-team",
          label: "Follow Team",
          kind: "personal",
          ownerId: "user-a",
          ownerKind: "user",
        }),
      ],
      [
        "h-dispose",
        makeRemoteEntry({
          hostId: "h-dispose",
          label: "Dispose",
          kind: "personal",
          ownerId: "user-a",
          ownerKind: "user",
        }),
      ],
    ]);
    const delivered: RemotePartitionObservedDelta[] = [];
    const portsByHost = new Map<string, FakeTunnelSessionPort>();
    const networks = makeNetworks({
      userId: () => activeUser,
      entries,
      delivered,
      online: () => true,
      onPortOpen: (hostId, port) => {
        portsByHost.set(hostId, port);
      },
    });

    const rRemove = await networks.ensure("h-remove");
    const rAccount = await networks.ensure("h-account");
    const rRetire = await networks.ensure("h-retire");
    const rDrop = await networks.ensure("h-follow-drop");
    const rTeam = await networks.ensure("h-follow-team");
    const rDispose = await networks.ensure("h-dispose");
    if (
      rRemove.kind !== "ready" ||
      rAccount.kind !== "ready" ||
      rRetire.kind !== "ready" ||
      rDrop.kind !== "ready" ||
      rTeam.kind !== "ready" ||
      rDispose.kind !== "ready"
    ) {
      throw new Error("expected ready");
    }

    // 1. removePartition
    await networks.removePartition(rRemove.partition);
    expect(networks.hasObserver(rRemove.partition)).toBe(false);
    getOrCreateSession(rRemove.partition).setLocal(
      makeCookie({ name: "after_remove", domain: "remove.test" }),
    );

    // 2. endNetworksExcept (other user)
    networks.endNetworksExcept("user-b");
    expect(networks.hasObserver(rAccount.partition)).toBe(false);
    expect(networks.hasObserver(rRetire.partition)).toBe(false);
    getOrCreateSession(rAccount.partition).setLocal(
      makeCookie({ name: "after_end", domain: "account.test" }),
    );

    // 3. Re-attach rRetire2 & rDrop2 & rTeam2 & rDispose2, then test retireListener directly
    const rRetire2 = await networks.ensure("h-retire");
    const rDrop2 = await networks.ensure("h-follow-drop");
    const rTeam2 = await networks.ensure("h-follow-team");
    const rDispose2 = await networks.ensure("h-dispose");
    if (
      rRetire2.kind !== "ready" ||
      rDrop2.kind !== "ready" ||
      rTeam2.kind !== "ready" ||
      rDispose2.kind !== "ready"
    ) {
      throw new Error("expected ready 2");
    }

    // End h-retire tunnel session (credential = null while observer is still attached),
    // then change egress mode via a team sandbox and call ensure("h-retire") to hit retireListener().
    const retirePort = portsByHost.get("h-retire");
    if (retirePort === undefined) throw new Error("expected h-retire port");
    retirePort.emitClosed(true);
    expect(networks.hasObserver(rRetire2.partition)).toBe(true);
    entries.set(
      "h-retire",
      makeRemoteEntry({
        hostId: "h-retire",
        label: "Retire Team",
        kind: "sandbox",
        ownerId: "team-1",
        ownerKind: "team",
      }),
    );
    await networks.ensure("h-retire");
    expect(networks.hasObserver(rRetire2.partition)).toBe(false);
    getOrCreateSession(rRetire2.partition).setLocal(
      makeCookie({ name: "after_retire", domain: "retire.test" }),
    );

    // Re-attach rDrop2, rTeam2, rDispose2
    await networks.ensure("h-follow-drop");
    await networks.ensure("h-follow-team");
    await networks.ensure("h-dispose");
    expect(networks.hasObserver(rDrop2.partition)).toBe(true);
    expect(networks.hasObserver(rTeam2.partition)).toBe(true);
    expect(networks.hasObserver(rDispose2.partition)).toBe(true);

    // 4. followDirectory: drop host and convert personal host to team host
    entries.delete("h-follow-drop");
    entries.set(
      "h-follow-team",
      makeRemoteEntry({
        hostId: "h-follow-team",
        label: "Follow Team",
        kind: "personal",
        ownerId: "team-1",
        ownerKind: "team",
      }),
    );
    networks.followDirectory();
    expect(networks.hasObserver(rDrop2.partition)).toBe(false);
    expect(networks.hasObserver(rTeam2.partition)).toBe(false);
    expect(networks.hasObserver(rDispose2.partition)).toBe(true);

    getOrCreateSession(rDrop2.partition).setLocal(
      makeCookie({ name: "after_drop", domain: "drop.test" }),
    );
    getOrCreateSession(rTeam2.partition).setLocal(
      makeCookie({ name: "after_team", domain: "teamconv.test" }),
    );

    // 5. dispose
    networks.dispose();
    expect(networks.hasObserver(rDispose2.partition)).toBe(false);
    getOrCreateSession(rDispose2.partition).setLocal(
      makeCookie({ name: "after_dispose", domain: "dispose.test" }),
    );

    await vi.advanceTimersByTimeAsync(BROWSER_COOKIE_DELTA_WINDOW_MS);
    expect(delivered).toEqual([]);
    activeUser = null;
  });

  it("never logs cookie names or values across observer, clear, forget, and offline queue paths", async () => {
    const entries = new Map<string, HostDirectoryEntry>([
      [
        "home-log",
        makeRemoteEntry({
          hostId: "home-log",
          label: "Home Log",
          kind: "personal",
          ownerId: "user-a",
          ownerKind: "user",
        }),
      ],
    ]);
    const delivered: RemotePartitionObservedDelta[] = [];
    const networks = makeNetworks({
      userId: () => "user-a",
      entries,
      delivered,
      online: () => false,
      onPortOpen: () => undefined,
    });
    const answer = await networks.ensure("home-log");
    if (answer.kind !== "ready") throw new Error("expected ready");
    const sess = getOrCreateSession(answer.partition);

    const secretCookieName = "top_secret_cookie_name_rt5b";
    const secretCookieValue = "top_secret_cookie_value_998877";

    await sess.cookies.set({
      url: "https://secret-site.test/",
      name: secretCookieName,
      value: secretCookieValue,
      domain: "secret-site.test",
      path: "/",
    });
    await networks.clearSiteInTab("secret-site.test", sess);
    await networks.flushPartition(answer.partition);
    await forgetRemoteLoginsForUser(
      "user-a",
      () => false,
      () => undefined,
    );

    const serializedLogs = JSON.stringify([
      ...vi.mocked(log.debug).mock.calls,
      ...vi.mocked(log.info).mock.calls,
      ...vi.mocked(log.warn).mock.calls,
      ...vi.mocked(log.error).mock.calls,
    ]);
    expect(serializedLogs).not.toContain(secretCookieName);
    expect(serializedLogs).not.toContain(secretCookieValue);
  });
});
