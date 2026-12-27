import { isEditableRole } from "@/lib/epic-permissions";
import type { Editor, EditorEvents } from "@tiptap/core";
import { useEffect, useLayoutEffect, useRef } from "react";
import { useEpicRenameArtifact } from "@/hooks/epic/use-epic-node-mutations";
import { readWriteFieldBusy } from "@/hooks/epic/use-write-field-busy";
import { writeFieldKey } from "@/stores/epics/open-epic/write-field-key";
import { settleDetachedEpicMutation } from "@/lib/artifacts/detached-epic-mutation";
import { SupersededEpicWriteError } from "@/lib/local-epic-write-outcome";
import {
  DEFAULT_EPIC_NODE_NAMES,
  isMarkdownArtifactKind,
} from "@/lib/artifacts/node-display";
import { useOpenEpicHandle } from "@/providers/use-open-epic-handle";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import type { EpicNodeRef } from "@/stores/epics/canvas/types";
import type { OpenEpicState } from "@/stores/epics/open-epic/store";
import type { ArtifactIndexSession } from "@/stores/epics/artifact-index/artifact-index-session";
import {
  useArtifactIndexDisplaySession,
  useArtifactIndexSession,
} from "@/stores/epics/artifact-index/artifact-index-session-context";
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
 * The current artifact, or `null` while withheld or gone. Where the tile
 * reads the task through the index lane, that is its pin answered in the
 * present confirmation, with this device's writes drawn over it as the projection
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
  if (!indexSession.pinAnswerConfirmed(artifactId)) return null;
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
 * How a run's own rename settled: committed; superseded by a newer change to
 * the title; or failed otherwise, refused or not known to have landed, which
 * the follow takes to leave the title it read.
 */
type RenameSettlement = "committed" | "superseded" | "failed";

/** See `unjudged` in the hook. */
interface UnjudgedBasis {
  readonly heading: string | null;
}

/** What a run still owes of the follow. */
interface OwedFollow {
  readonly pendingTitle: string | null;
  /** See `acceptedTitle` in the hook. */
  readonly acceptedTitle: string | null;
  readonly deferredHeading: boolean;
  readonly unjudged: UnjudgedBasis | null;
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

/** The artifact the tile's body is bound to: see `bindOnce`. */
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
 * The artifact `bound` holds for `scope`, binding `identity` where it holds
 * none: the tile follows the first artifact the task shows it live, and a
 * row naming another under the same id is not that artifact.
 */
function bindOnce(
  bound: { current: BoundArtifact | null },
  scope: FollowScope,
  identity: LaneArtifactIdentity,
): LaneArtifactIdentity {
  const known = knownIdentity(bound.current, scope);
  if (known !== null) return known;
  bound.current = { ...scope, identity };
  return identity;
}

/**
 * What a run starts owing: what `carried` owed for `scope`'s artifact, else
 * nothing.
 */
function owedAtStart(
  carried: CarriedTitleFollow | null,
  scope: FollowScope,
): OwedFollow {
  if (carried !== null && sameScope(carried, scope)) return carried.owed;
  return {
    pendingTitle: null,
    acceptedTitle: null,
    deferredHeading: false,
    unjudged: null,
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
 * The tile follows one artifact: the first the task shows it live, through
 * the projection or the index lane, whether or not anyone types, kept
 * across runs in either mode. A row
 * naming another artifact under the same id reads as no artifact, so a
 * heading is never sent to a replacement, and a heading typed before any
 * artifact was shown is not sent to the first that is. Nothing on the
 * client says which artifact a body installed in place belongs to, so after
 * an artifact is replaced under the same id the follow renames nothing more
 * until the tile is reopened; the replacement's next heading edit then
 * follows as usual. A change of record mode, either way and at any time,
 * drops the rename a run owed: the heading stays in the document, and the
 * next run starts from it. An index withheld and given back is not one: the
 * rename waits, and is judged and sent once the index has answered for the
 * artifact again.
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
  // The record mode. It stands while the index is withheld, which leaves
  // `indexSession` null and the retained session in place.
  const onLane = useArtifactIndexDisplaySession() !== null;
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
  /** The tile's binding: see `bindOnce`. */
  const boundArtifact = useRef<BoundArtifact | null>(null);

  // Binds the tile as the task's records change, whether or not it can edit
  // or owes a rename: a replacement shown before anyone types is not taken
  // for the artifact the body was opened on.
  useEffect(() => {
    const scope: FollowScope = { epicId, artifactId };
    const bind = (): void => {
      if (knownIdentity(boundArtifact.current, scope) !== null) return;
      const artifact = readArtifact(
        handle.store.getState(),
        indexSession,
        artifactId,
      );
      if (artifact !== null) bindOnce(boundArtifact, scope, artifact.identity);
    };
    bind();
    const unsubscribeTask = handle.store.subscribe(bind);
    const unsubscribeIndex =
      indexSession === null ? null : indexSession.store.subscribe(bind);
    return () => {
      unsubscribeTask();
      unsubscribeIndex?.();
    };
  }, [handle, indexSession, epicId, artifactId]);

  useEffect(() => {
    // A change of record mode drops what a run owed, whether or not this run
    // can follow, so no later run back in the first mode takes it.
    if (carriedFollow.current?.onLane !== onLane) carriedFollow.current = null;
    if (editor === null || !editable) return;
    if (!isMarkdownArtifactKind(nodeType)) return;
    const activeEditor = editor;
    const scope: FollowScope = { epicId, artifactId };
    let lastDocTitle = leadingDocTitle(editor);
    /**
     * The heading the document showed after the last edit, whether or not
     * it was judged: what a heading deferred unjudged is judged on. Apart
     * from `lastDocTitle`, which a deferral leaves where it was.
     */
    let docHeading = lastDocTitle;
    const owed = owedAtStart(carriedFollow.current, scope);
    carriedFollow.current = null;
    const defaultTitle = DEFAULT_EPIC_NODE_NAMES[nodeType];
    let pendingPersistTitle = owed.pendingTitle;
    /**
     * The artifact's title as the follow rule last took a heading for the
     * rename this run owes, pending or deferred; `null` while it owes none
     * the rule took. While the artifact still reads it, later headings move
     * the rename on and it is sent; a read of any other title retires it.
     * A heading deferred while this run's own rename settles is owed on the
     * title that rename leaves: the one sent, or, once it fails, the one it
     * read. Any other title then, even the default, is somebody else's; a
     * rename superseded by a newer change to the title leaves nothing owed.
     */
    let acceptedTitle = owed.acceptedTitle;
    let persistTimer: number | null = null;
    let deferredHeading = owed.deferredHeading;
    /**
     * What the headings deferred unjudged are judged from, fixed when the
     * first was deferred: the heading the follow had judged then. A peer's
     * title seen before that moved the judged heading past the old one, so
     * a title restored later is not taken for the follow's. `null` while no
     * heading is deferred unjudged.
     */
    let unjudged = owed.unjudged;
    /** Whether this run's own rename is settling. */
    let settling = false;
    /**
     * The titles the artifact may show for this run's own rename while it
     * settles: the one it read when the rename was sent, and the one sent.
     * `null` once it settles, or once the artifact was seen with another
     * title, which breaks the follow as any explicit rename does: later
     * edits are judged as usual.
     */
    let ownTitles: { readonly from: string; readonly to: string } | null = null;
    let disposed = false;
    const key = writeFieldKey("rename", artifactId);
    const busy = () => readWriteFieldBusy(handle, "rename", artifactId);
    /** Whether the index has yet to answer for the artifact as it stands. */
    const answerWithheld = () =>
      onLane &&
      indexSessionRef.current?.pinAnswerConfirmed(artifactId) !== true;
    const canFollow = () =>
      serverReadyRef.current && isServerReadyRef.current() && !answerWithheld();

    /**
     * A heading this run saw with no artifact bound, until it changes: see
     * `unfollowedEdit`.
     */
    let unboundHeading: string | null = null;

    const followed = (state: OpenEpicState): FollowedArtifact | null => {
      // Once the task is read in another record mode than the run began in,
      // the run reads no artifact: its debounce, readiness and cleanup
      // callbacks send nothing through the new mode, and the next run, which
      // takes nothing carried across modes, starts from the heading as it is.
      // It reads none while the index is withheld either, and `canFollow`
      // keeps what it owes until then.
      if ((indexSessionRef.current !== null) !== onLane) return null;
      const artifact = readArtifact(state, indexSessionRef.current, artifactId);
      if (artifact === null) return null;
      const bound = bindOnce(boundArtifact, scope, artifact.identity);
      return sameLaneIdentity(bound, artifact.identity) ? artifact : null;
    };

    // A rename already admitted settles on its original session. New heading
    // changes stay deferred until the current session can accept them.
    function persist(title: string, from: string): void {
      settling = true;
      ownTitles = { from, to: title };
      const finish = (settlement: RenameSettlement): void => {
        settling = false;
        // A heading deferred behind the rename: see `acceptedTitle`. Retired
        // on a newer change to the title, it counts as seen, as a peer's
        // title seen in an edit does, so a later edit doesn't take it for new.
        if (ownTitles !== null && acceptedTitle !== null) {
          if (settlement === "superseded") {
            retireOwed();
            lastDocTitle = leadingDocTitle(activeEditor) ?? lastDocTitle;
          } else if (settlement === "failed") acceptedTitle = ownTitles.from;
        }
        ownTitles = null;
        if (settlement === "committed")
          renameArtifactInTab(viewTabId, artifactId, title, null);
        checkDeferredHeading();
      };
      settleDetachedEpicMutation(
        persistRename({ epicId, artifactId, title }).then(
          (result) => finish(result.updated ? "committed" : "failed"),
          (error: unknown) =>
            finish(
              error instanceof SupersededEpicWriteError
                ? "superseded"
                : "failed",
            ),
        ),
        "artifact doc title follow",
        "artifact rename settlement",
      );
    }

    /**
     * The heading a deferred rename the rule took sends, where `artifact`
     * still reads `accepted`, the title it was taken on.
     */
    function acceptedRename(
      artifact: FollowedArtifact,
      accepted: string,
      heading: string | null,
    ): string | null {
      if (
        heading === null ||
        !artifact.createdManually ||
        artifact.title !== accepted
      )
        return null;
      return heading === artifact.title ? null : heading;
    }

    /**
     * The rename `heading`, deferred unjudged, asks for, judged by the rule
     * now on `artifact` from `basis`. With no basis it asks for none: the
     * run has since sent its newest heading.
     */
    function judgedRename(
      artifact: FollowedArtifact,
      heading: string | null,
      basis: UnjudgedBasis | null,
    ): string | null {
      if (basis === null) return null;
      return nextTitleFollow({
        nextDocTitle: heading,
        lastDocTitle: basis.heading,
        artifactTitle: artifact.title,
        defaultTitle,
        createdManually: artifact.createdManually,
      }).renameTo;
    }

    function checkDeferredHeading(): void {
      if (disposed || settling || !deferredHeading || busy() || !canFollow())
        return;
      const state = handle.store.getState();
      if (state.writeSessionEnded) return;
      deferredHeading = false;
      const accepted = acceptedTitle;
      acceptedTitle = null;
      const basis = unjudged;
      unjudged = null;
      const artifact = followed(state);
      if (artifact === null || artifact.kind !== nodeType) return;
      // The heading counts as seen whether or not it is sent.
      const heading = leadingDocTitle(activeEditor);
      lastDocTitle = heading ?? lastDocTitle;
      const renameTo =
        accepted === null
          ? judgedRename(artifact, heading, basis)
          : acceptedRename(artifact, accepted, heading);
      if (renameTo !== null) persist(renameTo, artifact.title);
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
      // and silently overwrites it. The rename goes only while the artifact
      // still reads the title the rule took it on; any other title, even the
      // default, is somebody else's, and wins.
      const accepted = acceptedTitle;
      acceptedTitle = null;
      const artifact = followed(handle.store.getState());
      if (
        artifact === null ||
        artifact.kind !== nodeType ||
        !artifact.createdManually ||
        artifact.title !== accepted
      )
        return;
      persist(title, artifact.title);
    };

    /**
     * Whether the follow leaves this edit in the body: one made before the
     * task showed the artifact live, or one that leaves a heading first seen
     * that way as it was. Such a heading counts as seen, apart from
     * `lastDocTitle`, the heading a rename follows from, so the first artifact
     * shown does not take it.
     */
    function unfollowedEdit(nextDocTitle: string | null): boolean {
      if (knownIdentity(boundArtifact.current, scope) === null) {
        unboundHeading = nextDocTitle;
        return true;
      }
      if (unboundHeading === null) return false;
      if (nextDocTitle === unboundHeading) return true;
      unboundHeading = null;
      return false;
    }

    /** Drops the rename this run owes, pending or deferred. */
    function retireOwed(): void {
      if (persistTimer !== null) window.clearTimeout(persistTimer);
      persistTimer = null;
      pendingPersistTitle = null;
      deferredHeading = false;
      acceptedTitle = null;
      unjudged = null;
    }

    /**
     * The rename an edit showing `nextDocTitle` owes, judged on `artifact` as
     * it reads now: the follow rule's; else, while the run owes a rename the
     * rule took and the artifact still reads `acceptedTitle`, the heading
     * where it changed, since the rule's `lastDocTitle` has moved past the
     * title; else nothing. Then the run owes nothing: a rename the rule took
     * on another title is retired, since somebody renamed the artifact, and
     * a heading deferred unjudged has now been judged.
     */
    function headingRename(
      nextDocTitle: string | null,
      artifact: FollowedArtifact,
    ): string | null {
      const shownHeading = lastDocTitle;
      const result = nextTitleFollow({
        nextDocTitle,
        lastDocTitle: shownHeading,
        artifactTitle: artifact.title,
        defaultTitle,
        createdManually: artifact.createdManually,
      });
      lastDocTitle = result.lastDocTitle;
      if (result.renameTo !== null) {
        acceptedTitle = artifact.title;
        return result.renameTo;
      }
      if (acceptedTitle !== null && artifact.title === acceptedTitle)
        return nextDocTitle === shownHeading ? null : nextDocTitle;
      retireOwed();
      return null;
    }

    /**
     * Whether the edit is dealt with here instead of by the rule now:
     * - while the artifact can't be read, the edit waits if nothing can be
     *   sent or this run's own rename is settling, and otherwise there is
     *   nothing to judge;
     * - while this run's own rename settles, the artifact may show either of
     *   `ownTitles`, and the edit waits the same way; any other title is
     *   somebody else's, so the edit is judged out, what the run owes is
     *   retired, and later edits are judged as usual.
     * A heading that waits while `ownTitles` holds is owed on the title the
     * rename leaves (see `acceptedTitle`); one that waits otherwise is
     * deferred unjudged, judged at resume from `unjudged`. One dealt with
     * otherwise counts as seen.
     */
    function judgedLater(
      nextDocTitle: string | null,
      artifact: FollowedArtifact | null,
      sendable: boolean,
    ): boolean {
      if (artifact === null) {
        if (sendable && !settling) {
          lastDocTitle = nextDocTitle ?? lastDocTitle;
          return true;
        }
      } else if (ownTitles === null) {
        return false;
      } else if (
        artifact.title !== ownTitles.from &&
        artifact.title !== ownTitles.to
      ) {
        ownTitles = null;
        retireOwed();
        lastDocTitle = nextDocTitle ?? lastDocTitle;
        return true;
      }
      if (nextDocTitle === lastDocTitle) return true;
      deferredHeading = true;
      if (ownTitles !== null) acceptedTitle = ownTitles.to;
      else if (acceptedTitle === null) unjudged ??= { heading: lastDocTitle };
      return true;
    }

    /**
     * Judges a heading deferred unjudged now that `artifact` can be read, on
     * `heading`, the one the document showed before this edit, which then
     * counts as seen. The edit is judged after it, from that heading, so
     * what the edit changes is judged once. Kept, on the title it is
     * accepted on, or dropped.
     */
    function judgeDeferred(
      artifact: FollowedArtifact,
      heading: string | null,
    ): void {
      if (judgedRename(artifact, heading, unjudged) === null)
        deferredHeading = false;
      else acceptedTitle = artifact.title;
      unjudged = null;
      lastDocTitle = heading ?? lastDocTitle;
    }

    const onUpdate = ({ transaction }: EditorEvents["update"]): void => {
      if (!transaction.docChanged) return;
      const nextDocTitle = leadingDocTitle(editor);
      const headingBefore = docHeading;
      docHeading = nextDocTitle;
      const artifact = followed(handle.store.getState());
      if (unfollowedEdit(nextDocTitle)) return;
      const sendable = canFollow() && !busy();
      if (judgedLater(nextDocTitle, artifact, sendable) || artifact === null)
        return;
      // A heading deferred unjudged, carried or typed while nothing could be
      // read, is judged first, so this edit doesn't take it for seen.
      if (!sendable && deferredHeading && acceptedTitle === null)
        judgeDeferred(artifact, headingBefore);
      const renameTo = headingRename(nextDocTitle, artifact);
      if (renameTo === null) return;
      if (persistTimer !== null) window.clearTimeout(persistTimer);
      persistTimer = null;
      if (!sendable) {
        pendingPersistTitle = null;
        deferredHeading = true;
        return;
      }
      pendingPersistTitle = renameTo;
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
      if (!editableRef.current && !handle.store.getState().writeSessionEnded) {
        carriedFollow.current = null;
        return;
      }
      // A session replaced in place has ended its writes. A rename this run
      // still owes goes to the next run, which sends it through the
      // successor; when the task closed instead, no next run reads it. A run
      // cleaned up while the index is withheld hands it on the same way.
      if (
        handle.store.getState().writeSessionEnded ||
        !serverReadyRef.current ||
        answerWithheld()
      ) {
        if (pendingPersistTitle !== null || deferredHeading) {
          carriedFollow.current = {
            epicId,
            artifactId,
            onLane,
            owed: {
              pendingTitle: pendingPersistTitle,
              acceptedTitle,
              deferredHeading,
              unjudged,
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

  // The index standing again is not enough: the artifact's own answer follows
  // it, and what is owed is judged on that.
  useEffect(() => {
    if (!onLane) return;
    if (indexSession === null) {
      pauseFollow.current();
      return;
    }
    const resumeOnceAnswered = (): void => {
      if (indexSession.pinAnswerConfirmed(artifactId)) resumeFollow.current();
    };
    resumeOnceAnswered();
    return indexSession.store.subscribe(resumeOnceAnswered);
  }, [onLane, indexSession, artifactId]);
}
