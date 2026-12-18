import { isEditableRole } from "@/lib/epic-permissions";
import type { Editor, EditorEvents } from "@tiptap/core";
import { useEffect, useLayoutEffect, useRef } from "react";
import { useEpicRenameArtifact } from "@/hooks/epic/use-epic-node-mutations";
import { readWriteFieldBusy } from "@/hooks/epic/use-write-field-busy";
import { writeFieldKey } from "@/stores/epics/open-epic/write-field-key";
import { settleDetachedEpicMutation } from "@/lib/artifacts/detached-epic-mutation";
import {
  DEFAULT_EPIC_NODE_NAMES,
  isMarkdownArtifactKind,
} from "@/lib/artifacts/node-display";
import { useOpenEpicHandle } from "@/providers/use-open-epic-handle";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import type { EpicNodeRef } from "@/stores/epics/canvas/types";
import type { OpenEpicState } from "@/stores/epics/open-epic/store";
import type { ArtifactIndexSession } from "@/stores/epics/artifact-index/artifact-index-session";
import { useArtifactIndexSession } from "@/stores/epics/artifact-index/artifact-index-session-context";
import { drawnIndexArtifact } from "@/stores/epics/artifact-index/index-write-overlay";
import { readArtifactPin } from "@/stores/epics/artifact-index/use-artifact-pin";
import type { LaneArtifactIdentity } from "@traycer-clients/shared/replica-runtime/worker/bridge-protocol";
import { identityOf } from "@/stores/epics/open-epic/lane-write-evidence";
import { sameLaneIdentity } from "@/stores/epics/open-epic/runtime/epic-write-command";

/** What the follow reads of the artifact. */
interface FollowedArtifact {
  readonly title: string;
  readonly kind: string;
  readonly createdManually: boolean;
  /** The artifact the row names, as the index lane names one. */
  readonly identity: LaneArtifactIdentity;
}

/**
 * The artifact as this device draws it, or `null` once it is gone. Where the
 * tile reads the task through the index lane, that is the row pin the tile
 * holds, with this device's writes in flight drawn over it as the projection
 * carries its overlay: a rename commits before the pin answers it, and the
 * follow must not take its own committed title for somebody else's. Every
 * reader below goes through this so the enqueue-time follow check and the
 * flush-time re-check observe the record the same way.
 */
function readArtifact(
  state: OpenEpicState,
  indexSession: ArtifactIndexSession | null,
  artifactId: string,
): FollowedArtifact | null {
  if (indexSession === null) {
    if (!Object.hasOwn(state.artifacts.byId, artifactId)) return null;
    const { title, kind, createdManually, createdAt } =
      state.artifacts.byId[artifactId];
    return { title, kind, createdManually, identity: { kind, createdAt } };
  }
  const view = readArtifactPin(indexSession, artifactId, "row");
  if (view.state !== "live") return null;
  const { title, kind, createdManually } = drawnIndexArtifact(
    view.row.artifact,
    state.indexWrites,
  );
  return {
    title,
    kind,
    createdManually,
    identity: identityOf(view.row.artifact),
  };
}

/**
 * Trailing debounce for the authoritative `epic.renameArtifact` persist. The
 * local Y.Doc rename below is applied per doc change so the tab / sidebar
 * title tracks typing live; the RPC only needs to land once the title
 * settles.
 */
const RENAME_PERSIST_DEBOUNCE_MS = 800;

/**
 * The document's own title: the text of a level-1 heading sitting at the very
 * top of the body, or `null` when the doc doesn't start with one. Mirrors the
 * host's disk-ingest fallback (`parseBody` in epic-file-sync), which reads a
 * leading `# ` line - not a heading further down - as the artifact title.
 */
export function leadingDocTitle(editor: Editor): string | null {
  const first = editor.state.doc.firstChild;
  if (first === null || first.type.name !== "heading") return null;
  const level: unknown = first.attrs["level"];
  if (level !== 1) return null;
  const text = first.textContent.trim();
  return text.length > 0 ? text : null;
}

/**
 * Pure decision for one editor update: given the current leading heading text
 * and the accumulated follow state, decide whether the artifact should be
 * renamed and what the tracked "last heading" becomes.
 *
 * The title *follows the doc* while it is empty, still the create-flow default
 * ("New <kind>"), or equal to the last heading text this reducer tracked (i.e.
 * the title was derived from the doc). An explicit rename (sidebar, another
 * client) makes `artifactTitle` diverge from all three, permanently breaking
 * the link so a deliberate title is never clobbered.
 *
 * `lastDocTitle` only ever advances to a NON-NULL heading: clearing the heading
 * (`nextDocTitle === null`) preserves it, so clearing then retyping still reads
 * as "following the doc" and renames again - the bug a naive
 * `lastDocTitle = nextDocTitle` on every update would introduce (the tracked
 * value goes null on clear and never matches `artifactTitle` on retype).
 */
export function nextTitleFollow(params: {
  readonly nextDocTitle: string | null;
  readonly lastDocTitle: string | null;
  readonly artifactTitle: string;
  readonly defaultTitle: string;
  readonly createdManually: boolean;
}): { readonly renameTo: string | null; readonly lastDocTitle: string | null } {
  const {
    nextDocTitle,
    lastDocTitle,
    artifactTitle,
    defaultTitle,
    createdManually,
  } = params;
  // Heading cleared or not a leading H1: keep the last title (never rename to
  // empty) AND keep `lastDocTitle` so a later retype still follows.
  if (nextDocTitle === null) return { renameTo: null, lastDocTitle };
  if (nextDocTitle === lastDocTitle) return { renameTo: null, lastDocTitle };
  // Heading text genuinely changed - this is now the tracked value regardless
  // of whether we end up renaming.
  if (!createdManually) return { renameTo: null, lastDocTitle: nextDocTitle };
  if (artifactTitle === nextDocTitle) {
    return { renameTo: null, lastDocTitle: nextDocTitle };
  }
  const titleFollowsDoc =
    artifactTitle.length === 0 ||
    artifactTitle === defaultTitle ||
    artifactTitle === lastDocTitle;
  return {
    renameTo: titleFollowsDoc ? nextDocTitle : null,
    lastDocTitle: nextDocTitle,
  };
}

/**
 * Whether `artifact` still reads as `accepted`, the artifact as the follow
 * check read it when a pending rename began: the same artifact, with the same
 * title.
 */
function stillAccepted(
  accepted: FollowedArtifact | null,
  artifact: FollowedArtifact,
): boolean {
  return (
    accepted !== null &&
    accepted.title === artifact.title &&
    sameLaneIdentity(accepted.identity, artifact.identity)
  );
}

/** What a run still owes of the follow, and what it follows from. */
interface OwedFollow {
  readonly pendingTitle: string | null;
  /** See `pendingAccepted` in the hook. */
  readonly pendingAccepted: FollowedArtifact | null;
  readonly deferredHeading: boolean;
  readonly lastRequestedTitle: string | null;
  readonly lastFollowBasis: string | null;
}

/** The artifact of a task a run of the follow renames. */
interface FollowScope {
  readonly epicId: string;
  readonly artifactId: string;
}

/**
 * A rename a run still owed when its session ended its writes. The next run
 * that can rename this task's artifact in the same record mode takes it.
 */
interface CarriedTitleFollow extends FollowScope {
  /** Whether the run read the task through the index lane. */
  readonly onLane: boolean;
  readonly owed: OwedFollow;
}

/** The artifact a run of the follow bound the tile's body to. */
interface BoundArtifact extends FollowScope {
  readonly identity: LaneArtifactIdentity;
}

function sameScope(a: FollowScope, b: FollowScope): boolean {
  return a.epicId === b.epicId && a.artifactId === b.artifactId;
}

/** `known`'s artifact where it was bound for `scope`'s. */
function knownIdentity(
  known: BoundArtifact | null,
  scope: FollowScope,
): LaneArtifactIdentity | null {
  return known !== null && sameScope(known, scope) ? known.identity : null;
}

/**
 * What a run starts owing: what `carried` owed for `scope`'s artifact, else
 * nothing, following from `docTitle`, the heading the run starts on.
 */
function owedAtStart(
  carried: CarriedTitleFollow | null,
  scope: FollowScope,
  docTitle: string | null,
): OwedFollow {
  if (carried !== null && sameScope(carried, scope)) return carried.owed;
  return {
    pendingTitle: null,
    pendingAccepted: null,
    deferredHeading: false,
    lastRequestedTitle: null,
    lastFollowBasis: docTitle,
  };
}

/**
 * Notion-style title inheritance for hand-created artifacts: while the
 * artifact's title still *follows* the document, editing the doc's leading
 * `# ` heading renames the artifact, so the canvas tab / sidebar / breadcrumb
 * title mirrors what the author typed instead of staying "New spec".
 *
 * The title follows the doc while it is empty, still the create-flow default
 * ("New <kind>"), or equal to the heading's previous value (i.e. it was
 * derived from the doc). An explicit rename (sidebar inline rename, another
 * client) breaks the link: the follow check fails from then on, so a
 * deliberate title is never clobbered by body edits. Deleting the heading
 * keeps the last title - an artifact never renames to empty.
 *
 * Scope guards: only artifact kinds (spec/ticket/story/review), only
 * `createdManually` records (agent-created artifacts have authored titles),
 * and only for editors (the local rename action and the RPC both reject
 * viewers anyway).
 *
 * Write path matches the sidebar rename: local Y.Doc rename (live title
 * everywhere + host stream sync), tab-ref name snapshot, then the
 * authoritative `epic.renameArtifact` RPC debounced behind typing and flushed
 * on unmount. The rename touches only artifact metadata - never the body
 * fragment - so it cannot re-trigger the editor update this hook listens to.
 *
 * Each run follows one artifact: on the index lane, the first the tile
 * followed through the projection, else the first the pin answers. A row
 * naming another artifact under the same id reads as no artifact, so a
 * heading is never sent to a replacement. Nothing on the
 * client says which artifact a body installed in place belongs to, so after
 * an artifact is replaced under the same id the follow renames nothing more
 * until the tile is reopened; the replacement's next heading edit then
 * follows as usual. A change of record mode, either way and at any time,
 * drops the rename a run owed: the heading stays in the document, and the
 * next run starts from it.
 */
export function useArtifactDocTitleFollow(params: {
  readonly editor: Editor | null;
  readonly epicId: string;
  readonly node: EpicNodeRef;
  readonly viewTabId: string;
  readonly editable: boolean;
  readonly serverReady: boolean;
  readonly isServerReady: () => boolean;
  readonly subscribeReadiness: (listener: () => void) => () => void;
}): void {
  const {
    editor,
    epicId,
    node,
    viewTabId,
    editable,
    serverReady,
    isServerReady,
    subscribeReadiness,
  } = params;
  const indexSession = useArtifactIndexSession();
  const onLane = indexSession !== null;
  const isServerReadyRef = useRef(isServerReady);
  const editableRef = useRef(editable);
  const serverReadyRef = useRef(serverReady);
  const indexSessionRef = useRef(indexSession);
  useLayoutEffect(() => {
    isServerReadyRef.current = isServerReady;
    editableRef.current = editable;
    serverReadyRef.current = serverReady;
    indexSessionRef.current = indexSession;
  }, [isServerReady, editable, serverReady, indexSession]);
  const resumeFollow = useRef<() => void>(() => undefined);
  const pauseFollow = useRef<() => void>(() => undefined);
  const artifactId = node.id;
  const nodeType = node.type;
  const handle = useOpenEpicHandle();
  const renameArtifactInTab = useEpicCanvasStore((s) => s.renameArtifactInTab);
  const renameArtifact = useEpicRenameArtifact(null, false);
  const persistRename = renameArtifact.mutateAsync;
  const carriedFollow = useRef<CarriedTitleFollow | null>(null);
  /** The last run's binding, for every run after it. */
  const boundArtifact = useRef<BoundArtifact | null>(null);
  /**
   * The first artifact a run followed through the projection. The first run
   * on the index lane binds to it: the editor may still show its body when
   * the pin answers a replacement under the same id.
   */
  const projectedArtifact = useRef<BoundArtifact | null>(null);

  useEffect(() => {
    // A change of record mode drops what a run owed, whether or not this run
    // can follow, so no later run back in the first mode takes it.
    if (carriedFollow.current?.onLane !== onLane) carriedFollow.current = null;
    if (editor === null || !editable) return;
    if (!isMarkdownArtifactKind(nodeType)) return;
    const activeEditor = editor;
    const scope: FollowScope = { epicId, artifactId };
    let lastDocTitle = leadingDocTitle(editor);
    const owed = owedAtStart(carriedFollow.current, scope, lastDocTitle);
    carriedFollow.current = null;
    const defaultTitle = DEFAULT_EPIC_NODE_NAMES[nodeType];
    let lastFollowBasis = owed.lastFollowBasis;
    let pendingPersistTitle = owed.pendingTitle;
    /**
     * The artifact as the follow check read it when the pending rename began.
     * While the artifact still reads so, later headings move the rename on,
     * and the flush sends it. Read only while a rename is pending.
     */
    let pendingAccepted = owed.pendingAccepted;
    let persistTimer: number | null = null;
    let deferredHeading = owed.deferredHeading;
    let settling = false;
    let disposed = false;
    const key = writeFieldKey("rename", artifactId);
    const busy = () => readWriteFieldBusy(handle, "rename", artifactId);
    const canFollow = () =>
      serverReadyRef.current && isServerReadyRef.current();

    /**
     * The last title this hook actually asked the authority for.
     *
     * The re-check below needs to tell "the title is where I last put it" from
     * "somebody else renamed this", and after the optimistic local write was
     * removed those two are no longer distinguishable from `artifact.title`
     * alone. Re-running `nextTitleFollow`'s own `titleFollowsDoc` at flush time
     * does not work either: `lastDocTitle` has already advanced to the newest
     * heading, so typing "A" then "B" leaves the artifact reading "A" against a
     * tracked "B" and the check would discard a perfectly ordinary rename.
     */
    let lastRequestedTitle = owed.lastRequestedTitle;

    /** See `projectedArtifact`. */
    let projectedIdentity = knownIdentity(projectedArtifact.current, scope);
    /**
     * The artifact this run follows the body of: the one an earlier run on
     * this tile bound it to, else on the index lane the first the tile
     * followed through the projection, else the first the pin answers live.
     * Only the index lane binds; a projection row is compared with a binding
     * already made.
     */
    let boundIdentity =
      knownIdentity(boundArtifact.current, scope) ??
      (onLane ? projectedIdentity : null);
    /**
     * A heading this run saw on the index lane with no artifact bound, until
     * it changes: see `unfollowedEdit`.
     */
    let unboundHeading: string | null = null;

    const followed = (state: OpenEpicState): FollowedArtifact | null => {
      // Once the task is read in another record mode than the run began in,
      // the run reads no artifact: its debounce, readiness and cleanup
      // callbacks send nothing through the new mode, and the next run, which
      // takes nothing carried across modes, starts from the heading as it is.
      if ((indexSessionRef.current !== null) !== onLane) return null;
      const artifact = readArtifact(state, indexSessionRef.current, artifactId);
      if (artifact === null) return null;
      if (onLane) boundIdentity ??= artifact.identity;
      if (
        boundIdentity !== null &&
        !sameLaneIdentity(boundIdentity, artifact.identity)
      )
        return null;
      if (!onLane) projectedIdentity ??= artifact.identity;
      return artifact;
    };
    // Binds to the pin's answer as the run starts, where it is live.
    followed(handle.store.getState());

    // A rename already admitted settles on its original session. New heading
    // changes stay deferred until the current session can accept them.
    function persist(title: string): void {
      const supersededTitle = lastRequestedTitle;
      lastRequestedTitle = title;
      settling = true;
      const finish = (committed: boolean): void => {
        settling = false;
        if (committed) renameArtifactInTab(viewTabId, artifactId, title, null);
        else if (lastRequestedTitle === title)
          lastRequestedTitle = supersededTitle;
        checkDeferredHeading();
      };
      settleDetachedEpicMutation(
        persistRename({ epicId, artifactId, title }).then(
          (result) => finish(result.updated),
          () => finish(false),
        ),
        "artifact doc title follow",
        "artifact rename settlement",
      );
    }

    function checkDeferredHeading(): void {
      if (disposed || settling || !deferredHeading || busy() || !canFollow())
        return;
      const state = handle.store.getState();
      if (state.writeSessionEnded) return;
      deferredHeading = false;
      const artifact = followed(state);
      if (artifact === null || artifact.kind !== nodeType) return;
      const result = nextTitleFollow({
        nextDocTitle: leadingDocTitle(activeEditor),
        lastDocTitle: lastRequestedTitle ?? lastFollowBasis,
        artifactTitle: artifact.title,
        defaultTitle,
        createdManually: artifact.createdManually,
      });
      lastDocTitle = result.lastDocTitle ?? lastDocTitle;
      if (result.renameTo !== null) persist(result.renameTo);
    }

    const flushPersist = (): void => {
      persistTimer = null;
      // Kept for the cleanup to carry: the timer can fire after the session
      // ended its writes and before this run is cleaned up.
      if (handle.store.getState().writeSessionEnded) return;
      if (!canFollow()) {
        if (pendingPersistTitle !== null) deferredHeading = true;
        pendingPersistTitle = null;
        return;
      }
      const title = pendingPersistTitle;
      pendingPersistTitle = null;
      if (title === null) return;
      if (busy()) {
        deferredHeading = true;
        return;
      }
      // RE-READ before sending. A sidebar or remote rename can land inside the
      // 800 ms debounce window, and write commands carry no expected entity
      // version — so a delayed request executes after the newer explicit rename
      // and silently overwrites it. This is the guard the optimistic-write
      // removal took with it: the old `artifact.title !== title` test relied on
      // this hook having already written the title locally, so keeping it as-is
      // would now discard EVERY rename rather than only superseded ones.
      const artifact = followed(handle.store.getState());
      if (
        artifact === null ||
        artifact.kind !== nodeType ||
        !artifact.createdManually
      )
        return;
      const currentTitle = artifact.title;
      const stillFollowing =
        currentTitle.length === 0 ||
        currentTitle === defaultTitle ||
        currentTitle === lastRequestedTitle ||
        stillAccepted(pendingAccepted, artifact);
      if (!stillFollowing) {
        // Following is broken, which is the documented meaning of an explicit
        // rename. Abandon the pending value rather than racing it — the
        // deliberate title wins, exactly as it does at enqueue time.
        return;
      }
      persist(title);
    };

    /**
     * Whether the follow leaves this edit in the body: one made on the index
     * lane before any answer named the artifact, or one that leaves a heading
     * first seen that way as it was. Such a heading counts as seen, apart
     * from `lastDocTitle`, the heading a rename follows from, so no later
     * answer takes it.
     */
    function unfollowedEdit(nextDocTitle: string | null): boolean {
      if (onLane && boundIdentity === null) {
        unboundHeading = nextDocTitle;
        return true;
      }
      if (unboundHeading === null) return false;
      if (nextDocTitle === unboundHeading) return true;
      unboundHeading = null;
      return false;
    }

    /**
     * A later heading of a rename pending on an artifact that still reads as
     * `pendingAccepted`: the follow rule no longer takes it, as `lastDocTitle`
     * has moved past the title, but the rename moves on to it. An edit that
     * leaves the pending heading as it was moves nothing.
     */
    function continuedRename(
      nextDocTitle: string | null,
      artifact: FollowedArtifact | null,
    ): string | null {
      if (
        pendingPersistTitle === null ||
        nextDocTitle === pendingPersistTitle ||
        artifact === null
      )
        return null;
      return stillAccepted(pendingAccepted, artifact) ? nextDocTitle : null;
    }

    const onUpdate = ({ transaction }: EditorEvents["update"]): void => {
      if (!transaction.docChanged) return;
      const nextDocTitle = leadingDocTitle(editor);
      // Read first: a deferred heading binds the run as a followed one does.
      const artifact = followed(handle.store.getState());
      if (unfollowedEdit(nextDocTitle)) return;
      if (!canFollow() || busy()) {
        if (nextDocTitle !== lastDocTitle) deferredHeading = true;
        return;
      }
      const result = nextTitleFollow({
        nextDocTitle,
        lastDocTitle,
        artifactTitle: artifact?.title ?? "",
        defaultTitle,
        createdManually: artifact?.createdManually ?? false,
      });
      if (result.renameTo !== null && pendingPersistTitle === null) {
        lastFollowBasis = lastDocTitle;
        pendingAccepted = artifact;
      }
      lastDocTitle = result.lastDocTitle;
      const renameTo =
        result.renameTo ?? continuedRename(nextDocTitle, artifact);
      if (renameTo === null) return;
      pendingPersistTitle = renameTo;
      if (persistTimer !== null) window.clearTimeout(persistTimer);
      persistTimer = window.setTimeout(
        flushPersist,
        RENAME_PERSIST_DEBOUNCE_MS,
      );
    };

    resumeFollow.current = checkDeferredHeading;
    pauseFollow.current = () => {
      if (persistTimer !== null) window.clearTimeout(persistTimer);
      persistTimer = null;
      if (pendingPersistTitle !== null) deferredHeading = true;
      pendingPersistTitle = null;
    };
    editor.on("update", onUpdate);
    const unsubscribeReadiness = subscribeReadiness(() => {
      if (canFollow()) checkDeferredHeading();
      else pauseFollow.current();
    });
    if (pendingPersistTitle !== null) {
      persistTimer = window.setTimeout(
        flushPersist,
        RENAME_PERSIST_DEBOUNCE_MS,
      );
    }
    const unsubscribe = handle.store.subscribe((state, previous) => {
      const occupied = state.occupiedWriteFields[key] === true;
      if (occupied === (previous.occupiedWriteFields[key] === true)) return;
      if (!occupied) {
        checkDeferredHeading();
      } else if (pendingPersistTitle !== null) {
        if (persistTimer !== null) window.clearTimeout(persistTimer);
        persistTimer = null;
        pendingPersistTitle = null;
        deferredHeading = true;
      }
    });
    if (deferredHeading) checkDeferredHeading();
    return () => {
      disposed = true;
      resumeFollow.current = () => undefined;
      pauseFollow.current = () => undefined;
      unsubscribe();
      unsubscribeReadiness();
      editor.off("update", onUpdate);
      if (persistTimer !== null) window.clearTimeout(persistTimer);
      if (boundIdentity !== null) {
        boundArtifact.current = { epicId, artifactId, identity: boundIdentity };
      }
      if (projectedIdentity !== null) {
        projectedArtifact.current = {
          epicId,
          artifactId,
          identity: projectedIdentity,
        };
      }
      if (!editableRef.current && !handle.store.getState().writeSessionEnded) {
        carriedFollow.current = null;
        return;
      }
      // A session replaced in place has ended its writes. A rename this run
      // still owes goes to the next run, which sends it through the
      // successor; when the task closed instead, no next run reads it.
      if (
        handle.store.getState().writeSessionEnded ||
        !serverReadyRef.current
      ) {
        if (pendingPersistTitle !== null || deferredHeading) {
          carriedFollow.current = {
            epicId,
            artifactId,
            onLane,
            owed: {
              pendingTitle: pendingPersistTitle,
              pendingAccepted,
              deferredHeading,
              lastRequestedTitle,
              lastFollowBasis,
            },
          };
        }
        return;
      }
      if (persistTimer !== null) flushPersist();
    };
  }, [
    editor,
    editable,
    nodeType,
    artifactId,
    epicId,
    viewTabId,
    handle,
    renameArtifactInTab,
    persistRename,
    subscribeReadiness,
    onLane,
  ]);
  useEffect(() => {
    const state = handle.store.getState();
    const artifact = readArtifact(state, indexSessionRef.current, artifactId);
    if (
      state.accessLost ||
      state.epicDeleted !== null ||
      (state.permissionRole !== null &&
        !isEditableRole(state.permissionRole)) ||
      state.artifactRooms.readOnlyByArtifactId?.[artifactId] === true ||
      (artifact !== null && artifact.kind !== nodeType)
    ) {
      carriedFollow.current = null;
    }
  }, [handle, editable, artifactId, nodeType]);

  useEffect(() => {
    if (serverReady) resumeFollow.current();
    else pauseFollow.current();
  }, [serverReady, editor, editable, handle]);
}
