import type { StreamFrameEnvelope } from "@traycer/protocol/host-transport/stream-session";
import type {
  PlainTerminalProjection,
  PlainTerminalRecord,
  PlainTerminalScope,
  RunningPlainTerminalProjection,
} from "@traycer/protocol/host/terminal/plain-schemas";
import {
  terminalSubscribeClientFrameSchemaV17,
  type TerminalSubscribeServerFrameV18,
} from "@traycer/protocol/host/terminal/subscribe";
import type { CanonicalTerminalSessionInfoWithCurrentCwd } from "@traycer/protocol/host/terminal/unary-schemas";
import { refuse } from "../../../../live/sample/host/answers";
import type { SampleArea } from "../../../../live/sample/host/areas";
import type { Grid } from "../page/protocol";
import { SampleScreen } from "./screen";
import { SampleShell } from "./shell";
import { buildLine } from "./words";

const HOME = "/Users/sample";
const SHELL = "/bin/zsh";
const LOG_LINES = 5000;
const GONE = "This terminal is no longer here.";

type Push = (
  frame: TerminalSubscribeServerFrameV18,
  bytes: Uint8Array | null,
) => void;

/** One terminal while its shell runs. */
interface Running {
  readonly screen: SampleScreen;
  readonly shell: SampleShell;
  program: string | null;
}
interface SampleTerminal {
  record: PlainTerminalRecord;
  running: Running | null;
  readonly viewers: Set<Push>;
}

const encoder = new TextEncoder();
const text = { hasBinaryPayload: false } as const;
const bytes = { hasBinaryPayload: true } as const;

const keyOf = (scope: PlainTerminalScope, hostId: string) =>
  scope.kind === "epic" ? `epic ${scope.epicId}` : `start ${hostId}`;

const buildLog = () =>
  Array.from(
    { length: LOG_LINES },
    (_, index) => buildLine(index) + "\r\n",
  ).join("");

/** The terminals of the sample's computers. Nothing in them runs for real. */
export const sampleTerminals: SampleArea = ({ full, hosts }) => {
  const places = new Map<string, SampleTerminal[]>();
  const watchers = new Map<string, Set<() => void>>();
  const online = new Set(
    hosts.flatMap(({ hostId, status }) =>
      status.connectivity === "connectable" ? [hostId] : [],
    ),
  );
  let refuseNext = full;

  function add(
    hostId: string,
    scope: PlainTerminalScope,
    terminalId: string,
    cwd: string,
    manualTitle: string | null,
  ): SampleTerminal {
    const now = new Date().toISOString();
    const terminal: SampleTerminal = {
      record: {
        terminalId,
        hostId,
        scope,
        launch: { cwd, shellCommand: SHELL, shellArgs: ["-l"] },
        manualTitle,
        revision: 1,
        createdAt: now,
        updatedAt: now,
      },
      running: null,
      viewers: new Set(),
    };
    terminalsAt(scope, hostId).push(terminal);
    return terminal;
  }
  function terminalsAt(
    scope: PlainTerminalScope,
    hostId: string,
  ): SampleTerminal[] {
    const key = keyOf(scope, hostId);
    const known = places.get(key);
    if (known !== undefined) return known;
    const made: SampleTerminal[] = [];
    places.set(key, made);
    const own = `${key} terminal`;
    if (scope.kind === "independent") {
      launch(add(hostId, scope, `${own} 1`, `${HOME}/work`, null), "");
      return made;
    }
    const [first, second] = online;
    const folder = `${HOME}/work/storefront`;
    launch(add(first, scope, `${own} 1`, folder, null), buildLog());
    const server = add(first, scope, `${own} 2`, folder, "Dev server");
    launch(server, "").shell.input("dev\r");
    const other = add(
      second,
      scope,
      `${own} 3`,
      `${HOME}/work/payments-api`,
      null,
    );
    launch(other, "").shell.input("top\r");
    const away = hosts.find(({ hostId: id }) => !online.has(id));
    if (full && away !== undefined)
      add(away.hostId, scope, `${own} 4`, `${HOME}/work/design-notes`, null);
    return made;
  }

  /** Starts a shell in it, with `lines` already printed. */
  function launch(terminal: SampleTerminal, lines: string): Running {
    const screen = new SampleScreen(lines);
    const running: Running = {
      screen,
      program: null,
      shell: new SampleShell(screen, {
        cwd: terminal.record.launch.cwd,
        running(program) {
          running.program = program;
          updated(terminal, null);
        },
        exited(code) {
          running.shell.shown(false);
          updated(terminal, code);
          terminal.running = null;
          tell(terminal, {
            kind: "exit",
            ...text,
            sessionId: terminal.record.terminalId,
            exitCode: code,
          });
          changed(terminal.record);
        },
      }),
    };
    terminal.running = running;
    return running;
  }

  function find(hostId: string, terminalId: string): SampleTerminal {
    for (const terminals of places.values())
      for (const terminal of terminals)
        if (
          terminal.record.terminalId === terminalId &&
          terminal.record.hostId === hostId
        )
          return terminal;
    return refuse("NOT_FOUND", GONE);
  }
  function wake(
    terminal: SampleTerminal,
    grid: Grid,
  ): RunningPlainTerminalProjection {
    const running = terminal.running ?? launch(terminal, "");
    if (!running.screen.attached) running.screen.grid = grid;
    changed(terminal.record);
    return awake(terminal, running);
  }
  function awake(
    { record }: SampleTerminal,
    { program, screen }: Running,
  ): RunningPlainTerminalProjection {
    return {
      record,
      runtime: {
        status: "running",
        sessionId: record.terminalId,
        currentCwd: record.launch.cwd,
        activeProcessName: program,
        ...screen.grid,
      },
    };
  }
  function projection(terminal: SampleTerminal): PlainTerminalProjection {
    if (terminal.running !== null) return awake(terminal, terminal.running);
    const status = online.has(terminal.record.hostId) ? "dormant" : "unknown";
    return { record: terminal.record, runtime: { status } };
  }

  function changed({ scope, hostId }: PlainTerminalRecord): void {
    for (const tellWatcher of watchers.get(keyOf(scope, hostId)) ?? [])
      tellWatcher();
  }
  function tell(
    { viewers }: SampleTerminal,
    frame: TerminalSubscribeServerFrameV18,
  ): void {
    for (const push of viewers) push(frame, null);
  }
  function session(
    { record }: SampleTerminal,
    { program, screen }: Running,
    exitCode: number | null,
  ): CanonicalTerminalSessionInfoWithCurrentCwd {
    return {
      sessionId: record.terminalId,
      scope: record.scope,
      sessionKind: "terminal",
      cwd: record.launch.cwd,
      currentCwd: record.launch.cwd,
      shellCommand: record.launch.shellCommand,
      shellArgs: record.launch.shellArgs,
      ...screen.grid,
      status: exitCode === null ? "running" : "exited",
      exitCode,
      exitReason: exitCode === null ? null : "process-exit",
      createdAt: Date.parse(record.createdAt),
      title: record.manualTitle,
      activeProcessName: program,
    };
  }
  /** Its name, its program or its end changed, for the screen and the lists. */
  function updated(terminal: SampleTerminal, exitCode: number | null): void {
    if (terminal.running === null) return;
    tell(terminal, {
      kind: "sessionUpdated",
      ...text,
      sessionId: terminal.record.terminalId,
      session: session(terminal, terminal.running, exitCode),
    });
    if (exitCode === null) changed(terminal.record);
  }
  function resize(terminal: SampleTerminal, { cols, rows }: Grid): void {
    const { running } = terminal;
    if (
      running === null ||
      (running.screen.grid.cols === cols && running.screen.grid.rows === rows)
    )
      return;
    running.screen.grid = { cols, rows };
    tell(terminal, {
      kind: "resized",
      ...text,
      sessionId: terminal.record.terminalId,
      cols,
      rows,
    });
    running.shell.resized();
  }

  return {
    answers: {
      "terminal.list": () => ({ sessions: [], homeCwd: HOME }),
      "terminal.plain.create": (
        { terminalId, scope, cwd, cols, rows },
        { hostId },
      ) => {
        if (refuseNext) {
          refuseNext = false;
          refuse("RPC_ERROR", "This computer is still starting. Try again.");
        }
        return {
          terminal: wake(add(hostId, scope, terminalId, cwd, null), {
            cols,
            rows,
          }),
        };
      },
      "terminal.plain.ensureRunning": (
        { terminalId, cols, rows },
        { hostId },
      ) => ({ terminal: wake(find(hostId, terminalId), { cols, rows }) }),
      "terminal.plain.rename": ({ terminalId, manualTitle }, { hostId }) => {
        const terminal = find(hostId, terminalId);
        terminal.record = {
          ...terminal.record,
          manualTitle,
          revision: terminal.record.revision + 1,
          updatedAt: new Date().toISOString(),
        };
        updated(terminal, null);
        changed(terminal.record);
        return { terminal: projection(terminal) };
      },
      "terminal.plain.close": ({ terminalId }, { hostId }) => {
        const terminal = find(hostId, terminalId);
        const { record } = terminal;
        const all = terminalsAt(record.scope, hostId);
        all.splice(all.indexOf(terminal), 1);
        terminal.running?.shell.shown(false);
        terminal.running = null;
        changed(record);
        return { terminalId, revision: record.revision + 1 };
      },
    },
    streams: {
      "terminal.plain.subscribeList"({ scope }, push, { hostId }) {
        const key = keyOf(scope, hostId);
        const send = () => {
          const terminals = terminalsAt(scope, hostId).map(projection);
          push(
            {
              kind: "state",
              ...text,
              state:
                scope.kind === "epic"
                  ? { coverage: "complete-fleet", scope, terminals }
                  : { coverage: "complete-local", scope, terminals },
            },
            null,
          );
        };
        const all = watchers.get(key) ?? new Set<() => void>();
        watchers.set(key, all.add(send));
        send();
        return {
          receive: () => undefined,
          close: () => void all.delete(send),
        };
      },
      "terminal.subscribe"({ sessionId, cols, rows }, push, { hostId }) {
        const terminal = find(hostId, sessionId);
        const { running } = terminal;
        if (running === null) return refuse("NOT_FOUND", GONE);
        const { screen, shell } = running;
        resize(terminal, { cols, rows });
        const viewer: Push = (frame, payload) => push(frame, payload);
        terminal.viewers.add(viewer);
        viewer(
          {
            kind: "binarySnapshot",
            ...bytes,
            sessionId,
            session: session(terminal, running, null),
          },
          encoder.encode(screen.printed + shell.paint()),
        );
        const detach = screen.attach((data) =>
          viewer(
            { kind: "binaryData", ...bytes, sessionId },
            encoder.encode(data),
          ),
        );
        shell.shown(true);
        return {
          receive(envelope: StreamFrameEnvelope) {
            const frame = terminalSubscribeClientFrameSchemaV17.parse(envelope);
            if (frame.kind !== "write" && frame.kind !== "resize") return;
            viewer(
              {
                kind: "actionAck",
                ...text,
                sessionId,
                clientActionId: frame.clientActionId,
                action: frame.kind,
                status: "accepted",
                reason: null,
                code: null,
              },
              null,
            );
            if (frame.kind === "resize") resize(terminal, frame);
            else if (terminal.running === running) shell.input(frame.data);
          },
          close() {
            terminal.viewers.delete(viewer);
            detach();
            if (!screen.attached) shell.shown(false);
          },
        };
      },
    },
  };
};
