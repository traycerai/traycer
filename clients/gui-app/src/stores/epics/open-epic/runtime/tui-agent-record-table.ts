/**
 * The host's registry-backed terminal-agent rows - the terminal twin of
 * `chat-record-table.ts`, and now literally the same reconciliation: both
 * planes are configurations of {@link createRecordTable}, which owns the fence,
 * the per-row revision guard, the absorbing retractions and the change gate.
 *
 * The differences that kept the two implementations apart through the
 * extraction survive as declarations rather than as a second copy of the
 * algorithm: this plane waives the revision guard for doc-over-doc, and has no
 * pending-creation registry. Each is argued below, at the point that holds it.
 *
 * Keying is no longer one of them. This plane keyed rows by id alone until the
 * chat table's owner-collision fix showed the argument for it did not survive
 * an account switch - see the `rowKey` declaration below.
 */
import type { ChatRecordRemovalReason } from "@traycer/protocol/host/epic/chat-records";
import type { RecordListRecencyPatch } from "@traycer/protocol/host/epic/record-list-revision";
import type { TuiAgentRecordSummaryV13 } from "@traycer/protocol/host/epic/tui-agent-records";
import type { TerminalAgentsSlice } from "../types";
import { EMPTY_TERMINAL_AGENTS_SLICE } from "../types";
import {
  isTerminalAgentVisibleToUser,
  terminalAgentSlicesEq,
  tuiAgentRecordsSlice,
} from "../projection-helpers";
import {
  createRecordTable,
  ownerScopedRowKey,
  type RecordTable,
} from "./record-table";
import type { RetainedValueSize } from "@/stores/replica-memory/retained-value-size";

export interface TuiAgentRecordTableSources {
  readonly getCurrentUserId: () => string | null;
  readonly onBeforePublish: () => void;
}

export interface TuiAgentRecordPublication {
  readonly tuiAgentRecords: TerminalAgentsSlice;
  /**
   * Non-null only when a retraction moved. Bypasses the change gate for the
   * same reason the chats' does: a removal that changes no slice (a row this
   * session never held) still has to reach an open tab that is rendering the
   * agent.
   */
  readonly tuiAgentRetractions: Readonly<
    Record<string, ChatRecordRemovalReason>
  > | null;
}

export interface TuiAgentRecordTable {
  retainedRowSize(): RetainedValueSize;
  current(): TerminalAgentsSlice;
  ingestSeq(): number;
  /**
   * The terminal twin of the chat table's - see
   * {@link RecordTable.snapshotIncompleteSeq}.
   */
  snapshotIncompleteSeq(): number;
  /** The delta twin - see {@link RecordTable.deltaIncompleteSeq}. */
  deltaIncompleteSeq(): number;
  /**
   * The `@1.3` row, which is the `@1.2` row plus the SESSION FACET
   * (`sessionState` / `lastExit`). Typed up to it rather than left at `@1.2`
   * so the facet survives in the retained rows: a reaped agent reads as asleep
   * and resumable, and a type that dropped the two keys would leave the
   * sidebar and the tile with no way to say so.
   */
  applyRecords(
    records: readonly TuiAgentRecordSummaryV13[],
    issuedAtSeq: number | null,
  ): TuiAgentRecordPublication | null;
  /**
   * The recency patches an `unchanged` list answer carried - the terminal twin
   * of the chat table's, with the same contract: the recency pair only, under
   * the strictly-exceeds rule, dropped for a row this table does not hold.
   */
  applyTouches(
    patches: readonly RecordListRecencyPatch[],
  ): TuiAgentRecordPublication | null;
  republishForCurrentUser(): TuiAgentRecordPublication | null;
  servesNodeToViewer(nodeId: string, currentUserId: string | null): boolean;
}

/**
 * Whether an incoming terminal-agent row should REPLACE the one held.
 *
 * AUTHORITY FIRST, revision second - and the order is the whole point.
 *
 * A `cloud` row is a read-only replica of an agent on another machine; a
 * `registry` (or `doc`) row is the serving host's own. Comparing revisions
 * first treats the two as interchangeable, and they are not: the host may
 * legitimately answer with an authoritative row at the SAME revision a stale
 * replica already carries - it silently drops a stale replica sitting under a
 * live local row, then serves the local row from its next list - and a
 * revision-first rule rejects it as "not newer". The GUI then keeps the cloud
 * copy for good: it is unlaunchable and unforkable, and because the id WAS in
 * the snapshot, the omission fence cannot remove it either.
 *
 * The doc-over-doc waiver is the clause this plane already had, and it stands
 * unchanged: a doc row has no registry seq to carry, so it ships at
 * `revision: 0` on EVERY answer - `0 > 0` would reject each refresh and freeze
 * that agent at whatever the first answer of the session said. Under `@2` that
 * row is its only source, so the freeze hides a peer-host rename, reparent and
 * archive alike. Two doc reads are the same authority and the later one is
 * newer by construction, being a fresher read of the same map. It stays narrow:
 * the revision guard still applies the moment either side is registry-backed.
 *
 * Keyed on `origin`, NOT on `docResident`, which is the sharper half of what
 * `@1.2` brought. `docResident` is a boolean a REGISTRY row may also carry -
 * it says "the doc map has a copy of me", not "I came from the doc map" - so
 * the old `held.docResident && candidate.docResident` test would waive the
 * revision guard between two registry rows that happen to be doc-resident.
 * `origin` is the authority discriminant and answers the question the waiver
 * is actually about.
 *
 * ## The facet waiver, and why it is NARROW where the chat twin's is not
 *
 * Same race as the chat twin's unknown-home clause: a held row with
 * `sessionState: null` meets an answer that STATES the facet, a fresher read
 * of the same registry row that routinely carries the same revision. `n > n` is false, so without a
 * waiver a reaped agent keeps `null` - "this host cannot know", rendered as
 * ABSENT rather than asleep-and-resumable - for the life of the session. It
 * is asleep, so nothing writes to it, so no later revision ever arrives to
 * carry the repair. That is the symptom this whole epic exists to fix,
 * reached after both the complete-apply rule and the stamp decline have done
 * their jobs correctly.
 *
 * The chat twin waives UNCONDITIONALLY on `held.docResident === null`, and
 * this plane must not, because the two nulls are not the same fact.
 * `docResident: null` is only ever the delta's seed - the resolver stamps
 * every real answer `true` or `false` - so an unknown home is by construction
 * a row awaiting its first answer. `sessionState: null` is a legitimate
 * STEADY STATE: a peer-host row, a cloud replica, a doc-resident entry and a
 * row from a host that predates the facet all rest there forever. Waiving on
 * it unconditionally would retire the revision test permanently for every one
 * of those rows, and a stale in-flight answer could then clobber a newer
 * push. The asymmetry is invisible from inside either function, which is why
 * it is written down here.
 *
 * So the waiver is keyed on the candidate being strictly MORE INFORMATIVE
 * about the facet, at no-lower revision - see {@link statesMoreOfTheFacet}.
 * It can only ever add facet information, never remove it, which is the same
 * "nothing anyone stated is overwritten" property the chat twin gets for free
 * from having a single field.
 */
function tuiAgentRowSupersedes(
  candidate: TuiAgentRecordSummaryV13,
  held: TuiAgentRecordSummaryV13,
): boolean {
  const candidateIsLocal = candidate.origin !== "cloud";
  const heldIsLocal = held.origin !== "cloud";
  if (candidateIsLocal !== heldIsLocal) return candidateIsLocal;
  if (candidate.origin === "doc" && held.origin === "doc") return true;
  // AFTER the authority clauses, deliberately: a cloud candidate against a
  // local held row is refused on authority however much of the facet it
  // states, and this waiver must not reopen that.
  if (
    candidate.revision >= held.revision &&
    statesMoreOfTheFacet(candidate, held)
  ) {
    return true;
  }
  return candidate.revision > held.revision;
}

/**
 * Whether `candidate` says something about the session facet that `held` does
 * not, while saying nothing LESS.
 *
 * Both fields, not `sessionState` alone: at equal revision the two are reads
 * of one row, so a candidate that fills in `lastExit` for an agent already
 * known to be `sleeping` is the same repair one field along, and keying only
 * on `sessionState` would leave "asleep, reason unknown" permanently.
 *
 * The no-loss half is what keeps the waiver one-directional. The row is
 * replaced WHOLE, so without it a candidate that gained `lastExit` while
 * blanking `sessionState` would waive the revision test and lose a stated
 * fact. At equal revision the two should agree and the case should not
 * arise - which is exactly why it is cheap to refuse rather than reason
 * about.
 */
function statesMoreOfTheFacet(
  candidate: TuiAgentRecordSummaryV13,
  held: TuiAgentRecordSummaryV13,
): boolean {
  const gains =
    (held.sessionState === null && candidate.sessionState !== null) ||
    (held.lastExit === null && candidate.lastExit !== null);
  const loses =
    (held.sessionState !== null && candidate.sessionState === null) ||
    (held.lastExit !== null && candidate.lastExit === null);
  return gains && !loses;
}

export function createTuiAgentRecordTable(
  sources: TuiAgentRecordTableSources,
): TuiAgentRecordTable {
  const { getCurrentUserId, onBeforePublish } = sources;

  const table: RecordTable<TuiAgentRecordSummaryV13, TerminalAgentsSlice> =
    createRecordTable<TuiAgentRecordSummaryV13, TerminalAgentsSlice>(
      {
        /**
         * Keyed by `(ownerUserId, tuiAgentId)`, exactly as the chat table is,
         * and for the reason that table's own key comment gives.
         *
         * This previously keyed by `tuiAgentId` alone, on the argument that
         * the host serves the CALLER'S OWN rows only (terminal agents are
         * owner-private per the `epic.listTuiAgents` contract), so within one
         * viewer's answer the id is unambiguous. That argument is true and
         * insufficient, and the old comment named the gap without closing it:
         * rows are RETAINED across an account switch, so the map spans answers
         * to two different viewers even though each answer was unambiguous on
         * its own.
         *
         * What that costs, once the ids collide: `tuiAgentRowSupersedes` falls
         * through to `candidate.revision > held.revision` for two local rows,
         * and the two accounts' revision streams are independent - so a
         * legitimate row whose revision is not greater than the retained
         * stranger's is REJECTED, while `isVisibleToUser` hides the retained
         * one from the new viewer. The agent is simply absent for the rest of
         * the session, with no frame able to correct it.
         *
         * Reachable because the ids are host-minted per account, not globally
         * unique by construction - the same shape of collision the chat table
         * was keyed against in this PR, on the plane its own header calls "the
         * terminal twin".
         */
        rowKey: (row) => ownerScopedRowKey(row.ownerUserId, row.tuiAgentId),
        /**
         * The BARE id, deliberately not the composite `rowKey` above: the
         * retraction map is addressed at the coarseness a removal speaks, which
         * names no owner. The chat table draws the same line for the same
         * reason - retained rows are owner-scoped, removals are not.
         */
        retractionIdOf: (row) => row.tuiAgentId,
        isVisibleToUser: (row, currentUserId) =>
          isTerminalAgentVisibleToUser(row.ownerUserId, currentUserId),
        /** See {@link tuiAgentRowSupersedes}. */
        supersedesOnSnapshot: tuiAgentRowSupersedes,
        supersedesOnUpsert: tuiAgentRowSupersedes,
        recency: {
          // The patch addresses the same owner-scoped identity the rows are
          // keyed by - `id` on the wire is this plane's `tuiAgentId`.
          rowKeyOfPatch: (patch) =>
            ownerScopedRowKey(patch.ownerUserId, patch.id),
          revisionOf: (row) => row.revision,
          /**
           * `origin` and the SESSION FACET are untouched, deliberately. A
           * patch is a registry quiet write and reports neither: re-stamping
           * `origin` would move the row between planes on an answer that never
           * mentioned it (and {@link tuiAgentRowSupersedes} reads authority
           * first for exactly that reason), and blanking `sessionState` would
           * report a sleeping agent as unknown every time it emits a token.
           *
           * `revision` is untouched too, and that one is the shared table's
           * rule rather than this plane's: it describes the row's CONTENT,
           * which a quiet write did not move. See `record-table.ts`'s module
           * doc.
           */
          withPatch: (row, patch) => ({ ...row, updatedAt: patch.updatedAt }),
        },
        buildSlice: (visibleRows) => {
          const next = tuiAgentRecordsSlice(visibleRows);
          return next.allIds.length === 0 ? EMPTY_TERMINAL_AGENTS_SLICE : next;
        },
        slicesEq: terminalAgentSlicesEq,
        emptySlice: EMPTY_TERMINAL_AGENTS_SLICE,
      },
      {
        getCurrentUserId,
        // Provenance marks are captured at the one seam every terminal-agent
        // record write flows through, before the change gate can early-return.
        onBeforePublish,
        // This plane holds no stand-ins, so a row landing retires nothing and a
        // removal changes no state beyond the rows and the retraction itself.
        onRowServed: () => {},
        onUpsertAdmitted: () => {},
        onRemoval: () => false,
      },
    );

  function published(
    publication: {
      readonly slice: TerminalAgentsSlice;
      readonly retractions: Readonly<
        Record<string, ChatRecordRemovalReason>
      > | null;
    } | null,
  ): TuiAgentRecordPublication | null {
    if (publication === null) return null;
    return {
      tuiAgentRecords: publication.slice,
      tuiAgentRetractions: publication.retractions,
    };
  }

  return {
    retainedRowSize: () => table.retainedRowSize(),
    current: () => table.current(),
    ingestSeq: () => table.ingestSeq(),
    snapshotIncompleteSeq: () => table.snapshotIncompleteSeq(),
    deltaIncompleteSeq: () => table.deltaIncompleteSeq(),

    applyRecords: (records, issuedAtSeq) =>
      published(table.applySnapshot(records, issuedAtSeq)),

    applyTouches: (patches) => published(table.applyTouches(patches)),

    republishForCurrentUser: () => published(table.republish()),

    servesNodeToViewer: (nodeId, currentUserId) =>
      table.servesNodeToViewer(nodeId, currentUserId),
  };
}
