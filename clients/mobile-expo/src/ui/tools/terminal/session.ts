import { getNegotiatedHostMethodVersion } from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import { TerminalStreamClient } from "@traycer-clients/shared/host-transport/terminal-stream-client";
import {
  resolveTerminalOverlayState,
  type TerminalConnectionOverlayState,
} from "@/components/epic-canvas/renderers/terminal-connection-overlay-state";
import { isTerminalCrashExit } from "@/hooks/terminal/use-terminal-crash-notification";
import { applyTerminalKeyBarLatchToTypedInput } from "@/lib/terminals/terminal-key-bar-latch";
import {
  createTerminalSessionStore,
  type TerminalSessionState,
  type TerminalSessionStoreHandle,
} from "@/stores/terminals/terminal-session-store";
import type { TerminalAuthority } from "./authority";
import { createOutput, type TerminalOutput } from "./output";
import type { Command, Grid, PageEvent } from "./page/protocol";

const DEFAULT_GRID: Grid = { cols: 80, rows: 24 };
// The page may never measure (a dead web process), and the terminal must still
// open.
const MEASURE_TIMEOUT_MS = 2000;
const MAX_RECOVERIES = 3;

export interface LiveState {
  /** `closed`: the shell ended normally and its screen goes away. */
  phase: "starting" | "live" | "failed" | "unavailable" | "closed";
  overlay: TerminalConnectionOverlayState | null;
  error: string | null;
  /** How this terminal first failed here. Kept until the screen goes away. */
  death: "exit" | "recovery-exhausted" | null;
  /** When typed text was dropped because the connection stayed down too long. */
  inputLostAt: number | null;
}

let current: LiveTerminal | null = null;
function attachOnly(terminal: LiveTerminal) {
  if (current !== terminal) current?.pause();
  current = terminal;
}
let lastFit = DEFAULT_GRID;
/** The columns and rows a terminal last had on this phone, for a new one. */
export function likelyGrid() {
  return lastFit;
}

/**
 * One terminal on screen: starts it if it is asleep, attaches to its stream,
 * and recovers when the stream dies. Only one is attached at a time.
 */
export class LiveTerminal {
  private readonly output: TerminalOutput;
  private handle: TerminalSessionStoreHandle | null = null;
  private stops: (() => void)[] = [];
  private grid: Grid | null = null;
  private measureTimer: ReturnType<typeof setTimeout> | undefined;
  private running = false;
  /** Bumped to make the answer of an abandoned start harmless. */
  private episode = 0;
  private starting = false;
  /** The list has held this terminal, so its absence means someone closed it. */
  private seen = false;
  /** The list was read since this attached, so what it lacks is really gone. */
  private checked = false;
  private recoveries = 0;
  private exhausted = false;
  private listeners = new Set<() => void>();
  private state: LiveState = {
    phase: "starting",
    overlay: null,
    error: null,
    death: null,
    inputLostAt: null,
  };

  constructor(
    private readonly authority: TerminalAuthority,
    private readonly terminalId: string,
    private readonly durable: boolean,
    private readonly send: (command: Command) => void,
  ) {
    this.output = createOutput(send);
  }

  readonly subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };
  readonly getState = () => this.state;

  /** Attaches. The screen stays as it was until the host's redraw arrives. */
  resume() {
    if (this.running) return;
    attachOnly(this);
    this.running = true;
    this.stops.push(this.authority.subscribe(() => this.advance()));
    if (!this.durable) this.recheck();
    if (this.grid === null)
      this.measureTimer = setTimeout(() => {
        this.grid ??= DEFAULT_GRID;
        this.advance();
      }, MEASURE_TIMEOUT_MS);
    this.advance();
  }

  /** Detaches. The shell keeps running on its computer. */
  pause() {
    if (current === this) current = null;
    this.running = false;
    clearTimeout(this.measureTimer);
    this.detach();
    for (const stop of this.stops.splice(0)) stop();
  }

  readonly reconnect = () => {
    this.recoveries = 0;
    this.exhausted = false;
    this.detach();
    this.set({ phase: "starting", error: null, overlay: null });
    this.authority.remote.connection.retry();
    const failed = this.failedCreate();
    if (failed) this.authority.retryCreate(failed, this.grid ?? lastFit);
    else this.recheck();
  };
  private recheck() {
    this.checked = false;
    void this.authority.refresh().then(() => {
      this.checked = true;
      this.advance();
    });
  }
  private failedCreate() {
    return this.authority
      .getState()
      .failedCreates.find((job) => job.terminalId === this.terminalId);
  }

  onPage(event: PageEvent) {
    switch (event.type) {
      case "fits":
        this.grid = event.grid;
        lastFit = event.grid;
        this.handle?.store
          .getState()
          .requestResize(event.grid.cols, event.grid.rows);
        return this.advance();
      case "parsed":
        return this.output.parsed(event.ids);
      case "input":
        this.handle?.store
          .getState()
          .writeInput(applyTerminalKeyBarLatchToTypedInput(event.data));
    }
  }

  /** The web process was killed and its page is loading again, empty. */
  pageLost() {
    this.detach();
    this.grid = null;
    if (!this.running) return;
    this.pause();
    this.resume();
  }

  private set(next: Partial<LiveState>) {
    this.state = { ...this.state, ...next };
    for (const listener of this.listeners) listener();
  }

  private detach() {
    this.episode++;
    this.starting = false;
    this.output.clear();
    const { handle } = this;
    this.handle = null;
    handle?.dispose();
  }

  /** Moves on as far as the grid and the terminal's own state allow. */
  private advance() {
    if (!this.running || this.starting || this.grid === null) return;
    const { phase } = this.state;
    if (phase === "failed" || phase === "closed" || phase === "unavailable")
      return;
    if (!this.durable) {
      if (this.handle === null) this.attachListed();
      return;
    }
    const projection = this.authority.projection(this.terminalId);
    if (projection?.runtime.status === "running") {
      this.seen = true;
      if (this.handle === null) this.attach(this.grid);
      return;
    }
    const { canMutate, error } = this.authority.getState();
    if (projection === undefined) {
      const failed = this.failedCreate();
      if (failed && !failed.retrying)
        this.set({ phase: "failed", error: failed.message });
      else if (error) this.set({ phase: "failed", error });
      else if (canMutate && !this.authority.isCreating(this.terminalId)) {
        this.detach();
        this.set({ phase: this.seen ? "closed" : "unavailable" });
      }
      return;
    }
    this.seen = true;
    // Asleep: its shell ended, or its computer restarted.
    if (canMutate) this.wake(this.grid);
  }

  private attachListed() {
    const { rows, loading, error } = this.authority.getState();
    if (rows.some((row) => row.session.sessionId === this.terminalId))
      return this.attach(this.grid ?? DEFAULT_GRID);
    if (error) this.set({ phase: "failed", error });
    else if (!loading && this.checked) this.set({ phase: "unavailable" });
  }

  private wake(grid: Grid) {
    this.detach();
    const { episode } = this;
    this.starting = true;
    this.set({ phase: "starting", overlay: null });
    this.authority.ensureRunning(this.terminalId, grid).then(
      () => {
        if (episode !== this.episode) return;
        this.starting = false;
        if (this.running) this.attach(grid);
      },
      (error: unknown) => {
        if (episode !== this.episode) return;
        this.starting = false;
        this.set({
          phase: "failed",
          error:
            error instanceof Error
              ? error.message
              : "Could not start terminal.",
        });
      },
    );
  }

  private attach(grid: Grid) {
    this.detach();
    const { streamClient, hostId } = this.authority.remote;
    const version = getNegotiatedHostMethodVersion(hostId, "terminal.create");
    this.send({
      type: "hostAnswersColors",
      value:
        version !== null &&
        (version.major > 2 || (version.major === 2 && version.minor >= 1)),
    });
    const handle = createTerminalSessionStore({
      scope: this.authority.scope,
      sessionId: this.terminalId,
      ...grid,
      reattachMode: "live",
      viewer: "presentation",
      streamClientFactory: (args) =>
        new TerminalStreamClient({ wsStreamClient: streamClient, ...args }),
    });
    this.handle = handle;
    handle.store.subscribe((next, previous) => {
      if (this.handle === handle) this.follow(next, previous);
    });
    handle.store.getState().setWriter(this.output.writer);
  }

  private follow(next: TerminalSessionState, previous: TerminalSessionState) {
    if (
      next.effectiveCols !== previous.effectiveCols ||
      next.effectiveRows !== previous.effectiveRows
    ) {
      // Output already received was drawn for the old grid.
      this.output.flush();
      this.send({
        type: "grid",
        grid: { cols: next.effectiveCols, rows: next.effectiveRows },
      });
    }
    if (next.status === "running" && previous.status !== "running") {
      this.recoveries = 0;
      this.exhausted = false;
    }
    if (
      next.status !== previous.status &&
      (next.status === "lost" || next.status === "reaped")
    )
      this.recover();
    if (next.status === "exited" && previous.status !== "exited")
      return this.ended(next);
    const phase = next.snapshotLoaded ? "live" : this.state.phase;
    const overlay = resolveTerminalOverlayState({
      status: next.status,
      connectionStatus: next.connectionStatus,
      recoveryExhausted: this.exhausted,
    });
    if (
      phase !== this.state.phase ||
      overlay !== this.state.overlay ||
      next.lastInputLostAt !== this.state.inputLostAt
    )
      this.set({ phase, overlay, inputLostAt: next.lastInputLostAt });
  }

  private ended(session: TerminalSessionState) {
    const crashed = isTerminalCrashExit({
      ...session,
      isExitSuppressed: () => false,
    });
    // The output stays on screen after a crash. A durable terminal goes to
    // sleep instead, and the list says when to wake it.
    this.set({ phase: "live", overlay: null });
    if (crashed) this.died("exit");
    if (!crashed && !this.durable) {
      this.detach();
      this.set({ phase: "closed" });
    }
  }

  private died(death: LiveState["death"]) {
    if (this.state.death === null) this.set({ death });
  }

  private recover() {
    if (this.recoveries >= MAX_RECOVERIES) {
      this.exhausted = true;
      return this.died("recovery-exhausted");
    }
    this.recoveries++;
    // A list read before the loss can still call the lost shell running.
    const { handle } = this;
    void this.authority.refresh().then(() => {
      if (!this.running || this.handle !== handle) return;
      this.detach();
      this.advance();
    });
  }
}
