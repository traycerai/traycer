import "../../../../live/__tests__/browser-globals";
import { describe, expect, it, vi } from "vitest";
import type { ComputerClient, ConnectionState } from "../../../../client";
import { AccountError } from "../../../../live/account-error";
import { fakeRemote } from "../../../create/__tests__/fake-remote";
import { Connections } from "../fleet";

vi.mock("@react-navigation/native", () => ({}));
vi.mock("react-native", () => ({ AppState: {} }));
vi.mock("../../controls", () => ({ rpc: vi.fn() }));

const connected: ConnectionState = {
  state: "connected",
  since: 0,
  refusal: null,
};

function computerWith(
  remote: ComputerClient["remote"],
  peer: ComputerClient["peer"],
): ComputerClient {
  return {
    name: "Studio",
    account: null,
    remote,
    peer,
    pool: () => null,
    tasks: async () => [],
    chats: async () => [],
    copies: () => null,
    open: () => {
      throw new Error("No chat is opened here.");
    },
    dispose: () => undefined,
  };
}

/** A computer's connection that changes state only when the test says so. */
function link() {
  let state = connected;
  const listeners = new Set<() => void>();
  const remote = {
    ...fakeRemote(0).remote,
    connection: {
      get: () => state,
      subscribe: (listener: () => void) => {
        listeners.add(listener);
        return () => {
          listeners.delete(listener);
        };
      },
      retry: () => undefined,
    },
  };
  const become = (next: ConnectionState) => {
    state = next;
    for (const listener of listeners) listener();
  };
  return { remote, computer: computerWith(remote, undefined), become };
}

function connectionsTo(...dials: readonly (ComputerClient | Error)[]) {
  const waiting = [...dials];
  const peer = vi.fn(async (_hostId: string) => {
    const next = waiting.shift();
    if (next === undefined) throw new Error("No dial expected");
    if (next instanceof Error) throw next;
    return next;
  });
  return { connections: new Connections(computerWith(null, peer)), peer };
}

describe("Connections", () => {
  it("dials a connected computer once", async () => {
    const first = link();
    const { connections, peer } = connectionsTo(first.computer);

    const [one, two] = await Promise.all([
      connections.open("host-1"),
      connections.open("host-1"),
    ]);
    const later = await connections.open("host-1");

    expect(one).toBe(first.remote);
    expect(two).toBe(first.remote);
    expect(later).toBe(first.remote);
    expect(peer).toHaveBeenCalledTimes(1);
  });

  it("drops a lost connection and dials again", async () => {
    const first = link();
    const second = link();
    const { connections, peer } = connectionsTo(
      first.computer,
      second.computer,
    );
    await connections.open("host-1");
    const listener = vi.fn();
    connections.subscribe(listener);

    first.become({ state: "lost", since: 1, refusal: null });

    expect(connections.getSnapshot().get("host-1")).toMatchObject({
      phase: "failed",
    });
    expect(listener).toHaveBeenCalledTimes(1);
    await expect(connections.open("host-1")).resolves.toBe(second.remote);
    expect(connections.getSnapshot().get("host-1")).toMatchObject({
      phase: "ready",
      remote: second.remote,
    });
    expect(peer).toHaveBeenCalledTimes(2);
  });

  it.each([
    { code: "host-too-old", tooOld: true },
    { code: "offline", tooOld: false },
  ] as const)(
    "reports tooOld $tooOld for a dial refused as $code",
    async ({ code, tooOld }) => {
      const { connections } = connectionsTo(new AccountError(code, "Refused"));

      await expect(connections.open("host-1")).rejects.toThrow("Refused");

      expect(connections.getSnapshot().get("host-1")).toEqual({
        phase: "failed",
        message: "Refused",
        tooOld,
      });
    },
  );

  it.each([
    { kind: "host-too-old", tooOld: true },
    { kind: "refused", tooOld: false },
  ] as const)(
    "reports tooOld $tooOld for a connection lost as $kind",
    async ({ kind, tooOld }) => {
      const first = link();
      const { connections } = connectionsTo(first.computer);
      await connections.open("host-1");

      first.become({
        state: "lost",
        since: 1,
        refusal: { kind, reason: "Refused" },
      });

      expect(connections.getSnapshot().get("host-1")).toEqual({
        phase: "failed",
        message: "Refused",
        tooOld,
      });
    },
  );

  it("stays ready while a connection is reconnecting", async () => {
    const first = link();
    const { connections, peer } = connectionsTo(first.computer);
    await connections.open("host-1");

    first.become({ state: "reconnecting", since: 1, refusal: null });

    expect(connections.getSnapshot().get("host-1")).toMatchObject({
      phase: "ready",
      remote: first.remote,
    });
    await expect(connections.open("host-1")).resolves.toBe(first.remote);
    expect(peer).toHaveBeenCalledTimes(1);
  });
});
