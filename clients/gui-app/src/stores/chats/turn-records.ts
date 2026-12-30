import type {
  OpenChatEvent,
  OpenMessage,
} from "@traycer/protocol/host/agent/gui/open-harness-wire";
import type {
  ReadTurnFrame,
  RecordFrame,
  RecordKey,
  RecordRef,
  ReleaseTurnFrame,
  TurnBodies,
  TurnFrame,
  TurnManifest,
} from "@traycer/protocol/host/agent/gui/subscribe-records";

/** The same immutable object may be pinned by a read and by several rows. */
export interface TaggedLedgerEntry<T = OpenMessage | OpenChatEvent> {
  readonly record: T;
  readonly tag: string;
  readonly bytes: number;
  readonly servedAt: number;
  readonly touchedAt: number;
}

/** Ordered traversal is for structural changes. A token updates one slot. */
export interface TurnSelection {
  readonly manifest: TurnManifest;
  get(key: RecordKey): TaggedLedgerEntry | undefined;
  entries(): Iterable<TaggedLedgerEntry>;
}

export interface TurnTarget extends TurnSelection {
  readonly missing: readonly RecordRef[];
}

export interface TurnPublication {
  readonly published: ReadonlyMap<string, TurnSelection>;
  readonly targets?: ReadonlyMap<string, TurnTarget>;
  readonly offers?: Iterable<TaggedLedgerEntry>;
  readonly linked: ReadonlyMap<string, ReadonlySet<string>>;
  readonly frozen: ReadonlySet<string>;
  /** Pinned beyond the published selection. Count shared bodies once. */
  readonly staged: Iterable<TaggedLedgerEntry>;
  readonly transferBytes: number;
  /** Set only when this is the sole change since the preceding publication. */
  readonly changed?: { readonly turnId: string; readonly ref: RecordRef };
  /** A single staged replacement while another record still blocks publication. */
  readonly stagedChange?: {
    readonly turnId: string;
    readonly ref: RecordRef;
    readonly before: TaggedLedgerEntry | undefined;
    readonly after: TaggedLedgerEntry | undefined;
  };
}

export type TurnInput =
  | TurnFrame
  | RecordFrame
  | {
      kind: "snapshot";
      turns: TurnManifest[];
      liveTurnIds: string[];
      /** Even an empty roster advances the manifest position. */
      position?: Pick<TurnManifest["placement"], "epoch" | "indexRevision">;
      /** False for a rebroadcast on the same subscription. */
      revalidate?: boolean;
      bodies: TurnBodies;
    }
  | { kind: "offer"; bodies: TurnBodies }
  | { kind: "offerPinned"; entries: readonly TaggedLedgerEntry[] }
  | { kind: "evict"; turnIds: readonly string[] }
  | {
      kind: "prune";
      epoch: number;
      indexRevision: number;
      absent: ReadonlyMap<string, ReadonlySet<string>>;
    }
  | { kind: "reconnect" };

export interface TurnReduction {
  readonly targets: ReadonlyMap<string, TurnTarget>;
  readonly publication: TurnPublication;
  /** Unknown or mismatched predecessor. Require new membership before applying more changes. */
  readonly check: ReadonlySet<string>;
}

export interface TurnReducer {
  apply(input: TurnInput): TurnReduction;
}

/** Demand is by group even before the index has assigned ordinals. */
export interface TurnReadPlanner {
  plan(
    state: TurnReduction,
    demand: ReadonlySet<string>,
  ): readonly (ReadTurnFrame | ReleaseTurnFrame)[];
  answered(frame: TurnFrame): readonly TaggedLedgerEntry[] | null;
  release(
    state: TurnReduction,
    turnIds: readonly string[],
  ): readonly ReleaseTurnFrame[];
  readonly retryDelayMs: number | null;
  sendFailed(frame: ReadTurnFrame | ReleaseTurnFrame): void;
  reset(): void;
}
