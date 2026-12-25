import { PLAIN_TERMINAL_FAMILY_VERSION } from "@traycer/protocol/host/terminal/plain-contracts";
import type { PlainTerminalProjection } from "@traycer/protocol/host/terminal/plain-schemas";
import { FakeStreamClient } from "@traycer-clients/shared/host-transport/__testing__/fake-stream-client";
import { recordNegotiatedHostManifest } from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import { vi } from "vitest";
import { PLAIN_TERMINAL_RPC_METHODS } from "@/lib/terminals/plain-terminal-authority";
import type { ListedTerminalSidebarSession } from "@/lib/terminals/reconcile-terminal-sidebar-sessions";
import type { Remote } from "../authority";

type Answer = (params: unknown) => Promise<unknown>;

export function deferred<T>() {
  let resolve: (value: T) => void = () => undefined;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

/** One computer: its unary calls answer from `answers`, its streams are driven by hand. */
export function computer(hostId: string) {
  const streamClient = new FakeStreamClient(false);
  const answers = new Map<string, Answer>([
    ["terminal.list", () => Promise.resolve({ sessions: [], homeCwd: null })],
  ]);
  const sendUnary = vi.fn();
  sendUnary.mockImplementation((method: string, params: unknown) => {
    const answer = answers.get(method);
    return answer ? answer(params) : Promise.reject(new Error(method));
  });
  const retry = vi.fn();
  const remote: Remote = {
    session: { sendUnary },
    streamClient,
    hostId,
    userId: "user",
    signal: new AbortController().signal,
    unaryVersion: () => null,
    connection: {
      get: () => ({ state: "connected", since: 0, refusal: null }),
      subscribe: () => () => undefined,
      retry,
    },
  };
  const streams = (method: string) =>
    streamClient.sessions.filter(
      (_, index) => streamClient.subscribes[index].method === method,
    );
  return {
    remote,
    answers,
    sendUnary,
    listStreams: () => streams("terminal.plain.subscribeList"),
    terminalStreams: () => streams("terminal.subscribe"),
    calls: (method: string) =>
      sendUnary.mock.calls.filter(([name]) => name === method),
    /** Opens the newest durable list stream and sends a replacement state. */
    emitList(terminals: readonly PlainTerminalProjection[]) {
      const stream = streams("terminal.plain.subscribeList").at(-1);
      if (!stream) throw new Error("No list stream");
      stream.emitStatus("open");
      stream.emit(
        {
          kind: "state",
          hasBinaryPayload: false,
          state: {
            coverage: "complete-local",
            scope: { kind: "independent" },
            terminals,
          },
        },
        null,
      );
    },
  };
}

/** Records a handshake: a computer that keeps durable terminals, or an older one. */
export function negotiate(hostId: string, kind: "capable" | "legacy") {
  recordNegotiatedHostManifest(
    hostId,
    kind === "legacy"
      ? {}
      : Object.fromEntries(
          PLAIN_TERMINAL_RPC_METHODS.map((method) => [
            method,
            PLAIN_TERMINAL_FAMILY_VERSION,
          ]),
        ),
  );
}

export function durable(
  hostId: string,
  terminalId: string,
  status: "running" | "dormant",
): PlainTerminalProjection {
  return {
    record: {
      terminalId,
      hostId,
      scope: { kind: "independent" },
      launch: { cwd: "/work/launch", shellCommand: "/bin/sh", shellArgs: [] },
      manualTitle: null,
      revision: 1,
      createdAt: "2026-08-16T10:00:00.000Z",
      updatedAt: "2026-08-16T10:00:00.000Z",
    },
    runtime:
      status === "dormant"
        ? { status }
        : {
            status,
            sessionId: terminalId,
            currentCwd: "/work/live",
            activeProcessName: "vim",
            cols: 80,
            rows: 24,
          },
  };
}

export function listed(
  sessionId: string,
  over: Partial<ListedTerminalSidebarSession>,
): ListedTerminalSidebarSession {
  return {
    sessionId,
    scope: { kind: "independent" },
    sessionKind: "terminal",
    cwd: "/work",
    shellCommand: "/bin/sh",
    shellArgs: [],
    cols: 80,
    rows: 24,
    status: "running",
    exitCode: null,
    createdAt: 1,
    title: null,
    ...over,
  };
}
