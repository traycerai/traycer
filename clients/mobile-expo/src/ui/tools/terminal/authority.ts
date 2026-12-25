import type { IHostStreamClient } from "@traycer-clients/shared/host-transport/host-stream-client";
import {
  getNegotiatedHostMethods,
  getNegotiatedHostMethodVersion,
} from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import { PlainTerminalListStreamClient } from "@traycer-clients/shared/host-transport/plain-terminal-list-stream-client";
import type {
  HostRpcRegistry,
  HostStreamRpcRegistry,
} from "@traycer/protocol/host/registry";
import type { RequestOfMethod } from "@traycer/protocol/host-transport/remote/rpc-types";
import { isMethodIncompatibleClose } from "@traycer/protocol/host-transport/stream-session";
import type {
  PlainTerminalProjection,
  PlainTerminalScope,
} from "@traycer/protocol/host/terminal/plain-schemas";
import {
  adoptPlainTerminalDeletionUnary,
  adoptPlainTerminalUnary,
  capturePlainTerminalProjectionBarrier,
  getPlainTerminal,
  markPlainTerminalStreamIncompatible,
  plainTerminalAuthorityCanMutate,
  plainTerminalCapabilityTopology,
  replacePlainTerminalState,
  resolvePlainTerminalCapability,
  setPlainTerminalStreamStatus,
  settlePlainTerminalSnapshot,
  type PlainTerminalCapability,
  type PlainTerminalCollection,
  type PlainTerminalProjectionBarrier,
} from "@/lib/terminals/plain-terminal-authority";
import {
  reconcileTerminalSidebarSessions,
  type ListedTerminalSidebarSession,
  type TerminalSidebarSessionRow,
} from "@/lib/terminals/reconcile-terminal-sidebar-sessions";
import type { ComputerClient, Task } from "../../../client";
import { independentRows } from "./independent";
import type { Grid } from "./page/protocol";

export type Remote = NonNullable<ComputerClient["remote"]>;
export type TerminalRow = TerminalSidebarSessionRow;

type Method =
  | "terminal.list"
  | "terminal.rename"
  | "terminal.kill"
  | "terminal.plain.create"
  | "terminal.plain.rename"
  | "terminal.plain.ensureRunning"
  | "terminal.plain.close"
  | "providers.startTerminalLogin"
  | "managedCommand.start"
  | "managedCommand.stop"
  | "managedCommand.stopRemote"
  | "managedCommand.delete"
  | "managedCommand.configure";

export function call<M extends Method>(
  remote: Remote,
  method: M,
  params: RequestOfMethod<HostRpcRegistry, M>,
) {
  if (remote.signal.aborted) throw new Error("Reconnect to this computer.");
  return remote.session.sendUnary(
    method,
    params,
    null,
    remote.signal,
    null,
    undefined,
    false,
    null,
  );
}

export interface FailedCreate {
  terminalId: string;
  cwd: string;
  message: string;
  retrying: boolean;
}

export interface TerminalListState {
  rows: readonly TerminalRow[];
  failedCreates: readonly FailedCreate[];
  /** Creating, renaming and closing all wait for a fresh list. */
  canMutate: boolean;
  loading: boolean;
  error: string | null;
  /** The computer's home folder, or null while an old one keeps it to itself. */
  homeCwd: string | null;
}

// A list that is still filling in from other computers must not read as empty.
const FLEET_GRACE_MS = 750;

/**
 * One computer's terminals for one task (or its task-less ones), live. The
 * durable list streams. Rows only `terminal.list` knows, such as setup and
 * sign-in terminals, are read when the list opens and after each change.
 */
export class TerminalAuthority {
  readonly remote: Remote;
  readonly scope: PlainTerminalScope;
  private users = 0;
  private stream: PlainTerminalListStreamClient | null = null;
  private stopRecovery: (() => void) | null = null;
  private collection: PlainTerminalCollection | undefined;
  private listed: readonly ListedTerminalSidebarSession[] | null = null;
  private homeCwd: string | null = null;
  private failure: string | null = null;
  private failed: FailedCreate[] = [];
  private creating = new Set<string>();
  private waitedForFleet = false;
  private grace: ReturnType<typeof setTimeout> | undefined;
  private reads = 0;
  private listeners = new Set<() => void>();
  private state: TerminalListState = {
    rows: [],
    failedCreates: [],
    canMutate: false,
    loading: true,
    error: null,
    homeCwd: null,
  };

  constructor(remote: Remote, scope: PlainTerminalScope) {
    this.remote = remote;
    this.scope = scope;
  }

  /** Subscribing holds the stream open. The last one out closes it. */
  readonly subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    if (this.users++ === 0) this.open();
    return () => {
      if (!this.listeners.delete(listener)) return;
      if (--this.users === 0) this.close();
    };
  };
  readonly getState = () => this.state;

  capability(): PlainTerminalCapability {
    const { hostId } = this.remote;
    const resolved = resolvePlainTerminalCapability({
      manifestKnown: getNegotiatedHostMethods(hostId) !== null,
      versionFor: (method) => getNegotiatedHostMethodVersion(hostId, method),
    });
    if (resolved.status !== "capable") return resolved;
    return this.collection?.streamCompatibility === "incompatible"
      ? { status: "legacy" }
      : resolved;
  }

  projection(terminalId: string) {
    return getPlainTerminal(this.collection, this.remote.hostId, terminalId);
  }

  readonly refresh = async () => {
    this.failure = null;
    this.openStream();
    this.publish();
    await this.readList();
  };

  isCreating(terminalId: string) {
    return this.creating.has(terminalId);
  }

  /** Returns at once. The terminal, or its failed create, follows in the list. */
  create(cwd: string, grid: Grid): string {
    const terminalId = `term-${globalThis.crypto.randomUUID()}`;
    void this.sendCreate(terminalId, cwd, grid);
    return terminalId;
  }
  retryCreate(job: FailedCreate, grid: Grid) {
    this.setFailed({ ...job, retrying: true });
    void this.sendCreate(job.terminalId, job.cwd, grid);
  }
  readonly discardCreate = (job: FailedCreate) => {
    this.failed = this.failed.filter((f) => f.terminalId !== job.terminalId);
    this.publish();
  };

  async ensureRunning(terminalId: string, grid: Grid) {
    const barrier = capturePlainTerminalProjectionBarrier(this.collection);
    const { terminal } = await call(
      this.remote,
      "terminal.plain.ensureRunning",
      { terminalId, ...grid },
    );
    this.adopt(terminal, barrier);
  }

  /** `owner` is the row's own computer, which alone may change it. */
  async rename(row: TerminalRow, title: string, owner: Remote) {
    const { sessionId } = row.session;
    if (!row.durable) {
      await call(owner, "terminal.rename", { sessionId, title });
      await this.readList();
      return;
    }
    const barrier = capturePlainTerminalProjectionBarrier(this.collection);
    const { terminal } = await call(owner, "terminal.plain.rename", {
      terminalId: sessionId,
      manualTitle: title,
    });
    this.adopt(terminal, barrier);
  }

  /** Ends the shell and removes the terminal for everyone. */
  async end(row: TerminalRow, owner: Remote) {
    const { sessionId } = row.session;
    if (!row.durable) {
      await call(owner, "terminal.kill", { sessionId });
      this.listed =
        this.listed?.filter((item) => item.sessionId !== sessionId) ?? null;
      this.publish();
      return;
    }
    const barrier = capturePlainTerminalProjectionBarrier(this.collection);
    const { revision } = await call(owner, "terminal.plain.close", {
      terminalId: sessionId,
    });
    this.collection = adoptPlainTerminalDeletionUnary(
      this.collection,
      { hostId: row.hostId, terminalId: sessionId },
      revision,
      barrier,
    );
    this.publish();
  }

  private async sendCreate(terminalId: string, cwd: string, grid: Grid) {
    const barrier = capturePlainTerminalProjectionBarrier(this.collection);
    this.creating.add(terminalId);
    try {
      const { terminal } = await call(this.remote, "terminal.plain.create", {
        terminalId,
        scope: this.scope,
        cwd,
        ...grid,
      });
      this.creating.delete(terminalId);
      this.failed = this.failed.filter((job) => job.terminalId !== terminalId);
      this.adopt(terminal, barrier);
    } catch (error) {
      this.creating.delete(terminalId);
      this.setFailed({
        terminalId,
        cwd,
        message:
          error instanceof Error ? error.message : "Could not create terminal.",
        retrying: false,
      });
    }
  }
  private setFailed(job: FailedCreate) {
    this.failed = [
      ...this.failed.filter((item) => item.terminalId !== job.terminalId),
      job,
    ];
    this.publish();
  }

  private adopt(
    terminal: PlainTerminalProjection,
    barrier: PlainTerminalProjectionBarrier,
  ) {
    this.collection = adoptPlainTerminalUnary(
      this.collection,
      terminal,
      barrier,
    );
    this.publish();
  }

  private open() {
    this.failure = null;
    this.waitedForFleet = false;
    this.grace = setTimeout(() => {
      this.waitedForFleet = true;
      this.publish();
    }, FLEET_GRACE_MS);
    // The first answer also carries the host's method versions, which decide
    // whether it keeps durable terminals at all.
    void this.readList().then(() => this.openStream());
    this.openStream();
  }

  private close() {
    clearTimeout(this.grace);
    this.reads++;
    this.stopRecovery?.();
    this.stopRecovery = null;
    this.stream?.close();
    this.stream = null;
    if (this.collection)
      this.collection = { ...this.collection, streamSnapshotFresh: false };
    this.publish();
  }

  private async readList() {
    const read = ++this.reads;
    try {
      const { sessions, homeCwd } = await call(this.remote, "terminal.list", {
        scope: this.scope,
      });
      if (read !== this.reads) return;
      this.listed = sessions;
      this.homeCwd = homeCwd;
      this.failure = null;
    } catch (error) {
      if (read !== this.reads) return;
      this.failure =
        error instanceof Error ? error.message : "Couldn’t read terminals.";
    }
    this.publish();
  }

  private openStream() {
    const client = this.remote.streamClient;
    if (
      this.users === 0 ||
      this.stream !== null ||
      this.capability().status !== "capable"
    )
      return;
    this.stopRecovery ??= client.subscribeAvailabilityRecovered(() => {
      if (this.stream === null) void this.refresh();
    });
    this.stream = this.subscribeList(client);
  }

  private subscribeList(client: IHostStreamClient<HostStreamRpcRegistry>) {
    let open = false;
    let waiting = false;
    const settle = () => {
      if (!open || !waiting) return;
      waiting = false;
      this.collection = settlePlainTerminalSnapshot(this.collection);
    };
    const stream: PlainTerminalListStreamClient =
      new PlainTerminalListStreamClient({
        wsStreamClient: client,
        servingHostId: this.remote.hostId,
        scope: this.scope,
        callbacks: {
          onState: ({ state }) => {
            this.collection = replacePlainTerminalState(this.collection, state);
            waiting = true;
            settle();
            this.publish();
          },
          onConnectionStatus: (status, reason, _retry, continuity) => {
            open = status === "open";
            if (!open && continuity !== "held") waiting = false;
            if (isMethodIncompatibleClose(reason))
              this.collection = markPlainTerminalStreamIncompatible(
                this.collection,
              );
            else if (continuity === "held" && this.collection)
              this.collection = { ...this.collection, streamStatus: status };
            else
              this.collection = setPlainTerminalStreamStatus(
                this.collection,
                status,
              );
            settle();
            if (status === "closed" && this.stream === stream)
              this.stream = null;
            this.publish();
          },
        },
      });
    return stream;
  }

  private publish() {
    const capability = this.capability();
    const { rows, incompleteFleet } =
      this.scope.kind === "epic"
        ? reconcileTerminalSidebarSessions({
            epicId: this.scope.epicId,
            servingHostId: this.remote.hostId,
            capability: capability.status,
            topology: plainTerminalCapabilityTopology(capability) ?? "fleet",
            coverage: this.collection?.coverage ?? null,
            listed: this.listed ?? [],
            durableCollection: this.collection,
          })
        : {
            rows: independentRows({
              hostId: this.remote.hostId,
              capability: capability.status,
              listed: this.listed ?? [],
              collection: this.collection,
            }),
            incompleteFleet: false,
          };
    const unread =
      this.listed === null ||
      (capability.status === "capable" && this.collection === undefined);
    const empty = rows.length === 0;
    this.state = {
      rows,
      failedCreates: this.failed.filter(
        (job) => this.projection(job.terminalId) === undefined,
      ),
      canMutate: plainTerminalAuthorityCanMutate(capability, this.collection),
      loading:
        empty &&
        this.failure === null &&
        this.failed.length === 0 &&
        (unread || (incompleteFleet && !this.waitedForFleet)),
      error: empty ? this.failure : null,
      homeCwd: this.homeCwd,
    };
    for (const listener of this.listeners) listener();
  }
}

/** Without a task: the start page's terminals. */
export function scopeOf(task: Task | null): PlainTerminalScope {
  return task ? { kind: "epic", epicId: task.id } : { kind: "independent" };
}

const authorities = new WeakMap<Remote, Map<string, TerminalAuthority>>();
/** The list and an open terminal read the same stream. */
export function terminalAuthority(remote: Remote, scope: PlainTerminalScope) {
  const key = scope.kind === "epic" ? scope.epicId : "";
  const held = authorities.get(remote) ?? new Map<string, TerminalAuthority>();
  authorities.set(remote, held);
  const existing = held.get(key);
  if (existing) return existing;
  const authority = new TerminalAuthority(remote, scope);
  held.set(key, authority);
  return authority;
}
