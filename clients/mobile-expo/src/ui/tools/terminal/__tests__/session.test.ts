import { resetNegotiatedManifests } from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { TerminalAuthority } from "../authority";
import type { Command } from "../page/protocol";
import { LiveTerminal } from "../session";
import { computer, deferred, durable, listed, negotiate } from "./fixtures";

vi.mock("react-native-quick-base64", () => ({ fromByteArray: () => "" }));

const grid = { cols: 80, rows: 24 };
const cleanups: (() => void)[] = [];

beforeEach(() => {
  vi.useFakeTimers();
  resetNegotiatedManifests();
});
afterEach(() => {
  for (const cleanup of cleanups.splice(0)) cleanup();
  vi.useRealTimers();
});

function connect(kind: "capable" | "legacy") {
  negotiate("host", kind);
  const host = computer("host");
  const authority = new TerminalAuthority(host.remote, { kind: "independent" });
  const terminal = (terminalId: string, isDurable: boolean) => {
    const live = new LiveTerminal(
      authority,
      terminalId,
      isDurable,
      vi.fn<(command: Command) => void>(),
    );
    cleanups.push(() => live.pause());
    return live;
  };
  const show = (live: LiveTerminal) => {
    live.resume();
    live.onPage({ type: "fits", grid });
  };
  return { host, authority, terminal, show };
}

const running = (id: string) => durable("host", id, "running");

it("attaches only one terminal at a time", () => {
  const { host, terminal, show } = connect("capable");
  const first = terminal("a", true);
  const second = terminal("b", true);
  show(first);
  host.emitList([running("a"), running("b")]);
  expect(host.terminalStreams().map((s) => s.closed)).toEqual([false]);
  show(second);
  expect(host.terminalStreams().map((s) => s.closed)).toEqual([true, false]);
});

it("wakes a sleeping terminal once, then attaches", async () => {
  const { host, terminal, show } = connect("capable");
  const woken = deferred<unknown>();
  host.answers.set("terminal.plain.ensureRunning", () => woken.promise);
  show(terminal("a", true));
  host.emitList([durable("host", "a", "dormant")]);
  host.emitList([durable("host", "a", "dormant")]);
  expect(host.calls("terminal.plain.ensureRunning")).toHaveLength(1);
  expect(host.terminalStreams()).toHaveLength(0);
  woken.resolve({ terminal: running("a") });
  await vi.waitFor(() => expect(host.terminalStreams()).toHaveLength(1));
  expect(host.calls("terminal.plain.ensureRunning")).toHaveLength(1);
});

it("closes a terminal that someone else removed", () => {
  const { host, terminal, show } = connect("capable");
  const live = terminal("a", true);
  show(live);
  host.emitList([running("a")]);
  host.emitList([]);
  expect(live.getState().phase).toBe("closed");
  expect(host.terminalStreams()[0].closed).toBe(true);
});

it("calls a terminal it never saw unavailable", () => {
  const { host, terminal, show } = connect("capable");
  const live = terminal("a", true);
  show(live);
  host.emitList([]);
  expect(live.getState().phase).toBe("unavailable");
});

it.each([
  { found: [], phase: "unavailable", attached: 0 },
  { found: [listed("a", {})], phase: "starting", attached: 1 },
])(
  "waits for a fresh read before giving up on a listed terminal ($phase)",
  async ({ found, phase, attached }) => {
    const { host, authority, terminal, show } = connect("legacy");
    cleanups.push(authority.subscribe(() => undefined));
    await vi.waitFor(() => expect(authority.getState().loading).toBe(false));
    const fresh = deferred<unknown>();
    host.answers.set("terminal.list", () => fresh.promise);
    const live = terminal("a", false);
    show(live);
    expect(live.getState().phase).toBe("starting");
    fresh.resolve({ sessions: found, homeCwd: null });
    await fresh.promise;
    await vi.waitFor(() => {
      expect(live.getState().phase).toBe(phase);
      expect(host.terminalStreams()).toHaveLength(attached);
    });
  },
);

it("reattaches three times by itself, then reports recovery as exhausted", async () => {
  const { host, terminal, show } = connect("capable");
  const live = terminal("a", true);
  show(live);
  host.emitList([running("a")]);
  for (const attempt of [1, 2, 3]) {
    host.terminalStreams()[attempt - 1].emitStatus("closed");
    await vi.waitFor(() =>
      expect(host.terminalStreams()).toHaveLength(attempt + 1),
    );
    expect(live.getState().death).toBeNull();
  }
  const reads = host.calls("terminal.list").length;
  host.terminalStreams()[3].emitStatus("closed");
  expect(live.getState()).toMatchObject({
    death: "recovery-exhausted",
    overlay: "lost",
  });
  // No further recovery was started: it begins with a list read.
  expect(host.calls("terminal.list")).toHaveLength(reads);
  expect(host.terminalStreams()).toHaveLength(4);
});
