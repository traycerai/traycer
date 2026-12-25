import { resetNegotiatedManifests } from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { TerminalAuthority, type TerminalRow } from "../authority";
import { computer, deferred, durable, listed, negotiate } from "./fixtures";

const grid = { cols: 80, rows: 24 };
const stops: (() => void)[] = [];

beforeEach(() => {
  vi.useFakeTimers();
  resetNegotiatedManifests();
});
afterEach(() => {
  for (const stop of stops.splice(0)) stop();
  vi.useRealTimers();
});

function open(kind: "capable" | "legacy") {
  negotiate("host", kind);
  const host = computer("host");
  const authority = new TerminalAuthority(host.remote, { kind: "independent" });
  const subscribe = () => {
    const stop = authority.subscribe(() => undefined);
    stops.push(stop);
    return stop;
  };
  const ids = () =>
    authority.getState().rows.map((row) => row.session.sessionId);
  return { host, authority, subscribe, ids };
}

it("holds the list stream only while someone is subscribed", () => {
  const { host, subscribe } = open("capable");
  expect(host.listStreams()).toHaveLength(0);
  const first = subscribe();
  const second = subscribe();
  expect(host.listStreams()).toHaveLength(1);
  first();
  first();
  expect(host.listStreams()[0].closed).toBe(false);
  second();
  expect(host.listStreams()[0].closed).toBe(true);
  subscribe();
  expect(host.listStreams()).toHaveLength(2);
});

it("keeps a failed create, retries it under the same id and discards it", async () => {
  const { host, authority, subscribe } = open("capable");
  host.answers.set("terminal.plain.create", () =>
    Promise.reject(new Error("No shell")),
  );
  subscribe();
  host.emitList([]);
  const terminalId = authority.create("/work", grid);
  await vi.waitFor(() =>
    expect(authority.getState().failedCreates).toEqual([
      { terminalId, cwd: "/work", message: "No shell", retrying: false },
    ]),
  );

  authority.retryCreate(authority.getState().failedCreates[0], grid);
  expect(authority.getState().failedCreates[0].retrying).toBe(true);
  await vi.waitFor(() =>
    expect(authority.getState().failedCreates[0].retrying).toBe(false),
  );
  expect(
    host.calls("terminal.plain.create").map(([, params]) => params),
  ).toEqual([
    expect.objectContaining({ terminalId }),
    expect.objectContaining({ terminalId }),
  ]);

  authority.discardCreate(authority.getState().failedCreates[0]);
  expect(authority.getState().failedCreates).toEqual([]);
});

function rowOf(authority: TerminalAuthority, sessionId: string): TerminalRow {
  const row = authority
    .getState()
    .rows.find((item) => item.session.sessionId === sessionId);
  if (!row) throw new Error(`No row ${sessionId}`);
  return row;
}

it("renames and ends a durable terminal on the computer that owns it", async () => {
  const { host, authority, subscribe, ids } = open("capable");
  subscribe();
  host.emitList([durable("host", "kept", "running")]);
  const owner = computer("owner");
  const renamed = durable("host", "kept", "running");
  owner.answers.set("terminal.plain.rename", () =>
    Promise.resolve({
      terminal: {
        ...renamed,
        record: { ...renamed.record, manualTitle: "Server", revision: 2 },
      },
    }),
  );
  owner.answers.set("terminal.plain.close", () =>
    Promise.resolve({ terminalId: "kept", revision: 3 }),
  );

  await authority.rename(rowOf(authority, "kept"), "Server", owner.remote);
  expect(rowOf(authority, "kept").session.title).toBe("Server");
  await authority.end(rowOf(authority, "kept"), owner.remote);
  expect(ids()).toEqual([]);

  expect(owner.sendUnary.mock.calls.map(([method]) => method)).toEqual([
    "terminal.plain.rename",
    "terminal.plain.close",
  ]);
  expect(host.calls("terminal.plain.rename")).toEqual([]);
  expect(host.calls("terminal.plain.close")).toEqual([]);
});

it("renames and ends a listed terminal on the computer that owns it", async () => {
  const { host, authority, subscribe, ids } = open("legacy");
  host.answers.set("terminal.list", () =>
    Promise.resolve({ sessions: [listed("old", {})], homeCwd: null }),
  );
  subscribe();
  await vi.waitFor(() => expect(ids()).toEqual(["old"]));
  const owner = computer("owner");
  owner.answers.set("terminal.rename", () => Promise.resolve({}));
  owner.answers.set("terminal.kill", () => Promise.resolve({}));

  await authority.rename(rowOf(authority, "old"), "Server", owner.remote);
  await authority.end(rowOf(authority, "old"), owner.remote);
  expect(ids()).toEqual([]);

  expect(owner.sendUnary.mock.calls.map(([method]) => method)).toEqual([
    "terminal.rename",
    "terminal.kill",
  ]);
  expect(host.calls("terminal.rename")).toEqual([]);
  expect(host.calls("terminal.kill")).toEqual([]);
});

it("does not let an older list answer replace a newer one", async () => {
  const { host, authority, subscribe, ids } = open("legacy");
  const older = deferred<unknown>();
  const newer = deferred<unknown>();
  host.answers.set("terminal.list", () => older.promise);
  subscribe();
  host.answers.set("terminal.list", () => newer.promise);
  const refreshed = authority.refresh();
  newer.resolve({ sessions: [listed("new", {})], homeCwd: null });
  await refreshed;
  older.resolve({ sessions: [listed("stale", {})], homeCwd: null });
  await older.promise;
  expect(ids()).toEqual(["new"]);
});
