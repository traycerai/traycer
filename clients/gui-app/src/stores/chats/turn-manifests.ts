import { at, build, ordered, replace, type Slots, TurnMap } from "./turn-slots";
import { TRANSCRIPT_WINDOW_MAX_BYTES } from "@/stores/replica-memory/budget-limits";
import { utf8ByteLength } from "@traycer/protocol/utils/text/utf8";
import type { OpenMessage } from "@traycer/protocol/host/agent/gui/open-harness-wire";
import { accumulateTurnContent } from "@traycer/protocol/host/agent/gui/agent-runtime-accumulator";
import type {
  RecordFrame,
  RecordKey,
  RecordRef,
  TurnBodies,
  TurnManifest,
} from "@traycer/protocol/host/agent/gui/subscribe-records";
import { recordByteLength } from "@traycer/protocol/persistence/chat-transcript/record-bytes";
import type {
  TaggedLedgerEntry,
  TurnInput,
  TurnPublication,
  TurnReducer,
  TurnReduction,
  TurnTarget,
} from "./turn-records";

function keyOf({ kind, id }: RecordKey): string {
  return kind + ":" + id;
}

function refOf({ record, tag }: TaggedLedgerEntry): RecordRef {
  return "role" in record
    ? { kind: "message", id: record.messageId, tag }
    : { kind: "event", id: record.eventId, tag };
}

// Copy only the path to one leaf. Prior publications (including one being
// painted) keep their original tags and bodies, even during a long stream.
interface Slot {
  readonly ref: RecordRef;
  readonly entry: TaggedLedgerEntry | undefined;
}
class Target implements TurnTarget {
  readonly manifest: TurnManifest;
  private missingRefs: readonly RecordRef[] | undefined;
  constructor(
    private readonly structure: Omit<TurnManifest, "order">,
    private readonly indices: ReadonlyMap<string, number>,
    private readonly slots: Slots<Slot> | null,
    readonly missingCount: number,
  ) {
    let order: RecordRef[] | undefined;
    this.manifest = {
      ...structure,
      get order() {
        return (order ??= Array.from(ordered(slots), (slot) => slot.ref));
      },
    };
  }

  static from(
    manifest: TurnManifest,
    lookup: (ref: RecordRef) => TaggedLedgerEntry | undefined,
  ): Target {
    const { order, ...structure } = manifest;
    const indices = new Map<string, number>();
    let missing = 0;
    const slots = order.map((ref, index) => {
      indices.set(keyOf(ref), index);
      const entry = lookup(ref);
      if (!entry) missing++;
      return { ref, entry };
    });
    return new Target(
      structure,
      indices,
      slots.length ? build(slots, 0, slots.length) : null,
      missing,
    );
  }

  slot(key: RecordKey): Slot | undefined {
    const index = this.indices.get(keyOf(key));
    return index === undefined || !this.slots
      ? undefined
      : at(this.slots, index);
  }

  get(key: RecordKey): TaggedLedgerEntry | undefined {
    return this.slot(key)?.entry;
  }

  withoutRows(ids: ReadonlySet<string>): Target {
    const placement = this.structure.placement;
    return new Target(
      {
        ...this.structure,
        placement: {
          ...placement,
          rows: placement.rows.filter((row) => !ids.has(row.rowId)),
        },
      },
      this.indices,
      this.slots,
      this.missingCount,
    );
  }

  withSlot(slot: Slot): Target {
    const index = this.indices.get(keyOf(slot.ref));
    if (index === undefined || !this.slots)
      throw new Error("Unknown turn member");
    const missing =
      this.missingCount +
      Number(!slot.entry) -
      Number(!at(this.slots, index).entry);
    const next = new Target(
      this.structure,
      this.indices,
      replace(this.slots, index, slot),
      missing,
    );
    // Editing a held sibling leaves the missing set (including its tags) intact.
    if (slot.entry && missing === this.missingCount)
      next.missingRefs = this.missingRefs;
    return next;
  }

  get missing(): readonly RecordRef[] {
    if (!this.missingCount) return [];
    if (this.missingRefs) return this.missingRefs;
    const refs: RecordRef[] = [];
    for (const { ref, entry } of ordered(this.slots))
      if (!entry) refs.push(ref);
    this.missingRefs = refs;
    return refs;
  }

  *entries(): Iterable<TaggedLedgerEntry> {
    for (const { entry } of ordered(this.slots)) if (entry) yield entry;
  }
}

function entryFor(
  record: TaggedLedgerEntry["record"],
  tag: string,
  clock: number,
): TaggedLedgerEntry {
  let bytes: number | undefined;
  return {
    record,
    tag,
    servedAt: clock,
    touchedAt: clock,
    get bytes() {
      return (bytes ??= recordByteLength(record));
    },
  };
}

type Assistant = Extract<OpenMessage, { role: "assistant" }>;

function encodedSize(value: object | string): number {
  return utf8ByteLength(JSON.stringify(value));
}

// The accumulator already copied the block array. Avoid serializing it or
// the growing text once per token just to charge its new ledger entry.
function textBytes(
  base: TaggedLedgerEntry,
  before: Assistant,
  after: Assistant,
  { blockId, delta }: { blockId: string; delta: string },
): number {
  const index = before.blocks.findIndex(
    (b) => b.type === "text" && b.blockId === blockId,
  );
  if (index < 0) return recordByteLength(after);
  const prev = before.blocks[index];
  const next = after.blocks[index];
  if (prev.type !== "text" || next.type !== "text")
    return recordByteLength(after);
  // A surrogate pair straddling the append is encoded as one character,
  // where the halves would each have been JSON escapes in isolation.
  const tail = prev.text.slice(-1);
  const added = encodedSize(tail + delta) - encodedSize(tail);
  const envelope = (message: Assistant) =>
    JSON.stringify([message.timestamp, message.blocksVersion]).length;
  return (
    base.bytes +
    added +
    envelope(after) -
    envelope(before) +
    encodedSize({ ...next, text: "" }) -
    encodedSize({ ...prev, text: "" })
  );
}

function advance(
  frame: RecordFrame,
  base: TaggedLedgerEntry | undefined,
  clock: number,
): TaggedLedgerEntry | undefined {
  const { change, to } = frame;
  if (change.op === "whole") return entryFor(change.body.value, to, clock);
  if (!base || change.op === "notice") return undefined;
  const { record } = base;
  if (change.op === "retag")
    return { ...base, tag: to, servedAt: clock, touchedAt: clock };
  if (!("role" in record) || record.role !== "assistant") return undefined;
  const content = accumulateTurnContent(
    { blocks: record.blocks, blocksVersion: record.blocksVersion ?? 0 },
    change.event,
  );
  if (content.blocks === record.blocks) return undefined;
  const after = {
    ...record,
    blocks: content.blocks,
    ...(record.blocksVersion === undefined
      ? {}
      : { blocksVersion: content.blocksVersion }),
    timestamp: change.event.timestamp,
  };
  if (change.event.type !== "text.delta") return entryFor(after, to, clock);
  return {
    record: after,
    tag: to,
    servedAt: clock,
    touchedAt: clock,
    bytes: textBytes(base, record, after, change.event),
  };
}

function* supplied(
  { messages, events, recordTags }: TurnBodies,
  clock: number,
): Iterable<TaggedLedgerEntry> {
  for (const message of messages)
    yield entryFor(message, recordTags.messages[message.messageId], clock);
  for (const event of events)
    yield entryFor(event, recordTags.events[event.eventId], clock);
}

function* owners({ order, placement }: TurnManifest): Iterable<string> {
  for (const ref of order) yield keyOf(ref);
  for (const row of placement.rows) yield "row:" + row.rowId;
}

// A key can change hands between deliveries, including at the same index
// revision. Check exclusivity within each delivery before changing the store.
export function conflictingTurnOwners(turns: readonly TurnManifest[]): boolean {
  const seen = new Set<string>();
  for (const turn of turns) {
    if (seen.has("turn:" + turn.turnId)) return true;
    seen.add("turn:" + turn.turnId);
    for (const key of owners(turn)) {
      if (seen.has(key)) return true;
      seen.add(key);
    }
  }
  return false;
}

function* blockKeys({ record }: TaggedLedgerEntry): Iterable<string> {
  if ("role" in record && record.role === "assistant")
    for (const block of record.blocks) yield block.type + ":" + block.blockId;
}

type IndexPosition = Pick<TurnManifest["placement"], "epoch" | "indexRevision">;

export function precedesIndex(a: IndexPosition, b: IndexPosition): boolean {
  return (
    a.epoch < b.epoch ||
    (a.epoch === b.epoch && a.indexRevision < b.indexRevision)
  );
}

/** One FIFO in one effective chat/view. All state here is local to the fold.
 * Reconnect preserves the last picture. A different scope starts a new fold. */
export function createTurnReducer(): TurnReducer {
  let clock = 0;
  let position: IndexPosition | undefined;
  const live = new Set<string>();
  const targets = new Map<string, Target>();
  const published = new Map<string, Target>();
  const frozen = new Set<string>();
  const check = new Set<string>();
  const linked = new Map<string, ReadonlySet<string>>();
  const targetOwners = new Map<string, string>();
  const drawnOwners = new Map<string, string>();
  const retainedBlocks = new Map<string, Set<string>>();
  const offers = new Map<string, TaggedLedgerEntry>();
  let offerSnapshot: ReadonlyMap<string, TaggedLedgerEntry> | undefined;
  let bytes = 0;
  let snapshot = copyStructure();

  function copyStructure() {
    return {
      current: TurnMap.snapshot(targets),
      visible: TurnMap.snapshot(published),
      waiting: new Set(frozen),
      checking: new Set(check),
      links: new Map(linked),
    };
  }

  function forget(key: string) {
    const prev = offers.get(key);
    if (prev) {
      bytes -= prev.bytes;
      offers.delete(key);
      offerSnapshot = undefined;
    }
  }

  function take(ref: RecordRef) {
    const key = keyOf(ref);
    const entry = offers.get(key);
    if (entry?.tag !== ref.tag) return undefined;
    forget(key);
    return entry;
  }

  // Structural frames can overlap while the first is still waiting. Keep
  // the union until every member can be replaced in the same publication.
  function link(ids: Iterable<string>) {
    const set = new Set<string>();
    for (const id of ids) {
      if (set.has(id)) continue;
      for (const member of linked.get(id) ?? [id]) set.add(member);
    }
    if (set.size > 1) for (const id of set) linked.set(id, set);
  }

  function linkBlocks(id: string, entry: TaggedLedgerEntry) {
    if (!retainedBlocks.size) return;
    for (const key of blockKeys(entry))
      for (const owner of retainedBlocks.get(key) ?? [])
        if (owner !== id && frozen.has(owner) && !linked.get(id)?.has(owner))
          link([id, owner]);
  }

  function retire(id: string) {
    const previous = published.get(id);
    if (!previous) return;
    for (const key of owners(previous.manifest)) drawnOwners.delete(key);
    if (retainedBlocks.size)
      for (const entry of previous.entries())
        for (const key of blockKeys(entry)) {
          const set = retainedBlocks.get(key);
          if (set?.delete(id) && !set.size) retainedBlocks.delete(key);
        }
    published.delete(id);
  }

  function finish(touched: Set<string>) {
    for (const id of touched) {
      const group = linked.get(id) ?? new Set([id]);
      const ready = new Map<string, Target>();
      for (const member of group) {
        touched.delete(member);
        const t = targets.get(member);
        if (t && !check.has(member) && !t.missingCount) ready.set(member, t);
        frozen.add(member);
      }
      if (ready.size !== group.size) continue;
      for (const member of group) {
        retire(member);
        linked.delete(member);
        frozen.delete(member);
      }
      for (const [member, t] of ready) {
        // Empty owners participate in a move until all siblings are
        // ready. Only a listed hidden slot must still suppress a hole.
        if (
          !t.manifest.order.length &&
          (t.manifest.state === "removed" ||
            !t.manifest.placement.rows.some(
              (row) => row.hidden && row.ordinal !== null,
            ))
        ) {
          live.delete(member);
          targets.delete(member);
          for (const key of owners(t.manifest)) targetOwners.delete(key);
          continue;
        }
        published.set(member, t);
        for (const key of owners(t.manifest)) {
          drawnOwners.set(key, member);
          forget(key);
        }
        if (t.manifest.dependsOn)
          link([
            member,
            ...t.manifest.dependsOn.filter(
              (id) => targets.get(id)?.manifest.order.length,
            ),
          ]);
      }
    }
  }

  function lookup(ref: RecordRef): TaggedLedgerEntry | undefined {
    const key = keyOf(ref);
    const owner = targetOwners.get(key);
    const staged =
      owner === undefined ? undefined : targets.get(owner)?.get(ref);
    if (staged?.tag === ref.tag) return staged;
    const old = drawnOwners.get(key);
    const drawn = old === undefined ? undefined : published.get(old)?.get(ref);
    if (drawn?.tag === ref.tag) return drawn;
    return take(ref);
  }

  // All owners in a move are captured at the same point in one FIFO.
  // Keep only its coordinates, even after the last owner disappears.
  function admit(turns: TurnManifest[], baseline: IndexPosition | undefined) {
    const incoming = turns.at(0)?.placement ?? baseline;
    if (!incoming) return true;
    if (position && precedesIndex(incoming, position)) return false;
    const { epoch, indexRevision } = incoming;
    if (
      turns.some(
        ({ placement: p }) =>
          p.epoch !== epoch || p.indexRevision !== indexRevision,
      )
    )
      return false;
    position = { epoch, indexRevision };
    return true;
  }

  // A rename can arrive without the old manifest. Stage its remainder
  // alongside the new owner, just like an explicit two-owner move.
  function displaced(
    old: Target,
    claimed: ReadonlySet<string>,
    retiring: boolean,
  ): Target {
    const { order, placement, ...manifest } = old.manifest;
    const kept = retiring
      ? []
      : order.filter((ref) => !claimed.has(keyOf(ref)));
    const rows = kept.length
      ? placement.rows.filter((row) => !claimed.has("row:" + row.rowId))
      : [];
    return Target.from(
      {
        ...manifest,
        state: kept.length ? "present" : "removed",
        order: kept,
        placement: { ...placement, rows },
      },
      (ref) => old.get(ref),
    );
  }

  function claim(
    turn: TurnManifest,
    ids: ReadonlySet<string>,
    moved: Map<string, Set<string>>,
  ) {
    const id = turn.turnId;
    for (const key of owners(turn)) {
      const drawn = drawnOwners.get(key);
      if (drawn !== undefined && drawn !== id && !linked.get(id)?.has(drawn))
        link([drawn, id]);
      const owner = targetOwners.get(key);
      if (owner === undefined || ids.has(owner)) continue;
      if (!linked.get(id)?.has(owner)) link([owner, id]);
      const claimed = moved.get(owner) ?? new Set<string>();
      claimed.add(key);
      moved.set(owner, claimed);
    }
  }

  function stageMoves(
    next: Map<string, Target>,
    moved: Map<string, Set<string>>,
    snapshot: boolean,
  ) {
    if (snapshot) {
      for (const id of live)
        if (!next.has(id) && !moved.has(id)) moved.set(id, new Set());
    }
    for (const [id, keys] of moved) {
      const old = targets.get(id);
      if (old) next.set(id, displaced(old, keys, snapshot && live.has(id)));
    }
  }

  function updateLive(
    turns: TurnManifest[],
    roster: readonly string[] | undefined,
  ) {
    // A snapshot names every live owner, including an explicit manifest
    // for a turn that just settled. Omitted settled history stays proven
    // across epoch changes on this subscription. Reconnect clears the roster.
    if (roster) {
      live.clear();
      for (const id of roster) live.add(id);
    } else {
      for (const t of turns) {
        if (t.terminal || t.state === "removed") live.delete(t.turnId);
        else if (t.turnId.startsWith("t/")) live.add(t.turnId);
      }
    }
  }

  function replaceTargets(next: Map<string, Target>, touched: Set<string>) {
    for (const [id, t] of next) {
      const old = targets.get(id);
      if (old) for (const key of owners(old.manifest)) targetOwners.delete(key);
      targets.set(id, t);
      check.delete(id);
      touched.add(id);
    }
    for (const [id, t] of next)
      for (const key of owners(t.manifest)) targetOwners.set(key, id);
  }

  function install(
    input: Extract<TurnInput, { kind: "snapshot" | "turn" }>,
    touched: Set<string>,
  ) {
    const { turns } = input;
    const opening = input.kind === "snapshot" ? input : undefined;
    if (!admit(turns, opening?.position)) return;
    const roster = opening?.liveTurnIds;
    const ids = new Set(turns.map((t) => t.turnId));
    if (!roster) link(ids);
    const next = new Map<string, Target>();
    const moved = new Map<string, Set<string>>();
    for (const t of turns) {
      const id = t.turnId;
      if (t.dependsOn) link([id, ...t.dependsOn]);
      claim(t, ids, moved);
      const target = Target.from(t, lookup);
      next.set(id, target);
      if (retainedBlocks.size)
        for (const entry of target.entries()) linkBlocks(id, entry);
    }
    stageMoves(next, moved, input.kind === "snapshot");
    updateLive(turns, roster);
    replaceTargets(next, touched);
  }

  function offer(entry: TaggedLedgerEntry, touched: Set<string>) {
    const ref = refOf(entry);
    const key = keyOf(ref);
    const id = targetOwners.get(key);
    if (id !== undefined) {
      const target = targets.get(id);
      const slot = target?.slot(ref);
      if (target && slot?.ref.tag === ref.tag) {
        if (!slot.entry) {
          targets.set(id, target.withSlot({ ref, entry }));
          linkBlocks(id, entry);
          touched.add(id);
        }
        return;
      }
    }
    // A body can precede a move. Keep only a bounded set of unmatched
    // offers, never as authority and never at the cost of a painted body.
    forget(key);
    offers.set(key, entry);
    offerSnapshot = undefined;
    bytes += entry.bytes;
    for (const oldest of offers.keys()) {
      if (bytes <= TRANSCRIPT_WINDOW_MAX_BYTES) break;
      forget(oldest);
    }
  }

  function invalidate(id: string): void {
    for (const member of linked.get(id) ?? [id]) {
      check.add(member);
      frozen.add(member);
    }
  }

  // Another owner may still draw the same body, even under a different
  // tag after a retag. Only subtract bytes that actually leave the window.
  function unpinned(
    ref: RecordRef,
    previous: TaggedLedgerEntry | undefined,
  ): TaggedLedgerEntry | undefined {
    const owner = drawnOwners.get(keyOf(ref));
    if (
      owner !== undefined &&
      published.get(owner)?.get(ref)?.record === previous?.record
    )
      return undefined;
    return previous;
  }

  function record(
    frame: RecordFrame,
    touched: Set<string>,
  ): Pick<TurnPublication, "changed" | "stagedChange"> {
    const { turnId: id } = frame;
    const ref: RecordRef = {
      kind: frame.recordKind,
      id: frame.id,
      tag: frame.to,
    };
    const target = targets.get(id);
    const slot = target?.slot(ref);
    if (!target || slot?.ref.tag !== frame.from || check.has(id)) {
      invalidate(id);
      return {};
    }
    const updated = advance(frame, slot.entry, clock);
    const entry = updated ?? take(ref);
    const next = target.withSlot({ ref, entry });
    targets.set(id, next);
    const group = linked.get(id);
    if (entry) linkBlocks(id, entry);
    // Taking an offer changes two pins. A new ownership edge changes which
    // groups can publish together. Neither is a single-slot publication.
    if (!updated || group !== linked.get(id) || offers.has(keyOf(ref))) {
      touched.add(id);
      return {};
    }
    if (!frozen.has(id)) {
      published.set(id, next);
      return { changed: { turnId: id, ref } };
    }
    // A folded delta replaces an existing base, so it cannot unblock
    // either this group or a linked owner still awaiting another body.
    if (frame.change.op === "delta") {
      return {
        stagedChange: {
          turnId: id,
          ref,
          before: unpinned(ref, slot.entry),
          after: updated,
        },
      };
    }
    touched.add(id);
    return {};
  }

  function reconnect() {
    position = undefined;
    live.clear();
    frozen.clear();
    check.clear();
    targets.clear();
    targetOwners.clear();
    offers.clear();
    offerSnapshot = undefined;
    bytes = 0;
    retainedBlocks.clear();
    // Dependencies without a picture belong to the retired subscription.
    // A fresh opening can omit those groups forever. Rebuild links to new
    // targets from the retained owners and the incoming manifests.
    const groups = new Set(linked.values());
    linked.clear();
    for (const group of groups)
      link([...group].filter((id) => published.has(id)));
    for (const [id, t] of published) {
      frozen.add(id);
      check.add(id);
      for (const entry of t.entries())
        for (const key of blockKeys(entry)) {
          const set = retainedBlocks.get(key) ?? new Set<string>();
          set.add(id);
          retainedBlocks.set(key, set);
        }
    }
  }

  function evict(ids: readonly string[], touched: Set<string>) {
    for (const id of ids) {
      const target = targets.get(id);
      if (target)
        for (const key of owners(target.manifest)) {
          targetOwners.delete(key);
          forget(key);
        }
      live.delete(id);
      targets.delete(id);
      retire(id);
      frozen.delete(id);
      check.delete(id);
      const group = linked.get(id);
      if (!group) continue;
      for (const member of group) linked.delete(member);
      const rest = [...group].filter((member) => member !== id);
      link(rest);
      for (const member of rest) touched.add(member);
    }
    for (const id of ids) touched.delete(id);
  }

  function prune(
    { epoch, indexRevision, absent }: Extract<TurnInput, { kind: "prune" }>,
    touched: Set<string>,
  ) {
    if (!position || precedesIndex(position, { epoch, indexRevision }))
      position = { epoch, indexRevision };
    const expired: string[] = [];
    for (const [id, rows] of absent) {
      const held = published.get(id);
      if (!held) {
        expired.push(id);
        continue;
      }
      const remaining = held.withoutRows(rows);
      if (
        !remaining.manifest.placement.rows.some((row) => row.ordinal !== null)
      ) {
        expired.push(id);
        continue;
      }
      // Slices share bodies. Remove only the missing placements when a
      // surviving slice still needs the same records.
      published.set(id, remaining);
      const target = targets.get(id);
      if (target)
        targets.set(id, target === held ? remaining : target.withoutRows(rows));
      for (const row of rows) {
        drawnOwners.delete("row:" + row);
        if (targetOwners.get("row:" + row) === id)
          targetOwners.delete("row:" + row);
      }
    }
    evict(expired, touched);
  }

  function nextSnapshot(
    change: Pick<TurnPublication, "changed" | "stagedChange">,
  ) {
    const update = change.changed ?? change.stagedChange;
    if (!update) return copyStructure();
    const id = update.turnId;
    const next = targets.get(id);
    if (!next) throw new Error("Missing changed turn");
    return {
      ...snapshot,
      current: snapshot.current.with(id, next),
      visible: change.changed
        ? snapshot.visible.with(id, next)
        : snapshot.visible,
    };
  }

  function apply(input: TurnInput): TurnReduction {
    clock++;
    let change: Pick<TurnPublication, "changed" | "stagedChange"> = {};
    const touched = new Set<string>();
    switch (input.kind) {
      case "reconnect":
        reconnect();
        break;
      case "prune":
        prune(input, touched);
        break;
      case "evict":
        evict(input.turnIds, touched);
        break;
      case "record":
        change = record(input, touched);
        break;
      case "offerPinned":
        for (const entry of input.entries) offer(entry, touched);
        break;
      case "snapshot":
      case "turn":
      case "offer":
        // Only an attachment invalidates off-tail proof. Auxiliary snapshots
        // on the same FIFO replace just the groups they actually name.
        if (input.kind === "snapshot" && input.revalidate !== false)
          reconnect();
        if (input.kind !== "offer") install(input, touched);
        for (const entry of supplied(input.bodies, clock))
          offer(entry, touched);
        break;
    }
    finish(touched);
    snapshot = nextSnapshot(change);
    // Capture immutable roots for staged iterators retained by older paints.
    const { current, visible, waiting, checking, links } = snapshot;
    const extra = (offerSnapshot ??= new Map(offers));
    // The window can evict an unplaced target without dropping unrelated
    // offers. Both views must be replayable across budget passes.
    const retained = {
      targets: current,
      offers: { [Symbol.iterator]: () => extra.values() },
    };
    return {
      targets: current,
      check: checking,
      publication: {
        ...retained,
        published: visible,
        frozen: waiting,
        linked: links,
        transferBytes: 0,
        ...change,
        staged: {
          *[Symbol.iterator]() {
            yield* extra.values();
            for (const id of waiting) {
              const t = current.get(id);
              if (!t) continue;
              const old = visible.get(id);
              for (const entry of t.entries())
                if (old?.get(refOf(entry)) !== entry) yield entry;
            }
          },
        },
      },
    };
  }
  return { apply };
}
