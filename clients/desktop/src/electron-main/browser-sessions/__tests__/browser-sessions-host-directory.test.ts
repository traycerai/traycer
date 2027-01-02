import { verifiedDirectory } from "./browser-sessions-stream-fixture";
import { listVolume } from "@traycer/protocol/common/list-volume";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { HostOwnerPrincipal } from "@traycer/protocol/host/host-status";
import type { HostListFetchResult } from "@traycer-clients/shared/host-client/remote-fetcher";
import {
  browserRegistrations,
  browserTransportState,
} from "../browser-host-binding";
import {
  confirmRowWithin,
  ROW_CONFIRM_CEILING_MS,
} from "@traycer-clients/shared/host-transport/row-confirmation";
import {
  applyHostPqKeySignal,
  clearHostKeyPinStore,
} from "@traycer-clients/shared/host-client/host-key-pin";
import {
  pqKeyWire,
  staticKeyHex,
} from "@traycer-clients/shared/test-fixtures/pq-public-keys";
import {
  createBrowserSessionsHostDirectory,
  type BrowserSessionsHostDirectory,
} from "../browser-sessions-transport";
import { hostListResultForOwner } from "./browser-sessions-stream-fixture";

/**
 * The renderer supplies only the host ID. Main uses its local snapshot
 * and fetches remote rows with its own bearer. A remote row supplies the
 * static Noise key, so a renderer-supplied row could redirect the cookie
 * jar stream to a host the renderer controls.
 */

vi.mock("../../app/logger", () => ({
  log: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
  describeLogError: (error: unknown) => String(error),
}));

const ROW_S = staticKeyHex("browser-directory-row");

function remoteResponse(hostId: string): HostListFetchResult {
  return {
    kind: "ok",
    response: {
      hosts: [
        {
          hostId,
          displayName: "Remote",
          platform: "linux",
          kind: "personal",
          owner: { kind: "user", id: "user-1" },
          pqPublicKey: null,
          publicKey: ROW_S,
          createdAt: "2026-01-01T00:00:00.000Z",
          updatePolicy: "auto",
          status: {
            connectivity: "connectable",
            viewerReachability: "ok",
            clientCloud: "ok",
            updateState: "current",
            appVersion: "1.2.3",
            lastSeenAt: null,
          },
        },
      ],
    },
  };
}

function bothHosts(): HostListFetchResult {
  const [first, second] = [
    remoteResponse("host-1"),
    remoteResponse("host-2"),
  ].map((result) => (result.kind === "ok" ? result.response.hosts : []));
  return {
    kind: "ok",
    response: { hosts: [...(first ?? []), ...(second ?? [])] },
  };
}

let now = 0;

afterEach(() => {
  clearHostKeyPinStore();
});

describe("main resolves the browser.sessions host itself", () => {
  beforeEach(() => {
    now = 1_000_000;
  });

  it("answers this machine's own host from the live local snapshot", async () => {
    const owner: HostOwnerPrincipal = { kind: "user", id: "user-1" };
    const listRegisteredHosts = vi.fn(() =>
      Promise.resolve(hostListResultForOwner("host-1", owner)),
    );
    let websocketUrl = "ws://127.0.0.1:1111";
    const directory = createBrowserSessionsHostDirectory({
      authnBaseUrl: () => "https://authn.test",
      relayBaseUrl: "wss://relay.test/attach",
      localHost: () => ({ hostId: "host-1", websocketUrl, version: "2.0.0" }),
      login: verifiedDirectory("user-1", () => "bearer"),
      listRegisteredHosts,
      now: () => now,
    });
    let resolveOwnerPublication!: () => void;
    const ownerPublished = new Promise<void>((resolve) => {
      resolveOwnerPublication = resolve;
    });
    directory.subscribe(() => {
      const publishedOwner = directory.peek("host-1")?.owner;
      if (publishedOwner?.kind === "user" && publishedOwner.id === owner.id) {
        resolveOwnerPublication();
      }
    });

    const notes = vi.spyOn(listVolume, "note");
    const entry = await directory.resolve("host-1");

    expect(entry?.kind).toBe("local");
    expect(entry?.owner).toBeNull();
    await ownerPublished;
    expect(notes.mock.calls).toEqual([["hosts", "accepted"]]);
    notes.mockRestore();
    expect(entry?.owner).toBeNull();
    expect(directory.peek("host-1")?.owner).toEqual(owner);
    expect(entry?.websocketUrl).toBe("ws://127.0.0.1:1111");
    expect(listRegisteredHosts).toHaveBeenCalledTimes(1);

    // The address is re-read on every dial: a host that respawns on a new port
    // is followed instead of retried forever at the dead one.
    websocketUrl = "ws://127.0.0.1:2222";
    expect(directory.endpoint("host-1")).toEqual({
      hostId: "host-1",
      websocketUrl: "ws://127.0.0.1:2222",
    });
  });

  it("returns the local entry while its first registry listing remains unresolved", async () => {
    let resolveRegistry!: (result: HostListFetchResult) => void;
    const registryRead = new Promise<HostListFetchResult>((resolve) => {
      resolveRegistry = resolve;
    });
    let resolveRefresh!: () => void;
    const refreshCompleted = new Promise<void>((resolve) => {
      resolveRefresh = resolve;
    });
    let refreshPublished = false;
    const listRegisteredHosts = vi.fn(() => registryRead);
    const directory = createBrowserSessionsHostDirectory({
      authnBaseUrl: () => "https://authn.test",
      relayBaseUrl: "wss://relay.test/attach",
      localHost: () => ({
        hostId: "host-1",
        websocketUrl: "ws://127.0.0.1:1111",
        version: "2.0.0",
      }),
      login: verifiedDirectory("user-1", () => "bearer"),
      listRegisteredHosts,
      now: () => now,
    });
    directory.subscribe(() => {
      refreshPublished = true;
      resolveRefresh();
    });

    const entry = await directory.resolve("host-1");

    expect(listRegisteredHosts).toHaveBeenCalledTimes(1);
    expect(refreshPublished).toBe(false);
    expect(entry).toMatchObject({
      kind: "local",
      owner: null,
      websocketUrl: "ws://127.0.0.1:1111",
    });

    resolveRegistry(
      hostListResultForOwner("host-1", {
        kind: "team",
        id: "team-1",
        name: "Team One",
      }),
    );
    await refreshCompleted;
    expect(await directory.resolve("host-1")).toMatchObject({
      kind: "local",
      owner: { kind: "team", id: "team-1", name: "Team One" },
      websocketUrl: "ws://127.0.0.1:1111",
    });
  });

  it("keeps the local host available with unknown ownership while signed out", async () => {
    const listRegisteredHosts = vi.fn(() =>
      Promise.resolve(remoteResponse("host-1")),
    );
    const directory = createBrowserSessionsHostDirectory({
      authnBaseUrl: () => "https://authn.test",
      relayBaseUrl: "wss://relay.test/attach",
      localHost: () => ({
        hostId: "host-1",
        websocketUrl: "ws://127.0.0.1:1111",
        version: "2.0.0",
      }),
      login: verifiedDirectory("user-1", () => null),
      listRegisteredHosts,
      now: () => now,
    });

    expect(await directory.resolve("host-1")).toMatchObject({
      kind: "local",
      owner: null,
      websocketUrl: "ws://127.0.0.1:1111",
    });
    expect(listRegisteredHosts).not.toHaveBeenCalled();
  });

  it.each([
    ["the registry listing omits this computer", "other-host"],
    ["the registry row omits its owner", "host-1"],
  ])("keeps local ownership unknown when %s", async (_name, registryId) => {
    const directory = createBrowserSessionsHostDirectory({
      authnBaseUrl: () => "https://authn.test",
      relayBaseUrl: "wss://relay.test/attach",
      localHost: () => ({
        hostId: "host-1",
        websocketUrl: "ws://127.0.0.1:1111",
        version: "2.0.0",
      }),
      login: verifiedDirectory("user-1", () => "bearer"),
      listRegisteredHosts: () => Promise.resolve(remoteResponse(registryId)),
      now: () => now,
    });

    expect(await directory.resolve("host-1")).toMatchObject({
      kind: "local",
      owner: null,
      websocketUrl: "ws://127.0.0.1:1111",
    });
  });

  it("reads the registry with main's own bearer, once, and caches the row", async () => {
    const listRegisteredHosts = vi.fn(() =>
      Promise.resolve(remoteResponse("host-2")),
    );
    const directory = createBrowserSessionsHostDirectory({
      authnBaseUrl: () => "https://authn.test",
      relayBaseUrl: "wss://relay.test/attach",
      localHost: () => null,
      login: verifiedDirectory("user-1", () => "bearer"),
      listRegisteredHosts,
      now: () => now,
    });

    const first = await directory.resolve("host-2");
    const second = await directory.resolve("host-2");

    expect(first?.kind).toBe("remote");
    expect(first?.websocketUrl).toBe("wss://relay.test/attach");
    expect(second).toBe(first);
    expect(listRegisteredHosts).toHaveBeenCalledTimes(1);
    expect(listRegisteredHosts).toHaveBeenCalledWith(
      "https://authn.test",
      "bearer",
      "desktop-browser:user-action",
      undefined,
      expect.any(AbortSignal),
      "ordered",
    );
  });

  it("serves a cached keyless row without substituting a key from another read", async () => {
    const listRegisteredHosts = vi.fn(() =>
      Promise.resolve(remoteResponse("host-held-k")),
    );
    const directory = createBrowserSessionsHostDirectory({
      authnBaseUrl: () => "https://authn.test",
      relayBaseUrl: "wss://relay.test/attach",
      localHost: () => null,
      login: verifiedDirectory("user-1", () => "bearer"),
      listRegisteredHosts,
      now: () => now,
    });
    const keyless = await directory.resolve("host-held-k");
    expect(keyless).toMatchObject({ kind: "remote", pqPublicKey: null });

    expect(directory.peek("host-held-k")).toMatchObject({ pqPublicKey: null });
    expect(await directory.resolve("host-held-k")).toMatchObject({
      pqPublicKey: null,
    });
    expect(listRegisteredHosts).toHaveBeenCalledTimes(1);
  });

  describe("a registry read that is answered after the account changed", () => {
    function keyedResponse(
      hostId: string,
      publicKey: string,
      pqPublicKey: string,
    ): HostListFetchResult {
      const base = remoteResponse(hostId);
      if (base.kind !== "ok") throw new Error("expected a listing");
      const [item] = base.response.hosts;
      if (item === undefined) throw new Error("expected a row");
      return {
        kind: "ok",
        response: { hosts: [{ ...item, publicKey, pqPublicKey }] },
      };
    }

    it("caches no row for the account it was begun for", async () => {
      const hostS = staticKeyHex("browser-directory-switch");
      const key = pqKeyWire("browser-directory-switch");
      let bearer = "bearer-a";
      let answer = (_result: HostListFetchResult): void => undefined;
      const listRegisteredHosts = vi.fn(
        () =>
          new Promise<HostListFetchResult>((resolve) => {
            answer = resolve;
          }),
      );
      const directory = createBrowserSessionsHostDirectory({
        authnBaseUrl: () => "https://authn.test",
        relayBaseUrl: "wss://relay.test/attach",
        localHost: () => null,
        login: verifiedDirectory("user-1", () => bearer),
        listRegisteredHosts,
        now: () => now,
      });

      const pending = directory.resolve("host-switch");
      await vi.waitFor(() => {
        expect(listRegisteredHosts).toHaveBeenCalledTimes(1);
      });
      bearer = "bearer-b";
      answer(keyedResponse("host-switch", hostS, key));
      await pending;

      expect(directory.peek("host-switch")).toBeNull();
    });

    it("caches the key carried by the account still current", async () => {
      const hostS = staticKeyHex("browser-directory-current");
      const key = pqKeyWire("browser-directory-current");
      const directory = createBrowserSessionsHostDirectory({
        authnBaseUrl: () => "https://authn.test",
        relayBaseUrl: "wss://relay.test/attach",
        localHost: () => null,
        login: verifiedDirectory("user-1", () => "bearer-a"),
        listRegisteredHosts: () =>
          Promise.resolve(keyedResponse("host-current", hostS, key)),
        now: () => now,
      });

      const entry = await directory.resolve("host-current");

      expect(entry).toMatchObject({ pqPublicKey: key });
    });
  });

  it("publishes a refreshed owner through the trusted directory snapshot", async () => {
    const hostId = "host-2";
    let owner: HostOwnerPrincipal = { kind: "user", id: "user-1" };
    const listRegisteredHosts = vi.fn(
      (_authnBaseUrl: string, _bearer: string): Promise<HostListFetchResult> =>
        Promise.resolve(hostListResultForOwner(hostId, owner)),
    );
    const directory = createBrowserSessionsHostDirectory({
      authnBaseUrl: () => "https://authn.test",
      relayBaseUrl: "wss://relay.test/attach",
      localHost: () => null,
      login: verifiedDirectory("user-1", () => "bearer"),
      listRegisteredHosts,
      now: () => now,
    });
    let publications = 0;
    directory.subscribe(() => {
      publications += 1;
    });

    await directory.resolve(hostId);
    expect(directory.peek(hostId)).toMatchObject({
      kind: "remote",
      owner: { kind: "user", id: "user-1" },
      sandbox: null,
    });

    owner = { kind: "team", id: "team-1", name: "Team One" };
    directory.invalidate(hostId);
    await directory.resolve(hostId);

    expect(directory.peek(hostId)).toMatchObject({
      kind: "remote",
      owner: { kind: "team", id: "team-1", name: "Team One" },
      sandbox: null,
    });
    expect(publications).toBe(2);
  });

  it("does not revive a former grant when the same owner returns", async () => {
    const hostId = "host-2";
    const listing = (id: string) =>
      hostListResultForOwner(hostId, { kind: "user", id });
    const directory = createBrowserSessionsHostDirectory({
      authnBaseUrl: () => "https://authn.test",
      relayBaseUrl: "wss://relay.test/attach",
      localHost: () => null,
      login: verifiedDirectory("user-1", () => "bearer"),
      listRegisteredHosts: vi
        .fn()
        .mockResolvedValueOnce(listing("user-1"))
        .mockResolvedValueOnce(listing("user-2"))
        .mockResolvedValueOnce(listing("user-1")),
      now: () => now,
    });
    const opened = await directory.resolve(hostId);
    if (opened === null) throw new Error("expected the first row");
    directory.invalidate(hostId);
    expect(browserTransportState(opened, null)).toBe("held");
    await directory.resolve(hostId);
    expect(directory.peek(hostId)).toBeNull();
    expect(browserTransportState(opened, null)).toBe("ended");
    expect(browserRegistrations.get(opened)?.admission.access()).toBe(false);
    directory.invalidate(hostId);
    const returned = await directory.resolve(hostId);
    expect(returned).not.toBeNull();
    expect(browserTransportState(opened, returned)).toBe("ended");
  });

  it("ends the use of an earlier row once a listing names another person", async () => {
    const hostId = "host-2";
    const listing = (id: string) =>
      hostListResultForOwner(hostId, { kind: "user", id });
    const directory = createBrowserSessionsHostDirectory({
      authnBaseUrl: () => "https://authn.test",
      relayBaseUrl: "wss://relay.test/attach",
      localHost: () => null,
      login: verifiedDirectory("user-1", () => "bearer"),
      listRegisteredHosts: vi
        .fn()
        .mockResolvedValueOnce(listing("user-1"))
        .mockResolvedValueOnce(listing("user-2")),
      now: () => now,
    });
    const opened = await directory.resolve(hostId);
    if (opened === null) throw new Error("expected the first row");
    directory.invalidate(hostId);
    expect(browserTransportState(opened, null)).toBe("held");
    await directory.resolve(hostId);
    expect(directory.peek(hostId)).toBeNull();
    expect(browserTransportState(opened, null)).toBe("ended");
  });

  it.each(["answers", "fails"])(
    "reads once inside the window when another reader met the first post-quantum key, and the read %s",
    async (outcome) => {
      const hostId = "host-2";
      const key = pqKeyWire("browser-directory-first-k");
      const listing = (pqPublicKey: string | null): HostListFetchResult => {
        const result = remoteResponse(hostId);
        if (result.kind !== "ok") throw new Error("expected listing");
        return {
          kind: "ok",
          response: {
            hosts: result.response.hosts.map((row) => ({
              ...row,
              registrationRevision: "7",
              pqPublicKey,
            })),
          },
        };
      };
      const login = verifiedDirectory("user-1", () => "bearer");
      const open = (
        listRegisteredHosts: () => Promise<HostListFetchResult>,
      ): BrowserSessionsHostDirectory =>
        createBrowserSessionsHostDirectory({
          authnBaseUrl: () => "https://authn.test",
          relayBaseUrl: "wss://relay.test/attach",
          localHost: () => null,
          login,
          listRegisteredHosts,
          now: () => now,
        });
      const reads = vi
        .fn<() => Promise<HostListFetchResult>>()
        .mockResolvedValueOnce(listing(null))
        .mockResolvedValue(
          outcome === "answers" ? listing(key) : { kind: "network-error" },
        );
      const directory = open(reads);
      expect(await directory.resolve(hostId)).toMatchObject({
        pqPublicKey: null,
      });
      await open(() => Promise.resolve(listing(key))).resolve(hostId);

      const next = await directory.resolve(hostId);
      expect(reads).toHaveBeenCalledTimes(2);
      if (outcome === "answers")
        expect(next).toMatchObject({ pqPublicKey: key });
      else expect(next).toBeNull();
      await directory.resolve(hostId);
      expect(reads).toHaveBeenCalledTimes(2);
    },
  );

  it("holds an earlier row when a listing leaves out the post-quantum key field", async () => {
    const hostId = "host-2";
    const listing = (id: string) =>
      hostListResultForOwner(hostId, { kind: "user", id });
    const incomplete = listing("user-1");
    if (incomplete.kind !== "ok") throw new Error("expected listing");
    Reflect.deleteProperty(incomplete.response.hosts[0], "pqPublicKey");
    const directory = createBrowserSessionsHostDirectory({
      authnBaseUrl: () => "https://authn.test",
      relayBaseUrl: "wss://relay.test/attach",
      localHost: () => null,
      login: verifiedDirectory("user-1", () => "bearer"),
      listRegisteredHosts: vi
        .fn()
        .mockResolvedValueOnce(listing("user-1"))
        .mockResolvedValueOnce(incomplete),
      now: () => now,
    });
    const opened = await directory.resolve(hostId);
    if (opened === null) throw new Error("expected the first row");
    directory.invalidate(hostId);
    expect(browserTransportState(opened, null)).toBe("held");
    await directory.resolve(hostId);
    expect(directory.peek(hostId)).toBeNull();
    expect(browserTransportState(opened, null)).toBe("held");
  });

  it("answers null for a host the account does not have, without dialing anything", async () => {
    const directory = createBrowserSessionsHostDirectory({
      authnBaseUrl: () => "https://authn.test",
      relayBaseUrl: "wss://relay.test/attach",
      localHost: () => null,
      login: verifiedDirectory("user-1", () => "bearer"),
      listRegisteredHosts: () => Promise.resolve(remoteResponse("host-2")),
      now: () => now,
    });

    expect(await directory.resolve("host-impostor")).toBeNull();
    expect(directory.endpoint("host-impostor")).toBeNull();
  });

  it("declines to read the registry while signed out", async () => {
    const listRegisteredHosts = vi.fn(() =>
      Promise.resolve(remoteResponse("host-2")),
    );
    const directory = createBrowserSessionsHostDirectory({
      authnBaseUrl: () => "https://authn.test",
      relayBaseUrl: "wss://relay.test/attach",
      localHost: () => null,
      login: verifiedDirectory("user-1", () => null),
      listRegisteredHosts,
      now: () => now,
    });

    expect(await directory.resolve("host-2")).toBeNull();
    expect(listRegisteredHosts).not.toHaveBeenCalled();
  });

  it("re-reads the registry for a host whose row was invalidated", async () => {
    const listRegisteredHosts = vi.fn(() =>
      Promise.resolve(remoteResponse("host-2")),
    );
    const directory = createBrowserSessionsHostDirectory({
      authnBaseUrl: () => "https://authn.test",
      relayBaseUrl: "wss://relay.test/attach",
      localHost: () => null,
      login: verifiedDirectory("user-1", () => "bearer"),
      listRegisteredHosts,
      now: () => now,
    });
    await directory.resolve("host-2");

    // A rotated Noise key and a deregistered host both look like a stream that
    // will not come back, and the row that produced it is frozen into the
    // transport - so an invalidation must re-read even inside the cooldown.
    directory.invalidate("host-2");
    await directory.resolve("host-2");

    expect(listRegisteredHosts).toHaveBeenCalledTimes(2);
  });

  it("a re-read in which a host gains its first K, with S and every other field unchanged, replaces the cached keyless row and notifies subscribers", async () => {
    const before: string | null = null;
    const after = pqKeyWire("directory-gains-k");
    let pq: string | null = before;
    const listRegisteredHosts = vi.fn(() => {
      const base = remoteResponse("host-2");
      if (base.kind !== "ok") throw new Error("fixture");
      return Promise.resolve({
        kind: "ok",
        response: {
          hosts: base.response.hosts.map((host) => ({
            ...host,
            pqPublicKey: pq,
          })),
        },
      } satisfies HostListFetchResult);
    });
    const directory = createBrowserSessionsHostDirectory({
      authnBaseUrl: () => "https://authn.test",
      relayBaseUrl: "wss://relay.test/attach",
      localHost: () => null,
      login: verifiedDirectory("user-1", () => "bearer"),
      listRegisteredHosts,
      now: () => now,
    });
    const first = await directory.resolve("host-2");
    expect(first).toMatchObject({ pqPublicKey: before });

    let notified = 0;
    directory.subscribe(() => {
      notified += 1;
    });
    pq = after;
    directory.invalidate("host-2");
    const second = await directory.resolve("host-2");

    expect(second).toMatchObject({ pqPublicKey: after });
    expect(second).not.toBe(first);
    expect(notified).toBeGreaterThan(0);
  });

  it("drops the whole cache AND the cooldown when the identity changes", async () => {
    const listRegisteredHosts = vi.fn(() =>
      Promise.resolve(remoteResponse("host-2")),
    );
    const directory = createBrowserSessionsHostDirectory({
      authnBaseUrl: () => "https://authn.test",
      relayBaseUrl: "wss://relay.test/attach",
      localHost: () => null,
      login: verifiedDirectory("user-1", () => "bearer"),
      listRegisteredHosts,
      now: () => now,
    });
    await directory.resolve("host-2");
    expect(listRegisteredHosts).toHaveBeenCalledTimes(1);

    // The rows are per ACCOUNT but the cache is keyed by host id alone, so a
    // sign-out or an account switch would otherwise let the next account dial
    // the previous account's row for the same id. The cooldown goes with the
    // rows - the clock has not moved here - because a fresh identity is
    // exactly the moment one read is owed rather than deferred.
    directory.reset(false);
    await directory.resolve("host-2");

    expect(listRegisteredHosts).toHaveBeenCalledTimes(2);
  });

  it("adopts nothing from a registry read that was in flight when the identity changed", async () => {
    const reads: Array<(result: HostListFetchResult) => void> = [];
    const listRegisteredHosts = vi.fn(
      (_authnBaseUrl: string, _bearer: string) =>
        new Promise<HostListFetchResult>((resolve) => {
          reads.push(resolve);
        }),
    );
    const directory = createBrowserSessionsHostDirectory({
      authnBaseUrl: () => "https://authn.test",
      relayBaseUrl: "wss://relay.test/attach",
      localHost: () => null,
      login: verifiedDirectory("user-1", () => "bearer"),
      listRegisteredHosts,
      now: () => now,
    });
    let publications = 0;
    directory.subscribe(() => {
      publications += 1;
    });
    const resolving = directory.resolve("host-2");
    await vi.waitFor(() => expect(reads).toHaveLength(1));

    directory.reset(false);
    reads[0](remoteResponse("host-2"));
    await resolving;

    // The previous account's row must not reach the cache, the endpoint
    // lookup, or the subscribers after the account was switched.
    expect(directory.peek("host-2")).toBeNull();
    expect(directory.endpoint("host-2")).toBeNull();
    expect(publications).toBe(0);
  });

  it("starts a new registry read after a reset instead of joining the one in flight", async () => {
    const reads: Array<(result: HostListFetchResult) => void> = [];
    let bearer = "previous-bearer";
    const listRegisteredHosts = vi.fn(
      (_authnBaseUrl: string, _bearer: string) =>
        new Promise<HostListFetchResult>((resolve) => {
          reads.push(resolve);
        }),
    );
    const directory = createBrowserSessionsHostDirectory({
      authnBaseUrl: () => "https://authn.test",
      relayBaseUrl: "wss://relay.test/attach",
      localHost: () => null,
      login: verifiedDirectory("user-1", () => bearer),
      listRegisteredHosts,
      now: () => now,
    });
    const resolvingPrevious = directory.resolve("host-previous");
    await vi.waitFor(() => expect(reads).toHaveLength(1));

    directory.reset(false);
    bearer = "next-bearer";
    const resolvingNext = directory.resolve("host-2");

    expect(listRegisteredHosts).toHaveBeenCalledTimes(2);
    expect(listRegisteredHosts).toHaveBeenLastCalledWith(
      "https://authn.test",
      "next-bearer",
      "desktop-browser:user-action",
      undefined,
      expect.any(AbortSignal),
      "ordered",
    );
    reads[1](remoteResponse("host-2"));
    expect((await resolvingNext)?.kind).toBe("remote");

    // The set-aside read answering last neither replaces the new account's
    // rows nor arms the miss cooldown against the next lookup.
    reads[0](remoteResponse("host-previous"));
    // The set-aside lookup's own settlement: nothing of the late answer is left to run.
    await resolvingPrevious;
    expect(directory.peek("host-2")).not.toBeNull();
    expect(directory.peek("host-previous")).toBeNull();
  });

  it("does not answer a row confirmation from a read a reset followed, and answers on the next read it adopts", async () => {
    const reads: Array<(result: HostListFetchResult) => void> = [];
    const directory = createBrowserSessionsHostDirectory({
      authnBaseUrl: () => "https://authn.test",
      relayBaseUrl: "wss://relay.test/attach",
      localHost: () => null,
      login: verifiedDirectory("user-1", () => "bearer"),
      listRegisteredHosts: () =>
        new Promise<HostListFetchResult>((resolve) => {
          reads.push(resolve);
        }),
      now: () => now,
    });
    // The first read's adoption publishes, and the identity changes there:
    // after the read was adopted, before the confirmation checks it.
    let resetOnFirstAdoption = true;
    directory.subscribe(() => {
      if (!resetOnFirstAdoption) return;
      resetOnFirstAdoption = false;
      directory.reset(false);
    });
    let answer: boolean | null = null;
    const confirming = directory
      .confirmRows(() => true, new Promise<void>(() => undefined))
      .then((confirmed) => {
        answer = confirmed;
        return confirmed;
      });
    await vi.waitFor(() => expect(reads).toHaveLength(1));

    reads[0](remoteResponse("host-1"));
    await vi.waitFor(() => expect(reads).toHaveLength(2));
    expect(answer).toBeNull();
    expect(directory.peek("host-1")).toBeNull();

    reads[1](remoteResponse("host-2"));
    await expect(confirming).resolves.toBe(true);
    expect(reads).toHaveLength(2);
    expect(directory.peek("host-2")).not.toBeNull();
  });

  describe("a row confirmation that has ended", () => {
    /** The first read is held; any later read answers at once, so a read started after the end shows in `gets()`. */
    function directoryWithFirstReadHeld(
      next: HostListFetchResult | Promise<HostListFetchResult> | void,
    ) {
      const first: { resolve: (result: HostListFetchResult) => void } = {
        resolve: () => undefined,
      };
      const listRegisteredHosts = vi.fn(
        (_authnBaseUrl: string, _bearer: string) =>
          listRegisteredHosts.mock.calls.length === 1
            ? new Promise<HostListFetchResult>((resolve) => {
                first.resolve = resolve;
              })
            : Promise.resolve(next ?? remoteResponse("host-2")),
      );
      const directory = createBrowserSessionsHostDirectory({
        authnBaseUrl: () => "https://authn.test",
        relayBaseUrl: "wss://relay.test/attach",
        localHost: () => null,
        login: verifiedDirectory("user-1", () => "bearer"),
        listRegisteredHosts,
        now: () => now,
      });
      return {
        directory,
        firstRead: first,
        gets: () => listRegisteredHosts.mock.calls.length,
      };
    }

    it.each([
      // The first or second listing starts for the target, or the target borrows the second.
      ["first", "failure", "before", "after"],
      ["second", "failure", "after", "after"],
      ["shared", "failure", "before", "after"],
      ["shared", "failure", "after", "after"],
      ["shared", "other", "after", "after"],
      ["shared", "overlap", "after", "before"],
      ["second", "other", "after", "before"],
    ] as const)(
      "%s listing, other result=%s, join %s other settles, renew %s target settles",
      async (listing, outcome, join, renew) => {
        const next = Promise.withResolvers<HostListFetchResult>();
        const { directory, gets, firstRead } = directoryWithFirstReadHeld(
          next.promise,
        );
        const first = directory.resolve(
          listing === "first" ? "host-1" : "other",
        );
        const second = directory.resolve(
          listing === "second" ? "host-1" : "host-2",
        );
        const target =
          listing === "shared"
            ? directory.resolve("host-1")
            : listing === "first"
              ? first
              : second;
        const early = join === "before" ? directory.resolve("host-1") : null;
        const otherFirst = listing !== "first";
        (otherFirst ? firstRead : next).resolve(
          outcome === "overlap"
            ? bothHosts()
            : outcome === "other"
              ? remoteResponse("other")
              : { kind: "network-error" },
        );
        expect((await (otherFirst ? first : second))?.hostId).toBe(
          outcome === "other" ? "other" : undefined,
        );
        const joined = early ?? directory.resolve("host-1");
        if (renew === "before") directory.reset(true);
        (otherFirst ? next : firstRead).resolve(bothHosts());
        const expected = renew === "before" ? undefined : "host-1";
        expect((await target)?.hostId).toBe(expected);
        expect((await joined)?.hostId).toBe(expected);
        if (listing === "shared")
          expect((await second)?.hostId).toBe(
            renew === "before" ? undefined : "host-2",
          );
        if (renew === "after") directory.reset(true);
        expect(await directory.resolve("unknown")).toBeNull();
        expect(gets()).toBe(2);
      },
    );

    it("honours each invalidation during the same cooldown", async () => {
      const { directory, gets, firstRead } = directoryWithFirstReadHeld({
        kind: "network-error",
      });
      const first = directory.resolve("host-1");
      firstRead.resolve(bothHosts());
      await first;
      directory.invalidate("host-1");
      directory.invalidate("host-2");
      await directory.resolve("host-1");
      expect(gets()).toBe(2);
      await directory.resolve("host-2");
      await directory.resolve("host-1");
      await directory.resolve("host-2");
      expect(gets()).toBe(3);
    });

    it("retries an invalidation interrupted beside an ordinary miss only once", async () => {
      const next = Promise.withResolvers<HostListFetchResult>();
      const { directory, gets, firstRead } = directoryWithFirstReadHeld(
        next.promise,
      );
      const first = directory.resolve("host-1");
      firstRead.resolve(remoteResponse("host-1"));
      await first;
      now += 30_001;
      directory.invalidate("host-1");
      const original = directory.resolve("host-1");
      const miss = directory.resolve("host-2");
      await vi.waitFor(() => expect(gets()).toBe(3));
      directory.reset(true);
      next.resolve({ kind: "network-error" });
      await Promise.all([original, miss]);
      await directory.resolve("host-2");
      expect(gets()).toBe(3);
      await directory.resolve("host-1");
      await directory.resolve("host-1");
      expect(gets()).toBe(4);
    });

    it("serves the first cold browser request when it answers before the second", async () => {
      const next = Promise.withResolvers<HostListFetchResult>();
      const { directory, gets, firstRead } = directoryWithFirstReadHeld(
        next.promise,
      );
      const first = directory.resolve("host-1");
      const second = directory.resolve("host-2");
      await vi.waitFor(() => expect(gets()).toBe(2));
      firstRead.resolve(bothHosts());
      try {
        expect((await first)?.hostId).toBe("host-1");
      } finally {
        next.resolve(bothHosts());
      }
      expect((await second)?.hostId).toBe("host-2");
      expect(gets()).toBe(2);
    });

    it("resolves a second computer independently while a browser miss is pending", async () => {
      const { directory, gets, firstRead } =
        directoryWithFirstReadHeld(bothHosts());
      const first = directory.resolve("host-1");
      await vi.waitFor(() => expect(gets()).toBe(1));
      const joined = directory.resolve("host-1");
      try {
        expect((await directory.resolve("host-2"))?.hostId).toBe("host-2");
        expect(await directory.resolve("unknown")).toBeNull();
        expect(gets()).toBe(2);
      } finally {
        firstRead.resolve(bothHosts());
      }
      expect((await first)?.hostId).toBe("host-1");
      expect((await joined)?.hostId).toBe("host-1");
      expect(directory.peek("host-2")?.hostId).toBe("host-2");
    });

    it("confirms independently before an older browser miss settles", async () => {
      const { directory, gets, firstRead } = directoryWithFirstReadHeld();
      const old = directory.resolve("host-1");
      await vi.waitFor(() => expect(gets()).toBe(1));
      const confirmation = directory.confirmRows(
        () => true,
        new Promise<void>(() => undefined),
      );
      try {
        expect(gets()).toBe(2);
        await expect(confirmation).resolves.toBe(true);
      } finally {
        firstRead.resolve(remoteResponse("host-1"));
        await old;
      }
      expect(directory.peek("host-1")).toBeNull();
      expect(directory.peek("host-2")?.hostId).toBe("host-2");
    });

    it("starts no read when the account resets after the ceiling released its caller and before its read settled", async () => {
      vi.useFakeTimers();
      try {
        const { directory, firstRead, gets } = directoryWithFirstReadHeld();
        const confirmation: { running: Promise<boolean> | null } = {
          running: null,
        };
        const released = confirmRowWithin(
          (stillWaiting, ended) => {
            confirmation.running = directory.confirmRows(stillWaiting, ended);
            return confirmation.running;
          },
          { current: () => true },
        );
        await vi.waitFor(() => expect(gets()).toBe(1));

        await vi.advanceTimersByTimeAsync(ROW_CONFIRM_CEILING_MS);
        await released;
        directory.reset(false);
        firstRead.resolve(remoteResponse("host-1"));
        // The confirmation's own end: nothing of it is left to run.
        await confirmation.running;

        expect(gets()).toBe(1);
      } finally {
        vi.useRealTimers();
      }
    });

    // The clock cases below fake Date and performance without the timers: the
    // wall clock and the monotonic one move independently (`setSystemTime`
    // moves only the wall clock, `advanceTimersByTime` both), and no timer
    // callback runs.
    function holdConfirmation(directory: {
      confirmRows(
        stillWaiting: () => boolean,
        ended: Promise<void>,
      ): Promise<boolean>;
    }): { readonly running: () => Promise<boolean> } {
      let running: Promise<boolean> | null = null;
      void confirmRowWithin(
        (stillWaiting, ended) => {
          running = directory.confirmRows(stillWaiting, ended);
          return running;
        },
        { current: () => true },
      );
      return {
        running: () => {
          if (running === null) throw new Error("no confirmation started");
          return running;
        },
      };
    }

    it("answers false and returns when its confirmation ends while a refresh is held, without waiting for the refresh", async () => {
      const { directory, gets } = directoryWithFirstReadHeld();
      let ceilingReached = (): void => undefined;
      const ended = new Promise<void>((resolve) => {
        ceilingReached = resolve;
      });
      let answer: boolean | null = null;
      void directory
        .confirmRows(() => true, ended)
        .then((confirmed) => {
          answer = confirmed;
        });
      await vi.waitFor(() => expect(gets()).toBe(1));
      expect(answer).toBeNull();

      ceilingReached();

      await vi.waitFor(() => expect(answer).toBe(false));
      expect(gets()).toBe(1);
    });

    it("starts no read once the monotonic clock is past its ceiling, though the ceiling's timer has not run, and answers false", async () => {
      vi.useFakeTimers({ toFake: ["Date", "performance"] });
      try {
        const { directory, firstRead, gets } = directoryWithFirstReadHeld();
        const confirmation = holdConfirmation(directory);
        expect(gets()).toBe(1);

        directory.reset(false);
        vi.advanceTimersByTime(ROW_CONFIRM_CEILING_MS + 1);
        firstRead.resolve(remoteResponse("host-1"));
        const answer = await confirmation.running();

        expect(gets()).toBe(1);
        expect(answer).toBe(false);
      } finally {
        vi.useRealTimers();
      }
    });

    it("keeps its deadline when the wall clock is set back past it: no read starts, and the answer is false", async () => {
      vi.useFakeTimers({ toFake: ["Date", "performance"] });
      try {
        const { directory, firstRead, gets } = directoryWithFirstReadHeld();
        const confirmation = holdConfirmation(directory);
        expect(gets()).toBe(1);

        directory.reset(false);
        vi.advanceTimersByTime(ROW_CONFIRM_CEILING_MS + 1);
        vi.setSystemTime(Date.now() - 600_000);
        firstRead.resolve(remoteResponse("host-1"));
        const answer = await confirmation.running();

        expect(gets()).toBe(1);
        expect(answer).toBe(false);
      } finally {
        vi.useRealTimers();
      }
    });

    it("keeps waiting when the wall clock jumps forward past the ceiling inside it: the next read is started and answers true", async () => {
      vi.useFakeTimers({ toFake: ["Date", "performance"] });
      try {
        const { directory, firstRead, gets } = directoryWithFirstReadHeld();
        const confirmation = holdConfirmation(directory);
        expect(gets()).toBe(1);

        directory.reset(false);
        vi.setSystemTime(Date.now() + ROW_CONFIRM_CEILING_MS + 1);
        firstRead.resolve(remoteResponse("host-1"));
        const answer = await confirmation.running();

        expect(gets()).toBe(2);
        expect(answer).toBe(true);
      } finally {
        vi.useRealTimers();
      }
    });

    it("resolves, never rejecting, for a confirmation that throws as it starts, and starts no read", async () => {
      const { directory, gets } = directoryWithFirstReadHeld();

      await expect(
        confirmRowWithin(
          () => {
            throw new Error("the confirmation could not start");
          },
          { current: () => true },
        ),
      ).resolves.toBeUndefined();

      expect(gets()).toBe(0);
      expect(directory.peek("host-1")).toBeNull();
    });

    it("starts no read when its attach ended before the ceiling and the account resets before its read settled", async () => {
      const { directory, firstRead, gets } = directoryWithFirstReadHeld();
      let attached = true;
      const settled = confirmRowWithin(directory.confirmRows, {
        current: () => attached,
      });
      await vi.waitFor(() => expect(gets()).toBe(1));

      attached = false;
      directory.reset(false);
      firstRead.resolve(remoteResponse("host-1"));
      await settled;

      expect(gets()).toBe(1);
    });
  });

  describe("a key signal for a row main already holds", () => {
    async function cachedKeylessRow() {
      const listRegisteredHosts = vi.fn(() =>
        Promise.resolve(remoteResponse("host-1")),
      );
      const directory = createBrowserSessionsHostDirectory({
        authnBaseUrl: () => "https://authn.test",
        relayBaseUrl: "wss://relay.test/attach",
        localHost: () => null,
        login: verifiedDirectory("user-1", () => "bearer"),
        listRegisteredHosts,
        now: () => now,
      });
      await directory.resolve("host-1");
      const notified = vi.fn();
      const stop = directory.subscribe(notified);
      return { directory, listRegisteredHosts, notified, stop };
    }

    const held = (publicKey: string) =>
      ({
        kind: "held",
        hostId: "host-1",
        publicKey,
        pqPublicKey: pqKeyWire("browser-directory-held"),
      }) as const;

    it("withholds the cached keyless row when another reader reports K for its S", async () => {
      const { directory, listRegisteredHosts, notified, stop } =
        await cachedKeylessRow();

      applyHostPqKeySignal(held(staticKeyHex("another-static-key")));
      expect(directory.peek("host-1")).toMatchObject({ pqPublicKey: null });
      expect(notified).not.toHaveBeenCalled();

      applyHostPqKeySignal(held(ROW_S));

      expect(directory.peek("host-1")).toBeNull();
      expect(notified).toHaveBeenCalledTimes(1);
      expect(listRegisteredHosts).toHaveBeenCalledTimes(1);
      stop();
    });

    it("refuses a fresh keyless listing once K is held", async () => {
      vi.spyOn(console, "warn").mockImplementation(() => undefined);
      const { directory, listRegisteredHosts, stop } = await cachedKeylessRow();
      applyHostPqKeySignal(held(ROW_S));

      directory.invalidate("host-1");

      expect(await directory.resolve("host-1")).toBeNull();
      expect(listRegisteredHosts).toHaveBeenCalledTimes(2);
      stop();
    });

    it("drops the cached row on a conflict and says so", async () => {
      const { directory, notified, stop } = await cachedKeylessRow();

      applyHostPqKeySignal({
        kind: "conflict",
        hostId: "host-1",
        publicKey: ROW_S,
      });

      expect(directory.peek("host-1")).toBeNull();
      expect(notified).toHaveBeenCalledTimes(1);
      stop();
    });
  });

  describe("the machines the last registry read named", () => {
    function directoryOver(
      reads: ReadonlyArray<HostListFetchResult>,
    ): BrowserSessionsHostDirectory {
      let read = 0;
      return createBrowserSessionsHostDirectory({
        authnBaseUrl: () => "https://authn.test",
        relayBaseUrl: "wss://relay.test/attach",
        localHost: () => null,
        login: verifiedDirectory("user-1", () => "bearer"),
        listRegisteredHosts: vi.fn(() =>
          Promise.resolve(reads[Math.min(read++, reads.length - 1)]),
        ),
        now: () => now,
      });
    }

    it("is null before a read", () => {
      expect(
        directoryOver([remoteResponse("host-1")]).listedHostIds(),
      ).toBeNull();
    });

    it("names a machine whose key is blocked, and is a new set for each read", async () => {
      vi.spyOn(console, "warn").mockImplementation(() => undefined);
      const directory = directoryOver([remoteResponse("host-1"), bothHosts()]);
      const stop = directory.subscribe(() => undefined);
      await directory.resolve("host-1");
      const first = directory.listedHostIds();
      if (!first) throw new Error("missing initial listing");
      expect(directory.hasCompleteListing(first)).toBe(true);
      applyHostPqKeySignal({
        kind: "held",
        hostId: "host-1",
        publicKey: ROW_S,
        pqPublicKey: pqKeyWire("browser-directory-held"),
      });

      directory.invalidate("host-1");
      expect(await directory.resolve("host-1")).toBeNull();

      expect(directory.peek("host-1")).toBeNull();
      expect(directory.listedHostIds()).toEqual(new Set(["host-1", "host-2"]));
      expect(directory.hasCompleteListing(first)).toBe(false);
      expect(directory.listedHostIds()).not.toBe(first);
      expect(first).toEqual(new Set(["host-1"]));
      stop();
    });

    it("does not treat a duplicate as a complete listing for profile removal", async () => {
      const read = bothHosts();
      if (read.kind !== "ok") throw new Error("missing rows");
      const [first, second] = read.response.hosts;
      const directory = directoryOver([
        { kind: "ok", response: { hosts: [first, first, second] } },
      ]);
      await directory.resolve("host-2");
      const listed = directory.listedHostIds();
      if (!listed) throw new Error("missing listing");
      expect(listed).toEqual(new Set(["host-1", "host-2"]));
      expect(directory.hasCompleteListing(listed)).toBe(false);
    });

    it("keeps the last answer after a read that failed", async () => {
      const directory = directoryOver([
        remoteResponse("host-1"),
        { kind: "network-error" },
      ]);
      await directory.resolve("host-1");
      const answered = directory.listedHostIds();

      directory.invalidate("host-1");
      await directory.resolve("host-1");

      expect(answered).toEqual(new Set(["host-1"]));
      expect(directory.listedHostIds()).toBe(answered);
    });

    it("is null again after a reset", async () => {
      const directory = directoryOver([remoteResponse("host-1")]);
      await directory.resolve("host-1");
      expect(directory.listedHostIds()).not.toBeNull();

      directory.reset(false);

      expect(directory.listedHostIds()).toBeNull();
    });
  });

  it("answers a looped unknown id from cache instead of amplifying it to authn", async () => {
    const listRegisteredHosts = vi.fn(() =>
      Promise.resolve(remoteResponse("host-2")),
    );
    const directory = createBrowserSessionsHostDirectory({
      authnBaseUrl: () => "https://authn.test",
      relayBaseUrl: "wss://relay.test/attach",
      localHost: () => null,
      login: verifiedDirectory("user-1", () => "bearer"),
      listRegisteredHosts,
      now: () => now,
    });

    for (let attempt = 0; attempt < 5; attempt += 1) {
      expect(await directory.resolve(`unknown-${attempt}`)).toBeNull();
    }
    expect(listRegisteredHosts).toHaveBeenCalledTimes(1);

    // Past the window the registry is read again, so a host that genuinely
    // appeared since is still learned about.
    now += 30_001;
    expect(await directory.resolve("unknown-late")).toBeNull();
    expect(listRegisteredHosts).toHaveBeenCalledTimes(2);
  });

  it("keeps the floor while the registry is unhealthy", async () => {
    // The failure a rate limit is most needed for: authn is down, every id is
    // a miss, and a renderer looping them would otherwise be one request each.
    const listRegisteredHosts = vi.fn(() =>
      Promise.resolve<HostListFetchResult>({ kind: "network-error" }),
    );
    const directory = createBrowserSessionsHostDirectory({
      authnBaseUrl: () => "https://authn.test",
      relayBaseUrl: "wss://relay.test/attach",
      localHost: () => null,
      login: verifiedDirectory("user-1", () => "bearer"),
      listRegisteredHosts,
      now: () => now,
    });

    for (let attempt = 0; attempt < 5; attempt += 1) {
      expect(await directory.resolve(`unknown-${attempt}`)).toBeNull();
    }

    expect(listRegisteredHosts).toHaveBeenCalledTimes(1);
  });

  it("spends one forced read on an invalidation, even when it fails", async () => {
    const listRegisteredHosts = vi.fn(() =>
      Promise.resolve<HostListFetchResult>({ kind: "network-error" }),
    );
    const directory = createBrowserSessionsHostDirectory({
      authnBaseUrl: () => "https://authn.test",
      relayBaseUrl: "wss://relay.test/attach",
      localHost: () => null,
      login: verifiedDirectory("user-1", () => "bearer"),
      listRegisteredHosts,
      now: () => now,
    });
    await directory.resolve("host-2");
    expect(listRegisteredHosts).toHaveBeenCalledTimes(1);

    directory.invalidate("host-2");
    await directory.resolve("host-2");
    expect(listRegisteredHosts).toHaveBeenCalledTimes(2);

    // The forced read is SPENT whether or not it succeeded: an invalidation
    // asks for one fresh read, not a standing exemption from the floor.
    await directory.resolve("host-2");
    expect(listRegisteredHosts).toHaveBeenCalledTimes(2);
  });
});
