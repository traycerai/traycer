import {
  hostRegistrationOrderingCases,
  hostDirectoryRuleCases,
} from "@traycer/protocol/framework/__tests__/host-registration-ordering-cases";
import {
  listAnswerDigest,
  LIST_CHECK_HEADER,
  LIST_CHECK_UNSUPPORTED,
} from "@traycer/protocol/common/list-check";
import { ListCheckReader } from "@traycer/protocol/common/list-check-reader";
import { listVolume } from "@traycer/protocol/common/list-volume";
import { pqKeyWire, staticKeyHex } from "../../test-fixtures/pq-public-keys";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type {
  HostListItem,
  HostListResponse,
  HostOwnerPrincipal,
  HostStatusDTO,
} from "@traycer/protocol/host/host-status";
import {
  removeNativeAbortHelpers,
  signalOfLastFetch,
  stubHangingFetch,
} from "../../auth/__tests__/no-native-abort-helpers";
import type { AuthEra } from "../../auth/request-context-provider";
import {
  createRemoteHostFetcher,
  fetchRegisteredHostsViaHttp,
  fetchRegisteredHostsUnpinned,
  hostListItemToDirectoryEntry,
  hostRegistryUrl,
  hostUnavailability,
  isConfirmedHostDeath,
  isConfirmedTransportRefusal,
  isSandboxHostDirectoryEntry,
  isWithinRelayFuseGrace,
  RELAY_FUSE_MAX_ATTACH_MS,
  RELAY_FUSE_MAX_CLOCK_SKEW_MS,
  type HostListFetchResult,
} from "../remote-fetcher";
import { LIST_READ_HEADER } from "@traycer/protocol/common/list-read";
import {
  clearRegistrations,
  memoryRegistrations,
  observeHostRegistrations,
  type RegistrationHistory,
} from "../host-registration";

import {
  DirectoryIssue,
  type DirectoryResult,
  type HostLookup,
} from "../ordered-directory";

function decision(result: DirectoryResult, id: string) {
  if (result.kind === "discarded" || result.kind === "failed")
    throw new Error("expected a directory result");
  return result.lookup(id);
}

const AUTHN = "https://authn.example.test";

/**
 * The era an ambient caller passes. This fetcher holds no era of its own to
 * compare against (see `createRemoteHostFetcher` — the desktop composition
 * checks the era inside `AuthService`, where the bearer lives), so the value
 * only has to be well-formed.
 */
const AMBIENT_ERA: AuthEra = { identity: "user-1", credentialGeneration: 1 };

function onlineItem(): HostListItem {
  return {
    hostId: "host-1",
    displayName: "prod-devbox",
    platform: "Ubuntu",
    kind: "personal",
    publicKey: "pk-1",
    createdAt: "2026-07-01T12:00:00.000Z",
    status: {
      connectivity: "connectable",
      viewerReachability: "unknown",
      clientCloud: "ok",
      updateState: "current",
      appVersion: "1.4.2",
      lastSeenAt: "2026-07-03T11:59:50.000Z",
    },
    updatePolicy: "manual",
  };
}

function envelope(): HostListResponse {
  return {
    hosts: [onlineItem()],
  };
}

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

afterEach(() => {
  clearRegistrations();
  vi.unstubAllGlobals();
});

describe("ordered directory delivery", () => {
  const registry = hostRegistryUrl(AUTHN);
  const row = (revision: string): HostListItem => ({
    ...onlineItem(),
    publicKey: staticKeyHex(revision),
    pqPublicKey: pqKeyWire(revision),
    registrationRevision: revision,
    owner: { kind: "user", id: "user-1" },
  });
  function reader() {
    const info = vi.fn();
    const access = vi.fn((_id: string) => true);
    const current = vi.fn(() => true);
    const authority = {
      userId: "user-1",
      signal: new AbortController().signal,
      canAccess: access,
    };
    const live = { current, bearer: () => "jwt", changed: vi.fn() };
    const list = () =>
      fetchRegisteredHostsViaHttp(AUTHN, "jwt", {
        authority,
        info,
        current,
        live,
      });
    return { list, access, current, info, authority };
  }
  const reply = (...hosts: HostListItem[]) => jsonResponse(200, { hosts });

  describe("membership across callers", () => {
    function population(coverage: "unknown" | void) {
      const { authority, info, current, access } = reader();
      const source =
        coverage === "unknown"
          ? authority
          : { ...authority, coverage: "coherent" as const };
      const send = vi
        .fn<typeof fetch>()
        .mockRejectedValue(new Error("offline"));
      vi.stubGlobal("fetch", send);
      function caller(live: boolean) {
        const identity = {};
        const interested = vi.fn(() => true);
        const views: DirectoryView[] = [];
        function issue() {
          const response = Promise.withResolvers<Response>();
          send.mockReturnValueOnce(response.promise);
          const result = fetchRegisteredHostsViaHttp(AUTHN, "jwt", {
            authority: source,
            caller: identity,
            current,
            info,
            ...(live
              ? {
                  live: {
                    current: interested,
                    bearer: () => "jwt",
                    changed: (view: DirectoryView) => {
                      views.push(view);
                    },
                  },
                }
              : {}),
          });
          return {
            answer(...hosts: HostListItem[]) {
              response.resolve(reply(...hosts));
              return result;
            },
            fail() {
              response.reject(new Error("offline"));
              return result;
            },
          };
        }
        return { issue, interested, views };
      }
      return { caller, access, send };
    }

    const x = row("7");
    const y = { ...x, hostId: "other" };
    const team: HostListItem = {
      ...x,
      owner: { kind: "team", id: "t", name: "Team" },
    };
    function expectFleet(
      result: DirectoryResult | undefined,
      hosts: HostListItem[],
    ) {
      expect(result?.kind).toBe("complete");
      if (result?.kind === "complete")
        expect(result.enumerate()).toEqual(hosts);
    }

    it("notifies the empty live view once when the identical registration returns", async () => {
      const { caller } = population();
      const fleet = caller(true);
      const settings = caller(false);
      await fleet.issue().answer(x);
      await fleet.issue().answer();
      const saved = fleet.views.at(-1);
      if (saved?.kind !== "complete") throw new Error("missing proof");
      const lost = vi.fn();
      saved.coverageLost?.addEventListener("abort", lost);
      await settings.issue().answer();
      expect(lost).not.toHaveBeenCalled();
      expect(saved.lookup(x.hostId).kind).toBe("absent");
      expectFleet(await settings.issue().answer(x), [x]);
      expect(saved.enumerate()).toBeNull();
      expect(saved.lookup(x.hostId).kind).toBe("withheld");
      expect(lost).toHaveBeenCalledTimes(1);
      expectFleet(await fleet.issue().answer(), []);
      expect(saved.enumerate()).toBeNull();
    });

    describe.each([false, true])("swapped IDs %s", (swap) => {
      it.each(["live", "action"])(
        "enumerates after a different %s caller proves removal",
        async (mode) => {
          const { caller } = population();
          const polling = caller(true);
          const other = caller(mode === "live");
          const gone = swap ? y : x;
          const kept = swap ? x : y;
          await polling.issue().answer(x, y);
          const saved = polling.views.at(-1);
          if (mode === "live") await other.issue().answer(x, y);
          const removal = await other.issue().answer(kept);
          expect(decision(removal, gone.hostId).kind).toBe("absent");
          expect(saved?.lookup(gone.hostId).kind).toBe("withdrawn");
          const own = await polling.issue().answer(kept);
          expectFleet(own, [kept]);
          const view = polling.views.at(-1);
          expectFleet(view, [kept]);
          expect(view?.lookup(gone.hostId).kind).toBe("absent");
          expect(saved?.lookup(gone.hostId).kind).toBe("withdrawn");
        },
      );
    });

    describe.each(["outstanding", "failed"])("own earlier poll %s", (phase) => {
      it.each([
        { name: "both computers", rows: [x, y] },
        { name: "one removal", rows: [y] },
        { name: "empty account", rows: [] },
      ])("settles $name without a competing read", async ({ rows }) => {
        const { caller, send } = population();
        const polling = caller(true);
        await polling.issue().answer(x, y);
        const old = polling.issue();
        if (phase === "failed") expect((await old.fail()).kind).toBe("failed");
        const result = await polling.issue().answer(...rows);
        if (phase === "outstanding")
          expect((await old.fail()).kind).toBe("discarded");
        expectFleet(result, rows);
        expectFleet(polling.views.at(-1), rows);
        if (rows.length < 2)
          expect(decision(result, x.hostId).kind).toBe("absent");
        expect(send).toHaveBeenCalledTimes(3);
      });
    });

    it.each(["live", "action"])(
      "serves both independent first sightings with the %s answer first",
      async (first) => {
        const { caller, send } = population();
        const polling = caller(true);
        const live = polling.issue();
        const action = caller(false).issue();
        const [one, two] = first === "live" ? [live, action] : [action, live];
        const firstView = await one.answer(x);
        expect(decision(firstView, x.hostId).kind).toBe("present");
        const secondView = await two.answer(x);
        expect(decision(secondView, x.hostId).kind).toBe("present");
        expect(polling.views.at(-1)?.lookup(x.hostId).kind).toBe("present");
        expect(send).toHaveBeenCalledTimes(2);
      },
    );

    it("suspends first sightings on a newer omission or owner dispute despite another pending read", async () => {
      const { caller, send } = population("unknown");
      const delayed = caller(false).issue();
      const a = caller(false).issue();
      const b = caller(false).issue();
      const pending = caller(false).issue();
      const view = await a.answer(x, y);
      expect(decision(view, x.hostId).kind).toBe("present");
      expect(decision(view, y.hostId).kind).toBe("present");
      const newer = await b.answer(team);
      expect(decision(view, x.hostId).kind).toBe("withheld");
      expect(decision(view, y.hostId).kind).toBe("withheld");
      expect(decision(newer, y.hostId).kind).toBe("withheld");
      const late = await delayed.answer(x, y);
      expect(decision(late, x.hostId).kind).toBe("withheld");
      expect(decision(late, y.hostId).kind).toBe("withheld");
      await pending.fail();
      expect(send).toHaveBeenCalledTimes(4);
    });

    it.each(["before delivery", "during settlement"])(
      "blocks a first sighting contradicted by a newer answer %s",
      async (when) => {
        const { caller } = population("unknown");
        const a = caller(false).issue();
        const b = caller(false).issue();
        const entered = Promise.withResolvers<void>();
        const unlock = Promise.withResolvers<void>();
        const settle = memoryRegistrations.settle.bind(memoryRegistrations);
        const writer = vi.spyOn(memoryRegistrations, "settle");
        try {
          let waiting;
          if (when === "during settlement") {
            writer.mockImplementationOnce(async (...args) => {
              entered.resolve();
              await unlock.promise;
              return settle(...args);
            });
            waiting = a.answer(x, y);
            expect(
              await Promise.race([entered.promise, waiting]),
            ).toBeUndefined();
          }
          const newer = await b.answer(team);
          unlock.resolve();
          const view = await (waiting ?? a.answer(x, y));
          expect(decision(view, x.hostId).kind).toBe("withheld");
          expect(decision(view, y.hostId).kind).toBe("withheld");
          expect(decision(newer, x.hostId)).toMatchObject({
            kind: "present",
            row: team,
          });
          expect(memoryRegistrations.get(registry, y.hostId)).toBeNull();
        } finally {
          unlock.resolve();
          writer.mockRestore();
        }
      },
    );

    it("keeps an independent first sighting after a newer failure", async () => {
      const { caller } = population();
      const a = caller(false).issue();
      await caller(false).issue().fail();
      expect(decision(await a.answer(x), x.hostId).kind).toBe("present");
    });

    it("keeps a contested omission out of the receipt without removing a current admission", async () => {
      const { caller, send } = population();
      const polling = caller(true);
      await polling.issue().answer(x, y);
      const older = caller(false).issue();
      const newer = polling.issue();
      const admitted = await older.answer(x, y);
      const omitted = await newer.answer(y);
      expect(decision(omitted, x.hostId).kind).toBe("withheld");
      expect(decision(admitted, x.hostId).kind).toBe("present");
      expect(polling.views.at(-1)?.lookup(x.hostId).kind).toBe("present");
      expect(send).toHaveBeenCalledTimes(3);
      expect(decision(await polling.issue().answer(y), x.hostId).kind).toBe(
        "absent",
      );
    });

    it("refuses an offer excluded while its writer was waiting", async () => {
      const { caller } = population();
      const polling = caller(true);
      await polling.issue().answer(x, y);
      const older = caller(false).issue();
      const other = caller(false).issue();
      const entered = Promise.withResolvers<void>();
      const unlock = Promise.withResolvers<void>();
      const settle = memoryRegistrations.settle.bind(memoryRegistrations);
      const writer = vi
        .spyOn(memoryRegistrations, "settle")
        .mockImplementationOnce(async (...args) => {
          entered.resolve();
          await unlock.promise;
          return settle(...args);
        });
      try {
        const pending = older.answer(row("19"), y);
        await entered.promise;
        await other.answer(y);
        const correction = polling.issue();
        unlock.resolve();
        const blocked = await pending;
        const accepted = memoryRegistrations.get(registry, x.hostId)?.accepted;
        const checked = await correction.answer(row("10"), y);
        expect(decision(blocked, x.hostId)).toMatchObject({
          kind: "withheld",
          reason: "excluded",
        });
        expect(accepted?.registrationRevision).toBe("7");
        expect(decision(checked, x.hostId)).toMatchObject({
          kind: "present",
          row: row("10"),
        });
      } finally {
        unlock.resolve();
        writer.mockRestore();
      }
    });

    it("only a decisive transfer can advance the registration while the second key is missing", async () => {
      const { caller } = population();
      const fleet = caller(true);
      const original = decision(await fleet.issue().answer(x), x.hostId);
      if (original.kind !== "present")
        throw new Error("expected initial admission");
      const transfer = { ...row("15"), owner: team.owner };
      const partial = { ...transfer, pqPublicKey: null };
      const other = caller(false).issue();
      const contested = await fleet.issue().answer(partial);
      expect(decision(contested, x.hostId)).toMatchObject({
        kind: "withheld",
        reason: "missing-key",
      });
      expect(original.status()).toBe("current");
      await other.fail();

      const decided = await fleet.issue().answer(partial);
      expect(decision(decided, x.hostId)).toMatchObject({
        kind: "withheld",
        reason: "missing-key",
      });
      expect(original.status()).toBe("stale");
      expect(original.access()).toBe(true);
      expectFleet(await fleet.issue().answer(transfer), [transfer]);
      expect(original.access()).toBe(false);
    });

    it("reserves a disputed owner again after a failed check", async () => {
      const { caller } = population();
      const polling = caller(true);
      await polling.issue().answer(x, y);
      const old = caller(false).issue();
      const dispute = await caller(false).issue().answer(team, y);
      expect(decision(dispute, x.hostId)).toMatchObject({
        kind: "withheld",
        reason: "disputed",
      });
      expect((await caller(false).issue().fail()).kind).toBe("failed");
      const next = polling.issue();
      const rival = await caller(false).issue().answer(x, y);
      const resolved = await next.answer(team, y);
      await old.fail();
      expect(decision(rival, x.hostId)).toMatchObject({
        kind: "withheld",
        reason: "excluded",
      });
      expect(decision(resolved, x.hostId)).toMatchObject({
        kind: "present",
        row: team,
      });
    });

    it("cannot revive a handle or enumeration after observed loss and identical return", async () => {
      const { caller, access } = population();
      const polling = caller(true);
      const original = await polling.issue().answer(x, y);
      const before = decision(original, x.hostId);
      if (before.kind !== "present" || original.kind !== "complete")
        throw new Error("Missing original admission");
      access.mockImplementation((id) => id !== x.hostId);
      expect(original.lookup(x.hostId).kind).toBe("withdrawn");
      access.mockReturnValue(true);
      const fresh = await polling.issue().answer(x, y);
      expectFleet(fresh, [x, y]);
      expect(before.access()).toBe(false);
      expect(original.enumerate()).toBeNull();
    });

    it("cannot certify an empty fleet during an independent unfinished read", async () => {
      const { caller } = population();
      const old = caller(false).issue();
      const polling = caller(true);
      const empty = await polling.issue().answer();
      await old.fail();
      expect(empty.kind).toBe("partial");
      expect(polling.views.at(-1)?.kind).toBe("partial");
    });

    it("ignores a superseded higher hint for a different owner", async () => {
      const { caller, send } = population();
      const polling = caller(true);
      await polling.issue().answer(x, y);
      const old = polling.issue();
      const next = polling.issue();
      expect(
        (await old.answer({ ...row("19"), owner: team.owner }, y)).kind,
      ).toBe("discarded");
      expect(decision(await next.answer(x, y), x.hostId).kind).toBe("present");
      expect(send).toHaveBeenCalledTimes(3);
    });

    it("stops the listener without cancelling its foreground receipt", async () => {
      const polling = population().caller(true);
      const action = polling.issue();
      polling.interested.mockReturnValue(false);
      expectFleet(await action.answer(x), [x]);
      expect(polling.views).toEqual([]);
    });
  });

  it("drops a removed offer at the writer while retaining its independently authorized neighbour", async () => {
    const { authority, info, current } = reader();
    const source = { ...authority, coverage: "coherent" as const };
    const issue = () =>
      fetchRegisteredHostsViaHttp(AUTHN, "jwt", {
        authority: source,
        info,
        current,
        caller: {},
      });
    const x = (revision: string) => ({
      ...row("7"),
      registrationRevision: revision,
    });
    const y = (revision: string) => ({ ...x(revision), hostId: "Y" });
    vi.stubGlobal(
      "fetch",
      vi
        .fn<typeof fetch>()
        .mockResolvedValueOnce(reply(x("7"), y("7")))
        .mockResolvedValueOnce(reply(row("19"), y("11")))
        .mockRejectedValueOnce(new Error("offline"))
        .mockResolvedValueOnce(reply(y("7")))
        .mockResolvedValueOnce(reply(x("10"), y("7"))),
    );
    await issue();
    const entered = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    const settle = memoryRegistrations.settle.bind(memoryRegistrations);
    const writer = vi
      .spyOn(memoryRegistrations, "settle")
      .mockImplementationOnce(async (...args) => {
        entered.resolve();
        await release.promise;
        return settle(...args);
      });
    const late = issue();
    try {
      await entered.promise;
      await issue();
      await issue();
      await issue();
    } finally {
      release.resolve();
      writer.mockRestore();
    }
    const result = await late;
    expect(
      memoryRegistrations.get(registry, "host-1")?.accepted
        ?.registrationRevision,
    ).toBe("10");
    expect(decision(result, "host-1").kind).toBe("withdrawn");
    expect(decision(result, "Y")).toMatchObject({
      kind: "present",
      row: y("11"),
    });
    expect(info).not.toHaveBeenCalled();
  });

  it("publishes an independent matching positive to its own listener after ordinary rights move", async () => {
    const { authority, info, current } = reader();
    const old = Promise.withResolvers<Response>();
    const other = Promise.withResolvers<Response>();
    vi.stubGlobal(
      "fetch",
      vi
        .fn<typeof fetch>()
        .mockResolvedValueOnce(reply(row("7")))
        .mockReturnValueOnce(old.promise)
        .mockReturnValueOnce(other.promise),
    );
    const views: DirectoryView[] = [];
    const caller = {};
    const issue = () =>
      fetchRegisteredHostsViaHttp(AUTHN, "jwt", {
        authority,
        info,
        current,
        caller,
        live: {
          current,
          bearer: () => "jwt",
          changed: (v) => {
            views.push(v);
          },
        },
      });
    await issue();
    const a = issue();
    const b = fetchRegisteredHostsViaHttp(AUTHN, "jwt", {
      authority,
      info,
      current,
      caller: {},
    });
    old.resolve(reply(row("19")));
    expect(decision(await a, "host-1").kind).toBe("present");
    other.resolve(reply(row("7")));
    await b;
    expect(views.at(-1)?.lookup("host-1")).toMatchObject({
      kind: "present",
      row: row("19"),
    });
  });

  it("a listener failure during progress cannot fail another computer's save", async () => {
    const { authority, info, current } = reader();
    vi.stubGlobal(
      "fetch",
      vi.fn<typeof fetch>().mockResolvedValueOnce(reply(row("7"))),
    );
    const settle = memoryRegistrations.settle.bind(memoryRegistrations);
    const writer = vi
      .spyOn(memoryRegistrations, "settle")
      .mockImplementationOnce((registry, offers, log, committed, progress) => {
        progress?.(new Map());
        return settle(registry, offers, log, committed, progress);
      });
    try {
      const result = await fetchRegisteredHostsViaHttp(AUTHN, "jwt", {
        authority,
        info,
        current,
        live: {
          current,
          bearer: () => "jwt",
          changed: (v) => {
            if (v.kind === "partial") throw new Error("listener stopped");
          },
        },
      });
      expect(decision(result, "host-1")).toMatchObject({
        kind: "present",
        row: row("7"),
      });
    } finally {
      writer.mockRestore();
    }
  });

  it("a failed refresh leaves a previously earned complete enumeration usable", async () => {
    const { authority, info, current } = reader();
    vi.stubGlobal(
      "fetch",
      vi
        .fn<typeof fetch>()
        .mockResolvedValueOnce(reply(row("7")))
        .mockRejectedValueOnce(new Error("offline")),
    );
    const read = {
      authority: { ...authority, coverage: "coherent" as const },
      info,
      current,
    };
    const saved = await fetchRegisteredHostsViaHttp(AUTHN, "jwt", read);
    if (saved.kind !== "complete") throw new Error("expected complete list");
    expect((await fetchRegisteredHostsViaHttp(AUTHN, "jwt", read)).kind).toBe(
      "failed",
    );
    expect(saved.enumerate()).toEqual([row("7")]);
  });
  it("publishes a ready neighbour while the list waits for its strict replacement", async () => {
    const { authority, info } = reader();
    const source = { ...authority, coverage: "coherent" as const };
    const views: DirectoryView[] = [];
    const list = () =>
      fetchRegisteredHostsViaHttp(AUTHN, "jwt", {
        authority: source,
        info,
        current: () => true,
        live: {
          current: () => true,
          bearer: () => "jwt",
          changed: (view) => {
            views.push(view);
          },
        },
      });
    const y = { ...row("11"), hostId: "neighbour" };
    vi.stubGlobal(
      "fetch",
      vi
        .fn<typeof fetch>()
        .mockResolvedValueOnce(reply(row("7")))
        .mockResolvedValueOnce(reply(row("15"), y)),
    );
    await list();
    const entered = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    const settle = memoryRegistrations.settle.bind(memoryRegistrations);
    const writer = vi
      .spyOn(memoryRegistrations, "settle")
      .mockImplementationOnce(
        async (registry, offers, log, committed, progress) => {
          const ready = await settle(
            registry,
            offers.filter((o) => o.hostId === y.hostId),
            log,
            committed,
            undefined,
          );
          progress?.(ready);
          entered.resolve();
          await release.promise;
          const rest = await settle(
            registry,
            offers.filter((o) => o.hostId !== y.hostId),
            log,
            committed,
            undefined,
          );
          return new Map([...ready, ...rest]);
        },
      );
    const delivered = vi.fn();
    const pending = list().then((result) => {
      delivered(result.kind);
      return result;
    });
    try {
      await entered.promise;
      const view = views.at(-1);
      expect(view?.lookup("neighbour")).toMatchObject({
        kind: "present",
        row: y,
      });
      expect(view?.lookup("host-1")).toMatchObject({
        kind: "withheld",
        reason: "pending",
        display: { displayName: row("7").displayName },
      });
      expect(view?.kind).toBe("partial");
      expect(delivered).not.toHaveBeenCalled();
    } finally {
      release.resolve();
      writer.mockRestore();
    }
    const result = await pending;
    if (result.kind !== "complete") throw new Error("expected settled list");
    expect(result.enumerate()).toEqual([row("15"), y]);
    expect(views.at(-1)?.lookup("host-1")).toMatchObject({
      kind: "present",
      row: row("15"),
    });
  });

  it("preserves original access through replacement and retires it permanently on Give", async () => {
    const { list } = reader();
    const given = {
      ...row("15"),
      owner: { kind: "team", id: "team", name: "Team" } as const,
    };
    vi.stubGlobal(
      "fetch",
      vi
        .fn<typeof fetch>()
        .mockResolvedValueOnce(reply(row("7")))
        .mockResolvedValueOnce(reply(row("15")))
        .mockResolvedValueOnce(reply(given))
        .mockResolvedValueOnce(reply(row("15"))),
    );
    const original = decision(await list(), "host-1");
    if (original.kind !== "present") throw new Error("expected admission");
    await list();
    expect(original.status()).toBe("stale");
    expect(original.access()).toBe(true);
    const team = decision(await list(), "host-1");
    if (team.kind !== "present") throw new Error("expected team admission");
    expect(original.access()).toBe(false);
    expect(team.access()).toBe(true);
    expect(decision(await list(), "host-1").kind).toBe("present");
    expect(team.access()).toBe(false);
    expect(original.access()).toBe(false);
  });

  it("invalidates old admissions once per settled batch without a live directory", async () => {
    const { authority, info } = reader();
    const list = () =>
      fetchRegisteredHostsViaHttp(AUTHN, "jwt", {
        authority,
        current: () => true,
        info,
      });
    const neighbour = { ...row("7"), hostId: "neighbour" };
    const advanced = { ...neighbour, registrationRevision: "12" };
    const filled = { ...row("7"), hostId: "fill" };
    const pending = { ...row("15"), pqPublicKey: null };
    vi.stubGlobal(
      "fetch",
      vi
        .fn<typeof fetch>()
        .mockResolvedValueOnce(
          reply(row("7"), neighbour, { ...filled, pqPublicKey: null }),
        )
        .mockResolvedValueOnce(reply(pending, advanced, filled))
        .mockResolvedValueOnce(reply(pending, advanced, filled))
        .mockResolvedValueOnce(reply(row("15"), advanced, filled))
        .mockResolvedValueOnce(reply(row("19"), advanced, filled)),
    );
    const initial = await list();
    const x = decision(initial, "host-1");
    const y = decision(initial, "neighbour");
    const z = decision(initial, "fill");
    if (x.kind !== "present" || y.kind !== "present" || z.kind !== "present")
      throw new Error("expected initial admissions");
    const observed = vi.fn();
    const stop = observeHostRegistrations((store, source, ids) => {
      observed(
        store === memoryRegistrations,
        source,
        [...ids],
        x.status(),
        y.status(),
        z.status(),
        info.mock.calls.length,
      );
    });
    try {
      await list();
      await list();
      await list();
    } finally {
      stop();
    }
    await list();
    expect(observed.mock.calls).toEqual([
      [
        true,
        registry,
        ["host-1", "neighbour", "fill"],
        "stale",
        "stale",
        "first-k",
        0,
      ],
      [true, registry, ["host-1"], "stale", "stale", "first-k", 1],
    ]);
  });

  it("checks the original owner handle again on a failed save after identical regrant", async () => {
    const { authority, info } = reader();
    let generation = 1;
    const source = {
      ...authority,
      captureAccess() {
        const original = generation;
        return (id: string) => id !== "host-1" || original === generation;
      },
    };
    const list = () =>
      fetchRegisteredHostsViaHttp(AUTHN, "jwt", {
        authority: source,
        current: () => true,
        info,
      });
    const neighbour = { ...row("7"), hostId: "other" };
    vi.stubGlobal("fetch", async () => reply(row("7"), neighbour));
    const original = await list();
    const admission = decision(original, "host-1");
    if (admission.kind !== "present") throw new Error("expected admission");
    const failure = new Error("storage unavailable");
    const writer = vi
      .spyOn(memoryRegistrations, "settle")
      .mockImplementationOnce(async () => {
        generation++;
        throw failure;
      });
    try {
      const result = await list();
      expect(decision(result, "host-1").kind).toBe("withdrawn");
      expect(decision(result, "other")).toMatchObject({
        kind: "withheld",
        reason: "save-failed",
        cause: failure,
      });
      expect(admission.status()).toBe("stale");
      expect(decision(original, "host-1").kind).toBe("withdrawn");
      expect(decision(original, "other").kind).toBe("present");
      expect(decision(await list(), "host-1").kind).toBe("present");
      expect(admission.access()).toBe(false);
    } finally {
      writer.mockRestore();
    }
  });

  it("honours an equal writer receipt even if the old pin still matches", async () => {
    const { list } = reader();
    vi.stubGlobal("fetch", async () => reply(row("7")));
    await list();
    const writer = vi
      .spyOn(memoryRegistrations, "settle")
      .mockReturnValueOnce(new Map([["host-1", { kind: "retired" as const }]]));
    try {
      expect(decision(await list(), "host-1")).toMatchObject({
        kind: "withheld",
        reason: "retired",
      });
    } finally {
      writer.mockRestore();
    }
  });

  it("drops empty enumeration and absence proof with the original login", async () => {
    const { authority, info } = reader();
    const login = new AbortController();
    vi.stubGlobal("fetch", async () => reply());
    const result = await fetchRegisteredHostsViaHttp(AUTHN, "jwt", {
      authority: { ...authority, signal: login.signal, coverage: "coherent" },
      info,
      current: () => true,
    });
    if (result.kind !== "complete") throw new Error("expected coverage");
    expect(result.enumerate()).toEqual([]);
    expect(result.lookup("absent").kind).toBe("absent");
    login.abort();
    expect(result.enumerate()).toBeNull();
    expect(result.lookup("absent").kind).toBe("withdrawn");
  });

  it("fences every admission before INFO can reenter and end access", async () => {
    const { authority, access } = reader();
    const both = (n: string) => reply(row(n), { ...row(n), hostId: "other" });
    vi.stubGlobal(
      "fetch",
      vi
        .fn<typeof fetch>()
        .mockResolvedValueOnce(both("7"))
        .mockResolvedValueOnce(both("11")),
    );
    const read = { authority, current: () => true, info: vi.fn() };
    const previous = await fetchRegisteredHostsViaHttp(AUTHN, "jwt", read);
    const second = decision(previous, "other");
    if (second.kind !== "present") throw new Error("expected admission");
    const events: string[] = [];
    const result = await fetchRegisteredHostsViaHttp(AUTHN, "jwt", {
      ...read,
      info(line) {
        events.push(line + " " + second.status());
        access.mockReturnValue(false);
      },
    });
    expect(events).toEqual([
      "[host-key-pin] accepted changed key host=host-1 stale",
      "[host-key-pin] accepted changed key host=other stale",
    ]);
    expect(decision(result, "host-1").kind).toBe("withdrawn");
    expect(decision(result, "other").kind).toBe("withdrawn");
  });

  describe("ordered list reconstruction", () => {
    const query = { include: "sandboxState,owner,pqKey,registrationRevision" };
    const base = { hosts: [row("7")] };
    const digest = (hosts: HostListItem[]) =>
      listAnswerDigest("hosts", query, { hosts });
    function seed() {
      const response = jsonResponse(200, base);
      response.headers.set(LIST_CHECK_HEADER, "hosts/1");
      return response;
    }
    function patch(host: HostListItem) {
      return jsonResponse(200, {
        kind: "patch",
        rev: 1,
        base: digest(base.hosts),
        digest: digest([host]),
        order: [host],
      });
    }
    function unchanged() {
      const hash = digest(base.hosts);
      return jsonResponse(200, {
        kind: "unchanged",
        rev: 1,
        base: hash,
        digest: hash,
      });
    }
    function setup() {
      const { authority, info } = reader();
      const login = new AbortController();
      const source = {
        ...authority,
        signal: login.signal,
        coverage: "coherent" as const,
      };
      const send = vi.fn<typeof fetch>().mockResolvedValueOnce(seed());
      vi.stubGlobal("fetch", send);
      const current = () => !login.signal.aborted;
      const check = {
        reader: new ListCheckReader({ bytes: 65536, count: 4 }),
        authority: ["person", 1],
        current,
        fallback: vi.fn(),
      };
      const read = { authority: source, info, current, check };
      const list = () => fetchRegisteredHostsViaHttp(AUTHN, "jwt", read);
      return { read, list, login, send };
    }

    it("withholds even an all-pending patch and keeps the original base through timeout", async () => {
      const { read, send, list } = setup();
      await list();
      send
        .mockResolvedValueOnce(patch(row("15")))
        .mockResolvedValueOnce(unchanged());
      const release = Promise.withResolvers<void>();
      const entered = Promise.withResolvers<void>();
      const views: DirectoryView[] = [];
      const settle = memoryRegistrations.settle.bind(memoryRegistrations);
      const writer = vi
        .spyOn(memoryRegistrations, "settle")
        .mockImplementationOnce(async (...args) => {
          const progress = args[4];
          progress?.(new Map());
          entered.resolve();
          await release.promise;
          return settle(...args);
        });
      vi.useFakeTimers();
      try {
        const pending = fetchRegisteredHostsViaHttp(AUTHN, "jwt", {
          ...read,
          budgetMs: 50,
          live: {
            current: () => true,
            bearer: () => "jwt",
            changed: (view) => {
              views.push(view);
            },
          },
        });
        await entered.promise;
        await vi.advanceTimersByTimeAsync(50);
        expect(await pending).toEqual({ kind: "failed", cause: "timeout" });
        expect(views.at(-1)?.kind).toBe("partial");
        expect(views.at(-1)?.lookup("host-1")).toMatchObject({
          kind: "withheld",
          reason: "pending",
        });
        release.resolve();
        expect(decision(await list(), "host-1")).toMatchObject({
          kind: "present",
          row: row("7"),
        });
        expect(send.mock.calls[2][1]?.method).toBe("POST");
        expect(views).toHaveLength(1);
      } finally {
        release.resolve();
        writer.mockRestore();
        vi.useRealTimers();
      }
    });

    it("preserves ready receipts if the remaining strict write fails", async () => {
      const { read, send, list } = setup();
      await list();
      const y = { ...row("11"), hostId: "other" };
      const failure = new Error("sync failed");
      send
        .mockResolvedValueOnce(
          jsonResponse(200, {
            kind: "patch",
            rev: 1,
            base: digest(base.hosts),
            digest: digest([row("15"), y]),
            order: [row("15"), y],
          }),
        )
        .mockResolvedValueOnce(unchanged());
      const settle = memoryRegistrations.settle.bind(memoryRegistrations);
      const writer = vi
        .spyOn(memoryRegistrations, "settle")
        .mockImplementationOnce(
          async (registry, offers, info, committed, progress) => {
            const ready = await settle(
              registry,
              offers.filter((o) => o.hostId === y.hostId),
              info,
              committed,
              undefined,
            );
            progress?.(ready);
            throw failure;
          },
        );
      try {
        const result = await fetchRegisteredHostsViaHttp(AUTHN, "jwt", read);
        expect(result.kind).toBe("partial");
        expect(decision(result, "host-1")).toMatchObject({
          kind: "withheld",
          reason: "save-failed",
          cause: failure,
        });
        expect(decision(result, "other")).toMatchObject({
          kind: "present",
          row: y,
        });
        expect(decision(await list(), "host-1")).toMatchObject({
          kind: "present",
          row: row("7"),
        });
      } finally {
        writer.mockRestore();
      }
    });

    it("partitions the retained host base by credential scope", async () => {
      const { read, list, send } = setup();
      send
        .mockResolvedValueOnce(reply(row("7")))
        .mockResolvedValueOnce(unchanged());
      await list();
      const renewed = await fetchRegisteredHostsViaHttp(AUTHN, "renewed", {
        ...read,
        check: { ...read.check, authority: ["person", 2] },
      });
      expect(decision(renewed, "host-1").kind).toBe("present");
      expect(decision(await list(), "host-1").kind).toBe("present");
      expect(send.mock.calls.map(([, init]) => init?.method)).toEqual([
        "GET",
        "GET",
        "POST",
      ]);
      expect(
        new URL(String(send.mock.calls[1][0])).searchParams.get("include"),
      ).toBe(query.include);
    });

    it("checks unchanged bytes against a newer independent floor and rejects a partial patch as a base", async () => {
      const { send, list } = setup();
      send
        .mockResolvedValueOnce(reply(row("12")))
        .mockResolvedValueOnce(unchanged())
        .mockResolvedValueOnce(patch(row("9")))
        .mockResolvedValueOnce(patch(row("15")));
      await list();
      await reader().list();
      for (let n = 0; n < 2; n++)
        expect(decision(await list(), "host-1")).toMatchObject({
          kind: "withheld",
          reason: "stale",
        });
      const latest = decision(await list(), "host-1");
      expect(latest).toMatchObject({
        kind: "present",
        row: { registrationRevision: "15" },
      });
      for (const [, init] of send.mock.calls.slice(2)) {
        const request: unknown = JSON.parse(String(init?.body));
        expect(request).toMatchObject({
          ...query,
          check: { base: digest(base.hosts) },
        });
      }
    });

    it("discards a late checked patch when the original login ends", async () => {
      const { send, list, login } = setup();
      const held = Promise.withResolvers<Response>();
      send.mockReturnValueOnce(held.promise);
      await list();
      const late = list();
      expect(send.mock.calls[1][1]?.method).toBe("POST");
      login.abort();
      held.resolve(patch(row("19")));
      expect(await late).toEqual({ kind: "discarded" });
      expect(
        memoryRegistrations.get(registry, "host-1")?.accepted
          .registrationRevision,
      ).toBe("7");
    });

    it("restarts a conditional attempt with fresh credentials within its remaining deadline", async () => {
      const { send, list, read } = setup();
      const previous = new AbortController();
      let credential = { signal: previous.signal, bearer: "jwt" };
      await list();
      const old = Promise.withResolvers<Response>();
      const next = Promise.withResolvers<Response>();
      send.mockReturnValueOnce(old.promise).mockReturnValueOnce(next.promise);
      vi.useFakeTimers();
      try {
        const pending = fetchRegisteredHostsViaHttp(AUTHN, "jwt", {
          ...read,
          budgetMs: 100,
          credential: () => credential,
        });
        await vi.advanceTimersByTimeAsync(70);
        credential = {
          signal: new AbortController().signal,
          bearer: "renewed",
        };
        previous.abort();
        await vi.advanceTimersByTimeAsync(30);
        expect(await pending).toEqual({ kind: "failed", cause: "timeout" });
        expect(send.mock.calls.map(([, init]) => init?.method)).toEqual([
          "GET",
          "POST",
          "GET",
        ]);
        expect(
          new Headers(send.mock.calls[2][1]?.headers).get("Authorization"),
        ).toBe("Bearer renewed");
        old.resolve(patch(row("19")));
        next.resolve(reply(row("15")));
        expect(
          memoryRegistrations.get(registry, "host-1")?.accepted
            .registrationRevision,
        ).toBe("7");
      } finally {
        vi.useRealTimers();
      }
    });

    it("spends one fresh demand on the maximum still-authorized hint after superseded checks", async () => {
      const { send, list } = setup();
      const a = Promise.withResolvers<Response>();
      const b = Promise.withResolvers<Response>();
      const latestReply = Promise.withResolvers<Response>();
      send
        .mockReturnValueOnce(a.promise)
        .mockReturnValueOnce(b.promise)
        .mockReturnValueOnce(latestReply.promise)
        .mockRejectedValueOnce(new TypeError("offline"))
        .mockResolvedValueOnce(unchanged());
      await list();
      const old = list();
      const middle = list();
      const latest = list();
      a.resolve(patch(row("19")));
      expect(await old).toEqual({ kind: "discarded" });
      b.resolve(patch(row("7")));
      expect(await middle).toEqual({ kind: "discarded" });
      // A failed refresh casts no membership vote. Only the highest hint
      // can make the next ordinary demand bypass the retained base.
      latestReply.reject(new TypeError("interrupted"));
      expect((await latest).kind).toBe("failed");
      expect((await list()).kind).toBe("failed");
      expect(send.mock.calls[4][1]?.method).toBe("GET");
      expect(decision(await list(), "host-1").kind).toBe("present");
      expect(send.mock.calls.map(([, init]) => init?.method)).toEqual([
        "GET",
        "POST",
        "POST",
        "POST",
        "GET",
        "POST",
      ]);
    });
    it("returns to the retained base after one contradictory corrective GET", async () => {
      const { send, list } = setup();
      const conflict = { ...row("7"), publicKey: staticKeyHex("different") };
      send
        .mockResolvedValueOnce(patch(conflict))
        .mockResolvedValueOnce(reply(conflict))
        .mockResolvedValueOnce(unchanged());
      await list();
      expect(decision(await list(), "host-1")).toMatchObject({
        kind: "withheld",
        reason: "conflict",
      });
      expect(decision(await list(), "host-1")).toMatchObject({
        kind: "withheld",
        reason: "conflict",
      });
      expect(decision(await list(), "host-1").kind).toBe("present");
      expect(send.mock.calls.map(([, init]) => init?.method)).toEqual([
        "GET",
        "POST",
        "GET",
        "POST",
      ]);
    });
  });

  it.each(["failure first", "excluded first"])(
    "keeps observations excluded after a failed reservation, %s",
    async (order) => {
      const { authority, info } = reader();
      const population = { ...authority, coverage: "coherent" as const };
      const read = () =>
        fetchRegisteredHostsViaHttp(AUTHN, "jwt", {
          authority: population,
          current: () => true,
          caller: {},
          info,
        });
      const early = Promise.withResolvers<Response>();
      const check = Promise.withResolvers<Response>();
      const overlapping = Promise.withResolvers<Response>();
      const y = { ...row("11"), hostId: "other" };
      const given = {
        ...row("7"),
        owner: { kind: "team", id: "team", name: "Team" } as const,
      };
      vi.stubGlobal(
        "fetch",
        vi
          .fn<typeof fetch>()
          .mockResolvedValueOnce(reply(row("7")))
          .mockReturnValueOnce(early.promise)
          .mockResolvedValueOnce(reply(y))
          .mockReturnValueOnce(check.promise)
          .mockReturnValueOnce(overlapping.promise)
          .mockResolvedValueOnce(reply(given, y)),
      );
      const original = decision(await read(), "host-1");
      if (original.kind !== "present") throw new Error("expected admission");
      const old = read();
      await read();
      const reserved = read();
      const excluded = read();
      if (order === "failure first") {
        check.reject(new TypeError("offline"));
        expect((await reserved).kind).toBe("failed");
      }
      overlapping.resolve(reply(given, y));
      const other = await excluded;
      expect(decision(other, "host-1")).toMatchObject({
        kind: "withheld",
        reason: "excluded",
      });
      expect(decision(other, "other")).toMatchObject({
        kind: "present",
        row: { registrationRevision: "11" },
      });
      if (order === "excluded first") {
        check.reject(new TypeError("offline"));
        expect((await reserved).kind).toBe("failed");
      }
      expect(original.access()).toBe(true);
      expect(original.status()).toBe("stale");
      const confirmed = decision(await read(), "host-1");
      early.resolve(reply(row("19")));
      expect(decision(await old, "host-1")).toMatchObject({
        kind: "withheld",
        reason: "excluded",
      });
      expect(original.access()).toBe(false);
      expect(confirmed).toMatchObject({
        kind: "present",
        row: { owner: given.owner },
      });
      expect(decision(other, "host-1")).toMatchObject({
        kind: "withheld",
        reason: "excluded",
      });
      expect(
        memoryRegistrations.get(registry, "host-1")?.accepted
          .registrationRevision,
      ).toBe("7");
    },
  );

  it("keeps an admitted owner when a delayed competing owner is below the floor", async () => {
    const { authority, info } = reader();
    const input = { authority, info, current: () => true };
    const old = Promise.withResolvers<Response>();
    vi.stubGlobal(
      "fetch",
      vi
        .fn<typeof fetch>()
        .mockReturnValueOnce(old.promise)
        .mockResolvedValueOnce(reply(row("15"))),
    );
    const earlier = fetchRegisteredHostsViaHttp(AUTHN, "jwt", {
      ...input,
      caller: {},
    });
    const now = decision(
      await fetchRegisteredHostsViaHttp(AUTHN, "jwt", input),
      "host-1",
    );
    old.resolve(
      reply({ ...row("7"), owner: { kind: "team", id: "t", name: "Team" } }),
    );
    expect(decision(await earlier, "host-1")).toMatchObject({
      kind: "withheld",
      reason: "stale",
    });
    if (now.kind !== "present") throw new Error("expected admission");
    expect(now.status()).toBe("current");
  });

  it("settles the current save before deciding whether a late hint needs a check", async () => {
    const { list } = reader();
    const waiting = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    const earlier = Promise.withResolvers<Response>();
    const send = vi
      .fn<typeof fetch>()
      .mockReturnValueOnce(earlier.promise)
      .mockResolvedValueOnce(reply(row("15")));
    vi.stubGlobal("fetch", send);
    const settle = memoryRegistrations.settle.bind(memoryRegistrations);
    const writer = vi
      .spyOn(memoryRegistrations, "settle")
      .mockImplementationOnce(async (...args) => {
        waiting.resolve();
        await release.promise;
        return settle(...args);
      });
    try {
      const old = list();
      const current = list();
      await waiting.promise;
      earlier.resolve(reply(row("15")));
      expect(await old).toEqual({ kind: "discarded" });
      release.resolve();
      expect(decision(await current, "host-1").kind).toBe("present");
      expect(send).toHaveBeenCalledTimes(2);
    } finally {
      release.resolve();
      writer.mockRestore();
    }
  });

  it("discards a stored hint when its per-host authority was lost before dispatch", async () => {
    const { authority, info } = reader();
    const live = { current: () => true, bearer: () => "jwt", changed: vi.fn() };
    const earlier = Promise.withResolvers<Response>();
    const current = Promise.withResolvers<Response>();
    const send = vi
      .fn<typeof fetch>()
      .mockReturnValueOnce(earlier.promise)
      .mockReturnValueOnce(current.promise);
    vi.stubGlobal("fetch", send);
    let first = true;
    let valid = true;
    const source = {
      ...authority,
      captureAccess() {
        const wasFirst = first;
        first = false;
        return () => !wasFirst || valid;
      },
    };
    const list = () =>
      fetchRegisteredHostsViaHttp(AUTHN, "jwt", {
        authority: source,
        info,
        current: () => true,
        live,
      });
    const old = list();
    const latest = list();
    earlier.resolve(reply(row("19")));
    await old;
    valid = false;
    current.resolve(reply(row("11")));
    expect(decision(await latest, "host-1").kind).toBe("present");
    expect(send).toHaveBeenCalledTimes(2);
  });

  it("continues the population's own dispatched check when the foreground action ends", async () => {
    const { authority, info } = reader();
    let interested = true;
    const correcting = Promise.withResolvers<Response>();
    const send = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(reply(row("7")))
      .mockResolvedValueOnce(
        reply({ ...row("7"), publicKey: staticKeyHex("other") }),
      )
      .mockReturnValueOnce(correcting.promise);
    vi.stubGlobal("fetch", send);
    const views: DirectoryView[] = [];
    const list = () =>
      fetchRegisteredHostsViaHttp(AUTHN, "jwt", {
        authority,
        info,
        current: () => interested,
        live: {
          current: () => true,
          bearer: () => "jwt",
          changed: (v) => {
            views.push(v);
          },
        },
      });
    await list();
    const conflict = await list();
    expect(send).toHaveBeenCalledTimes(3);
    interested = false;
    correcting.resolve(reply(row("15")));
    await vi.waitFor(() =>
      expect(views.at(-1)?.lookup("host-1")).toMatchObject({
        kind: "present",
        row: row("15"),
      }),
    );
    expect(decision(conflict, "host-1")).toMatchObject({
      kind: "withheld",
      reason: "conflict",
    });
  });

  it("does not let a disposed action publish a corrective result", async () => {
    const { authority, info } = reader();
    let interested = true;
    const held = Promise.withResolvers<Response>();
    const send = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(reply(row("7")))
      .mockReturnValueOnce(held.promise);
    vi.stubGlobal("fetch", send);
    const list = () =>
      fetchRegisteredHostsViaHttp(AUTHN, "jwt", {
        authority,
        info,
        current: () => interested,
      });
    await list();
    const old = list();
    interested = false;
    held.resolve(reply(row("19")));
    expect(await old).toEqual({ kind: "discarded" });
    expect(
      memoryRegistrations.get(registry, "host-1")?.accepted
        .registrationRevision,
    ).toBe("7");
    expect(info).not.toHaveBeenCalled();
  });

  it("withholds a stale settlement beside the same writer's independent success", async () => {
    const { authority, info } = reader();
    const first = Promise.withResolvers<void>();
    const blocked = Promise.withResolvers<void>();
    const settle = memoryRegistrations.settle.bind(memoryRegistrations);
    const writer = vi
      .spyOn(memoryRegistrations, "settle")
      .mockImplementationOnce(async (...args) => {
        first.resolve();
        await blocked.promise;
        return settle(...args);
      });
    const y = { ...row("11"), hostId: "other" };
    const responses = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(reply(row("11"), y))
      .mockResolvedValueOnce(reply(row("15")));
    vi.stubGlobal("fetch", responses);
    try {
      const delayed = fetchRegisteredHostsViaHttp(AUTHN, "jwt", {
        authority,
        current: () => true,
        info,
      });
      await first.promise;
      await reader().list();
      blocked.resolve();
      const result = await delayed;
      expect(decision(result, "host-1")).toMatchObject({
        kind: "withheld",
        reason: "stale",
      });
      expect(decision(result, "other")).toMatchObject({
        kind: "present",
        row: y,
      });
    } finally {
      blocked.resolve();
      writer.mockRestore();
    }
  });

  it("distinguishes regression from unknown combined coverage", async () => {
    const { list } = reader();
    vi.stubGlobal(
      "fetch",
      vi
        .fn<typeof fetch>()
        .mockResolvedValueOnce(reply(row("19")))
        .mockResolvedValueOnce(reply(row("15")))
        .mockResolvedValueOnce(reply()),
    );
    await list();
    expect(decision(await list(), "host-1")).toMatchObject({
      kind: "withheld",
      reason: "stale",
    });
    expect(decision(await list(), "host-1")).toMatchObject({
      kind: "withheld",
      reason: "unknown",
    });
  });

  it.each(["first", "second"])(
    "needs no extra GET for identical overlapping first sightings (%s response first)",
    async (first) => {
      const { list, info } = reader();
      const earlier = Promise.withResolvers<Response>();
      const later = Promise.withResolvers<Response>();
      const send = vi
        .fn<typeof fetch>()
        .mockReturnValueOnce(earlier.promise)
        .mockReturnValueOnce(later.promise);
      vi.stubGlobal("fetch", send);
      const old = list();
      const current = list();
      if (first === "first") {
        earlier.resolve(reply(row("15")));
        await old;
      }
      later.resolve(reply(row("15")));
      expect(decision(await current, "host-1")).toMatchObject({
        kind: "present",
        row: { registrationRevision: "15" },
      });
      if (first === "second") earlier.resolve(reply(row("15")));
      expect(await old).toEqual({ kind: "discarded" });
      expect(send).toHaveBeenCalledTimes(2);
      expect(info).not.toHaveBeenCalled();
    },
  );

  it("retires the transport, keeping the original login on renewal", async () => {
    const { authority, info } = reader();
    const first = new AbortController();
    const second = new AbortController();
    let credential = { bearer: "first", signal: first.signal };
    const previous = Promise.withResolvers<Response>();
    const send = vi
      .fn<typeof fetch>()
      .mockReturnValueOnce(previous.promise)
      .mockResolvedValueOnce(reply(row("15")));
    vi.stubGlobal("fetch", send);
    const pending = fetchRegisteredHostsViaHttp(AUTHN, "first", {
      authority,
      info,
      current: () => true,
      credential: () => credential,
    });
    credential = { bearer: "second", signal: second.signal };
    first.abort();
    const answer = await pending;
    previous.resolve(reply(row("19")));
    expect(send).toHaveBeenCalledTimes(2);
    expect(send.mock.calls[0][1]?.signal?.aborted).toBe(true);
    expect(
      new Headers(send.mock.calls[1][1]?.headers).get("Authorization"),
    ).toBe("Bearer second");
    expect(decision(answer, "host-1")).toMatchObject({
      kind: "present",
      row: { registrationRevision: "15" },
    });
    expect(
      memoryRegistrations.get(registry, "host-1")?.accepted
        .registrationRevision,
    ).toBe("15");
  });
  it("keeps the legacy pin local to its registry and fences it at zero before callbacks", async () => {
    const { authority, info } = reader();
    const input = { authority, current: () => true, info };
    const legacy = { ...row("0"), registrationRevision: undefined };
    const initial = { ...legacy, pqPublicKey: null };
    const send = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(reply(initial))
      .mockResolvedValueOnce(reply(legacy))
      .mockResolvedValueOnce(reply(legacy))
      .mockResolvedValueOnce(
        reply({ ...legacy, publicKey: staticKeyHex("unexpected") }),
      )
      .mockResolvedValueOnce(reply(row("0")));
    vi.stubGlobal("fetch", send);
    const first = decision(
      await fetchRegisteredHostsViaHttp(AUTHN, "jwt", input),
      "host-1",
    );
    const keyed = decision(
      await fetchRegisteredHostsViaHttp(AUTHN, "jwt", input),
      "host-1",
    );
    const other = decision(
      await fetchRegisteredHostsViaHttp(AUTHN + "/secondary", "jwt", input),
      "host-1",
    );
    if (
      first.kind !== "present" ||
      keyed.kind !== "present" ||
      other.kind !== "present"
    )
      throw new Error("missing legacy admission");
    expect(first.status()).toBe("first-k");
    expect(memoryRegistrations.get(registry, "host-1")).toBeNull();
    expect(
      decision(
        await fetchRegisteredHostsViaHttp(AUTHN, "jwt", input),
        "host-1",
      ),
    ).toMatchObject({ kind: "withheld", reason: "conflict" });
    const changed = vi.fn(() => [keyed.status(), other.status()]);
    const numbered = await fetchRegisteredHostsViaHttp(AUTHN, "jwt", {
      ...input,
      live: { current: () => true, bearer: () => "jwt", changed },
    });
    expect(decision(numbered, "host-1")).toMatchObject({
      kind: "present",
      row: { registrationRevision: "0" },
    });
    expect(changed.mock.results[0].value).toEqual(["stale", "current"]);
    expect(info).not.toHaveBeenCalled();
  });

  it.each(["correction", "overlap"])(
    "reserves unseen negative coverage across both completion orders (%s first)",
    async (first) => {
      const { authority, info } = reader();
      const personal = { ...authority, coverage: "coherent" as const };
      const active = { authority: personal, info, current: () => true };
      const ordinary = Promise.withResolvers<Response>();
      const correction = Promise.withResolvers<Response>();
      const overlap = Promise.withResolvers<Response>();
      const y = { ...row("7"), hostId: "y" };
      const send = vi
        .fn<typeof fetch>()
        .mockResolvedValueOnce(reply(row("7"), y))
        .mockReturnValueOnce(ordinary.promise)
        .mockResolvedValueOnce(reply(y))
        .mockReturnValueOnce(correction.promise)
        .mockReturnValueOnce(overlap.promise);
      vi.stubGlobal("fetch", send);
      const list = (caller: object) =>
        fetchRegisteredHostsViaHttp(AUTHN, "jwt", { ...active, caller });
      const seed = await list({});
      const a = list({});
      const b = await list({});
      expect(decision(b, "host-1")).toMatchObject({ kind: "withheld" });
      expect(decision(seed, "host-1").kind).toBe("withheld");
      const c = list({});
      const d = list({});
      if (first === "correction") {
        correction.resolve(reply(row("15"), y));
        await c;
      }
      overlap.resolve(reply(row("19"), { ...row("19"), hostId: "unseen" }, y));
      const answer = await d;
      expect(decision(answer, "host-1")).toMatchObject({
        kind: "withheld",
        reason: "excluded",
      });
      expect(decision(answer, "unseen")).toMatchObject({
        kind: "withheld",
        reason: "excluded",
      });
      expect(decision(answer, "y").kind).toBe("present");
      if (first === "overlap") {
        expect(
          memoryRegistrations.get(registry, "host-1")?.accepted
            .registrationRevision,
        ).toBe("7");
        correction.resolve(reply(row("15"), y));
      }
      const resolved = await c;
      ordinary.resolve(reply(row("23"), y));
      await a;
      expect(decision(resolved, "host-1")).toMatchObject({
        kind: "present",
        row: { registrationRevision: "15" },
      });
      expect(decision(answer, "host-1").kind).toBe("withheld");
      expect(decision(resolved, "unseen").kind).toBe("absent");
      expect(memoryRegistrations.get(registry, "unseen")).toBeNull();
      expect(info.mock.calls).toEqual([
        ["[host-key-pin] accepted changed key host=host-1"],
      ]);
      expect(send).toHaveBeenCalledTimes(5);
    },
  );
  it("coalesces an unmet 23 known before a corrective dispatch", async () => {
    const { list, info } = reader();
    const old = Promise.withResolvers<Response>();
    const check = Promise.withResolvers<Response>();
    const send = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(reply(row("7")))
      .mockReturnValueOnce(old.promise)
      .mockResolvedValueOnce(
        reply({ ...row("7"), publicKey: staticKeyHex("conflict") }),
      )
      .mockReturnValueOnce(check.promise)
      .mockResolvedValueOnce(reply(row("23")));
    vi.stubGlobal("fetch", send);
    await list();
    const previous = list();
    const conflict = list();
    old.resolve(reply(row("23")));
    expect(await previous).toEqual({ kind: "discarded" });
    expect(decision(await conflict, "host-1")).toMatchObject({
      kind: "withheld",
      reason: "conflict",
    });
    expect(send).toHaveBeenCalledTimes(4);

    check.resolve(reply(row("15")));
    await vi.waitFor(() =>
      expect(
        memoryRegistrations.get(registry, "host-1")?.accepted
          .registrationRevision,
      ).toBe("15"),
    );

    expect(send).toHaveBeenCalledTimes(4);
    expect(info.mock.calls).toEqual([
      ["[host-key-pin] accepted changed key host=host-1"],
    ]);
    expect(decision(await list(), "host-1")).toMatchObject({
      kind: "present",
      row: { registrationRevision: "23" },
    });
    expect(send).toHaveBeenCalledTimes(5);
  });

  it("rechecks a neighbour's original access when a correction fails", async () => {
    const { list, access } = reader();
    const neighbour = { ...row("3"), hostId: "neighbour" };
    const check = Promise.withResolvers<Response>();
    vi.stubGlobal(
      "fetch",
      vi
        .fn<typeof fetch>()
        .mockResolvedValueOnce(reply(row("7"), neighbour))
        .mockResolvedValueOnce(
          reply({ ...row("7"), publicKey: staticKeyHex("other") }, neighbour),
        )
        .mockReturnValueOnce(check.promise),
    );
    await list();
    const result = await list();
    expect(decision(result, "neighbour").kind).toBe("present");
    access.mockImplementation((id) => id !== neighbour.hostId);
    check.reject(new TypeError("offline"));
    await vi.waitFor(() =>
      expect(decision(result, "neighbour").kind).toBe("withdrawn"),
    );
  });

  it.each(["check", "independent"])(
    "keeps an independent answer separate from the one active correction (%s first)",
    async (first) => {
      const { list } = reader();
      const check = Promise.withResolvers<Response>();
      const newer = Promise.withResolvers<Response>();
      const send = vi
        .fn<typeof fetch>()
        .mockResolvedValueOnce(reply(row("7")))
        .mockResolvedValueOnce(
          reply({ ...row("7"), publicKey: staticKeyHex("other") }),
        )
        .mockReturnValueOnce(check.promise)
        .mockReturnValueOnce(newer.promise);
      vi.stubGlobal("fetch", send);
      await list();
      expect(decision(await list(), "host-1")).toMatchObject({
        kind: "withheld",
        reason: "conflict",
      });
      const independent = list();
      if (first === "check") {
        check.resolve(reply(row("19")));
        await vi.waitFor(() =>
          expect(
            memoryRegistrations.get(registry, "host-1")?.accepted
              .registrationRevision,
          ).toBe("19"),
        );
      }
      newer.resolve(reply(row("10")));
      const result = await independent;
      expect(decision(result, "host-1").kind).toBe(
        first === "check" ? "withheld" : "present",
      );
      if (first === "independent") check.resolve(reply(row("19")));
      await vi.waitFor(() =>
        expect(
          memoryRegistrations.get(registry, "host-1")?.accepted
            .registrationRevision,
        ).toBe("19"),
      );
      expect(send).toHaveBeenCalledTimes(4);
    },
  );

  it("reports a deadline as a network error without discarding the read", async () => {
    vi.useFakeTimers();
    try {
      stubHangingFetch();
      const pending = reader().list();
      await vi.advanceTimersByTimeAsync(10_000);
      expect(await pending).toEqual({ kind: "failed", cause: "timeout" });
    } finally {
      vi.useRealTimers();
    }
  });

  it("logs a saved replacement once even if superseded before update returns", async () => {
    const { list, current, info } = reader();
    vi.stubGlobal(
      "fetch",
      vi
        .fn<typeof fetch>()
        .mockResolvedValueOnce(reply(row("7")))
        .mockImplementation(async () => reply(row("10"))),
    );
    await list();
    const settle = memoryRegistrations.settle.bind(memoryRegistrations);
    const save = vi
      .spyOn(memoryRegistrations, "settle")
      .mockImplementationOnce(async (...args) => {
        const receipts = await settle(...args);
        current.mockReturnValue(false);
        return receipts;
      });
    try {
      await list();
      current.mockReturnValue(true);
      await list();
      expect(
        memoryRegistrations.get(registry, "host-1")?.accepted
          .registrationRevision,
      ).toBe("10");
      expect(info.mock.calls).toEqual([
        ["[host-key-pin] accepted changed key host=host-1"],
      ]);
    } finally {
      save.mockRestore();
    }
  });
});

type DirectoryView = Extract<DirectoryResult, { kind: "complete" | "partial" }>;
type Scenario = (typeof hostRegistrationOrderingCases)[number];
type Step = Scenario["steps"][number];
type Row = Extract<Step, { op: "read" }>["rows"][number];
function directoryRow(row: Row): HostListItem {
  const { id, revision, s, k, owner } = row;
  const key =
    s === "invalid" ? "invalid" : staticKeyHex(s === "S1-alt" ? "S1" : s);
  return {
    ...onlineItem(),
    hostId: id,
    displayName: revision ?? "legacy",
    publicKey: s === "S1-alt" ? key.toUpperCase() : key,
    ...(owner === "claim-only"
      ? {}
      : {
          owner:
            owner === "team"
              ? { kind: "team" as const, id: "team-1", name: "one" }
              : { kind: "user" as const, id: "user-1" },
        }),
    ...(k === undefined
      ? {}
      : { pqPublicKey: k === null || k === "invalid" ? k : pqKeyWire(k) }),
    ...(revision === undefined ? {} : { registrationRevision: revision }),
  };
}

// Exercise the reader up to its writer boundary. Disk bytes, restart and
// the local half of a twin are checked by the desktop and directory suites.
const readerCases = hostRegistrationOrderingCases.filter(
  ({ steps }) =>
    !steps.some(
      (step) =>
        (step.op === "answer" && step.pause === "sync") ||
        (step.op === "read" && step.save && step.expect?.x !== "present"),
    ),
);
describe("shared directory ordering through HTTP and the real registration store", () => {
  it.each(readerCases)("$name", async ({ name, steps }) => {
    const registry = hostRegistryUrl(AUTHN);
    const coherent = !steps.some(
      (step) => step.op === "read" && step.coverage === "unknown",
    );
    const shared = steps.some(
      (step) => step.op === "issue" && step.population === "shared",
    );
    const info = vi.fn();
    const controllers = { A: new AbortController(), B: new AbortController() };
    const handles = { A: {}, B: {} };
    const source = (controller: AbortController) => ({
      userId: "user-1",
      signal: controller.signal,
      canAccess: () => true,
      ...(coherent ? { coverage: "coherent" as const } : {}),
    });
    const sources = { A: source(controllers.A), B: source(controllers.B) };
    if (shared) sources.B = sources.A;
    const last = new Map<string, DirectoryResult>();
    const live = new Map<string, DirectoryView>();
    const paused = new Map<string, PromiseWithResolvers<void>>();
    const settle = memoryRegistrations.settle.bind(memoryRegistrations);
    const writer = vi.spyOn(memoryRegistrations, "settle");
    const get = memoryRegistrations.get.bind(memoryRegistrations);
    let pending: RegistrationHistory["pending"] = null;
    const history = vi
      .spyOn(memoryRegistrations, "get")
      .mockImplementation((url, id) => {
        const stored = get(url, id);
        return pending && url === registry && id === "X" && stored
          ? { accepted: stored.accepted, pending }
          : stored;
      });
    let attached: Extract<HostLookup, { kind: "present" }> | undefined;
    const active = new Map<
      string,
      {
        caller: "A" | "B";
        answer: PromiseWithResolvers<Response>;
        result: Promise<DirectoryResult>;
      }
    >();
    const checks: PromiseWithResolvers<Response>[] = [];
    // A live notification runs inside the correction. Dispatch the next
    // demand only after the reader has released its reservation.
    const checked = Promise.withResolvers<DirectoryResult>();
    const finish = DirectoryIssue.prototype.finish;
    let published: DirectoryView | undefined;
    const settlement = vi
      .spyOn(DirectoryIssue.prototype, "finish")
      .mockImplementation(function (this: DirectoryIssue) {
        const next = finish.call(this);
        if (this.corrective && published) checked.resolve(published);
        return next;
      });
    let manual: PromiseWithResolvers<Response> | undefined;
    let correcting = false;
    const send = vi.fn<typeof fetch>((_url, init) => {
      if (manual) {
        const pending = manual;
        manual = undefined;
        return pending.promise;
      }
      expect(init?.method).toBe("GET");
      const answer = Promise.withResolvers<Response>();
      checks.push(answer);
      correcting = true;
      return answer.promise;
    });
    vi.stubGlobal("fetch", send);
    let listener: Extract<Step, { op: "first-listener" }> | undefined;
    let nested: Promise<DirectoryResult> | undefined;
    const second: string[] = [];
    let previousOwner: string | undefined;
    let ownerChanges = 0;
    let removals = 0;
    let sweeps = 0;
    let observedAbsence = 0;
    let held: Extract<HostLookup, { kind: "present" }> | undefined;
    let credential = "jwt";
    const conditional = new ListCheckReader({ bytes: 65536, count: 2 });
    const readBase = vi.spyOn(conditional, "read");
    let freshDue = false;
    function issue(
      caller: "A" | "B",
      budgetMs: number | undefined,
      reserved: boolean,
    ) {
      const authority = sources[caller];
      const answer = Promise.withResolvers<Response>();
      manual = answer;
      const current = () => !authority.signal.aborted;
      const changed = (view: DirectoryView) => {
        live.set(caller, view);
        const x = view.lookup("X");
        if (x.kind === "absent") observedAbsence++;
        if (x.kind === "present") {
          if (held && held.status() === "stale") sweeps++;
          held = x;
          const owner = x.row.owner?.kind;
          if (previousOwner && owner !== previousOwner) ownerChanges++;
          previousOwner = owner;
        }
        if (correcting) {
          published = view;
          correcting = false;
        }
        if (listener) {
          const event = listener;
          listener = undefined;
          if (event.action === "withdraw-and-regrant") {
            controllers.A.abort();
            controllers.A = new AbortController();
            sources.A = source(controllers.A);
            const next = issue("A", undefined, false);
            next.answer.resolve(replyRows(event.nested));
            nested = next.result;
          } else conditional.clear();
        }
        const slot = view.lookup("X");
        if (slot.kind === "present" && slot.row.registrationRevision)
          second.push(slot.row.registrationRevision);
      };
      const before = readBase.mock.calls.length;
      const result = fetchRegisteredHostsViaHttp(AUTHN, credential, {
        authority,
        caller: reserved ? {} : handles[caller],
        info,
        current,
        budgetMs,
        check: {
          reader: conditional,
          authority: [caller, credential === "jwt" ? 1 : 2],
          current,
          fallback: vi.fn(),
        },
        ...(!shared || caller === "A"
          ? { live: { current, bearer: () => credential, changed } }
          : {}),
      });
      if (freshDue) {
        expect(readBase.mock.calls.length).toBe(before);
        expect(send.mock.calls.at(-1)?.[1]?.method).toBe("GET");
        freshDue = false;
      }
      return { caller, answer, result };
    }
    function replyRows(rows: readonly Row[]) {
      return jsonResponse(200, { hosts: rows.map(directoryRow) });
    }
    const timed = steps.some(
      (step) => step.op === "fail" && step.cause === "timeout",
    );
    if (timed) vi.useFakeTimers();
    try {
      for (const step of steps) {
        let caller: "A" | "B" = "caller" in step ? step.caller : "A";
        let result: DirectoryResult | undefined;
        if (step.op === "issue")
          active.set(
            step.request,
            issue(step.caller, step.budgetMs, !!step.reserve),
          );
        else if (step.op === "check") {
          const answer = checks[0];
          expect(answer).toBeDefined();
          active.set(step.request, { caller, answer, result: checked.promise });
        } else if (step.op === "attach") {
          attached = held;
        } else if (step.op === "read") {
          if (step.save === "fail")
            writer.mockImplementationOnce(async (...args) => {
              const receipts = new Map(await settle(...args));
              if (receipts.get("X")?.kind === "accepted")
                receipts.set("X", { kind: "dirty" });
              return receipts;
            });
          if (step.expect?.diskK) writer.mockClear();
          const operation = issue(caller, undefined, false);
          operation.answer.resolve(
            step.malformedEnvelope
              ? jsonResponse(200, { hosts: false })
              : replyRows(step.rows),
          );
          result = await operation.result;
          if (nested) await nested;
        } else if (
          step.op === "answer" ||
          step.op === "fail" ||
          step.op === "settle"
        ) {
          const op = active.get(step.request);
          if (!op) throw new Error("unissued request");
          caller = op.caller;
          if (step.op === "answer" && step.pause) {
            const entered = Promise.withResolvers<void>();
            const release = Promise.withResolvers<void>();
            paused.set(step.request, release);
            writer.mockImplementationOnce(async (...args) => {
              const value = args[1][0]?.value;
              if (
                step.pause === "before-rename" &&
                value?.registrationRevision !== undefined
              )
                pending = {
                  ...value,
                  registrationRevision: value.registrationRevision,
                };
              args[4]?.(new Map());
              entered.resolve();
              await release.promise;
              const receipts = await settle(...args);
              if (receipts.get("X")?.kind === "accepted") pending = null;
              return receipts;
            });
            op.answer.resolve(replyRows(step.rows));
            await Promise.race([entered.promise, op.result]);
            expect(live.get(caller)?.lookup("X")).toMatchObject({
              kind: "withheld",
              reason: "pending",
            });
            if (step.pause === "before-rename")
              expect(held?.status()).toBe("stale");
          } else {
            if (step.op === "settle") {
              const release = paused.get(step.request);
              if (!release) throw new Error("unpaused request");
              release.resolve();
              paused.delete(step.request);
            } else if (step.op === "answer")
              op.answer.resolve(replyRows(step.rows));
            else if (step.cause === "network")
              op.answer.reject(new TypeError("offline"));
            else await vi.advanceTimersByTimeAsync(1000);
            result = await op.result;
          }
        } else if (step.op === "withdraw") controllers[caller].abort();
        else if (step.op === "regrant-identical") {
          controllers[caller] = new AbortController();
          sources[caller] = source(controllers[caller]);
          last.delete(caller);
        } else if (step.op === "renew") credential = "renewed";
        else if (step.op === "first-listener") listener = step;
        if (result && "lookup" in result) {
          const previous = last.get(caller);
          for (const id of ["X", "Y"])
            if (
              previous &&
              "lookup" in previous &&
              Array.from(previous.ids).includes(id) &&
              result.lookup(id).kind === "absent"
            )
              removals++;
          last.set(caller, result);
        }
        const expected = step.expect;
        if (!expected) continue;
        const facts = memoryRegistrations.get(registry, "X");
        if ("n" in expected)
          expect(facts?.accepted.registrationRevision ?? null).toBe(expected.n);
        if ("m" in expected)
          expect(
            (facts?.pending ?? facts?.accepted)?.registrationRevision ?? null,
          ).toBe(expected.m);
        if (expected.attachedSurvives)
          expect(attached?.status()).toBe("first-k");
        // An identical retry must actually reach the writer with the key.
        if (expected.diskK)
          expect(writer.mock.calls[0]?.[1][0]?.value).toMatchObject({
            registrationRevision: expected.diskN,
            pqPublicKey: pqKeyWire(expected.diskK),
          });
        if (expected.accepted) {
          const accepted = directoryRow(expected.accepted);
          expect(facts?.accepted).toEqual({
            registrationRevision: accepted.registrationRevision,
            publicKey: accepted.publicKey,
            pqPublicKey: accepted.pqPublicKey,
          });
        }
        if (expected.info !== undefined)
          expect(info.mock.calls).toEqual(
            Array.from({ length: expected.info }, () => [
              "[host-key-pin] accepted changed key host=X",
            ]),
          );
        if (expected.corrections !== undefined)
          expect(checks).toHaveLength(expected.corrections);
        if (expected.sweeps !== undefined) expect(sweeps).toBe(expected.sweeps);
        if (expected.absenceSamples !== undefined)
          expect(observedAbsence).toBe(expected.absenceSamples);
        if (expected.ownerChanges !== undefined)
          expect(ownerChanges).toBe(expected.ownerChanges);
        if (expected.removals !== undefined)
          expect(removals).toBe(expected.removals);
        if (expected.secondListener)
          expect(second).toEqual(expected.secondListener);
        if (expected.outcome)
          expect(result?.kind).toBe(
            expected.outcome === "discarded" ? "discarded" : "failed",
          );
        if (expected.outcome === "timeout")
          expect(result).toEqual({ kind: "failed", cause: "timeout" });
        if (expected.freshRequired) freshDue = true;
        if (expected.freshRequired === false) expect(freshDue).toBe(false);
        if (expected.nextDial === "blocked")
          expect(facts?.pending).toBeTruthy();
        if (expected.nextDial === "hybrid")
          expect(
            (facts?.accepted ?? memoryRegistrations.legacy(registry, "X"))
              ?.pqPublicKey,
          ).toBeTruthy();
        // The strict HTTP envelope rejects a malformed revision before
        // even a valid neighbour can reach the per-row comparison.
        if (name.startsWith("invalid revision ") && expected.y) {
          expect(result?.kind).toBe("failed");
          expect(memoryRegistrations.get(registry, "Y")).toBeNull();
          continue;
        }
        const view =
          step.op === "cache-replay" && !shared
            ? live.get(caller)
            : last.get(caller);
        if (
          expected.x ||
          expected.y ||
          expected.complete !== undefined ||
          expected.displayX !== undefined
        ) {
          if (!view || !("lookup" in view)) {
            expect(expected.x).toBeUndefined();
            expect(expected.displayX).toBeNull();
            continue;
          }
          if (expected.complete !== undefined)
            expect(view.kind === "complete" && view.enumerate() !== null).toBe(
              expected.complete,
            );
          for (const [id, value] of [
            ["X", expected.x],
            ["Y", expected.y],
          ] as const) {
            if (!value) continue;
            const slot = view.lookup(id);
            if (id === "Y" && expected.yRevision !== undefined)
              expect(slot).toMatchObject({
                kind: value,
                row: { registrationRevision: expected.yRevision },
              });
            else if (
              value === "present" ||
              value === "absent" ||
              value === "withdrawn" ||
              value === "withheld"
            )
              expect(slot.kind).toBe(value);
            else
              expect(slot).toMatchObject({
                kind: "withheld",
                reason: value === "unknown-coverage" ? "unknown" : value,
              });
          }
          const slot = view.lookup("X");
          if (expected.displayX !== undefined)
            expect(
              slot.kind === "present"
                ? slot.row.displayName
                : slot.kind === "withheld"
                  ? (slot.display?.displayName ?? null)
                  : null,
            ).toBe(expected.displayX);
        }
      }
      expect(freshDue).toBe(false);
    } finally {
      controllers.A.abort();
      controllers.B.abort();
      for (const release of paused.values()) release.resolve();
      history.mockRestore();
      writer.mockRestore();
      settlement.mockRestore();
      readBase.mockRestore();
      if (timed) vi.useRealTimers();
    }
  });
});

type ScheduleEvent = (typeof hostDirectoryRuleCases)[number]["events"][number];
type Observation = Extract<ScheduleEvent, { op: "inspect" }>["expect"];
type Admission = Extract<HostLookup, { kind: "present" }>;
type ObservedDisplay = Extract<HostLookup, { kind: "withheld" }>["display"];
type Delivery = {
  result: DirectoryResult;
  handles: Map<string, Admission>;
  yDisplay: ObservedDisplay;
};

function displayOf(slot: HostLookup): ObservedDisplay {
  if (slot.kind === "withheld") return slot.display;
  if (slot.kind !== "present") return undefined;
  const { displayName, owner } = slot.row;
  return { displayName, owner, observedAt: slot.observedAt };
}

describe.each([false, true])(
  "per-host evidence through HTTP (swapped IDs %s)",
  (swap) => {
    it.each(hostDirectoryRuleCases)("$name", async ({ events }) => {
      const registry = hostRegistryUrl(AUTHN);
      const [x, y] = swap ? ["Y", "X"] : ["X", "Y"];
      const controller = new AbortController();
      const authority = {
        userId: "user-1",
        signal: controller.signal,
        canAccess: () => true,
        coverage: "coherent" as const,
      };
      const inventory = {};
      const info = vi.fn();
      const reader = new ListCheckReader({ bytes: 65536, count: 2 });
      const current = () => !controller.signal.aborted;
      const views = new Map<string, Delivery>();
      const saved = new Map<string, Delivery>();
      const receipts = new Map<string, Delivery>();
      const bodies = new Map<string, HostListItem[]>();
      const times = new Map<string, number>();
      const calls = new Map<
        string,
        {
          response: PromiseWithResolvers<Response>;
          init: RequestInit | undefined;
        }
      >();
      const results = new Map<string, Promise<DirectoryResult>>();
      const completed = new Set<string>();
      const checked = Promise.withResolvers<void>();
      const finish = DirectoryIssue.prototype.finish;
      const release = vi
        .spyOn(DirectoryIssue.prototype, "finish")
        .mockImplementation(function (this: DirectoryIssue) {
          const demand = finish.call(this);
          if (this.corrective) checked.resolve();
          return demand;
        });
      let pending: string | undefined;
      let corrections = 0;
      let last: DirectoryView | undefined;
      const owners = new Map<string, string>();
      let ownerChanges = 0;
      let xTransitions = 0;
      const absences = new Map([
        [x, new Set<HostLookup>()],
        [y, new Set<HostLookup>()],
      ]);
      const y11 = new Set<Admission["status"]>();
      let reenter: Extract<ScheduleEvent, { op: "reenter" }> | undefined;
      let nested: Promise<DirectoryResult> | undefined;
      let publishing = "";
      let publication: Observation | undefined;
      const errors: unknown[] = [];
      const stop = observeHostRegistrations((store, service, ids) => {
        if (
          service === registry &&
          store === memoryRegistrations &&
          publishing !== "seed" &&
          ids.includes(x)
        )
          xTransitions++;
      });
      vi.useFakeTimers();
      const send = vi.fn<typeof fetch>((_, init) => {
        if (!pending) corrections++;
        const response = Promise.withResolvers<Response>();
        calls.set(pending ?? "C", { response, init });
        return response.promise;
      });
      vi.stubGlobal("fetch", send);

      // A callback and a saved cache can expose the same lookup object.
      // Keep each observation's values independently of that live guard.
      function capture(result: DirectoryResult): Delivery {
        const handles = new Map<string, Admission>();
        let yDisplay: ObservedDisplay;
        if ("lookup" in result) {
          for (const id of [x, y]) {
            const slot = result.lookup(id);
            if (slot.kind === "present") handles.set(id, slot);
            if (id === y) yDisplay = structuredClone(displayOf(slot));
          }
        }
        return { result, handles, yDisplay };
      }
      function sample(view: DirectoryView) {
        for (const id of [x, y]) {
          const slot = view.lookup(id);
          if (slot.kind === "absent") absences.get(id)?.add(slot);
          if (slot.kind !== "present") continue;
          if (id === y && slot.row.registrationRevision === "11")
            y11.add(slot.status);
          const owner = slot.row.owner?.kind;
          if (owner) {
            if (owners.has(id) && owners.get(id) !== owner) ownerChanges++;
            owners.set(id, owner);
          }
        }
      }
      function verify(
        delivery: Delivery | undefined,
        want: Observation,
        context: string,
      ) {
        if (!delivery) throw new Error("Missing delivery for " + context);
        const { result, handles, yDisplay } = delivery;
        if (want.outcome) {
          expect(result.kind, context).toBe(want.outcome);
          return;
        }
        if (!("lookup" in result)) throw new Error(context + " " + result.kind);
        const a = result.lookup(x);
        const b = result.lookup(y);
        if (want.yDisplayUnchanged)
          expect(displayOf(b), context + " retained Y display").toStrictEqual(
            yDisplay,
          );
        for (const [id, slot, kind, from, access, usable] of [
          [x, a, want.x, want.xFrom, want.xAccess, want.xCurrent],
          [y, b, want.y, want.yFrom, want.yAccess, want.yCurrent],
        ] as const) {
          const original = handles.get(id);
          if (access !== undefined)
            expect(original?.access(), context + " access " + id).toBe(access);
          if (usable !== undefined)
            expect(original?.status(), context + " status " + id).toBe(
              usable ? "current" : "stale",
            );
          if (kind === "unusable")
            expect(["withheld", "withdrawn"], context).toContain(slot.kind);
          else if (
            kind === "unknown-coverage" ||
            kind === "excluded" ||
            kind === "disputed"
          ) {
            expect(slot, context).toMatchObject({
              kind: "withheld",
              reason: kind === "unknown-coverage" ? "unknown" : kind,
            });
            if (kind === "excluded")
              expect(slot, context).not.toHaveProperty("display");
          } else if (kind === "withdrawn") {
            expect(slot, context).toStrictEqual({ kind: "withdrawn" });
          } else if (kind) expect(slot.kind, context + " " + id).toBe(kind);
          if (from) {
            const source = bodies.get(from)?.find((row) => row.hostId === id);
            expect(displayOf(slot), context).toMatchObject({
              displayName: from,
              observedAt: times.get(from),
              owner: source?.owner,
            });
          }
        }
        if (want.yRevision)
          expect(b, context).toMatchObject({
            kind: "present",
            row: { registrationRevision: want.yRevision },
          });
        if (want.owner)
          expect(a, context).toMatchObject({
            kind: "present",
            row: { owner: { kind: want.owner === "team" ? "team" : "user" } },
          });
        const fleet = result.kind === "complete" ? result.enumerate() : null;
        if (want.complete !== undefined)
          expect(fleet !== null, context).toBe(want.complete);
        if (want.enumerateFrom)
          expect(fleet, context).toEqual(bodies.get(want.enumerateFrom));
        const stored = memoryRegistrations.get(registry, x);
        if (want.m)
          expect(
            (stored?.pending ?? stored?.accepted)?.registrationRevision,
            context,
          ).toBe(want.m);
        if (want.n)
          expect(stored?.accepted?.registrationRevision, context).toBe(want.n);
        if (want.yFloor) {
          const other = memoryRegistrations.get(registry, y);
          expect(
            (other?.pending ?? other?.accepted)?.registrationRevision,
            context,
          ).toBe(want.yFloor);
        }
        if (want.info !== undefined)
          expect(info, context).toHaveBeenCalledTimes(want.info);
        if (want.ownerChanges !== undefined)
          expect(ownerChanges, context).toBe(want.ownerChanges);
        if (want.xTransitions !== undefined)
          expect(xTransitions, context).toBe(want.xTransitions);
        if (want.absenceSamples)
          expect(
            { X: absences.get(x)?.size, Y: absences.get(y)?.size },
            context,
          ).toEqual(want.absenceSamples);
        if (want.y11Samples !== undefined)
          expect(y11.size, context).toBe(want.y11Samples);
        if (want.corrections !== undefined)
          expect(corrections, context).toBe(want.corrections);
        if (want.calls !== undefined)
          expect(send, context).toHaveBeenCalledTimes(want.calls);
        if (want.pending)
          expect(completed.has(want.pending), context).toBe(false);
        if (want.failure)
          expect(receipts.get(want.failure)?.result.kind, context).toBe(
            "failed",
          );
      }
      function changed(view: DirectoryView) {
        const id = publishing;
        const published = capture(view);
        sample(view);
        views.set(id, published);
        last = view;
        try {
          if (publication) verify(published, publication, "inside " + id);
          if (reenter) {
            const event = reenter;
            reenter = undefined;
            verify(receipts.get(event.prior), event.fenced, "prior handles");
            verify(published, event.before, "before nested dispatch");
            nested = issue({
              op: "issue",
              demand: "inventory",
              request: event.request,
            });
            respond(event.request, event.rows);
            verify(published, event.after, "after nested dispatch");
            verify(published, event.nextListener, "next listener");
          }
        } catch (error) {
          errors.push(error);
        }
      }
      function issue(event: Extract<ScheduleEvent, { op: "issue" }>) {
        pending = event.request;
        const action = event.demand === "action";
        const result = fetchRegisteredHostsViaHttp(AUTHN, "jwt", {
          authority,
          caller: action ? {} : inventory,
          info,
          current,
          budgetMs: event.budgetMs,
          ...(event.request === "seed" || event.method
            ? {
                check: {
                  reader,
                  authority: ["fixture", 1],
                  current,
                  fallback: vi.fn(),
                },
              }
            : {}),
          ...(!action
            ? { live: { current, bearer: () => "jwt", changed } }
            : {}),
        });
        pending = undefined;
        return result.then((answer) => {
          completed.add(event.request);
          return answer;
        });
      }
      function digest(id: string) {
        return listAnswerDigest(
          "hosts",
          { include: "sandboxState,owner,pqKey,registrationRevision" },
          { hosts: bodies.get(id) },
        );
      }
      function respond(id: string, rows: readonly Row[]) {
        publishing = id;
        vi.setSystemTime(Date.now() + 1);
        times.set(id, Date.now());
        const hosts = rows.map((row) => ({
          ...directoryRow(row),
          hostId: row.id === "X" ? x : y,
          displayName: id,
        }));
        bodies.set(id, hosts);
        const call = calls.get(id);
        const response =
          call?.init?.method === "POST"
            ? jsonResponse(200, {
                kind: "patch",
                rev: 1,
                base: digest("seed"),
                digest: digest(id),
                order: hosts,
              })
            : jsonResponse(200, { hosts });
        if (id === "seed") response.headers.set(LIST_CHECK_HEADER, "hosts/1");
        call?.response.resolve(response);
      }
      try {
        for (const event of events) {
          switch (event.op) {
            case "issue": {
              if (event.demand !== "check")
                results.set(event.request, issue(event));
              const call = calls.get(event.request);
              expect(call, event.request).toBeDefined();
              if (event.method)
                expect(call?.init?.method, event.request).toBe(event.method);
              if (call?.init?.method === "POST") {
                // This client opts into checks per request and retains only seed.
                if (!event.base)
                  throw new Error("Unexpected check for " + event.request);
                const body: unknown = JSON.parse(String(call?.init?.body));
                expect(body).toMatchObject({
                  check: { base: digest(event.base) },
                });
              }
              break;
            }
            case "answer": {
              publication = event.publication;
              respond(event.request, event.rows);
              const result = results.get(event.request);
              if (result) {
                const delivered = capture(await result);
                receipts.set(event.request, delivered);
                if (errors.length) throw errors[0];
                if (event.publication)
                  expect(views.has(event.request), event.request).toBe(true);
                if (event.expect)
                  verify(delivered, event.expect, "answer " + event.request);
              } else await checked.promise;
              if (last) saved.set(event.request, capture(last));
              if (nested) await nested;
              publication = undefined;
              break;
            }
            case "fail":
            case "expire": {
              const failure = new TypeError("offline");
              if (event.op === "expire") {
                await vi.advanceTimersByTimeAsync(event.deadlineMs - 1);
                expect(completed.has(event.request)).toBe(false);
                await vi.advanceTimersByTimeAsync(1);
              } else calls.get(event.request)?.response.reject(failure);
              const result = results.get(event.request);
              if (!result) await checked.promise;
              else {
                const answer = await result;
                receipts.set(event.request, capture(answer));
                if (event.outcome === "timeout")
                  expect(answer).toEqual({ kind: "failed", cause: "timeout" });
                else {
                  if (answer.kind !== "failed")
                    throw new Error(
                      event.request + " failure became " + answer.kind,
                    );
                  expect(answer.cause).toMatchObject({ kind: "network-error" });
                }
              }
              expect(send).toHaveBeenCalledTimes(event.calls);
              break;
            }
            case "inspect": {
              const delivery =
                event.source === "cache"
                  ? last && capture(last)
                  : event.source === "callback"
                    ? views.get(event.request)
                    : event.source === "saved-cache"
                      ? saved.get(event.request)
                      : receipts.get(event.request);
              if (event.source === "cache" && last) sample(last);
              verify(
                delivery,
                event.expect,
                event.source + ("request" in event ? " " + event.request : ""),
              );
              break;
            }
            case "withdraw": {
              controller.abort();
              for (const id of event.discard ?? [])
                expect(await results.get(id)).toEqual({ kind: "discarded" });
              expect(send).toHaveBeenCalledTimes(event.calls);
              break;
            }
            case "reenter":
              reenter = event;
              break;
          }
        }
        expect(errors).toEqual([]);
        expect(corrections).toBe(
          events.filter((e) => e.op === "issue" && e.demand === "check").length,
        );
      } finally {
        controller.abort();
        stop();
        release.mockRestore();
        vi.useRealTimers();
      }
    });
  },
);
describe("conditional registry transport", () => {
  async function against(response: Response, recovery: Response | void) {
    const seed = jsonResponse(200, envelope());
    seed.headers.set(LIST_CHECK_HEADER, "hosts/1");
    const send = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(seed)
      .mockResolvedValueOnce(response)
      .mockResolvedValueOnce(recovery ?? jsonResponse(200, { hosts: [] }));
    vi.stubGlobal("fetch", send);
    const check = {
      reader: new ListCheckReader({ bytes: 8192, count: 2 }),
      authority: ["person", 1],
      current: () => true,
      fallback: vi.fn(),
    };
    const read = () =>
      fetchRegisteredHostsUnpinned(
        AUTHN + "/prefix",
        "token",
        "desktop-fleet:timer",
        check,
      );
    expect((await read()).candidate?.commit()).toBe(true);
    const result = await read();
    result.candidate?.discard();
    expect(send.mock.calls[1][0]).toBe(
      AUTHN + "/prefix/api/v3/hosts/list-check",
    );
    return { send, result, read, fallback: check.fallback };
  }

  it.each([401, 403])(
    "keeps sign-in HTTP %i as an ordinary denial",
    async (status) => {
      const { send, result, fallback } = await against(
        jsonResponse(status, {}),
      );
      expect(result).toStrictEqual({ kind: "unauthorized", status });
      expect(send).toHaveBeenCalledTimes(2);
      expect(fallback).not.toHaveBeenCalled();
    },
  );

  it("reuses the same deadline for one fresh GET after an unsupported revision", async () => {
    const { send, result, fallback } = await against(
      jsonResponse(400, { code: LIST_CHECK_UNSUPPORTED }),
    );
    expect(result).toMatchObject({ kind: "ok", response: { hosts: [] } });
    expect(fallback).toHaveBeenCalledExactlyOnceWith("unsupported");
    expect(send.mock.calls.map(([, init]) => init?.method)).toEqual([
      "GET",
      "POST",
      "GET",
    ]);
    const recovery = send.mock.calls[2][1];
    expect(recovery?.signal).toBe(send.mock.calls[1][1]?.signal);
    expect(
      new Headers(recovery?.headers).get(LIST_READ_HEADER)?.split(";")[0],
    ).toBe("desktop-fleet:retry");
  });

  it("returns the recovery GET denial and drops the unsupported check hint", async () => {
    const { send, result, read, fallback } = await against(
      jsonResponse(404, {}),
      jsonResponse(403, {}),
    );
    expect(result).toStrictEqual({ kind: "unauthorized", status: 403 });
    expect(fallback).toHaveBeenCalledExactlyOnceWith("unsupported");
    expect(send.mock.calls.map(([, init]) => init?.method)).toEqual([
      "GET",
      "POST",
      "GET",
    ]);

    send.mockResolvedValueOnce(jsonResponse(200, envelope()));
    const next = await read();
    next.candidate?.discard();
    expect(next.kind).toBe("ok");
    expect(send.mock.calls.slice(3).map(([, init]) => init?.method)).toEqual([
      "GET",
    ]);
  });

  it("does not spend recovery after an interrupted body", async () => {
    const response = new Response(
      new ReadableStream({
        start(controller) {
          controller.error(new Error("interrupted"));
        },
      }),
    );
    const { send, result, fallback } = await against(response);
    expect(result).toStrictEqual({ kind: "network-error" });
    expect(send).toHaveBeenCalledTimes(2);
    expect(fallback).not.toHaveBeenCalled();
  });
});

describe("fetchRegisteredHostsViaHttp", () => {
  it("GETs /api/v3/hosts with the user bearer and returns the parsed envelope", async () => {
    const fetchMock = vi.fn<typeof fetch>(async () =>
      jsonResponse(200, envelope()),
    );
    vi.stubGlobal("fetch", fetchMock);

    const result = await fetchRegisteredHostsViaHttp(AUTHN, "jwt-abc");

    expect(result.kind).toBe("ok");
    if (result.kind === "ok") {
      expect(result.response.hosts).toHaveLength(1);
      expect(result.response.hosts[0].hostId).toBe("host-1");
    }
    const [url, init] = fetchMock.mock.calls[0];
    const requested = new URL(String(url));
    expect(requested.origin + requested.pathname).toBe(
      "https://authn.example.test/api/v3/hosts",
    );
    // `sandboxState` for the sandbox rows, `owner` for the team grouping.
    expect(requested.searchParams.get("include")?.split(",")).toEqual(
      expect.arrayContaining(["sandboxState", "owner", "pqKey"]),
    );
    expect(init?.method).toBe("GET");
    expect((init?.headers as Record<string, string>).Authorization).toBe(
      "Bearer jwt-abc",
    );
  });

  it("control: keeps registrationRevision opt-in for an older unscoped caller", async () => {
    const fetchMock = vi.fn<typeof fetch>(async () =>
      jsonResponse(200, envelope()),
    );
    vi.stubGlobal("fetch", fetchMock);

    await fetchRegisteredHostsViaHttp(AUTHN, "jwt-abc");

    const [url] = fetchMock.mock.calls[0];
    expect(
      new URL(String(url)).searchParams.get("include")?.split(","),
    ).not.toContain("registrationRevision");
  });

  it("parses the ordered GET projection and carries its exact revision into the dial entry", async () => {
    const owner = { kind: "team", id: "team-1", name: "Team" } as const;
    const row = {
      ...onlineItem(),
      publicKey: staticKeyHex("ordered-projection"),
      pqPublicKey: null,
      owner,
      kind: "sandbox" as const,
      registrationRevision: "9223372036854775807",
    };
    const fetchMock = vi.fn<typeof fetch>(async () =>
      jsonResponse(200, { hosts: [row] }),
    );
    vi.stubGlobal("fetch", fetchMock);
    const authority = {
      userId: "viewer-1",
      signal: new AbortController().signal,
      canAccess: () => true,
    };
    const result = await fetchRegisteredHostsViaHttp(AUTHN, "jwt-abc", {
      authority,
      current: () => true,
      info: vi.fn(),
    });

    const slot = decision(result, "host-1");
    if (slot.kind !== "present") throw new Error("expected the projected host");
    const host = slot.row;
    const [url] = fetchMock.mock.calls[0];
    expect(
      new URL(String(url)).searchParams.get("include")?.split(","),
    ).toContain("registrationRevision");
    expect(host).toMatchObject({
      owner,
      kind: "sandbox",
      registrationRevision: "9223372036854775807",
    });
    expect(
      hostListItemToDirectoryEntry(host, "wss://relay.test"),
    ).toMatchObject({
      registrationRevision: "9223372036854775807",
      publicKey: staticKeyHex("ordered-projection"),
    });
  });

  it("aborts the raw request signal and discards a response after authority withdrawal", async () => {
    const authorityController = new AbortController();
    const authority = {
      userId: "user-1",
      signal: authorityController.signal,
      canAccess: () => true,
    };
    let resolveFetch: ((response: Response) => void) | undefined;
    let resolveRequestSignal:
      | ((signal: AbortSignal | null) => void)
      | undefined;
    const observedSignal = new Promise<AbortSignal | null>((resolve) => {
      resolveRequestSignal = resolve;
    });
    const sent = new Promise<void>((resolve) => {
      vi.stubGlobal(
        "fetch",
        vi.fn<typeof fetch>(
          (_input, init) =>
            new Promise<Response>((resolveResponse) => {
              resolveRequestSignal?.(init?.signal ?? null);
              resolveFetch = resolveResponse;
              resolve();
            }),
        ),
      );
    });
    const pending = fetchRegisteredHostsViaHttp(AUTHN, "jwt-abc", {
      authority,
      current: () => true,
      info: vi.fn(),
    });
    await sent;
    authorityController.abort();
    resolveFetch?.(
      jsonResponse(200, {
        hosts: [
          {
            ...onlineItem(),
            owner: { kind: "user", id: "user-1" },
            registrationRevision: "7",
          },
        ],
      }),
    );

    await expect(pending).resolves.toMatchObject({
      kind: "discarded",
    });
    expect((await observedSignal)?.aborted).toBe(true);
    expect(
      memoryRegistrations.get(
        "https://authn.example.test/api/v3/hosts",
        "host-1",
      ),
    ).toBeNull();
  });

  it("coalesces one clean GET after an equal-revision contradiction and preserves its neighbour", async () => {
    const owner = { kind: "user", id: "user-1" } as const;
    const authority = {
      userId: owner.id,
      signal: new AbortController().signal,
      canAccess: () => true,
    };
    const info = vi.fn();
    const read = {
      authority,
      current: () => true,
      info,
      live: { current: () => true, bearer: () => "jwt-abc", changed: vi.fn() },
    };
    const original = {
      ...onlineItem(),
      owner,
      publicKey: staticKeyHex("reconcile-old"),
      registrationRevision: "7",
      pqPublicKey: pqKeyWire("reconcile-old"),
    };
    const neighbour = {
      ...onlineItem(),
      hostId: "neighbour",
      owner,
      publicKey: staticKeyHex("reconcile-neighbour"),
      registrationRevision: "0",
      pqPublicKey: null,
    };
    const conflict = {
      ...original,
      publicKey: staticKeyHex("reconcile-conflict"),
    };
    const current = {
      ...original,
      registrationRevision: "8",
      publicKey: staticKeyHex("reconcile-current"),
    };
    const calls = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        jsonResponse(200, { hosts: [original, neighbour] }),
      )
      .mockResolvedValueOnce(
        jsonResponse(200, { hosts: [conflict, neighbour] }),
      )
      .mockResolvedValueOnce(
        jsonResponse(200, { hosts: [current, neighbour] }),
      );
    vi.stubGlobal("fetch", calls);
    const seed = await fetchRegisteredHostsViaHttp(AUTHN, "jwt-abc", read);
    expect(decision(seed, "host-1").kind).toBe("present");
    const result = await fetchRegisteredHostsViaHttp(AUTHN, "jwt-abc", read);
    expect(decision(result, "host-1")).toMatchObject({
      kind: "withheld",
      reason: "conflict",
    });
    expect(decision(result, "neighbour").kind).toBe("present");
    await vi.waitFor(() => expect(info).toHaveBeenCalledOnce());
    expect(calls).toHaveBeenCalledTimes(3);
    expect(calls.mock.calls.slice(1).map(([, init]) => init?.method)).toEqual([
      "GET",
      "GET",
    ]);
    expect(
      memoryRegistrations.get(
        "https://authn.example.test/api/v3/hosts",
        "neighbour",
      )?.accepted.registrationRevision,
    ).toBe("0");
    expect(info.mock.calls).toEqual([
      ["[host-key-pin] accepted changed key host=host-1"],
    ]);
  });

  it("coalesces one current GET when a superseded higher observation arrives late", async () => {
    const owner = { kind: "user", id: "user-1" } as const;
    const authority = {
      userId: owner.id,
      signal: new AbortController().signal,
      canAccess: () => true,
    };
    const info = vi.fn();
    const read = {
      authority,
      current: () => true,
      info,
      live: { current: () => true, bearer: () => "jwt-abc", changed: vi.fn() },
    };
    const seed = {
      ...onlineItem(),
      publicKey: staticKeyHex("late-seed"),
      pqPublicKey: pqKeyWire("late-seed"),
      owner,
      registrationRevision: "7",
    };
    const winner = {
      ...seed,
      publicKey: staticKeyHex("late-winner"),
      pqPublicKey: pqKeyWire("late-winner"),
      registrationRevision: "10",
    };
    const neighbour = {
      ...onlineItem(),
      hostId: "neighbour",
      publicKey: staticKeyHex("late-neighbour"),
      pqPublicKey: null,
      owner,
      registrationRevision: "0",
    };
    const higherButSuperseded = {
      ...seed,
      publicKey: staticKeyHex("late-suspect"),
      pqPublicKey: pqKeyWire("late-suspect"),
      registrationRevision: "19",
    };
    let resolveOld: ((response: Response) => void) | undefined;
    let oldDispatched: (() => void) | undefined;
    const oldStarted = new Promise<void>((resolve) => {
      oldDispatched = resolve;
    });
    const send = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(jsonResponse(200, { hosts: [seed, neighbour] }))
      .mockImplementationOnce(
        () =>
          new Promise<Response>((resolve) => {
            resolveOld = resolve;
            oldDispatched?.();
          }),
      )
      .mockResolvedValueOnce(jsonResponse(200, { hosts: [winner, neighbour] }))
      .mockResolvedValueOnce(jsonResponse(200, { hosts: [winner, neighbour] }));
    vi.stubGlobal("fetch", send);
    await fetchRegisteredHostsViaHttp(AUTHN, "jwt-abc", read);
    const old = fetchRegisteredHostsViaHttp(AUTHN, "jwt-abc", read);
    await oldStarted;
    const delivered = vi.fn();
    const pendingLatest = fetchRegisteredHostsViaHttp(AUTHN, "jwt-abc", read);
    void pendingLatest.then(delivered);
    try {
      await vi.waitFor(() => expect(delivered).toHaveBeenCalledOnce());
      expect(send).toHaveBeenCalledTimes(3);
    } finally {
      resolveOld?.(
        jsonResponse(200, { hosts: [higherButSuperseded, neighbour] }),
      );
    }

    await expect(old).resolves.toMatchObject({
      kind: "discarded",
    });
    const latest = await pendingLatest;
    expect(decision(latest, "host-1")).toMatchObject({
      kind: "present",
      row: { registrationRevision: "10" },
    });
    expect(decision(latest, "neighbour").kind).toBe("present");
    expect(send).toHaveBeenCalledTimes(4);
    expect(
      memoryRegistrations.get(
        "https://authn.example.test/api/v3/hosts",
        "host-1",
      ),
    ).toMatchObject({
      accepted: {
        registrationRevision: "10",
        publicKey: staticKeyHex("late-winner"),
        pqPublicKey: pqKeyWire("late-winner"),
      },
      pending: null,
    });
    expect(info.mock.calls).toEqual([
      ["[host-key-pin] accepted changed key host=host-1"],
    ]);
  });

  it("sends caller and reason in the registry header without putting them in the URL", async () => {
    const fetchMock = vi.fn<typeof fetch>(async () =>
      jsonResponse(200, envelope()),
    );
    vi.stubGlobal("fetch", fetchMock);

    await fetchRegisteredHostsViaHttp(AUTHN, "jwt-abc");
    await fetchRegisteredHostsUnpinned(AUTHN, "jwt-abc", "desktop-fleet:timer");

    const [url, init] = fetchMock.mock.calls[1];
    expect(new URL(String(url)).searchParams.has("caller")).toBe(false);
    expect(new Headers(init?.headers).get(LIST_READ_HEADER)).toBe(
      "desktop-fleet:timer",
    );
  });

  it("accounts for offline carriers on the next local line without another send", async () => {
    vi.useFakeTimers();
    const log = vi.fn();
    const close = listVolume.start("phone", "2.0.1", () => false, log);
    try {
      const offline = vi
        .fn<typeof fetch>()
        .mockRejectedValue(new Error("offline"));
      vi.stubGlobal("fetch", offline);
      vi.advanceTimersByTime(120000);
      await fetchRegisteredHostsUnpinned(AUTHN, "jwt-abc", "phone-fleet:timer");
      await fetchRegisteredHostsUnpinned(AUTHN, "jwt-abc", "phone-fleet:timer");
      vi.advanceTimersByTime(60000);
      expect(log).toHaveBeenLastCalledWith(
        expect.objectContaining({ transport: { count: 1, ms: 120000 } }),
      );
      vi.advanceTimersByTime(60000);
      expect(log.mock.lastCall?.[0]).not.toHaveProperty("transport");
      expect(offline).toHaveBeenCalledTimes(2);
    } finally {
      close();
      vi.useRealTimers();
    }
  });

  it("logs locally and attempts delivery once even when the carrier is refused", async () => {
    vi.useFakeTimers();
    const log = vi.fn();
    let active = false;
    const close = listVolume.start("desktop", "2.0.1", () => active, log);
    try {
      const send = vi.fn<typeof fetch>(async () =>
        jsonResponse(200, envelope()),
      );
      vi.stubGlobal("fetch", send);
      await fetchRegisteredHostsViaHttp(AUTHN, "jwt-abc");
      active = true;
      vi.advanceTimersByTime(120000);
      expect(send).toHaveBeenCalledTimes(1);
      expect(log).toHaveBeenLastCalledWith({
        activeMs: 60000,
        idleMs: 0,
        observations: [
          { list: "hosts", accepted: 0, fallbacks: 0, ageMs: 120000 },
        ],
      });
      send.mockResolvedValueOnce(jsonResponse(401, {}));
      expect(
        await fetchRegisteredHostsUnpinned(
          AUTHN,
          "jwt-abc",
          "desktop-fleet:timer",
        ),
      ).toMatchObject({ kind: "unauthorized" });
      await fetchRegisteredHostsUnpinned(
        AUTHN,
        "jwt-abc",
        "desktop-fleet:timer",
      );
      const headers = send.mock.calls.map(([, init]) =>
        new Headers(init?.headers).get(LIST_READ_HEADER),
      );
      expect(headers.slice(1)).toEqual([
        expect.stringMatching(
          /^desktop-fleet:timer;desktop;2\.0\.1;active;60000;60000;@\d{13}\.\d+;hosts\/1\/0\/120000$/u,
        ),
        "desktop-fleet:timer;desktop;2.0.1;active;0;0",
      ]);
    } finally {
      close();
      vi.useRealTimers();
    }
  });

  it("reads a row with no pqPublicKey as no key, and carries a returned one through", async () => {
    const base = envelope().hosts[0];
    vi.stubGlobal(
      "fetch",
      vi.fn<typeof fetch>(async () =>
        jsonResponse(200, {
          hosts: [
            base,
            {
              ...base,
              hostId: "host-2",
              pqPublicKey: pqKeyWire("remote-fetcher-2"),
            },
            { ...base, hostId: "host-3", pqPublicKey: null },
          ],
        }),
      ),
    );

    const result = await fetchRegisteredHostsViaHttp(AUTHN, "jwt-abc");

    if (result.kind !== "ok") throw new Error("expected an ok result");
    const keys = result.response.hosts.map((h) => h.pqPublicKey ?? null);
    expect(keys).toEqual([null, pqKeyWire("remote-fetcher-2"), null]);
  });

  it("hostListItemToDirectoryEntry carries a row's K to the directory entry, and no K as null, changing nothing else", () => {
    const row = onlineItem();
    const keyed = hostListItemToDirectoryEntry(
      { ...row, pqPublicKey: pqKeyWire("remote-fetcher-entry") },
      "wss://relay.test/attach",
    );
    const plain = hostListItemToDirectoryEntry(row, "wss://relay.test/attach");

    expect(keyed.pqPublicKey).toBe(pqKeyWire("remote-fetcher-entry"));
    expect(plain.pqPublicKey).toBeNull();
    expect({ ...keyed, pqPublicKey: null }).toEqual(plain);
  });

  it("maps 401 to unauthorized (never destructive)", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn<typeof fetch>(async () => jsonResponse(401, {})),
    );
    expect((await fetchRegisteredHostsViaHttp(AUTHN, "x")).kind).toBe(
      "unauthorized",
    );
  });

  it("maps a 5xx to network-error", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn<typeof fetch>(async () => jsonResponse(503, {})),
    );
    expect((await fetchRegisteredHostsViaHttp(AUTHN, "x")).kind).toBe(
      "network-error",
    );
  });

  it("cancels the body of a non-2xx answer it does not read", async () => {
    const cancelled = vi.fn<() => void>();
    const cancelRan = new Promise<void>((resolve) => {
      cancelled.mockImplementation(resolve);
    });
    vi.stubGlobal(
      "fetch",
      vi.fn<typeof fetch>(
        async () =>
          new Response(new ReadableStream({ cancel: cancelled }), {
            status: 500,
          }),
      ),
    );

    await expect(fetchRegisteredHostsViaHttp(AUTHN, "x")).resolves.toEqual({
      kind: "network-error",
    });
    await cancelRan;

    expect(cancelled).toHaveBeenCalledTimes(1);
  });

  it("maps a thrown fetch (transport/timeout) to network-error", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn<typeof fetch>(async () => {
        throw new Error("boom");
      }),
    );
    expect((await fetchRegisteredHostsViaHttp(AUTHN, "x")).kind).toBe(
      "network-error",
    );
  });

  it("fails closed on a contract-violating 2xx body", async () => {
    const bad = {
      hosts: [
        {
          ...onlineItem(),
          status: { ...onlineItem().status, connectivity: "nope" },
        },
      ],
    };
    vi.stubGlobal(
      "fetch",
      vi.fn<typeof fetch>(async () => jsonResponse(200, bad)),
    );
    expect((await fetchRegisteredHostsViaHttp(AUTHN, "x")).kind).toBe(
      "network-error",
    );
  });
});

describe("fetchRegisteredHostsViaHttp on a WebView without AbortSignal.timeout or AbortSignal.any (iOS 15.5)", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    removeNativeAbortHelpers();
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it("still makes the request and returns the parsed envelope", async () => {
    const fetchMock = vi.fn<typeof fetch>(async () =>
      jsonResponse(200, envelope()),
    );
    vi.stubGlobal("fetch", fetchMock);

    const result = await fetchRegisteredHostsViaHttp(AUTHN, "jwt-abc");

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(result.kind).toBe("ok");
  });

  it("aborts a list that never answers once its 10 s timeout passes, and resolves to network-error", async () => {
    const fetchMock = stubHangingFetch();

    const pending = fetchRegisteredHostsViaHttp(AUTHN, "jwt-abc");
    const signal = signalOfLastFetch(fetchMock);
    await vi.advanceTimersByTimeAsync(9_999);
    expect(signal.aborted).toBe(false);

    await vi.advanceTimersByTimeAsync(1);

    expect(signal.aborted).toBe(true);
    expect(await pending).toEqual({ kind: "network-error" });
  });
});

const RELAY_BASE_URL = "wss://relay.example.test/attach";

describe("hostListItemToDirectoryEntry", () => {
  it("enriches a remote entry with the status DTO, connectable via the shared relay endpoint (S2/T14)", () => {
    const entry = hostListItemToDirectoryEntry(onlineItem(), RELAY_BASE_URL);
    expect(entry.kind).toBe("remote");
    expect(entry.websocketUrl).toBe(RELAY_BASE_URL);
    expect(entry.transportDialability).toBe("dialable");
    expect(entry.version).toBe("1.4.2");
    expect(entry.label).toBe("prod-devbox");
    expect(entry.remoteStatus.connectivity).toBe("connectable");
  });

  it("reads not-dialable when the host is not connectable", () => {
    const item: HostListItem = {
      ...onlineItem(),
      status: { ...onlineItem().status, connectivity: "offline" },
    };
    const entry = hostListItemToDirectoryEntry(item, RELAY_BASE_URL);
    expect(entry.transportDialability).toBe("not-dialable");
    // `websocketUrl` is the relay's fixed attach endpoint, carried through
    // regardless of dialability — production rejects this entry as
    // unconnectable via `hostUnavailability`, not via the URL.
    expect(entry.websocketUrl).toBe(RELAY_BASE_URL);
  });

  it("reads not-dialable for unknown connectivity", () => {
    const item: HostListItem = {
      ...onlineItem(),
      status: { ...onlineItem().status, connectivity: "unknown" },
    };
    expect(
      hostListItemToDirectoryEntry(item, RELAY_BASE_URL).transportDialability,
    ).toBe("not-dialable");
  });

  it("reads not-dialable for the retired local-only connectivity", () => {
    // `local-only` stays in the frozen wire enum but no server emits it. It
    // carries no liveness evidence, so it must never read as a live host.
    const item: HostListItem = {
      ...onlineItem(),
      status: { ...onlineItem().status, connectivity: "local-only" },
    };
    expect(
      hostListItemToDirectoryEntry(item, RELAY_BASE_URL).transportDialability,
    ).toBe("not-dialable");
  });

  it("falls back to the hostId when the host has no display name", () => {
    const item: HostListItem = { ...onlineItem(), displayName: null };
    expect(hostListItemToDirectoryEntry(item, RELAY_BASE_URL).label).toBe(
      "host-1",
    );
  });

  it("projects a sandbox row's frozen flag folded with its state: a terminal row never reads frozen", () => {
    // The registry keeps a destroyed row's last `sandboxFrozen`.
    const sandboxItem = (
      sandboxState: HostListItem["sandboxState"],
    ): HostListItem => ({
      ...onlineItem(),
      kind: "sandbox",
      sandboxState,
      sandboxFrozen: true,
      profile: "agent",
    });

    expect(
      hostListItemToDirectoryEntry(sandboxItem("destroyed"), RELAY_BASE_URL)
        .sandbox?.frozen,
    ).toBe(false);
    expect(
      hostListItemToDirectoryEntry(sandboxItem("suspended"), RELAY_BASE_URL)
        .sandbox?.frozen,
    ).toBe(true);
  });
});

describe("hostListItemToDirectoryEntry - owner", () => {
  const sandboxItem = (owner: HostOwnerPrincipal | undefined): HostListItem => {
    const base: HostListItem = {
      ...onlineItem(),
      kind: "sandbox",
      sandboxState: "awake",
      sandboxFrozen: false,
      profile: "agent",
    };
    return owner === undefined ? base : { ...base, owner };
  };

  it("is the team's name for a sandbox a team owns", () => {
    const entry = hostListItemToDirectoryEntry(
      sandboxItem({ kind: "team", id: "team-a", name: "Alpha" }),
      RELAY_BASE_URL,
    );
    expect(entry.sandbox?.ownerTeamName).toBe("Alpha");
  });

  it("is null for a sandbox the user owns", () => {
    const entry = hostListItemToDirectoryEntry(
      sandboxItem({ kind: "user", id: "user-1" }),
      RELAY_BASE_URL,
    );
    expect(entry.sandbox?.ownerTeamName).toBeNull();
  });

  it("is null for a row the registry sent without an owner", () => {
    const entry = hostListItemToDirectoryEntry(
      sandboxItem(undefined),
      RELAY_BASE_URL,
    );
    expect(entry.sandbox?.ownerTeamName).toBeNull();
  });

  it("has no sandbox facts to carry it on a personal row, whatever its owner says", () => {
    const entry = hostListItemToDirectoryEntry(
      { ...onlineItem(), owner: { kind: "team", id: "team-a", name: "Alpha" } },
      RELAY_BASE_URL,
    );
    expect(entry.sandbox).toBeNull();
  });

  it("retains the owner principal on physical hosts and normalizes an absent owner", () => {
    const teamEntry = hostListItemToDirectoryEntry(
      {
        ...onlineItem(),
        owner: { kind: "team", id: "team-a", name: "Alpha" },
      },
      RELAY_BASE_URL,
    );
    const personalEntry = hostListItemToDirectoryEntry(
      {
        ...onlineItem(),
        owner: { kind: "user", id: "user-1" },
      },
      RELAY_BASE_URL,
    );
    const legacyEntry = hostListItemToDirectoryEntry(
      onlineItem(),
      RELAY_BASE_URL,
    );

    expect(teamEntry).toMatchObject({
      owner: { kind: "team", id: "team-a", name: "Alpha" },
      sandbox: null,
    });
    expect(personalEntry).toMatchObject({
      owner: { kind: "user", id: "user-1" },
      sandbox: null,
    });
    expect(legacyEntry).toMatchObject({ owner: null, sandbox: null });
  });
});

describe("isSandboxHostDirectoryEntry", () => {
  it("is true for a remote entry carrying sandbox facts", () => {
    const entry = hostListItemToDirectoryEntry(
      {
        ...onlineItem(),
        kind: "sandbox",
        sandboxState: "awake",
        sandboxFrozen: false,
        profile: "agent",
      },
      RELAY_BASE_URL,
    );
    expect(isSandboxHostDirectoryEntry(entry)).toBe(true);
  });

  it("is false for a remote personal entry and for a local one", () => {
    expect(
      isSandboxHostDirectoryEntry(
        hostListItemToDirectoryEntry(onlineItem(), RELAY_BASE_URL),
      ),
    ).toBe(false);
    expect(
      isSandboxHostDirectoryEntry({
        hostId: "local-1",
        label: "This machine",
        kind: "local",
        websocketUrl: "ws://127.0.0.1:9/stream",
        version: "1.2.3",
        transportDialability: "dialable",
      }),
    ).toBe(false);
  });
});

describe("createRemoteHostFetcher", () => {
  it("returns signed-out when there is no bearer", async () => {
    const fetcher = createRemoteHostFetcher({
      listHosts: async () => ({ kind: "ok", response: envelope() }),
      bearer: { kind: "cloud", getBearerToken: () => null },
      relayBaseUrl: RELAY_BASE_URL,
    });
    expect(await fetcher(AMBIENT_ERA)).toEqual({ kind: "signed-out" });
  });

  it("maps the envelope to directory entries when ok", async () => {
    const fetcher = createRemoteHostFetcher({
      listHosts: async () => ({ kind: "ok", response: envelope() }),
      bearer: { kind: "cloud", getBearerToken: () => "jwt" },
      relayBaseUrl: RELAY_BASE_URL,
    });
    const outcome = await fetcher(AMBIENT_ERA);
    expect(outcome.kind).toBe("hosts");
    if (outcome.kind === "hosts") {
      expect(outcome.entries).toHaveLength(1);
      expect(outcome.entries[0].kind).toBe("remote");
      expect(outcome.entries[0].websocketUrl).toBe(RELAY_BASE_URL);
    }
  });

  it("maps a rejected bearer (unauthorized) to signed-out (never a forced sign-out from a poll)", async () => {
    const fetcher = createRemoteHostFetcher({
      listHosts: async () => ({ kind: "unauthorized" }),
      bearer: { kind: "cloud", getBearerToken: () => "jwt" },
      relayBaseUrl: RELAY_BASE_URL,
    });
    expect(await fetcher(AMBIENT_ERA)).toEqual({ kind: "signed-out" });
  });

  it("maps a network-error to failed so a transient blip is distinguishable from signed-out", async () => {
    const result: HostListFetchResult = { kind: "network-error" };
    const fetcher = createRemoteHostFetcher({
      listHosts: async () => result,
      bearer: { kind: "cloud", getBearerToken: () => "jwt" },
      relayBaseUrl: RELAY_BASE_URL,
    });
    expect(await fetcher(AMBIENT_ERA)).toEqual({ kind: "failed" });
  });

  it("maps a REJECTED listHosts call to failed - the injected IPC seam is not throw-free, and a throw must not escape the fetcher contract", async () => {
    const fetcher = createRemoteHostFetcher({
      listHosts: () => Promise.reject(new Error("ipc bridge torn down")),
      bearer: { kind: "cloud", getBearerToken: () => "jwt" },
      relayBaseUrl: RELAY_BASE_URL,
    });
    expect(await fetcher(AMBIENT_ERA)).toEqual({ kind: "failed" });
  });
});

// A recent `lastSeenAt` on an `offline` verdict does not prove the relay is
// attached - a host that cleanly detached or crashed one minute ago has exactly
// the same recent timestamp. Recency therefore buys exactly one thing, the
// recovery DIAL (`isConfirmedTransportRefusal` stays false inside the fuse
// window), while the death semantic (`hostUnavailability` /
// `isConfirmedHostDeath`) stays authoritative `offline` unless the dial
// actually succeeds (a ready live session).
const NOW = Date.parse("2026-01-01T00:00:00.000Z");

function offlineStatus(lastSeenAt: string | null): HostStatusDTO {
  return {
    connectivity: "offline",
    viewerReachability: "unknown",
    clientCloud: "ok",
    updateState: "current",
    appVersion: null,
    lastSeenAt,
  };
}

function isoBefore(ms: number): string {
  return new Date(NOW - ms).toISOString();
}

describe("isWithinRelayFuseGrace", () => {
  it("is true for offline + lastSeenAt 1 minute before now", () => {
    expect(isWithinRelayFuseGrace(offlineStatus(isoBefore(60_000)), NOW)).toBe(
      true,
    );
  });

  it("is true for offline + lastSeenAt just under the 4h fuse cap", () => {
    expect(
      isWithinRelayFuseGrace(
        offlineStatus(isoBefore(RELAY_FUSE_MAX_ATTACH_MS - 1)),
        NOW,
      ),
    ).toBe(true);
  });

  it("is false for offline + lastSeenAt just over the 4h fuse cap", () => {
    expect(
      isWithinRelayFuseGrace(
        offlineStatus(isoBefore(RELAY_FUSE_MAX_ATTACH_MS + 1)),
        NOW,
      ),
    ).toBe(false);
  });

  it("is true for offline + lastSeenAt slightly AHEAD of now (client clock lagging the cloud stamp)", () => {
    // `lastSeenAt` is cloud-stamped, so a client clock a few seconds behind
    // the server legitimately reads a just-seen host as "seen in the future".
    // Refusing that outright would deny the recovery dial to exactly the
    // freshest candidates.
    expect(
      isWithinRelayFuseGrace(
        offlineStatus(new Date(NOW + 60_000).toISOString()),
        NOW,
      ),
    ).toBe(true);
  });

  it("is false for offline + lastSeenAt implausibly far in the future (corrupt anchor, not skew)", () => {
    // Beyond plausible clock skew a future timestamp is corrupt data, and a
    // negative age would otherwise hold the dial window open for as long as
    // it takes the clock to catch up to it.
    expect(
      isWithinRelayFuseGrace(
        offlineStatus(
          new Date(NOW + RELAY_FUSE_MAX_CLOCK_SKEW_MS + 1).toISOString(),
        ),
        NOW,
      ),
    ).toBe(false);
  });

  it("is false when lastSeenAt is null (nothing anchors the window)", () => {
    expect(isWithinRelayFuseGrace(offlineStatus(null), NOW)).toBe(false);
  });

  it("is false when lastSeenAt is unparseable", () => {
    expect(isWithinRelayFuseGrace(offlineStatus("not-a-date"), NOW)).toBe(
      false,
    );
  });

  it("is false for any non-offline connectivity, regardless of lastSeenAt", () => {
    for (const connectivity of ["unknown", "connectable"] as const) {
      const status: HostStatusDTO = {
        ...offlineStatus(isoBefore(60_000)),
        connectivity,
      };
      expect(isWithinRelayFuseGrace(status, NOW)).toBe(false);
    }
  });
});

// The rest of this block builds entries through the real
// `hostListItemToDirectoryEntry` constructor (matching the "real mapped
// connectivity" style above), controlling grace via `lastSeenAt` relative to
// the real clock rather than a fixed `NOW` (the projection reads `Date.now()`
// internally).
const FUSE_GRACE_LAST_SEEN = new Date(Date.now() - 60_000).toISOString();
const GENUINE_OFFLINE_LAST_SEEN = new Date(
  Date.now() - 5 * 60 * 60 * 1000,
).toISOString();

function offlineItem(lastSeenAt: string): HostListItem {
  return {
    ...onlineItem(),
    status: { ...onlineItem().status, connectivity: "offline", lastSeenAt },
  };
}

describe("hostListItemToDirectoryEntry - relayFuseGrace (F7)", () => {
  it("is true for an offline host seen recently (within the fuse cap)", () => {
    const entry = hostListItemToDirectoryEntry(
      offlineItem(FUSE_GRACE_LAST_SEEN),
      RELAY_BASE_URL,
    );
    expect(entry.relayFuseGrace).toBe(true);
  });

  it("is false for an offline host last seen past the fuse cap", () => {
    const entry = hostListItemToDirectoryEntry(
      offlineItem(GENUINE_OFFLINE_LAST_SEEN),
      RELAY_BASE_URL,
    );
    expect(entry.relayFuseGrace).toBe(false);
  });

  it("is false for a connectable host", () => {
    const entry = hostListItemToDirectoryEntry(onlineItem(), RELAY_BASE_URL);
    expect(entry.relayFuseGrace).toBe(false);
  });
});

describe("hostUnavailability - offline stays authoritative under fuse grace (P1)", () => {
  it("reports offline for a genuinely offline entry past the fuse cap", () => {
    const entry = hostListItemToDirectoryEntry(
      offlineItem(GENUINE_OFFLINE_LAST_SEEN),
      RELAY_BASE_URL,
    );
    expect(hostUnavailability(entry)).toBe("offline");
  });
});

describe("isConfirmedHostDeath - fuse grace never exempts; only dial success does (P1)", () => {
  it("PAIRED (a): same recent lastSeenAt, recovery dial SUCCEEDED (ready live session) - not death", () => {
    const entry = hostListItemToDirectoryEntry(
      offlineItem(FUSE_GRACE_LAST_SEEN),
      RELAY_BASE_URL,
    );
    expect(isConfirmedHostDeath(entry, true)).toBe(false);
  });

  it("PAIRED (b): same recent lastSeenAt, no leg / dial not succeeded - confirmed death", () => {
    // A host that cleanly detached or crashed one minute ago is
    // observationally identical to a lease lapse at this layer. With no
    // session evidence the death gate must fire, or failover, the dead
    // surface, and the notification-action refusal are all suppressed for up
    // to four hours on a genuinely dead host.
    const entry = hostListItemToDirectoryEntry(
      offlineItem(FUSE_GRACE_LAST_SEEN),
      RELAY_BASE_URL,
    );
    expect(isConfirmedHostDeath(entry, false)).toBe(true);
  });

  it("is true for a genuine offline entry past the fuse cap with no session", () => {
    const entry = hostListItemToDirectoryEntry(
      offlineItem(GENUINE_OFFLINE_LAST_SEEN),
      RELAY_BASE_URL,
    );
    expect(isConfirmedHostDeath(entry, false)).toBe(true);
  });
});

describe("isConfirmedTransportRefusal - F7 (recovery dial attempted during fuse grace)", () => {
  it("is true for a genuine offline entry", () => {
    const entry = hostListItemToDirectoryEntry(
      offlineItem(GENUINE_OFFLINE_LAST_SEEN),
      RELAY_BASE_URL,
    );
    expect(isConfirmedTransportRefusal(entry, false)).toBe(true);
  });

  it("dial permission and death verdict DIVERGE for the same fuse-grace entry: dial attempted, death confirmed", () => {
    // The split the P1 fix rests on: the same entry, with no session
    // evidence, may be dialed (cheap, recoverable) while every destructive
    // consumer still reads it as dead (honest). Recency must never leak from
    // the first question into the second.
    const entry = hostListItemToDirectoryEntry(
      offlineItem(FUSE_GRACE_LAST_SEEN),
      RELAY_BASE_URL,
    );
    expect(isConfirmedTransportRefusal(entry, false)).toBe(false);
    expect(isConfirmedHostDeath(entry, false)).toBe(true);
  });
});

// -----------------------------------------------------------------------------
// The liveness matrix: what the wire says about a host, and what the directory
// makes of it. Remote hosts are available on every plan, so the wire's pure
// liveness is the only axis - asserted as one table rather than as scattered
// cases, so a cell that changes should change here, visibly.
// -----------------------------------------------------------------------------

type MatrixRow = {
  readonly connectivity: HostStatusDTO["connectivity"];
  readonly dialability: "dialable" | "not-dialable";
  readonly unavailability: "offline" | "indeterminate" | null;
  readonly lastSeenAt: string;
  readonly why: string;
};

const MATRIX: readonly MatrixRow[] = [
  {
    connectivity: "connectable",
    dialability: "dialable",
    unavailability: null,
    lastSeenAt: FUSE_GRACE_LAST_SEEN,
    why: "alive - the only dialable cell",
  },
  {
    connectivity: "offline",
    dialability: "not-dialable",
    unavailability: "offline",
    lastSeenAt: FUSE_GRACE_LAST_SEEN,
    why: "positively not attached",
  },
  {
    connectivity: "unknown",
    dialability: "not-dialable",
    unavailability: "indeterminate",
    lastSeenAt: FUSE_GRACE_LAST_SEEN,
    why: "the liveness read failed - we learned nothing",
  },
  {
    connectivity: "local-only",
    dialability: "not-dialable",
    unavailability: "indeterminate",
    lastSeenAt: FUSE_GRACE_LAST_SEEN,
    why: "retired wire value that carries no liveness evidence - the absence of an answer, never a death claim",
  },
];

describe("hostUnavailability - the liveness matrix", () => {
  for (const row of MATRIX) {
    it(`${row.connectivity} -> ${row.unavailability ?? "dialable"} (${row.why})`, () => {
      const item: HostListItem = {
        ...onlineItem(),
        status: {
          ...onlineItem().status,
          connectivity: row.connectivity,
          lastSeenAt: row.lastSeenAt,
        },
      };
      const entry = hostListItemToDirectoryEntry(item, RELAY_BASE_URL);
      expect(entry.transportDialability).toBe(row.dialability);
      expect(hostUnavailability(entry)).toBe(row.unavailability);
      // The invariant the matrix exists to keep: dialable IFF nothing is wrong.
      expect(entry.transportDialability === "dialable").toBe(
        hostUnavailability(entry) === null,
      );
    });
  }
});

describe("the refusal and death gates", () => {
  function itemWith(
    connectivity: HostStatusDTO["connectivity"],
    lastSeenAt: string,
  ): HostListItem {
    return {
      ...onlineItem(),
      status: { ...onlineItem().status, connectivity, lastSeenAt },
    };
  }

  it.each(["unknown", "local-only"] as const)(
    "a %s host is indeterminate - never a death claim and never a confirmed refusal",
    (connectivity) => {
      const entry = hostListItemToDirectoryEntry(
        itemWith(connectivity, FUSE_GRACE_LAST_SEEN),
        RELAY_BASE_URL,
      );
      expect(isConfirmedHostDeath(entry, false)).toBe(false);
      expect(isConfirmedTransportRefusal(entry, false)).toBe(false);
    },
  );

  it("a ready live session outranks a confirmed offline verdict: only NEW dials refuse", () => {
    const entry = hostListItemToDirectoryEntry(
      itemWith("offline", GENUINE_OFFLINE_LAST_SEEN),
      RELAY_BASE_URL,
    );
    expect(isConfirmedTransportRefusal(entry, true)).toBe(false);
    expect(isConfirmedTransportRefusal(entry, false)).toBe(true);
    expect(isConfirmedHostDeath(entry, true)).toBe(false);
    expect(isConfirmedHostDeath(entry, false)).toBe(true);
  });
});
