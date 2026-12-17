/**
 * A serving computer for `epic.index.subscribe@1.0`, in memory, for tests.
 *
 * It sits UNDER the production stream client (it is an `IStreamClient`), so a
 * client frame the code under test sends is parsed against the contract's
 * client schema before it is answered, and every frame it answers with is
 * parsed by the real client against the server schema. It keeps a whole index
 * and serves it by the contract's rules: levels by range under the fixed
 * order, each row placed by its effective parent ({@link effectiveParents}),
 * folder rows from `relativePath`, filters with the ancestors that reach a
 * match, `childCount` per row, pins at two grades with their ancestor chains
 * and content coverage (`local` only while it plays a computer serving the
 * task), `locate`, budgets and their refusals, generations, and a new
 * authority epoch.
 *
 * Revisions are a hash of what a level would serve to that connection (its
 * rows, total and the epoch), so two equal revisions
 * name the same content and a held range declared again is answered
 * `rangeUnchanged`. A row that moves to another effective parent therefore
 * changes the revision of the level it left and of the level it joined.
 *
 * Timing ({@link FakeEpicIndexLaneMode}). In `"sync"` mode a client frame is
 * answered inside `send`, which is also how a test proves the code under test
 * copes with an answer that arrives before its own call returns. In
 * `"queued"` mode client frames wait until {@link FakeEpicIndexLane.flush}, so
 * a test can put a newer coverage frame in front of an older one's answer. In
 * `"delayed"` mode each client frame is answered on a timer, the caller's
 * `ms` after it reaches the fake, in the order sent. Index changes the test
 * makes are published at once in every mode.
 */
import {
  compareEpicIndexArtifacts,
  compareEpicIndexFolders,
} from "@traycer/protocol/host/epic/index-order";
import {
  EPIC_INDEX_MAX_LEVELS,
  EPIC_INDEX_MAX_PIN_ANSWERS_PER_FRAME,
  EPIC_INDEX_MAX_PINS,
  EPIC_INDEX_MAX_RANGES,
  EPIC_INDEX_MAX_RANGES_PER_LEVEL,
  EPIC_INDEX_MAX_ROWS_PER_RANGE,
  EPIC_INDEX_PIN_FRAME_TARGET_BYTES,
  epicIndexSubscribeClientFrameSchemaV10,
  epicIndexSubscribeOpenRequestSchemaV10,
  epicIndexSubscribeServerFrameSchemaV10,
  type EpicIndexAncestor,
  type EpicIndexArtifact,
  type EpicIndexBudget,
  type EpicIndexContent,
  type EpicIndexContentRefs,
  type EpicIndexDeletedArtifact,
  type EpicIndexFilter,
  type EpicIndexLevelKey,
  type EpicIndexLevelRow,
  type EpicIndexLocalContentRefs,
  type EpicIndexLocatedAnswer,
  type EpicIndexPinAnswer,
  type EpicIndexPinGrade,
  type EpicIndexPosition,
  type EpicIndexSort,
  type EpicIndexSubscribeClientFrameV10,
  type EpicIndexSubscribeServerFrameV10,
} from "@traycer/protocol/host/epic/index-subscribe";
import type { SchemaVersion } from "@traycer/protocol/framework/index";
import type { HostStreamRpcRegistry } from "@traycer/protocol/host/registry";
import type { IStreamClient } from "../../host-transport/i-stream-client";
import type {
  IStreamSession,
  ServerFrameHandler,
  StatusChangeHandler,
  StreamFrameEnvelope,
} from "../../host-transport/i-stream-session";
import { EPIC_INDEX_SUBSCRIBE_METHOD } from "../../host-transport/epic-index-stream-client";

type ServerFrame = EpicIndexSubscribeServerFrameV10;
type ClientFrame = EpicIndexSubscribeClientFrameV10;

/** One live artifact the fake index holds. */
export interface FakeIndexEntry {
  readonly artifact: EpicIndexArtifact;
  /** Confirmed content references, or `null` to answer `unavailable`. */
  readonly content: EpicIndexContentRefs | null;
}

/** The plain folders an artifact sits in under its parent, as a path. */
function folderPathOf(artifact: EpicIndexArtifact): string {
  if (artifact.relativePath === null) return "";
  const segments = artifact.relativePath.split("/");
  return segments.slice(0, -1).join("/");
}

/**
 * Each live artifact's EFFECTIVE parent, by id, `null` for the task root, as
 * the doc comment on `epicIndexLevelKeySchema` states it:
 *
 * - its `parentId` when that names a live artifact the index holds (an entry
 *   of `entries`: `remove` takes a deleted artifact out of them), else the
 *   task root, so a row whose parent is a chat, a deleted artifact or an id
 *   the index does not hold is a root row;
 * - in a loop of live artifacts through `parentId`, the member with the
 *   smallest id has the task root, and every other member its `parentId`.
 *   Ascending id order is the code-unit order (`<` on strings) that breaks
 *   artifact-row ties in `index-order.ts`.
 *
 * Every loop is broken at one member, so effective parents form a forest:
 * whatever follows them from any artifact reaches the root.
 */
function effectiveParents(
  entries: ReadonlyMap<string, FakeIndexEntry>,
): ReadonlyMap<string, string | null> {
  const parents = new Map<string, string | null>();
  for (const [id, entry] of entries) {
    const parentId = entry.artifact.parentId;
    parents.set(
      id,
      parentId !== null && entries.has(parentId) ? parentId : null,
    );
  }
  // Follow each chain until the root, a chain already walked, or a member of
  // this walk, which closes a loop.
  const walked = new Map<string, "onThisWalk" | "done">();
  for (const start of parents.keys()) {
    const path: string[] = [];
    let at: string | null = start;
    while (at !== null && !walked.has(at)) {
      walked.set(at, "onThisWalk");
      path.push(at);
      at = parents.get(at) ?? null;
    }
    if (at !== null && walked.get(at) === "onThisWalk") {
      let smallest = at;
      for (const member of path.slice(path.indexOf(at))) {
        if (member < smallest) smallest = member;
      }
      parents.set(smallest, null);
    }
    for (const member of path) walked.set(member, "done");
  }
  return parents;
}

function hashString(text: string): string {
  // Two FNV-1a passes with different offsets: plenty for a test's revisions.
  let a = 0x811c9dc5;
  let b = 0x01000193;
  for (let index = 0; index < text.length; index += 1) {
    const code = text.charCodeAt(index);
    a = Math.imul(a ^ code, 0x01000193) >>> 0;
    b = Math.imul(b ^ code, 0x5bd1e995) >>> 0;
  }
  return `r${a.toString(36)}${b.toString(36)}${text.length.toString(36)}`;
}

/** What a level serves one connection at one moment. */
interface ComputedLevel {
  readonly rows: readonly EpicIndexLevelRow[];
  readonly revision: string;
}

interface ServedLevel {
  key: EpicIndexLevelKey;
  ranges: readonly { readonly start: number; readonly count: number }[];
  /** The generation of the watch that set this coverage. */
  watchGeneration: number;
  /** The revision this connection last heard for the level. */
  revision: string;
}

interface ServedPin {
  grade: EpicIndexPinGrade;
  /** The last answer sent, as JSON, so an unchanged answer is not re-sent. */
  answered: string;
}

/**
 * The index as one connection reads it. Rebuilt per question; the fake favours being obviously
 * right over being fast. Every walk of the tree here follows effective
 * parents, which form a forest, so each one ends.
 */
class IndexView {
  private readonly parents: ReadonlyMap<string, string | null>;
  /** Children by effective parent id, the task root under `""`. */
  private readonly childrenBySlot = new Map<string, FakeIndexEntry[]>();
  private readonly matchMemo = new Map<string, boolean>();

  constructor(readonly entries: ReadonlyMap<string, FakeIndexEntry>) {
    this.parents = effectiveParents(entries);
    for (const entry of entries.values()) {
      const slot = this.parentOf(entry) ?? "";
      const list = this.childrenBySlot.get(slot);
      if (list === undefined) this.childrenBySlot.set(slot, [entry]);
      else list.push(entry);
    }
  }

  /** The effective parent of a live artifact, `null` for the task root. */
  parentOf(entry: FakeIndexEntry): string | null {
    return this.parents.get(entry.artifact.id) ?? null;
  }

  /** The artifacts whose effective parent is `parentId` (`null`: the root). */
  children(parentId: string | null): readonly FakeIndexEntry[] {
    return this.childrenBySlot.get(parentId ?? "") ?? [];
  }

  matchesSelf(entry: FakeIndexEntry, filter: EpicIndexFilter): boolean {
    const artifact = entry.artifact;
    if (filter.kinds.length > 0 && !filter.kinds.includes(artifact.kind)) {
      return false;
    }
    if (filter.statuses.length > 0) {
      if (artifact.kind !== "ticket" && artifact.kind !== "story") return false;
      if (!filter.statuses.includes(artifact.status)) return false;
    }
    return true;
  }

  /** Whether `entry` is listed under `filter`: it matches, or leads to a match. */
  listed(entry: FakeIndexEntry, filter: EpicIndexFilter): boolean {
    if (filter.kinds.length === 0 && filter.statuses.length === 0) return true;
    const memoKey = `${filter.kinds.join(",")}|${filter.statuses.join(",")}\u0000${entry.artifact.id}`;
    const memo = this.matchMemo.get(memoKey);
    if (memo !== undefined) return memo;
    this.matchMemo.set(memoKey, false);
    const answer =
      this.matchesSelf(entry, filter) ||
      this.children(entry.artifact.id).some((child) =>
        this.listed(child, filter),
      );
    this.matchMemo.set(memoKey, answer);
    return answer;
  }

  /**
   * The rows of the level at `parentId` (`null`: the task root, which lists
   * every artifact whose effective parent it is), inside the folder at
   * `folder` (`""` for the parent itself), under `filter` and `sort`.
   */
  levelRows(
    parentId: string | null,
    folder: string,
    filter: EpicIndexFilter,
    sort: EpicIndexSort,
  ): EpicIndexLevelRow[] {
    const folderRows = new Map<string, { path: string; name: string }>();
    const artifactRows: FakeIndexEntry[] = [];
    const prefix = folder === "" ? "" : `${folder}/`;
    for (const entry of this.children(parentId)) {
      if (!this.listed(entry, filter)) continue;
      const path = folderPathOf(entry.artifact);
      if (path === folder) {
        artifactRows.push(entry);
        continue;
      }
      if (!path.startsWith(prefix) || (folder === "" && path === "")) continue;
      const rest = path.slice(prefix.length);
      const name = rest.split("/")[0];
      const folderPath = `${prefix}${name}`;
      if (!folderRows.has(folderPath)) {
        folderRows.set(folderPath, { path: folderPath, name });
      }
    }
    const folders = [...folderRows.values()].sort((a, b) =>
      compareEpicIndexFolders(a, b, sort),
    );
    artifactRows.sort((a, b) =>
      compareEpicIndexArtifacts(a.artifact, b.artifact, sort),
    );
    const rows: EpicIndexLevelRow[] = [];
    for (const row of folders) {
      rows.push({
        row: "folder",
        path: row.path,
        name: row.name,
        childCount: this.levelRows(parentId, row.path, filter, sort).length,
      });
    }
    for (const entry of artifactRows) {
      rows.push({
        row: "artifact",
        artifact: entry.artifact,
        childCount: this.levelRows(entry.artifact.id, "", filter, sort).length,
      });
    }
    return rows;
  }

  /**
   * The chain above `entry` by effective parents, outermost first, ending at
   * its direct parent: each artifact on the way down, then the folders the
   * next one sits in under it.
   */
  ancestors(entry: FakeIndexEntry): EpicIndexAncestor[] {
    const chain = folderSteps(entry.artifact);
    for (
      let parent = this.parentEntryOf(entry);
      parent !== undefined;
      parent = this.parentEntryOf(parent)
    ) {
      chain.unshift(...folderSteps(parent.artifact), {
        step: "artifact",
        id: parent.artifact.id,
        kind: parent.artifact.kind,
        title: parent.artifact.title,
        folderName: parent.artifact.folderName,
      });
    }
    return chain;
  }

  /** The live artifact that is `entry`'s effective parent; none at the root. */
  parentEntryOf(entry: FakeIndexEntry): FakeIndexEntry | undefined {
    const parentId = this.parentOf(entry);
    return parentId === null ? undefined : this.entries.get(parentId);
  }
}

/** The folder steps an artifact sits in under its effective parent. */
function folderSteps(artifact: EpicIndexArtifact): EpicIndexAncestor[] {
  const folder = folderPathOf(artifact);
  if (folder === "") return [];
  const segments = folder.split("/");
  return segments.map((name, index): EpicIndexAncestor => ({
    step: "folder",
    path: segments.slice(0, index + 1).join("/"),
    name,
  }));
}

/** A server frame and the subscription it was sent on. */
interface OutboundFrame {
  readonly frame: ServerFrame;
  readonly connection: ServedConnection;
  /** Recorded in `deliveredFrames` already: buffered in a held outage. */
  readonly recorded: boolean;
}

/** A client frame waiting out the reply delay of `"delayed"` mode. */
interface DelayedFrame {
  readonly frame: ClientFrame;
  readonly connection: ServedConnection;
  /** Whether its delay has run out. */
  due: boolean;
  readonly cancel: () => void;
}

/** One subscription, as the serving side holds it. */
class ServedConnection {
  latestGeneration = 0;
  deletionsSent: number | null = null;
  readonly levels = new Map<string, ServedLevel>();
  readonly pins = new Map<string, ServedPin>();
  readonly levelCache = new Map<
    string,
    {
      readonly indexVersion: number;
      readonly computed: ComputedLevel;
    }
  >();
}

/** One session on the fake lane, drivable by a test. */
export class FakeEpicIndexLaneSession implements IStreamSession {
  /** Every client frame the code under test sent, parsed. */
  readonly sentFrames: ClientFrame[] = [];
  /** Every server frame this session delivered, in order. */
  readonly deliveredFrames: ServerFrame[] = [];
  closed = false;
  private serverHandler: ServerFrameHandler | null = null;
  private statusHandler: StatusChangeHandler | null = null;
  private status: "connecting" | "open" | "reconnecting" | "closed" =
    "connecting";
  private held = false;
  private openRequestSent = false;
  /** The server side of the current subscription, `null` between them. */
  connection: ServedConnection | null = null;
  /** Client frames waiting for the server: `"queued"` mode, or a held outage. */
  readonly queued: ClientFrame[] = [];
  /** Client frames the server holds in `"delayed"` mode, in the order sent. */
  private readonly delayed: DelayedFrame[] = [];
  /** Server frames produced during a held outage, delivered on resume. */
  private readonly outbound: OutboundFrame[] = [];
  /**
   * Server frames waiting for the client, in the order the server sent them.
   * One drain hands them over; a frame sent while the client handles one
   * waits behind every frame already sent.
   */
  private readonly inbox: OutboundFrame[] = [];
  private draining = false;

  constructor(
    private readonly lane: FakeEpicIndexLane,
    private readonly readParams: () => unknown,
  ) {}

  sendClientFrame(
    envelope: StreamFrameEnvelope,
    _binaryPayload: Uint8Array | null,
  ): void {
    if (this.closed) return;
    if (this.status !== "open" && !this.held) return;
    const frame = epicIndexSubscribeClientFrameSchemaV10.parse(envelope);
    this.sentFrames.push(frame);
    const mode = this.lane.mode;
    if (this.held || mode === "queued") {
      this.queued.push(frame);
      return;
    }
    if (mode === "sync") {
      this.lane.answer(this, frame);
      return;
    }
    this.answerAfter(frame, mode.ms);
  }

  /**
   * Answer `frame` `ms` from now, on the subscription it reached. Frames are
   * answered in the order they reached the server, each once its own delay
   * has run out; a subscription replaced meanwhile never answers them.
   */
  private answerAfter(frame: ClientFrame, ms: number): void {
    const connection = this.connection;
    // As `answer` drops a frame that reaches no subscription.
    if (connection === null) return;
    const handle = setTimeout(() => {
      entry.due = true;
      this.answerDue();
    }, ms);
    const entry: DelayedFrame = {
      frame,
      connection,
      due: false,
      cancel: () => {
        clearTimeout(handle);
      },
    };
    this.delayed.push(entry);
  }

  private answerDue(): void {
    for (
      let head = this.delayed.at(0);
      head !== undefined && head.due;
      head = this.delayed.at(0)
    ) {
      this.delayed.shift();
      if (this.closed || this.connection !== head.connection) continue;
      this.lane.answer(this, head.frame);
    }
  }

  /** The server forgets the frames it was holding for the reply delay. */
  private forgetDelayed(): void {
    for (const entry of this.delayed.splice(0)) entry.cancel();
  }

  onServerFrame(handler: ServerFrameHandler): void {
    this.serverHandler = handler;
  }

  /**
   * The stream client installs this handler last, so an auto-connecting lane
   * opens the subscription here: every handler is in place to hear it.
   */
  onStatusChange(handler: StatusChangeHandler): void {
    this.statusHandler = handler;
    if (this.lane.autoConnect && this.status === "connecting") this.connect();
  }

  requestReconnect(): void {
    if (this.closed) return;
    this.drop();
    this.connect();
  }

  hasSentOpenRequest(): boolean {
    return this.openRequestSent;
  }

  getNegotiatedSchemaVersion(): SchemaVersion | null {
    return this.status === "open" ? { major: 1, minor: 0 } : null;
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    this.connection = null;
    this.queued.length = 0;
    this.forgetDelayed();
    this.outbound.length = 0;
    this.status = "closed";
    this.statusHandler?.("closed", { kind: "caller" }, null, null);
  }

  /** Open a fresh subscription: the server reads the open request and leads with `standing`. */
  connect(): void {
    if (this.closed) return;
    this.forgetDelayed();
    this.status = "open";
    this.held = false;
    this.openRequestSent = true;
    this.statusHandler?.("open", null, null, null);
    // Parsed as the wire would: an open request the contract refuses is a
    // defect of the code under test.
    epicIndexSubscribeOpenRequestSchemaV10.parse(this.readParams());
    this.lane.open(this);
  }

  /** The subscription is gone: the server forgets its coverage. */
  drop(): void {
    if (this.closed) return;
    this.connection = null;
    this.queued.length = 0;
    this.forgetDelayed();
    this.outbound.length = 0;
    this.status = "reconnecting";
    this.held = false;
    this.statusHandler?.("reconnecting", null, null, null);
  }

  /** The stream ends for good, as the host's fatal error ends it. */
  closeFatally(): void {
    if (this.closed) return;
    this.connection = null;
    this.queued.length = 0;
    this.forgetDelayed();
    this.outbound.length = 0;
    this.status = "closed";
    this.statusHandler?.(
      "closed",
      {
        kind: "fatalError",
        details: {
          code: "CLIENT_CLOSED",
          reason: "the fake lane ended the stream",
          incompatibleMethods: null,
          upgradeGuidance: null,
        },
        signInVerdict: null,
      },
      null,
      null,
    );
  }

  /** The connection is down but the server holds the subscription; sends queue. */
  hold(): void {
    if (this.closed) return;
    this.status = "reconnecting";
    this.held = true;
    this.statusHandler?.("reconnecting", null, null, "held");
  }

  /** The held subscription goes on: frames held on both sides flow in order. */
  resume(): void {
    if (this.closed) return;
    this.status = "open";
    this.held = false;
    // Ahead of anything the resume itself provokes.
    this.inbox.push(...this.outbound.splice(0));
    this.statusHandler?.("open", null, null, "continued");
    this.drain();
    const mode = this.lane.mode;
    if (mode === "sync") {
      this.lane.flushSession(this);
    } else if (mode !== "queued") {
      // Frames sent during the outage reach the server now.
      for (const frame of this.queued.splice(0)) {
        this.answerAfter(frame, mode.ms);
      }
    }
  }

  isOpen(): boolean {
    return this.status === "open" && this.connection !== null;
  }

  deliver(frame: ServerFrame): void {
    this.deliverAll([frame]);
  }

  /**
   * Deliver `frames` as one server operation, in order: nothing the client's
   * handling of them provokes on this lane goes between them. Sent from
   * outside the client's handling of a frame, they arrive before this
   * returns.
   */
  deliverAll(frames: readonly ServerFrame[]): void {
    const connection = this.connection;
    if (this.closed || connection === null) return;
    for (const frame of frames) {
      this.inbox.push({
        // Parsed as the wire would: a frame the contract refuses is a fake
        // defect.
        frame: epicIndexSubscribeServerFrameSchemaV10.parse(frame),
        connection,
        recorded: false,
      });
    }
    this.drain();
  }

  private drain(): void {
    if (this.draining) return;
    this.draining = true;
    try {
      for (
        let next = this.inbox.shift();
        next !== undefined;
        next = this.inbox.shift()
      ) {
        this.handOver(next);
      }
    } finally {
      this.draining = false;
    }
  }

  private handOver(next: OutboundFrame): void {
    // A subscription replaced from a callback of an earlier frame hears
    // nothing more of the old one.
    if (this.closed || this.connection !== next.connection) return;
    if (!next.recorded) this.deliveredFrames.push(next.frame);
    if (this.held) {
      this.outbound.push({ ...next, recorded: true });
      return;
    }
    if (this.status !== "open") return;
    this.serverHandler?.({ ...next.frame }, null);
  }

  /**
   * Hand the client a frame as the transport would, without this fake's own
   * parse and record, so a measurement times only what the client does with
   * it. The caller builds a frame the contract accepts.
   */
  deliverUnparsed(frame: ServerFrame): void {
    if (this.closed || this.connection === null || this.status !== "open") {
      return;
    }
    this.serverHandler?.({ ...frame }, null);
  }

  sentOfKind<Kind extends ClientFrame["kind"]>(
    kind: Kind,
  ): Extract<ClientFrame, { readonly kind: Kind }>[] {
    return this.sentFrames.filter(
      (frame): frame is Extract<ClientFrame, { readonly kind: Kind }> =>
        frame.kind === kind,
    );
  }

  deliveredOfKind<Kind extends ServerFrame["kind"]>(
    kind: Kind,
  ): Extract<ServerFrame, { readonly kind: Kind }>[] {
    return this.deliveredFrames.filter(
      (frame): frame is Extract<ServerFrame, { readonly kind: Kind }> =>
        frame.kind === kind,
    );
  }
}

/**
 * When the fake answers a client frame: `"sync"` inside `send`, `"queued"` at
 * {@link FakeEpicIndexLane.flush}, and `"delayed"` on a timer `ms` after the
 * frame reaches it, without a `flush`. A held outage queues frames in every
 * mode; on `resume`, `"delayed"` starts their delay.
 */
export type FakeEpicIndexLaneMode =
  | "sync"
  | "queued"
  | { readonly kind: "delayed"; readonly ms: number };

export interface FakeEpicIndexLaneOptions {
  /** Whether a subscription opens as soon as its stream client is wired. */
  readonly autoConnect: boolean;
  readonly mode: FakeEpicIndexLaneMode;
}

type RefusalTarget = Extract<
  ServerFrame,
  { readonly kind: "refused" }
>["refusal"];
type RefusalReason = Extract<
  ServerFrame,
  { readonly kind: "refused" }
>["reason"];
type PinEntry = Extract<
  ServerFrame,
  { readonly kind: "pins" }
>["answers"][number];
type LocatedStep = Extract<
  EpicIndexLocatedAnswer,
  { readonly result: "found" }
>["steps"][number];

const UTF8 = new TextEncoder();
const NO_FILTER: EpicIndexFilter = { statuses: [], kinds: [] };
const ANY_SORT: EpicIndexSort = { field: "updated", direction: "desc" };

/**
 * The serving computer and the `IStreamClient` the code under test is given.
 * Methods other than `epic.index.subscribe` are refused: hand this only to
 * the index lane's stream client.
 */
export class FakeEpicIndexLane implements IStreamClient<HostStreamRpcRegistry> {
  readonly instanceId = "fake-epic-index-lane";
  readonly sessions: FakeEpicIndexLaneSession[] = [];
  readonly autoConnect: boolean;
  /** Read at each client frame, so a test can change it between them. */
  mode: FakeEpicIndexLaneMode;
  authorityEpoch = "epoch-1";
  /** Whether the index is held as confirmed, as every `standing` says. */
  private indexConfirmed = true;
  /**
   * Whom the fake plays: a computer serving the task, which answers `local`
   * content from its own view, or Traycer cloud, which never does.
   */
  private playing: "host" | "cloud" = "host";
  /** Content held in the serving computer's own view only, by artifact id. */
  private readonly localContent = new Map<string, EpicIndexLocalContentRefs>();
  private readonly entries = new Map<string, FakeIndexEntry>();
  private readonly deleted = new Map<string, EpicIndexDeletedArtifact>();
  private deletionsRevision = 1;
  /** Bumped on every change to the index, so cached levels are read again. */
  private indexVersion = 0;

  constructor(options: FakeEpicIndexLaneOptions) {
    this.autoConnect = options.autoConnect;
    this.mode = options.mode;
  }

  // ─── IStreamClient ──────────────────────────────────────────────────────

  subscribe(method: string, params: unknown): FakeEpicIndexLaneSession {
    return this.subscribeWithParamsProvider(method, () => params);
  }

  subscribeWithParamsProvider(
    method: string,
    paramsProvider: (onWireVersion: SchemaVersion | null) => unknown,
  ): FakeEpicIndexLaneSession {
    if (method !== EPIC_INDEX_SUBSCRIBE_METHOD) {
      throw new Error(
        `The fake index lane serves only ${EPIC_INDEX_SUBSCRIBE_METHOD}, not ${method}.`,
      );
    }
    const session = new FakeEpicIndexLaneSession(this, () =>
      paramsProvider({ major: 1, minor: 0 }),
    );
    this.sessions.push(session);
    return session;
  }

  getMethodSchemaVersion(): SchemaVersion | null {
    return { major: 1, minor: 0 };
  }

  /** The latest session, which is the one a test usually drives. */
  get session(): FakeEpicIndexLaneSession {
    const session = this.sessions.at(-1);
    if (session === undefined) throw new Error("No index lane session yet.");
    return session;
  }

  // ─── The index, as a test changes it ────────────────────────────────────

  /** Add or replace artifacts, then publish to every connection. */
  upsert(entries: readonly FakeIndexEntry[]): void {
    for (const entry of entries) {
      this.entries.set(entry.artifact.id, entry);
      if (this.deleted.delete(entry.artifact.id)) this.deletionsRevision += 1;
    }
    this.indexVersion += 1;
    this.publish(false);
  }

  /** Delete artifacts, each by its marker, then publish. */
  remove(markers: readonly EpicIndexDeletedArtifact[]): void {
    for (const marker of markers) {
      this.entries.delete(marker.id);
      this.localContent.delete(marker.id);
      this.deleted.set(marker.id, marker);
    }
    this.deletionsRevision += 1;
    this.indexVersion += 1;
    this.publish(false);
  }

  /**
   * Play a computer serving the task or Traycer cloud; every pin whose answer
   * changes is answered again.
   */
  playAs(role: "host" | "cloud"): void {
    this.playing = role;
    this.publish(false);
  }

  /**
   * Hold `refs` as the content of `artifactId` in the serving computer's own
   * view, or `null` for none. While the fake plays a host it answers them
   * `local` over any confirmed content, as for a write not yet acknowledged;
   * every pin whose answer changes is answered again.
   */
  setLocalContent(
    artifactId: string,
    refs: EpicIndexLocalContentRefs | null,
  ): void {
    if (refs === null) {
      this.localContent.delete(artifactId);
    } else {
      this.localContent.set(artifactId, refs);
    }
    this.publish(false);
  }

  entry(artifactId: string): FakeIndexEntry | undefined {
    return this.entries.get(artifactId);
  }

  /**
   * A new authority epoch: every connection gets a `standing` naming it, fresh
   * content for every covered range, a fresh answer for every pin and a
   * `deletionsChanged`.
   */
  changeAuthorityEpoch(epoch: string): void {
    this.authorityEpoch = epoch;
    this.indexVersion += 1;
    for (const session of this.sessions) {
      const connection = session.connection;
      if (connection === null) continue;
      this.sendStanding(session, connection);
      for (const [levelId, level] of connection.levels) {
        const computed = this.computeLevel(connection, level.key);
        level.revision = computed.revision;
        for (const range of level.ranges) {
          this.sendRange(session, connection, levelId, computed, range);
        }
      }
      this.answerPins(session, connection, [...connection.pins.keys()], true);
      this.sendDeletions(session, connection);
    }
  }

  /**
   * Hold the index as confirmed or not. Every open connection gets a
   * `standing` saying so; coverage is untouched. While it is not, a pin on
   * an id the index does not hold is not answered, and it is answered
   * `unknownId` once the index is confirmed.
   */
  setIndexConfirmed(confirmed: boolean): void {
    if (this.indexConfirmed === confirmed) return;
    this.indexConfirmed = confirmed;
    for (const session of this.sessions) {
      const connection = session.connection;
      if (connection === null) continue;
      this.sendStanding(session, connection);
      // Pins held while the index was unconfirmed are answered now.
      if (confirmed) {
        this.answerPins(
          session,
          connection,
          [...connection.pins.keys()],
          false,
        );
      }
    }
  }

  /** A change to the deleted set with no live row moving: a purge, a restore of a marker. */
  touchDeletions(): void {
    this.deletionsRevision += 1;
    this.publish(false);
  }

  /** Answer every client frame queued in `"queued"` mode, in order. */
  flush(): void {
    for (const session of this.sessions) this.flushSession(session);
  }

  flushSession(session: FakeEpicIndexLaneSession): void {
    while (session.queued.length > 0 && session.isOpen()) {
      const frame = session.queued.shift();
      if (frame !== undefined) this.answer(session, frame);
    }
  }

  // ─── Serving ────────────────────────────────────────────────────────────

  /** Open a fresh subscription: the server leads with `standing` and the deletions cue. */
  open(session: FakeEpicIndexLaneSession): void {
    const connection = new ServedConnection();
    session.connection = connection;
    this.sendStanding(session, connection);
    this.sendDeletions(session, connection);
  }

  answer(session: FakeEpicIndexLaneSession, frame: ClientFrame): void {
    const connection = session.connection;
    if (connection === null) return;
    switch (frame.kind) {
      case "watch":
      case "unwatch":
      case "pin":
      case "unpin":
        if (frame.generation <= connection.latestGeneration) {
          this.refuse(
            session,
            {
              target: "coverage",
              frame: frame.kind,
              generation: frame.generation,
            },
            { reason: "generationNotIncreasing" },
          );
          return;
        }
        connection.latestGeneration = frame.generation;
        this.answerCoverage(session, connection, frame);
        return;
      case "locate":
        this.answerLocate(session, connection, frame);
        return;
      case "ping":
        return;
    }
  }

  private answerCoverage(
    session: FakeEpicIndexLaneSession,
    connection: ServedConnection,
    frame: Extract<
      ClientFrame,
      { readonly kind: "watch" | "unwatch" | "pin" | "unpin" }
    >,
  ): void {
    switch (frame.kind) {
      case "watch":
        this.answerWatch(session, connection, frame);
        return;
      case "unwatch":
        for (const levelId of frame.levelIds) connection.levels.delete(levelId);
        return;
      case "pin": {
        let added = 0;
        for (const pin of frame.pins) {
          if (!connection.pins.has(pin.artifactId)) added += 1;
        }
        if (connection.pins.size + added > EPIC_INDEX_MAX_PINS) {
          for (const pin of frame.pins) connection.pins.delete(pin.artifactId);
          this.refuse(
            session,
            { target: "coverage", frame: "pin", generation: frame.generation },
            { reason: "budget", budget: "pins" },
          );
          return;
        }
        for (const pin of frame.pins) {
          connection.pins.set(pin.artifactId, {
            grade: pin.grade,
            answered: "",
          });
        }
        this.answerPins(
          session,
          connection,
          frame.pins.map((pin) => pin.artifactId),
          true,
        );
        return;
      }
      case "unpin":
        for (const artifactId of frame.artifactIds) {
          connection.pins.delete(artifactId);
        }
        return;
    }
  }

  private answerWatch(
    session: FakeEpicIndexLaneSession,
    connection: ServedConnection,
    frame: Extract<ClientFrame, { readonly kind: "watch" }>,
  ): void {
    const refuseWatch = (reason: RefusalReason): void => {
      for (const level of frame.levels) connection.levels.delete(level.levelId);
      this.refuse(
        session,
        { target: "coverage", frame: "watch", generation: frame.generation },
        reason,
      );
    };
    const budget = this.watchBudget(connection, frame);
    if (budget !== null) {
      refuseWatch({ reason: "budget", budget });
      return;
    }
    for (const level of frame.levels) {
      const computed = this.computeLevel(connection, level.key);
      connection.levels.set(level.levelId, {
        key: level.key,
        ranges: level.ranges.map((range) => ({
          start: range.start,
          count: range.count,
        })),
        watchGeneration: frame.generation,
        revision: computed.revision,
      });
      for (const range of level.ranges) {
        if (range.heldRevision === computed.revision) {
          session.deliver({
            kind: "rangeUnchanged",
            hasBinaryPayload: false,
            authorityEpoch: this.authorityEpoch,
            generation: connection.latestGeneration,
            levelId: level.levelId,
            revision: computed.revision,
            start: range.start,
          });
          continue;
        }
        this.sendRange(session, connection, level.levelId, computed, range);
      }
    }
  }

  private watchBudget(
    connection: ServedConnection,
    frame: Extract<ClientFrame, { readonly kind: "watch" }>,
  ): EpicIndexBudget | null {
    const next = new Map<string, number>();
    for (const [levelId, level] of connection.levels) {
      next.set(levelId, level.ranges.length);
    }
    for (const level of frame.levels) {
      if (level.ranges.length > EPIC_INDEX_MAX_RANGES_PER_LEVEL) {
        return "rangesPerLevel";
      }
      if (
        level.ranges.some(
          (range) => range.count > EPIC_INDEX_MAX_ROWS_PER_RANGE,
        )
      ) {
        return "rowsPerRange";
      }
      next.set(level.levelId, level.ranges.length);
    }
    if (next.size > EPIC_INDEX_MAX_LEVELS) return "levels";
    let total = 0;
    for (const count of next.values()) total += count;
    return total > EPIC_INDEX_MAX_RANGES ? "ranges" : null;
  }

  private sendRange(
    session: FakeEpicIndexLaneSession,
    connection: ServedConnection,
    levelId: string,
    computed: ComputedLevel,
    range: { readonly start: number; readonly count: number },
  ): void {
    const rows = computed.rows.slice(range.start, range.start + range.count);
    session.deliver({
      kind: "range",
      hasBinaryPayload: false,
      authorityEpoch: this.authorityEpoch,
      generation: connection.latestGeneration,
      levelId,
      revision: computed.revision,
      total: computed.rows.length,
      start: range.start,
      rows,
    });
  }

  private sendStanding(
    session: FakeEpicIndexLaneSession,
    connection: ServedConnection,
  ): void {
    // A subscription replaced meanwhile, from a callback of an earlier frame,
    // hears nothing of the old one.
    if (session.connection !== connection) return;
    session.deliver(this.standingFrame());
  }

  private standingFrame(): ServerFrame {
    return {
      kind: "standing",
      hasBinaryPayload: false,
      authorityEpoch: this.authorityEpoch,
      indexConfirmed: this.indexConfirmed,
    };
  }

  private answerPins(
    session: FakeEpicIndexLaneSession,
    connection: ServedConnection,
    artifactIds: readonly string[],
    force: boolean,
  ): void {
    const view = this.viewFor();
    const answers: PinEntry[] = [];
    for (const artifactId of artifactIds) {
      const pin = connection.pins.get(artifactId);
      if (pin === undefined) continue;
      const answer = this.pinAnswer(view, artifactId, pin.grade);
      // `unknownId` is stated only from an index held as confirmed.
      if (answer.state === "unknownId" && !this.indexConfirmed) continue;
      const serialized = JSON.stringify(answer);
      if (!force && serialized === pin.answered) continue;
      pin.answered = serialized;
      answers.push({ artifactId, grade: pin.grade, answer });
    }
    const frameOf = (batched: PinEntry[]) => ({
      kind: "pins" as const,
      hasBinaryPayload: false as const,
      authorityEpoch: this.authorityEpoch,
      generation: connection.latestGeneration,
      answers: batched,
    });
    // The target is the whole serialised frame, in UTF-8 bytes on the wire:
    // the envelope, each answer and the commas between them.
    const envelopeBytes = UTF8.encode(JSON.stringify(frameOf([]))).byteLength;
    let batch: PinEntry[] = [];
    let bytes = envelopeBytes;
    const sendBatch = (): void => {
      if (batch.length === 0) return;
      session.deliver(frameOf(batch));
      batch = [];
      bytes = envelopeBytes;
    };
    for (const answer of answers) {
      const size = UTF8.encode(JSON.stringify(answer)).byteLength;
      if (
        batch.length >= EPIC_INDEX_MAX_PIN_ANSWERS_PER_FRAME ||
        (batch.length > 0 &&
          bytes + 1 + size > EPIC_INDEX_PIN_FRAME_TARGET_BYTES)
      ) {
        sendBatch();
      }
      bytes += batch.length > 0 ? 1 + size : size;
      batch.push(answer);
    }
    sendBatch();
  }

  private pinAnswer(
    view: IndexView,
    artifactId: string,
    grade: EpicIndexPinGrade,
  ): EpicIndexPinAnswer {
    const entry = this.entries.get(artifactId);
    if (entry === undefined) {
      const marker = this.deleted.get(artifactId);
      return marker === undefined
        ? { state: "unknownId" }
        : { state: "deleted", marker };
    }
    const row = {
      artifact: entry.artifact,
      childCount: view.levelRows(entry.artifact.id, "", NO_FILTER, ANY_SORT)
        .length,
      ancestors: view.ancestors(entry),
    };
    if (grade === "row") return { state: "live", row };
    return { state: "live", row, content: this.contentOf(entry) };
  }

  private contentOf(entry: FakeIndexEntry): EpicIndexContent {
    const local =
      this.playing === "host"
        ? this.localContent.get(entry.artifact.id)
        : undefined;
    if (local !== undefined) return { coverage: "local", refs: local };
    if (entry.content === null) return { coverage: "unavailable" };
    return { coverage: "confirmed", refs: entry.content };
  }

  private answerLocate(
    session: FakeEpicIndexLaneSession,
    connection: ServedConnection,
    frame: Extract<ClientFrame, { readonly kind: "locate" }>,
  ): void {
    session.deliver({
      kind: "located",
      hasBinaryPayload: false,
      authorityEpoch: this.authorityEpoch,
      requestId: frame.requestId,
      answer: this.locate(
        connection,
        frame.artifactId,
        frame.sort,
        frame.filter,
      ),
    });
  }

  private locate(
    connection: ServedConnection,
    artifactId: string,
    sort: EpicIndexSort,
    filter: EpicIndexFilter,
  ): EpicIndexLocatedAnswer {
    const entry = this.entries.get(artifactId);
    if (entry === undefined) {
      return this.deleted.has(artifactId)
        ? { result: "deleted" }
        : { result: "unknownId" };
    }
    const view = this.viewFor();
    if (!view.listed(entry, filter)) {
      return { result: "filteredOut" };
    }
    // The artifacts from the outermost one down to the target, by effective
    // parents.
    const chain: FakeIndexEntry[] = [];
    for (
      let at: FakeIndexEntry | undefined = entry;
      at !== undefined;
      at = view.parentEntryOf(at)
    ) {
      chain.unshift(at);
    }
    const steps: LocatedStep[] = [];
    for (const link of chain) {
      const parentId = view.parentOf(link);
      const owner: Extract<EpicIndexPosition, { kind: "folder" }>["parent"] =
        parentId === null
          ? { kind: "root" }
          : { kind: "artifact", artifactId: parentId };
      let position: EpicIndexPosition = owner;
      const folder = folderPathOf(link.artifact);
      let inside = "";
      for (const segment of folder === "" ? [] : folder.split("/")) {
        const path = inside === "" ? segment : `${inside}/${segment}`;
        steps.push(
          this.locatedStep(
            connection,
            { position, sort, filter },
            (row) => row.row === "folder" && row.path === path,
          ),
        );
        position = { kind: "folder", parent: owner, path };
        inside = path;
      }
      steps.push(
        this.locatedStep(
          connection,
          { position, sort, filter },
          (row) =>
            row.row === "artifact" && row.artifact.id === link.artifact.id,
        ),
      );
    }
    return { result: "found", steps };
  }

  private locatedStep(
    connection: ServedConnection,
    key: EpicIndexLevelKey,
    leads: (row: EpicIndexLevelRow) => boolean,
  ): LocatedStep {
    const computed = this.computeLevel(connection, key);
    const offset = computed.rows.findIndex(leads);
    if (offset < 0) throw new Error("The fake lane lost a located row.");
    return {
      position: key.position,
      offset,
      total: computed.rows.length,
      revision: computed.revision,
    };
  }

  private refuse(
    session: FakeEpicIndexLaneSession,
    refusal: RefusalTarget,
    reason: RefusalReason,
  ): void {
    session.deliver({
      kind: "refused",
      hasBinaryPayload: false,
      authorityEpoch: this.authorityEpoch,
      refusal,
      reason,
    });
  }

  private sendDeletions(
    session: FakeEpicIndexLaneSession,
    connection: ServedConnection,
  ): void {
    connection.deletionsSent = this.deletionsRevision;
    session.deliver({
      kind: "deletionsChanged",
      hasBinaryPayload: false,
      authorityEpoch: this.authorityEpoch,
      revision: `d${this.deletionsRevision}`,
    });
  }

  private viewFor(): IndexView {
    return new IndexView(this.entries);
  }

  private computeLevel(
    connection: ServedConnection,
    key: EpicIndexLevelKey,
  ): ComputedLevel {
    const cacheKey = JSON.stringify(key);
    const cached = connection.levelCache.get(cacheKey);
    if (cached !== undefined && cached.indexVersion === this.indexVersion) {
      return cached.computed;
    }
    const view = this.viewFor();
    const { position } = key;
    let rows: EpicIndexLevelRow[];
    switch (position.kind) {
      case "root":
        rows = view.levelRows(null, "", key.filter, key.sort);
        break;
      case "artifact":
        rows = view.levelRows(position.artifactId, "", key.filter, key.sort);
        break;
      case "folder":
        rows = view.levelRows(
          position.parent.kind === "root" ? null : position.parent.artifactId,
          position.path,
          key.filter,
          key.sort,
        );
        break;
    }
    const computed = {
      rows,
      revision: hashString(JSON.stringify([this.authorityEpoch, key, rows])),
    };
    connection.levelCache.set(cacheKey, {
      indexVersion: this.indexVersion,
      computed,
    });
    return computed;
  }

  private publish(forcePins: boolean): void {
    for (const session of this.sessions) {
      const connection = session.connection;
      if (connection !== null) this.publishTo(session, connection, forcePins);
    }
  }

  /**
   * Tell one connection which covered levels moved, answer its pins whose
   * answer changed (all of them with `forcePins`), and cue the Deleted list.
   */
  private publishTo(
    session: FakeEpicIndexLaneSession,
    connection: ServedConnection,
    forcePins: boolean,
  ): void {
    if (session.connection !== connection) return;
    const changed: { levelId: string; revision: string; total: number }[] = [];
    for (const [levelId, level] of connection.levels) {
      const computed = this.computeLevel(connection, level.key);
      if (computed.revision === level.revision) continue;
      level.revision = computed.revision;
      changed.push({
        levelId,
        revision: computed.revision,
        total: computed.rows.length,
      });
    }
    if (changed.length > 0) {
      session.deliver({
        kind: "levelsChanged",
        hasBinaryPayload: false,
        authorityEpoch: this.authorityEpoch,
        generation: connection.latestGeneration,
        levels: changed,
      });
    }
    this.answerPins(
      session,
      connection,
      [...connection.pins.keys()],
      forcePins,
    );
    if (connection.deletionsSent !== this.deletionsRevision) {
      this.sendDeletions(session, connection);
    }
  }
}
