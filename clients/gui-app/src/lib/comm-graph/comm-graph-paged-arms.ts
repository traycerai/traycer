import type { HostCommunicationGraphCloudFeedCursor } from "@traycer/protocol/host/epic/communication-graph";
import {
  PagedEnvironmentGraphArm,
  type PagedArmConnection,
  type GraphArmRange,
  type PagedArmSnapshot,
} from "@/lib/comm-graph/comm-graph-environment-arm";
import {
  graphFeedState,
  graphFeedRules,
  type GraphFeedState,
} from "@/lib/comm-graph/comm-graph-feed-state";
import type { CommGraphArrival } from "@/lib/comm-graph/comm-graph-events";
import type { StretchRow, StretchSide } from "@/lib/comm-graph/held-stretch";
import type { StretchPosition } from "@/lib/comm-graph/held-stretch-reader";

export interface GraphArmDirectory extends PagedArmConnection {
  readonly poolHostId: string;
  readonly viewerId: string;
  readonly environmentIds: ReadonlyArray<string>;
}

export interface GraphArmRanges {
  readonly ranges: ReadonlyArray<GraphArmRange>;
  readonly ready: boolean;
  readonly failed: boolean;
  readonly blocked: boolean;
  readonly mayOwnMissingPlace: boolean;
  readonly replayDisconnected: boolean;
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

/** The graph and Office share the task's arm readers and their asked position. */
export class CommGraphPagedArmSet {
  private readonly entries = new Map<string, PagedEnvironmentGraphArm>();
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
      this.scope = {
        viewerId: directory.viewerId,
        poolHostId: directory.poolHostId,
      };
    }
    this.reconciling = true;
    try {
      this.prune(directory.environmentIds);
      for (const environmentId of directory.environmentIds)
        this.bind(directory, environmentId);
    } finally {
      this.reconciling = false;
    }
  }

  prune(environmentIds: ReadonlyArray<string>): void {
    const wanted = new Set(environmentIds);
    for (const [environmentId, arm] of this.entries) {
      if (wanted.has(environmentId)) continue;
      this.entries.delete(environmentId);
      arm.dispose();
    }
  }

  ask(position: StretchPosition, toward: StretchSide | null): void {
    this.position = position;
    this.toward = toward;
    this.reconciling = true;
    try {
      for (const arm of this.entries.values()) arm.ask(position, toward);
    } finally {
      this.reconciling = false;
    }
  }

  retry(): void {
    const failed = [...this.entries.values()].filter(
      (arm) => graphFeedRules[armFeedState(arm.getSnapshot())].retry,
    );
    this.reconciling = true;
    try {
      for (const arm of failed) arm.retry();
    } finally {
      this.reconciling = false;
    }
  }

  refreshKnownChats(mayHaveChanged: ((id: string) => boolean) | null): void {
    for (const arm of this.entries.values())
      arm.refreshKnownChats(mayHaveChanged);
  }

  release(): void {
    for (const arm of this.entries.values()) arm.dispose();
    this.entries.clear();
    this.scope = null;
  }

  readInfo(
    environmentId: string,
    lifetime: object,
  ): {
    readonly appliedThrough: HostCommunicationGraphCloudFeedCursor | null;
    readonly readScope: object | null;
  } {
    const arm = this.entries.get(environmentId);
    if (arm === undefined || arm.getSnapshot().lifetime !== lifetime)
      return { appliedThrough: null, readScope: null };
    return {
      appliedThrough: arm.appliedThrough,
      readScope: arm.getReadScope(),
    };
  }

  readRanges(): GraphArmRanges {
    const ranges: GraphArmRange[] = [];
    const arrivals: CommGraphArrival[] = [];
    let ready = true;
    let failed = false;
    let blocked = false;
    let mayOwnMissingPlace = false;
    let replayDisconnected = false;
    for (const arm of this.entries.values()) {
      const snapshot = arm.getSnapshot();
      const state = armFeedState(snapshot);
      const rule = graphFeedRules[state];
      ready &&= !rule.waits;
      failed ||= rule.retry;
      blocked ||= rule.blocks;
      replayDisconnected ||= rule.waits && snapshot.replayDisconnected;
      mayOwnMissingPlace ||=
        rule.mayOwnMissingPlace || (rule.draws && !snapshot.caughtUp);
      if (snapshot.window !== null) ranges.push(snapshot.window);
      if (snapshot.arrival !== null) arrivals.push(snapshot.arrival);
    }
    return {
      ranges,
      ready,
      failed,
      blocked,
      mayOwnMissingPlace,
      replayDisconnected,
      arrivals,
    };
  }

  private bind(directory: GraphArmDirectory, environmentId: string): void {
    const existing = this.entries.get(environmentId);
    if (existing !== undefined) {
      existing.bind(directory);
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
      (immediate) => {
        if (!this.reconciling) this.ports.onChange(immediate);
      },
    );
    this.entries.set(environmentId, arm);
    arm.ask(this.position, this.toward);
  }
}

function armFeedState(snapshot: PagedArmSnapshot): GraphFeedState {
  return graphFeedState({
    supplied: snapshot.lifetime !== null,
    failed: snapshot.state === "failed",
    ready: snapshot.state === "ready",
    withdrawn: snapshot.state === "withdrawn",
  });
}
