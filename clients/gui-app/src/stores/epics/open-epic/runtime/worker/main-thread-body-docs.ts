/**
 * {@link MainThreadBodyDocs} that actually owns the documents — owed #3, the
 * hot half of the hot/cold split.
 *
 * Holds the main-thread live `Y.Doc` and `Awareness` copies for leased
 * `artifact.subscribe` bodies while the worker tier manages cold bytes and
 * stream coverage.
 *
 * Everything here is deliberately keyed by `docKey` and knows nothing about
 * leases, generations or demote state - the lease bridge owns all of that and
 * is free of `yjs` precisely so the two can be tested apart.
 *
 * **The seed rule is the dangerous part.** A `"full"` snapshot whose `docGuid`
 * DIFFERS from what is installed REPLACES the document; it is never applied on
 * top. A body that was deleted and recreated shares no ancestor with what is
 * held, and merging two unrelated Yjs histories is unrecoverable rather than
 * lossy - the result is a document containing both, which no user action can
 * undo. Same guid means same lineage, and Yjs merges those idempotently, so
 * applying is correct there whether the bytes are a snapshot or a delta.
 */
import * as Y from "yjs";
import {
  Awareness,
  applyAwarenessUpdate,
  encodeAwarenessUpdate,
} from "y-protocols/awareness";
import { artifactBodyFragmentName } from "@traycer/protocol/persistence/epic/artifacts";

import type { MainThreadBodyDocs } from "./artifact-body-lease-bridge";
import {
  compactRendererBodyBasis,
  type RendererBodyBasis,
} from "./renderer-body-cut";
import { assertOwedBodyCandidateCanInstall } from "./stage-artifact-body-replay";

/**
 * The origin every byte this store applies ON BEHALF OF THE WORKER carries.
 *
 * Module-private and never exported: its whole purpose is that no other
 * module can produce it, so "did this change come from the editor?" is
 * answerable here by identity rather than by convention.
 *
 * It does DOUBLE DUTY, and missing either half breaks a different thing:
 *  - `installRemote`/`applyRemote`, so a collaborator's edit arriving from the
 *    worker is not observed as local and sent straight back out - an echo the
 *    far end would apply as a no-op, but which loops for as long as two peers
 *    are typing;
 *  - the initial SEED in `install`, which is the half that looks unnecessary.
 *    Without it, materializing a body emits its entire contents as a local
 *    edit the instant it becomes resident. Yjs would merge that harmlessly at
 *    the far end, so nothing breaks visibly - it just ships the whole document
 *    over the wire on every open, which reads as a slow network rather than as
 *    a bug.
 */
const MAIN_BODY_REMOTE_ORIGIN = Symbol("open-epic/main-body-remote");
const RENDERER_BODY_BASIS_FRAME_LIMIT = 64;

/**
 * The traffic this store produces, going OUT to the worker.
 *
 * A named pair rather than positional callbacks: both are
 * `(docKey, Uint8Array) => void`, so an ordering slip compiles clean and
 * routes document updates into the presence channel.
 */
export interface MainThreadBodyDocSinks {
  /** Stage against the candidate and dispatch with the installed document. */
  readonly prepareCarry?: (
    docKey: string,
    docGuid: string,
    doc: Y.Doc,
  ) => ((installedDoc: Y.Doc) => void) | undefined;
  readonly onResidencyChange: (docKey: string | null) => void;
  /**
   * A resident doc was retired or replaced.
   *
   * Separate from `onResidencyChange`: replacing one doc under the same key
   * does not change the resident set, but it does retire every main-only edit
   * that belonged to the previous lineage.
   */
  readonly onDocRetired: (docKey: string) => void;
  readonly needsLocalCutBasis?: (docKey: string) => boolean;
  /**
   * The saved version whose text the window shows. Undefined while it knows
   * none, or only that of a newer copy which is not shown yet: what the person
   * deletes then is not that copy's text.
   */
  readonly knownSeq?: (docKey: string) => number | undefined;
  /** A local edit and its immutable view immediately before the transaction. */
  readonly onLocalDocUpdate: (
    docKey: string,
    update: Uint8Array,
    basis: RendererBodyBasis | undefined,
  ) => void;
  /**
   * Local presence for a resident body: `body/awareness-out`.
   *
   * `localClientId` is read off the very `Awareness` that produced the frame,
   * rather than looked up by `docKey` at the call site. A lookup would be a
   * second path to the same fact, and the two diverge exactly when a body has
   * just been replaced - the moment the id matters most.
   */
  readonly onLocalAwareness: (
    docKey: string,
    frame: Uint8Array,
    localClientId: number,
  ) => void;
}

interface LiveBody {
  readonly doc: Y.Doc;
  readonly awareness: Awareness;
  /**
   * Retained so teardown can detach them. Held on the entry rather than in a
   * side map because they are only ever attached and released with the doc
   * itself, and a listener outliving its document is the leak this whole
   * module is otherwise careful about.
   */
  readonly docHandler: (update: Uint8Array, origin: unknown) => void;
  readonly beforeTransaction: (transaction: Y.Transaction) => void;
  readonly afterTransactions: () => void;
  readonly settleCutBasis: (allCovered: boolean) => void;
  readonly awarenessHandler: (
    changes: { added: number[]; updated: number[]; removed: number[] },
    origin: unknown,
  ) => void;
  /**
   * The identity this document's history descends from, or `null` when none
   * was stated.
   *
   * `null` means no identity was stated, never an absence this side may fill
   * in: `artifact-body-tier.ts` forbids fabricating one because a fabricated
   * guid would be indistinguishable from an authority-stated one.
   */
  docGuid: string | null;
  /**
   * The authority's state vector at the last install, carried for the demote
   * that returns these bytes. Not read here; held so the one object that owns
   * the doc also owns everything said about it.
   */
  hostStateVector: string | null;
}

/**
 * The live docs, plus the two reads the store answers synchronously from them.
 *
 * `fragment` and `awareness` are the members that make this owed #3 rather
 * than a refactor: after the flip they are the ONLY way a main-thread editor
 * can reach a body, because a `Y.XmlFragment` cannot cross a worker boundary
 * and the runtime that used to answer them is on the other side.
 */
type BodyInstall = Parameters<MainThreadBodyDocs["install"]>[0] & {
  readonly stage?: (doc: Y.Doc) => void;
};

export interface MainThreadBodyDocStore extends MainThreadBodyDocs {
  install(input: BodyInstall): void;
  /**
   * Null leaves the candidate with the caller. Success transfers ownership to
   * the store; a throw after transfer leaves ownership with the store. The
   * caller must keep the candidate awareness live until transfer.
   */
  adoptPrepared(input: {
    docKey: string;
    expectedResident: Y.Doc;
    expectedDocGuid: string;
    doc: Y.Doc;
    awareness: Awareness;
  }): { announce(): void } | null;
  /**
   * The live fragment Tiptap binds to, or `null` when this body is not
   * resident.
   *
   * `null` is the same answer the runtime gave for a room with no lease, and
   * for the same reason: every caller that needs a live fragment must take a
   * lease first. The fragment NAME comes from the protocol's own helper - the
   * convention is shared with the host and is not this module's to restate.
   */
  fragment(docKey: string, artifactId: string): Y.XmlFragment | null;
  /**
   * The per-body presence channel, or `null` when not resident.
   *
   * Per BODY, never the root epic's: a `CollaborationCaret` bound to a body
   * fragment must consume the awareness that belongs to that fragment's doc,
   * or per-artifact carets are mis-routed through the root channel and the
   * per-body topology is lost.
   */
  awareness(docKey: string): Awareness | null;
  docGuid(docKey: string): string | null;
  isResidentDoc(docKey: string, doc: Y.Doc): boolean;
  /**
   * A body update from the worker: `body/doc-in`.
   *
   * Separate from `install` because the two say different things. `install`
   * establishes or REPLACES a document and decides lineage; this applies a
   * delta to one already resident and decides nothing. Folding them would put
   * the replace rule - the unrecoverable one - on the hot path of every
   * keystroke a collaborator makes.
   */
  applyRemote(docKey: string, update: Uint8Array): boolean;
  settleCutBasis(docKey: string, allCovered: boolean): void;
  /**
   * The next install replaces this document, whatever its identity: it holds
   * edits the server refused, which a merge would keep.
   */
  abandon(docKey: string): void;
  /** A remote presence frame from the worker: `body/awareness-in`. */
  applyRemoteAwareness(docKey: string, frame: Uint8Array): void;
  /** Every resident doc key. The main-side answer to `materializedRoomIds`. */
  residentDocKeys(): readonly string[];
  /** Drop every doc. For session teardown, where nothing will be demoted. */
  dropAll(): void;
}

/**
 * Fires whenever the resident SET changes - an install that adds a body, or a
 * drop that removes one.
 *
 * Without it the hot half is invisible to React. Availability is a projection
 * and says the room is `ready`; residency is a main-thread fact and says the
 * fragment exists. An editor that re-rendered only on availability would read
 * `null` at `ready` and never look again, because nothing else changes when
 * the materialize finally lands. Not fired for an install that merely applies
 * an update to a body already resident: the fragment reference is unchanged
 * and Yjs notifies its own observers.
 */
export function createMainThreadBodyDocStore(
  sinks: MainThreadBodyDocSinks,
): MainThreadBodyDocStore {
  const bodies = new Map<string, LiveBody>();
  const ownedDocs = new WeakSet<Y.Doc>();
  const ownedAwareness = new WeakSet<Awareness>();

  function destroy(body: LiveBody): void {
    // Detach BEFORE destroying either object. `Awareness.destroy()` removes
    // this client's state, which emits an update - so a still-attached
    // handler would send a presence frame for a body that is being torn down,
    // out of a store that has already stopped tracking it.
    body.doc.off("beforeTransaction", body.beforeTransaction);
    body.doc.off("afterAllTransactions", body.afterTransactions);
    body.doc.off("update", body.docHandler);
    body.awareness.off("update", body.awarenessHandler);
    // Awareness first: it holds a listener on the doc, and destroying the doc
    // underneath it leaves that listener firing against a destroyed target.
    body.awareness.destroy();
    body.doc.destroy();
  }

  function track(
    docKey: string,
    doc: Y.Doc,
    awareness: Awareness,
    initialSeed: Uint8Array | undefined,
  ): LiveBody {
    let reusableSeed = initialSeed;
    let history: RendererBodyBasis | null = null;
    let historyFrames = 0;
    let authority = {};
    let firstBasis: RendererBodyBasis | undefined;
    const beforeTransaction = (transaction: Y.Transaction): void => {
      if (transaction.origin === MAIN_BODY_REMOTE_ORIGIN) {
        reusableSeed = undefined;
        return;
      }
      if (
        history !== null ||
        firstBasis !== undefined ||
        sinks.needsLocalCutBasis?.(docKey) !== true
      )
        return;
      // Capture before Yjs mutates or garbage-collects deleted content.
      firstBasis = {
        authority,
        update: reusableSeed ?? Y.encodeStateAsUpdate(doc),
        previous: null,
        knownSeq: sinks.knownSeq?.(docKey),
      };
    };
    const afterTransactions = (): void => {
      firstBasis = undefined;
    };
    const compactHistory = (): void => {
      if (history === null || historyFrames < RENDERER_BODY_BASIS_FRAME_LIMIT)
        return;
      // Older pins keep their authored bases. New pins only need the current
      // compacted basis, so covered and peer-only frames can be freed.
      history = compactRendererBodyBasis(history);
      historyFrames = 0;
    };
    const docHandler = (update: Uint8Array, origin: unknown): void => {
      reusableSeed = undefined;
      const basis = history ?? firstBasis;
      if (origin === MAIN_BODY_REMOTE_ORIGIN) authority = {};
      if (basis !== undefined) {
        const knownSeq = sinks.knownSeq?.(docKey) ?? basis.knownSeq;
        history = { update, previous: basis, authority, knownSeq };
        historyFrames += 1;
      }
      // Remote frames advance an outstanding cut's authorship basis. Only
      // editor transactions enter the outbound write and obligation paths.
      if (origin === MAIN_BODY_REMOTE_ORIGIN) {
        compactHistory();
        return;
      }
      sinks.onLocalDocUpdate(docKey, update, basis);
    };
    const awarenessHandler = (
      changes: { added: number[]; updated: number[]; removed: number[] },
      origin: unknown,
    ): void => {
      if (origin === MAIN_BODY_REMOTE_ORIGIN) return;
      const touched = changes.added
        .concat(changes.updated)
        .concat(changes.removed);
      if (touched.length === 0) return;
      sinks.onLocalAwareness(
        docKey,
        encodeAwarenessUpdate(awareness, touched),
        awareness.clientID,
      );
    };
    doc.on("beforeTransaction", beforeTransaction);
    doc.on("afterAllTransactions", afterTransactions);
    doc.on("update", docHandler);
    awareness.on("update", awarenessHandler);
    return {
      doc,
      awareness,
      docHandler,
      beforeTransaction,
      afterTransactions,
      settleCutBasis: (allCovered) => {
        if (allCovered) {
          history = null;
          firstBasis = undefined;
          historyFrames = 0;
        } else {
          compactHistory();
        }
      },
      awarenessHandler,
      docGuid: null,
      hostStateVector: null,
    };
  }

  function prepareInstall(input: BodyInstall, held: LiveBody | undefined) {
    const remoteUpdates = input.remoteUpdates ?? [];
    // Prepare against a detached seed so a decode or replay failure leaves
    // the old editor and its local document intact.
    const doc = new Y.Doc();
    let commitCarry: ((installedDoc: Y.Doc) => void) | undefined;
    try {
      if (
        held !== undefined &&
        held.docGuid === input.docGuid &&
        input.seedMode === "delta-against-offer"
      ) {
        Y.applyUpdate(
          doc,
          Y.encodeStateAsUpdate(held.doc),
          MAIN_BODY_REMOTE_ORIGIN,
        );
      }
      Y.applyUpdate(doc, input.update, MAIN_BODY_REMOTE_ORIGIN);
      // The replacement observer may have received peer updates after the
      // seed was encoded. Placement and deduplication need that newer view.
      for (const update of remoteUpdates) {
        Y.applyUpdate(doc, update, MAIN_BODY_REMOTE_ORIGIN);
      }
      input.stage?.(doc);
      if (input.docGuid !== null) {
        commitCarry = sinks.prepareCarry?.(input.docKey, input.docGuid, doc);
      }
      if (input.stage !== undefined || commitCarry !== undefined) {
        assertOwedBodyCandidateCanInstall(input.docKey, doc);
      }
    } catch (cause: unknown) {
      doc.destroy();
      throw cause;
    }
    return { doc, commitCarry };
  }

  function reusableBodySeed(
    input: BodyInstall,
    carriesWork: boolean,
  ): Uint8Array | undefined {
    return input.docGuid !== null &&
      input.seedMode === "full" &&
      input.stage === undefined &&
      !carriesWork &&
      (input.remoteUpdates?.length ?? 0) === 0
      ? input.update
      : undefined;
  }

  function swapResident({
    docKey,
    doc,
    makeAwareness,
    seed,
    docGuid,
    hostStateVector,
    beforeSwap,
  }: {
    docKey: string;
    doc: Y.Doc;
    makeAwareness: () => Awareness;
    seed: Uint8Array | undefined;
    docGuid: string | null;
    hostStateVector: string | null;
    beforeSwap: () => void;
  }): void {
    beforeSwap();
    const awareness = makeAwareness();
    const tracked = track(docKey, doc, awareness, seed);
    tracked.docGuid = docGuid;
    tracked.hostStateVector = hostStateVector;
    ownedDocs.add(doc);
    ownedAwareness.add(awareness);
    bodies.set(docKey, tracked);
  }

  return {
    adoptPrepared(input) {
      const held = bodies.get(input.docKey);
      if (
        held === undefined ||
        held.doc !== input.expectedResident ||
        held.docGuid !== input.expectedDocGuid ||
        input.doc.isDestroyed ||
        input.awareness.doc !== input.doc ||
        ownedDocs.has(input.doc) ||
        ownedAwareness.has(input.awareness)
      )
        return null;

      swapResident({
        docKey: input.docKey,
        doc: input.doc,
        makeAwareness: () => input.awareness,
        seed: undefined,
        docGuid: held.docGuid,
        hostStateVector: held.hostStateVector,
        beforeSwap: () => {},
      });
      let announced = false;
      return {
        announce(): void {
          if (announced) return;
          announced = true;
          destroy(held);
          sinks.onDocRetired(input.docKey);
          sinks.onResidencyChange(input.docKey);
        },
      };
    },
    install(input): void {
      const held = bodies.get(input.docKey);
      const remoteUpdates = input.remoteUpdates ?? [];
      // A GUID-less full seed provides no lineage and replaces the held
      // document. A same-lineage update can be applied to it in place.
      if (
        input.stage === undefined &&
        held !== undefined &&
        held.docGuid === input.docGuid &&
        (input.docGuid !== null || input.seedMode === "delta-against-offer")
      ) {
        Y.applyUpdate(held.doc, input.update, MAIN_BODY_REMOTE_ORIGIN);
        for (const update of remoteUpdates) {
          Y.applyUpdate(held.doc, update, MAIN_BODY_REMOTE_ORIGIN);
        }
        held.hostStateVector = input.hostStateVector;
        return;
      }

      const { doc, commitCarry } = prepareInstall(input, held);
      // A guarded seed can still continue the mounted document. For a named
      // lineage, the validated candidate must contain every resident struct
      // and deletion because an in-place Yjs merge cannot remove either.
      if (
        held !== undefined &&
        input.docGuid !== null &&
        held.docGuid === input.docGuid &&
        Y.snapshotContainsUpdate(
          Y.snapshot(doc),
          Y.encodeStateAsUpdate(held.doc),
        )
      ) {
        const update = Y.encodeStateAsUpdate(
          doc,
          Y.encodeStateVector(held.doc),
        );
        doc.destroy();
        held.hostStateVector = input.hostStateVector;
        Y.applyUpdate(held.doc, update, MAIN_BODY_REMOTE_ORIGIN);
        if (bodies.get(input.docKey) === held) commitCarry?.(held.doc);
        return;
      }

      swapResident({
        docKey: input.docKey,
        doc,
        makeAwareness: () => new Awareness(doc),
        seed: reusableBodySeed(input, commitCarry !== undefined),
        docGuid: input.docGuid,
        hostStateVector: input.hostStateVector,
        beforeSwap: () => {
          if (held !== undefined) {
            bodies.delete(input.docKey);
            destroy(held);
            sinks.onDocRetired(input.docKey);
          }
        },
      });
      commitCarry?.(doc);
      sinks.onResidencyChange(input.docKey);
    },

    applyRemote(docKey, update): boolean {
      const held = bodies.get(docKey);
      // Not resident: drop. A body/doc-in for a key this side never
      // materialized, or already demoted, has nowhere to land - and the worker
      // still holds the authoritative copy, so nothing is lost by ignoring it.
      if (held === undefined) return false;
      let changed = false;
      const note = () => {
        changed = true;
      };
      held.doc.on("update", note);
      Y.applyUpdate(held.doc, update, MAIN_BODY_REMOTE_ORIGIN);
      held.doc.off("update", note);
      return changed;
    },

    settleCutBasis(docKey, allCovered): void {
      bodies.get(docKey)?.settleCutBasis(allCovered);
    },

    abandon(docKey): void {
      const held = bodies.get(docKey);
      if (held !== undefined) held.docGuid = null;
    },

    applyRemoteAwareness(docKey, frame): void {
      const held = bodies.get(docKey);
      if (held === undefined) return;
      applyAwarenessUpdate(held.awareness, frame, MAIN_BODY_REMOTE_ORIGIN);
    },

    encode(docKey): Uint8Array {
      const held = bodies.get(docKey);
      // An empty update for a doc that is not held, rather than a throw: the
      // caller is the demote path, and the lease bridge already refuses to
      // post a demote for an entry it does not have. A throw here would turn a
      // benign race into a failed teardown.
      return held === undefined
        ? new Uint8Array()
        : Y.encodeStateAsUpdate(held.doc);
    },

    drop(docKey): void {
      const held = bodies.get(docKey);
      if (held === undefined) return;
      bodies.delete(docKey);
      destroy(held);
      sinks.onDocRetired(docKey);
      sinks.onResidencyChange(null);
    },

    has(docKey): boolean {
      return bodies.has(docKey);
    },

    fragment(docKey, artifactId): Y.XmlFragment | null {
      const held = bodies.get(docKey);
      if (held === undefined) return null;
      return held.doc.getXmlFragment(artifactBodyFragmentName(artifactId));
    },

    awareness(docKey): Awareness | null {
      return bodies.get(docKey)?.awareness ?? null;
    },

    isResidentDoc: (docKey, doc) => bodies.get(docKey)?.doc === doc,

    docGuid(docKey): string | null {
      return bodies.get(docKey)?.docGuid ?? null;
    },

    residentDocKeys(): readonly string[] {
      return [...bodies.keys()];
    },

    dropAll(): void {
      const held = [...bodies.entries()];
      // Cleared BEFORE destroying, so a destroy handler that reads this store
      // sees the post-teardown state rather than a half-emptied map.
      bodies.clear();
      for (const [docKey, body] of held) {
        destroy(body);
        sinks.onDocRetired(docKey);
      }
      if (held.length > 0) sinks.onResidencyChange(null);
    },
  };
}
