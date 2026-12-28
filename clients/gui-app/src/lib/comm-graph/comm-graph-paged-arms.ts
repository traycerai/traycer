import type { HostCommunicationGraphCloudFeedCursor } from "@traycer/protocol/host/epic/communication-graph";
import {
  PagedEnvironmentGraphArm,
  type PagedArmConnection,
  type PagedArmSnapshot,
} from "@/lib/comm-graph/comm-graph-environment-arm";
import type { CommGraphArrival } from "@/lib/comm-graph/comm-graph-events";
import type {
  HeldStretch,
  StretchRow,
  StretchSide,
} from "@/lib/comm-graph/held-stretch";
import type { StretchPosition } from "@/lib/comm-graph/held-stretch-reader";

export interface GraphArmDirectory extends PagedArmConnection {
  readonly poolHostId: string;
  readonly viewerId: string;
  readonly environmentIds: ReadonlyArray<string>;
}

export interface GraphArmRange {
  readonly environmentId: string;
  readonly lifetime: object;
  readonly stretch: HeldStretch;
}

export interface GraphArmRanges {
  readonly ranges: ReadonlyArray<GraphArmRange>;
  readonly ready: boolean;
  readonly failed: boolean;
  readonly caughtUp: boolean;
  readonly arrivals: ReadonlyArray<CommGraphArrival>;
}

interface GraphArmSetPorts {
  readonly isKnownChat: (id: string) => boolean;
  readonly onChange: (withdrawal: boolean) => void;
  readonly onRows: (
    environmentId: string,
    rows: ReadonlyArray<StretchRow> | null,
  ) => void;
}

interface ArmEntry {
  readonly arm: PagedEnvironmentGraphArm;
  window: GraphArmRange | null;
  snapshot: PagedArmSnapshot | null;
}

/** The graph and Office share the task's arm readers and their asked position. */
export class CommGraphPagedArmSet {
  private readonly entries = new Map<string, ArmEntry>();
  private scope: Pick<GraphArmDirectory, "viewerId" | "poolHostId"> | null =
    null;
  private position: StretchPosition = { kind: "live" };
  private toward: StretchSide | null = null;
  private reconciling = false;

  constructor(
    private readonly epicId: string,
    private readonly ports: GraphArmSetPorts,
  ) {}

  /** Reconcile a known list. A directory read that is still out has no list. */
  reconcile(directory: GraphArmDirectory): void {
    if (
      this.scope?.viewerId !== directory.viewerId ||
      this.scope.poolHostId !== directory.poolHostId
    ) {
      this.release();
      this.scope = directory;
    }
    this.reconciling = true;
    try {
      const wanted = new Set(directory.environmentIds);
      for (const [environmentId, entry] of this.entries) {
        if (wanted.has(environmentId)) continue;
        this.entries.delete(environmentId);
        entry.arm.dispose();
      }
      for (const environmentId of wanted) this.bind(directory, environmentId);
    } finally {
      this.reconciling = false;
    }
  }

  ask(position: StretchPosition, toward: StretchSide | null): void {
    this.position = position;
    this.toward = toward;
    this.reconciling = true;
    try {
      for (const { arm } of this.entries.values()) arm.ask(position, toward);
    } finally {
      this.reconciling = false;
    }
  }

  retry(): void {
    for (const { arm } of this.entries.values()) {
      if (arm.getSnapshot().state === "failed") arm.retry();
    }
  }

  refreshKnownChats(mayHaveChanged: ((id: string) => boolean) | null): void {
    for (const { arm } of this.entries.values())
      arm.refreshKnownChats(mayHaveChanged);
  }

  release(): void {
    for (const { arm } of this.entries.values()) arm.dispose();
    this.entries.clear();
    this.scope = null;
  }

  appliedThrough(
    environmentId: string,
  ): HostCommunicationGraphCloudFeedCursor | null {
    return this.entries.get(environmentId)?.arm.appliedThrough ?? null;
  }

  readRanges(): GraphArmRanges {
    const ranges: GraphArmRange[] = [];
    const arrivals: CommGraphArrival[] = [];
    let ready = true;
    let failed = false;
    let caughtUp = true;
    for (const entry of this.entries.values()) {
      const snapshot = entry.arm.getSnapshot();
      if (snapshot.state === "withdrawn") continue;
      if (snapshot.state !== "ready") ready = false;
      if (snapshot.state === "failed") failed = true;
      if (!snapshot.caughtUp) caughtUp = false;
      if (entry.window !== null) ranges.push(entry.window);
      if (snapshot.arrival !== null) arrivals.push(snapshot.arrival);
    }
    return { ranges, ready, failed, caughtUp, arrivals };
  }

  private bind(directory: GraphArmDirectory, environmentId: string): void {
    const existing = this.entries.get(environmentId);
    if (existing !== undefined) {
      existing.arm.bind(directory);
      return;
    }
    const arm = new PagedEnvironmentGraphArm(
      {
        client: directory.client,
        streams: directory.streams,
        poolHostId: directory.poolHostId,
        epicId: this.epicId,
        environmentId,
        isKnownChat: this.ports.isKnownChat,
        onRows: (rows) => this.ports.onRows(environmentId, rows),
      },
      this.position,
      () => this.changed(environmentId),
    );
    this.entries.set(environmentId, { arm, window: null, snapshot: null });
    arm.ask(this.position, this.toward);
  }

  private changed(environmentId: string): void {
    const entry = this.entries.get(environmentId);
    if (entry === undefined) return;
    const previous = entry.snapshot;
    const snapshot = entry.arm.getSnapshot();
    entry.snapshot = snapshot;
    const { window, lifetime } = snapshot;
    if (previous?.window !== window || previous.lifetime !== lifetime) {
      entry.window =
        window === null || lifetime === null
          ? null
          : { environmentId, lifetime, stretch: window.stretch };
    }
    const withdrawal =
      previous !== null &&
      previous.lifetime !== null &&
      previous.lifetime !== lifetime;
    if (!this.reconciling) this.ports.onChange(withdrawal);
  }
}
