import { FakeStreamClient } from "@traycer-clients/shared/host-transport/__testing__/fake-stream-client";
import { beforeEach, expect, it, vi } from "vitest";
import type { MatchesState, Remote, SearchBase } from "../../search/run";
import { OpenedChats } from "../opened";

const mocks = vi.hoisted(() => ({ searchOneChat: vi.fn() }));
// The real search asks a computer; these runs are driven by hand.
vi.mock("../../search/run", () => ({ searchOneChat: mocks.searchOneChat }));

/** One chat's run: what it shows, and whether anything still listens. */
function fakeRun() {
  const listeners = new Set<() => void>();
  let state: MatchesState = { kind: "loading" };
  return {
    listeners,
    push(next: MatchesState) {
      state = next;
      for (const listener of listeners) listener();
    },
    run: {
      get: () => state,
      more: vi.fn(),
      subscribe: (listener: () => void) => {
        listeners.add(listener);
        return () => {
          listeners.delete(listener);
        };
      },
    },
  };
}

let runs = new Map<string, ReturnType<typeof fakeRun>>();

beforeEach(() => {
  runs = new Map();
  mocks.searchOneChat
    .mockReset()
    .mockImplementation(
      (_remote: Remote, _base: SearchBase, _task: string, chatId: string) => {
        const made = fakeRun();
        runs.set(chatId, made);
        return made.run;
      },
    );
});

const remote: Remote = {
  session: { sendUnary: vi.fn() },
  streamClient: new FakeStreamClient(true),
  hostId: "host",
  userId: "user",
  signal: new AbortController().signal,
  unaryVersion: () => null,
  connection: {
    get: () => ({ state: "connected", since: 0, refusal: null }),
    subscribe: () => () => undefined,
    retry: () => undefined,
  },
};
const base: SearchBase = {
  query: "word",
  scope: { kind: "current-task", epicId: "task" },
  tiers: null,
  roleFilter: "any",
  dateRange: null,
  harness: null,
  mode: "ranked",
};

function runOf(chatId: string) {
  const found = runs.get(chatId);
  if (found === undefined) throw new Error(`No run for ${chatId}`);
  return found;
}

const failed: MatchesState = { kind: "error", message: "no" };

it("opens a chat on one run and ends it on the second toggle", () => {
  const opened = new OpenedChats(remote, base, "task");
  expect(opened.get("a")).toBeNull();
  opened.toggle("a");
  expect(opened.get("a")).toEqual({ kind: "loading" });
  expect(mocks.searchOneChat).toHaveBeenCalledExactlyOnceWith(
    remote,
    base,
    "task",
    "a",
  );
  opened.toggle("a");
  expect(opened.get("a")).toBeNull();
  expect(runOf("a").listeners.size).toBe(0);
  expect(mocks.searchOneChat).toHaveBeenCalledTimes(1);
});

it("tells its subscribers when a run changes, until they leave", () => {
  const opened = new OpenedChats(remote, base, "task");
  const listener = vi.fn();
  const leave = opened.subscribe(listener);
  opened.toggle("a");
  listener.mockClear();
  runOf("a").push(failed);
  expect(listener).toHaveBeenCalledOnce();
  expect(opened.get("a")).toBe(failed);
  leave();
  runOf("a").push({ kind: "loading" });
  expect(listener).toHaveBeenCalledOnce();
});

it("keeps each chat to its own run", () => {
  const opened = new OpenedChats(remote, base, "task");
  opened.toggle("a");
  opened.toggle("b");
  runOf("b").push(failed);
  opened.more("a");
  expect(opened.get("a")).toEqual({ kind: "loading" });
  expect(runOf("a").run.more).toHaveBeenCalledOnce();
  expect(runOf("b").run.more).not.toHaveBeenCalled();
  opened.toggle("a");
  expect(opened.get("b")).toBe(failed);
  expect(runOf("b").listeners.size).toBe(1);
});

it("ends every run on closeAll", () => {
  const opened = new OpenedChats(remote, base, "task");
  opened.toggle("a");
  opened.toggle("b");
  opened.closeAll();
  for (const id of ["a", "b"]) {
    expect(opened.get(id)).toBeNull();
    expect(runOf(id).listeners.size).toBe(0);
  }
});
