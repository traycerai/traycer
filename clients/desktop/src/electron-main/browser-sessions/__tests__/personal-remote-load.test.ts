import { afterEach, describe, expect, it, vi } from "vitest";
import type { HostOwnerPrincipal } from "@traycer/protocol/host/host-status";
import {
  createHostTokenSource,
  createMemoryHostTokenPersistence,
} from "@traycer-clients/shared/auth/host-token-source";
import type {
  HostListFetchResult,
  RemoteHostDirectoryEntry,
} from "@traycer-clients/shared/host-client/remote-fetcher";
import {
  createRegistryHarness,
  FakeStreamClient,
  hostListResultForOwner,
} from "./browser-sessions-stream-fixture";

vi.mock("../../app/logger", () => ({
  log: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
  describeLogError: (error: unknown) => String(error),
}));

/**
 * What dials another computer over the relay is loaded only once such a
 * computer is opened. The login stream waits for it, so whatever changes in
 * that wait must count as it does in the directory read before it.
 */

const HOST_ID = "host-remote";
const LOCAL_HOST_ID = "host-local";
const TEAM: HostOwnerPrincipal = { kind: "team", id: "team-1", name: "Team" };

const closers: Array<() => void> = [];
afterEach(() => {
  for (const close of closers.splice(0)) close();
  vi.doUnmock("../personal-remote-transport");
});

function person(userId: string): HostListFetchResult {
  return hostListResultForOwner(HOST_ID, { kind: "user", id: userId });
}

async function startMain() {
  vi.resetModules();
  const code = Promise.withResolvers<undefined>();
  const load = vi.fn(() => code.promise);
  const opened: string[] = [];
  vi.doMock("../personal-remote-transport", async () => {
    await load();
    return {
      acquirePersonalRemoteTransport: (
        target: RemoteHostDirectoryEntry,
        userId: string,
      ) => {
        opened.push(`${target.hostId} for ${userId}`);
        return {
          session: {
            start: () => undefined,
            close: () => undefined,
            isHostAttached: () => true,
          },
          streamClient: new FakeStreamClient(false),
        };
      },
    };
  });
  const { createBrowserSessionsHostDirectory, openBrowserSessionsTransport } =
    await import("../browser-sessions-transport");
  const { BrowserSessionsRegistry } = await import("../browser-sessions-owner");

  const harness = createRegistryHarness();
  const listing = { current: person("user-1") };
  const directory = createBrowserSessionsHostDirectory({
    authnBaseUrl: () => "https://authn.test",
    relayBaseUrl: "wss://relay.test/attach",
    localHost: () => ({
      hostId: LOCAL_HOST_ID,
      websocketUrl: "ws://127.0.0.1:4455/ws",
      version: "2.0.0",
    }),
    bearerToken: () =>
      harness.userId === null ? null : `bearer-of-${harness.userId}`,
    listRegisteredHosts: () => Promise.resolve(listing.current),
    now: () => 1_000_000,
  });
  const openTransport = vi.fn(
    (
      target: Parameters<typeof openBrowserSessionsTransport>[0],
      user: string,
    ) =>
      openBrowserSessionsTransport(target, user, {
        authnBaseUrl: () => "https://authn.test",
        bearer: () => null,
        cloudAuthorized: () => true,
        endpoint: () => null,
        liveRow: () => directory.peek(target.hostId),
        confirmRow: () => Promise.resolve(true),
        appVersion: "1.5.0",
        hostTokens: createHostTokenSource({
          persistence: createMemoryHostTokenPersistence(),
          mint: () => Promise.resolve({ kind: "no-sign-in" }),
          signIn: null,
          now: () => Date.now(),
        }),
      }),
  );
  const registry = new BrowserSessionsRegistry({
    ...harness.deps,
    directory,
    openTransport,
    localHostId: () => LOCAL_HOST_ID,
  });
  closers.push(() => registry.dispose());
  return {
    harness,
    directory,
    load,
    opened,
    openTransport,
    open: (hostId: string) => {
      registry.open("window-1", {
        scope: { kind: "epic", epicId: "epic-1" },
        hostId,
        identityKey: "identity-1",
      });
    },
    /** What the next registry read answers, read now. */
    list: async (result: HostListFetchResult) => {
      listing.current = result;
      directory.invalidate(HOST_ID);
      await directory.resolve(HOST_ID);
    },
    /** Ends the load, and lets everything that waited for it run. */
    finishLoad: async () => {
      code.resolve(undefined);
      await import("../personal-remote-transport");
      await new Promise((resolve) => setImmediate(resolve));
    },
    failLoad: () => code.reject(new Error("no such code")),
    failures: () =>
      harness.emitted.flatMap(({ envelope }) =>
        envelope.event.kind === "status" &&
        envelope.event.lifecycle === "failed"
          ? [envelope.event]
          : [],
      ),
  };
}

/** A login stream to the person's other computer, waiting for the load. */
async function openWhileLoading() {
  const main = await startMain();
  main.open(HOST_ID);
  await vi.waitFor(() => expect(main.load).toHaveBeenCalledTimes(1));
  expect(main.opened).toEqual([]);
  return main;
}

describe("the code that dials another computer", () => {
  it("is not loaded for this computer's own browser streams", async () => {
    const main = await startMain();

    main.open(LOCAL_HOST_ID);

    await vi.waitFor(() =>
      expect(main.openTransport.mock.results).toEqual([
        { type: "return", value: expect.objectContaining({}) },
      ]),
    );
    expect(main.load).not.toHaveBeenCalled();
  });

  it("is loaded before the first stream to the person's other computer opens", async () => {
    const main = await openWhileLoading();

    await main.finishLoad();

    expect(main.opened).toEqual([`${HOST_ID} for user-1`]);
    expect(main.failures()).toEqual([]);
  });

  it("opens nothing for a person who signed out while it loaded", async () => {
    const main = await openWhileLoading();

    main.harness.userId = null;
    main.harness.rotateBearer();
    await main.finishLoad();

    expect(main.opened).toEqual([]);
  });

  it("opens the stream of the account that signed in while it loaded, never the one before it", async () => {
    const main = await openWhileLoading();

    main.harness.userId = "user-2";
    main.harness.rotateBearer();
    await main.finishLoad();

    expect(main.opened).toEqual([`${HOST_ID} for user-2`]);
  });

  it.each<[string, HostListFetchResult]>([
    ["left the list", { kind: "ok", response: { hosts: [] } }],
    ["went to a team", hostListResultForOwner(HOST_ID, TEAM)],
  ])("opens nothing to a computer that %s while it loaded", async (_, list) => {
    const main = await openWhileLoading();

    await main.list(list);
    await main.finishLoad();

    expect(main.opened).toEqual([]);
    expect(main.failures()).toHaveLength(1);
  });

  it("reports the stream as failed when it cannot be loaded", async () => {
    const main = await openWhileLoading();

    main.failLoad();

    await vi.waitFor(() => expect(main.failures()).toHaveLength(1));
    expect(main.opened).toEqual([]);
  });
});
