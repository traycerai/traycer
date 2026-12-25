import "../../../../../live/__tests__/browser-globals";
import type { FakeStreamClient } from "@traycer-clients/shared/host-transport/__testing__/fake-stream-client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { fakeRemote } from "../../../../create/__tests__/fake-remote";
import { deletes, leave, startDeletes, summaryOf } from "../deletes";
import { listingOf } from "../listing";
import type { Entry } from "../model";
import { entry } from "./entry";

const toast = vi.hoisted(() => vi.fn());
vi.mock("@react-navigation/native", () => ({}));
vi.mock("react-native", () => ({ AppState: {} }));
vi.mock("../../../../parts", () => ({ toast }));
vi.mock("../../../controls", async () => ({
  rpc: (await import("../../../../create/creation")).request,
}));

interface ListRequest {
  readonly includeActivity: boolean;
  readonly activityPaths: readonly string[] | null;
  readonly cursor: string | null;
  readonly forceRefresh: boolean;
}

/** A computer with these worktrees, listed two to a page. */
function computer(entries: readonly Entry[]) {
  const { remote, sendUnary, streamClient } = fakeRemote(0);
  const requests: ListRequest[] = [];
  const host = { entries, failing: false };
  sendUnary.mockImplementation((_method: string, params: ListRequest) => {
    requests.push(params);
    if (host.failing) return Promise.reject(new Error("No answer"));
    const { includeActivity, activityPaths, cursor, forceRefresh } = params;
    if (includeActivity)
      return Promise.resolve({
        worktrees: host.entries.filter((one) =>
          activityPaths?.includes(one.worktreePath),
        ),
        nextCursor: null,
      });
    if (forceRefresh)
      return Promise.resolve({ worktrees: host.entries, nextCursor: null });
    const from = Number(cursor ?? 0);
    const next = from + 2;
    return Promise.resolve({
      worktrees: host.entries.slice(from, next),
      nextCursor: next < host.entries.length ? String(next) : null,
    });
  });
  const checks = () =>
    requests.flatMap((one) => (one.includeActivity ? [one.activityPaths] : []));
  return { remote, streamClient, host, requests, checks };
}

const sessionOf = (client: FakeStreamClient, method: string) => {
  const at = client.subscribes.findLastIndex((one) => one.method === method);
  return client.sessions[at];
};

beforeEach(() => {
  vi.useFakeTimers();
  localStorage.clear();
  toast.mockClear();
  deletes.set({ runs: [], front: null });
});
afterEach(() => vi.useRealTimers());

it("reads every page, then checks the rows on screen before the rest", async () => {
  const { remote, checks, requests } = computer(
    ["a", "b", "c", "d", "e"].map((path) => entry(path, {})),
  );
  const source = listingOf(remote);
  const stop = source.subscribe(() => undefined);
  source.show(["d"]);
  const release = source.sweep();
  await vi.advanceTimersByTimeAsync(500);
  expect(source.getSnapshot()).toMatchObject({ loading: false, problem: null });
  expect(source.getSnapshot().entries).toHaveLength(5);
  expect(requests.filter((one) => !one.includeActivity)).toHaveLength(3);
  expect(checks()).toEqual([["d"], ["a", "b", "c", "e"]]);
  expect(source.getSnapshot().overlays.size).toBe(5);
  release();
  stop();
});

it("checks only what is on screen unless a page sweeps, and nothing once unwatched", async () => {
  const { remote, checks, requests, streamClient } = computer([
    entry("a", {}),
    entry("b", {}),
  ]);
  const source = listingOf(remote);
  const stop = source.subscribe(() => undefined);
  source.show(["b"]);
  await vi.advanceTimersByTimeAsync(5_000);
  expect(checks()).toEqual([["b"]]);

  stop();
  expect(streamClient.sessions.every((session) => session.closed)).toBe(true);
  const sent = requests.length;
  source.show(["a"]);
  await vi.advanceTimersByTimeAsync(60_000);
  expect(requests).toHaveLength(sent);
});

it("carries on from the page that failed", async () => {
  const { remote, host, requests } = computer(
    ["a", "b", "c"].map((path) => entry(path, {})),
  );
  const source = listingOf(remote);
  const drop = source.subscribe(() => {
    if (source.getSnapshot().entries?.length === 2) host.failing = true;
  });
  const stop = source.subscribe(() => undefined);
  await vi.advanceTimersByTimeAsync(10);
  expect(source.getSnapshot()).toMatchObject({
    entries: [{ worktreePath: "a" }, { worktreePath: "b" }],
    problem: "No answer",
    loading: false,
  });

  drop();
  host.failing = false;
  source.retry();
  await vi.advanceTimersByTimeAsync(10);
  expect(source.getSnapshot()).toMatchObject({ problem: null });
  expect(source.getSnapshot().entries).toHaveLength(3);
  expect(requests.map((one) => one.cursor)).toEqual([null, "2", "2"]);
  stop();
});

it("reads again and rechecks what the computer says changed", async () => {
  const { remote, host, checks, streamClient } = computer([
    entry("a", {}),
    entry("b", {}),
  ]);
  const source = listingOf(remote);
  const stop = source.subscribe(() => undefined);
  const release = source.sweep();
  await vi.advanceTimersByTimeAsync(500);
  const before = checks().length;

  host.entries = [entry("a", { uncommittedCount: 4, resolvedAt: 9_000 })];
  sessionOf(streamClient, "worktree.changed").emit(
    {
      kind: "changed",
      scope: { kind: "worktreePath", worktreePath: "a" },
      cursor: "1",
      hasBinaryPayload: false,
    },
    null,
  );
  await vi.advanceTimersByTimeAsync(5_000);
  expect(source.getSnapshot().entries).toEqual(host.entries);
  expect(checks().slice(before)).toEqual([["a"]]);
  expect(source.getSnapshot().overlays.get("a")?.entry).toEqual(
    host.entries[0],
  );
  release();
  stop();
});

it("opens on the list kept from the last visit and still checks every row", async () => {
  const entries = [entry("a", {}), entry("b", {})];
  const first = computer(entries);
  const visit = listingOf(first.remote);
  const leaveFirst = visit.subscribe(() => undefined);
  const release = visit.sweep();
  await vi.advanceTimersByTimeAsync(5_000);
  release();
  leaveFirst();

  const second = computer(entries);
  const source = listingOf(second.remote);
  expect(source.getSnapshot().entries).toEqual(entries);
  expect(source.getSnapshot().overlays.get("a")?.remembered).toBe(true);
  const stop = source.subscribe(() => undefined);
  source.sweep();
  await vi.advanceTimersByTimeAsync(500);
  expect(second.checks()).toEqual([["a", "b"]]);
  expect(source.getSnapshot().overlays.get("a")?.remembered).toBe(false);
  stop();
});

it("stops asking about a row that never answers", async () => {
  const { remote, host, checks } = computer([entry("a", {})]);
  const source = listingOf(remote);
  const stop = source.subscribe(() => undefined);
  await vi.advanceTimersByTimeAsync(10);
  host.failing = true;
  source.show(["a"]);
  await vi.advanceTimersByTimeAsync(10 * 60_000);
  expect(checks()).toHaveLength(10);
  expect(source.getSnapshot().overlays.get("a")).toMatchObject({
    entry: null,
    errored: true,
  });
  stop();
});

it("sends one command for several and says how each ended", () => {
  const { remote, streamClient } = computer([]);
  const targets = ["a", "b"].map((path) => ({
    entry: entry(path, {}),
    stopOwners: false,
  }));
  startDeletes(remote, targets, true);
  startDeletes(remote, targets, true);
  expect(streamClient.subscribes).toHaveLength(1);
  expect(streamClient.subscribes[0]).toMatchObject({
    params: {
      mode: "start",
      targets: [
        { worktreePath: "a", stopOwners: false, scripts: null },
        { worktreePath: "b", stopOwners: false, scripts: null },
      ],
    },
  });

  const session = streamClient.sessions[0];
  const emit = (kind: string, facts: object) =>
    session.emit({ kind, ...facts, hasBinaryPayload: false }, null);
  emit("target.started", { worktreePath: "a", hasTeardown: true });
  expect(summaryOf(deletes.get().runs)).toMatchObject({
    active: true,
    detail: "0/2 deleted",
  });
  emit("target.complete", { worktreePath: "a", deleted: true });
  emit("target.failed", { worktreePath: "b", reason: "Locked" });
  emit("command.complete", {
    requestedCount: 2,
    deletedCount: 1,
    failedCount: 1,
  });
  expect(summaryOf(deletes.get().runs)).toMatchObject({
    active: false,
    title: "Some worktrees couldn't be deleted",
    detail: "1/2 deleted, 1 failed",
  });
  expect(toast).toHaveBeenCalledExactlyOnceWith({
    message: "Some worktrees couldn't be deleted. 1/2 deleted, 1 failed",
    tone: "error",
  });
});

it("asks before stopping what still works in a worktree", () => {
  const { remote, streamClient } = computer([]);
  startDeletes(remote, [{ entry: entry("a", {}), stopOwners: false }], false);
  const { front } = deletes.get();
  if (front === null) throw new Error("The delete is not on screen");
  leave(front);
  expect(deletes.get().front).toBeNull();

  const holder = {
    ownerRef: { epicId: "t1", ownerKind: "chat", ownerId: "c1" },
    holdKind: "chat-turn",
    activity: "working",
    label: "Fixer",
  };
  const busy = { worktreePath: "a", reason: "Busy", holders: [holder] };
  streamClient.sessions[0].emit(
    { kind: "target.failed", ...busy, hasBinaryPayload: false },
    null,
  );
  expect(deletes.get()).toMatchObject({
    front,
    runs: [{ error: null, holders: [holder] }],
  });
});

it("claims nothing about a delete whose connection dropped", () => {
  const { remote, streamClient } = computer([]);
  startDeletes(remote, [{ entry: entry("a", {}), stopOwners: false }], false);
  streamClient.sessions[0].emitFatal("Signed out");
  expect(deletes.get().runs[0]).toMatchObject({
    status: "failed",
    error: expect.stringContaining("Check the refreshed list"),
  });
});
