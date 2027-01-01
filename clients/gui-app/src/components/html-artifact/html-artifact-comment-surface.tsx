import {
  Fragment,
  use,
  useCallback,
  useContext,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { ArtifactExpansion } from "@/components/artifacts/artifact-expansion";
import {
  useArtifactExpanded,
  useArtifactExpansion,
} from "@/components/artifacts/artifact-expanded-context";
import {
  PaneSurfaceActivityContext,
  type PaneSurfaceActivity,
} from "@/components/epic-tabs/pane-visibility-context";
import { CanvasFrameEventsContext } from "@/components/canvas-artifact/canvas-surface-context";
import type { CanvasFrameEvents } from "@/components/canvas-artifact/canvas-frame";
import type { CanvasCommentView } from "@/components/canvas-artifact/canvas-frame-registry";
import { CanvasSelectionProvider } from "@/components/canvas-artifact/canvas-selection-provider";
import { FrameCommentsUnavailable } from "@/components/comments/frame-comments";
import type { SandboxSource } from "@/components/sandbox/sandbox-frame";
import { useFrameCommentsEnabled } from "@/hooks/comments/use-frame-comments-enabled";
import { artifactPagePaths } from "@/lib/sandbox/artifact-serving";
import type {
  SandboxBridgeHost,
  SandboxStatus,
} from "@/lib/sandbox/bridge-host";
import {
  ArtifactPagesFrame,
  type ArtifactPagesNavigator,
  type ArtifactPagePreview,
  type ProvenPage,
} from "./artifact-pages-frame";

const noop = (): void => undefined;
/** The items drawn on an html page, which takes none. */
const NOTHING_DRAWN: ReadonlyMap<string, never> = new Map<string, never>();

type ArtifactSource = Extract<SandboxSource, { kind: "artifact" }>;

function sameServedArtifact(
  previous: ArtifactSource,
  next: ArtifactSource,
): boolean {
  return (
    previous.artifactId === next.artifactId &&
    previous.treePath === next.treePath &&
    previous.entryPath === next.entryPath &&
    previous.readSpan === next.readSpan &&
    previous.resolveOutsideReference === next.resolveOutsideReference
  );
}

/** A page can read any file in its folder, so every other file must match. */
function otherFilesUnchanged(
  previous: ArtifactSource,
  next: ArtifactSource,
  page: string | null,
): boolean {
  const shaOf = (source: ArtifactSource, file: string): string | null =>
    Object.hasOwn(source.manifest.files, file)
      ? source.manifest.files[file].sha256
      : null;
  for (const file of new Set([
    ...Object.keys(previous.manifest.files),
    ...Object.keys(next.manifest.files),
  ])) {
    if (file !== page && shaOf(previous, file) !== shaOf(next, file))
      return false;
  }
  return true;
}

/**
 * A changed file requires a reload unless it is the displayed page and
 * the document adopted the revision, as with a stamped first comment id.
 * Without a page on show, any file change requires a reload.
 */
function pageSourceEquivalent(
  previous: SandboxSource,
  next: SandboxSource,
  page: string | null,
  sourceAdopted: (beforeSha256: string, afterSha256: string) => boolean,
): boolean {
  if (
    previous.kind !== "artifact" ||
    next.kind !== "artifact" ||
    !sameServedArtifact(previous, next) ||
    !otherFilesUnchanged(previous, next, page)
  )
    return false;
  if (page === null) return true;
  if (
    !Object.hasOwn(previous.manifest.files, page) ||
    !Object.hasOwn(next.manifest.files, page)
  )
    return false;
  const before = previous.manifest.files[page].sha256;
  const after = next.manifest.files[page].sha256;
  return before === after || sourceAdopted(before, after);
}

/** Order all pages entry first so the panel numbers threads across pages. */
function pageSourcesFor(
  served: ArtifactSource,
  entryPath: string,
): ReadonlyMap<string, ArtifactSource> {
  const pages = artifactPagePaths(served.manifest).toSorted((a, b) =>
    a.localeCompare(b),
  );
  const ordered = pages.includes(entryPath)
    ? [entryPath, ...pages.filter((page) => page !== entryPath)]
    : pages;
  return new Map(ordered.map((page) => [page, { ...served, entryPath: page }]));
}

interface CommentFramePropsBase {
  readonly openingNotice?: ReactNode;
  readonly preview?: ArtifactPagePreview;
  readonly onStatus: (status: SandboxStatus) => void;
}

export function HtmlArtifactCommentSurface(
  props: CommentFramePropsBase & {
    readonly draftOwner: string;
    readonly commentCardId?: string;
    readonly epicId: string;
    readonly artifactId: string;
    readonly artifactTitle: string;
    readonly hostId: string;
    readonly viewTabId: string;
    readonly source: ArtifactSource;
    /** Shown above the page, inline and expanded alike. */
    readonly caption: ReactNode;
    readonly toolbarControls: ReactNode;
    readonly menuItems: ReactNode;
    readonly versionItem?: ReactNode;
    readonly keepPlaceFor?: string;
    // The transcript clips the draft. Offer Comments only while raised
    // and raise the inline card when revealing a thread.
    readonly raiseToComment: boolean;
    // Only the current version owns comments, pins and selection. Keep
    // the surface mounted on older versions to preserve expansion and draft.
    readonly commentable: boolean;
  },
) {
  return (
    <CanvasSelectionProvider
      draftOwner={props.draftOwner}
      commentCardId={props.commentCardId}
      epicId={props.epicId}
      artifactId={props.artifactId}
      artifactTitle={props.artifactTitle}
      artifactType="html"
      hostId={props.hostId}
      viewTabId={props.viewTabId}
    >
      <ProvidedCommentFrame
        source={props.source}
        title={props.artifactTitle}
        caption={props.caption}
        preview={props.preview}
        onStatus={props.onStatus}
        toolbarControls={props.toolbarControls}
        menuItems={props.menuItems}
        versionItem={props.versionItem}
        openingNotice={props.openingNotice}
        keepPlaceFor={props.keepPlaceFor}
        raiseToComment={props.raiseToComment}
        commentable={props.commentable}
        viewTabId={props.viewTabId}
      />
    </CanvasSelectionProvider>
  );
}

/**
 * Comments anchor to the live page, so an older version cannot take one. The
 * toggle stays in its place, unavailable, so the controls around it hold still.
 */
export function HtmlArtifactOlderVersionComments(props: {
  readonly viewTabId: string | null;
}) {
  const commentsEnabled = useFrameCommentsEnabled();
  if (props.viewTabId === null || !commentsEnabled) return null;
  return (
    <FrameCommentsUnavailable reason="Comments are on the latest version" />
  );
}

interface CommentFrameProps extends CommentFramePropsBase {
  readonly source: ArtifactSource;
  readonly title: string;
  readonly caption: ReactNode;
  readonly toolbarControls: ReactNode;
  readonly menuItems: ReactNode;
  readonly versionItem?: ReactNode;
  readonly keepPlaceFor?: string;
  readonly raiseToComment: boolean;
  readonly commentable: boolean;
  readonly viewTabId: string;
}

function ProvidedCommentFrame(props: CommentFrameProps) {
  const events = useContext(CanvasFrameEventsContext);
  if (events === null) return null;
  const frame = <HtmlArtifactCommentFrame {...props} events={events} />;
  return (
    // Wrap both siblings so the draft and its menus portal into the
    // raised surface. Outside it they would be inert and unreachable.
    <ArtifactExpansion
      title={props.title}
      commentsInline={!props.raiseToComment}
    >
      {props.preview ? (
        <div className="flex h-full flex-col">{frame}</div>
      ) : (
        frame
      )}
    </ArtifactExpansion>
  );
}

/**
 * If comments require expansion, lowering the surface hides the draft
 * but keeps it mounted. Mark it unfocused so a blocker gets Escape and
 * outside presses until the surface is raised again.
 */
function CommentDraftActivity(props: {
  readonly raiseToComment: boolean;
  readonly children: ReactNode;
}) {
  const pane = use(PaneSurfaceActivityContext);
  const expanded = useArtifactExpanded();
  const parked = props.raiseToComment && !expanded;
  const activity = useMemo<PaneSurfaceActivity>(
    () => (parked ? { visible: pane.visible, focused: false } : pane),
    [parked, pane],
  );
  return (
    <PaneSurfaceActivityContext value={activity}>
      {props.children}
    </PaneSurfaceActivityContext>
  );
}

/**
 * The Comments control in the toolbar. A surface that comments only while
 * raised shows none inline, not even the unavailable one: the reader expands
 * it first. An older page shows the unavailable one in its place.
 */
function CommentControl(props: {
  readonly raiseToComment: boolean;
  readonly commentable: boolean;
  readonly commentsEnabled: boolean;
  readonly events: CanvasFrameEvents;
  readonly viewTabId: string;
}) {
  const expanded = useArtifactExpanded();
  if (props.raiseToComment && !expanded) return null;
  if (!props.commentable)
    return <HtmlArtifactOlderVersionComments viewTabId={props.viewTabId} />;
  if (!props.commentsEnabled) return null;
  return props.events.renderToolbarControls?.(null) ?? null;
}

/**
 * The Comments mode the reader asked for, and the press that asks. A surface
 * that comments only while raised rises when asked inline (a thread revealed
 * in it), stays off if it cannot rise, and drops the mode as it lowers.
 */
function useCommentingRequest(
  raiseToComment: boolean,
): readonly [boolean, (enabled: boolean) => void] {
  const expansion = useArtifactExpansion();
  const expanded = expansion?.expanded ?? false;
  const [requested, setRequested] = useState(false);
  if (raiseToComment && !expanded && requested) setRequested(false);
  // Read at the press, not at render: the expansion hands out a fresh
  // `expand` with every render it makes.
  const expandRef = useRef<(() => boolean) | null>(null);
  const expand = expansion?.expand ?? null;
  useLayoutEffect(() => {
    expandRef.current = expand;
  }, [expand]);
  const request = useCallback(
    (enabled: boolean): void => {
      if (
        enabled &&
        raiseToComment &&
        !expanded &&
        expandRef.current?.() !== true
      )
        return;
      setRequested(enabled);
    },
    [raiseToComment, expanded],
  );
  return [requested, request];
}

function HtmlArtifactCommentFrame(
  props: CommentFrameProps & { readonly events: CanvasFrameEvents },
) {
  const { source, events, commentable } = props;
  const [commentingRequested, setCommenting] = useCommentingRequest(
    props.raiseToComment,
  );
  const commentsEnabled = events.commentsEnabled === true;
  // Derived, not reset: should the host stop serving comments while the mode
  // is on, the toggle goes and the shield must go with it, or the page would
  // stay blocked with nothing on screen to unblock it. Moving to an older
  // version and back is the same: the mode returns with the current page.
  const commenting = commentingRequested && commentsEnabled && commentable;
  const entryPath = source.entryPath === "" ? "index.html" : source.entryPath;
  // Following a link moves the single active board to the new page.
  const [board, setBoard] = useState<ProvenPage | null>(null);
  const page = board?.path ?? null;
  const pagesFrame = useRef<ArtifactPagesNavigator>(null);
  // The same iframe and bridge follow the active board across pages.
  const frameRef = useRef<HTMLIFrameElement | null>(null);
  const bridgeRef = useRef<SandboxBridgeHost | null>(null);
  // Switch modes in place to preserve page state, zoom and scroll.
  const served = useMemo<ArtifactSource>(
    () => ({ ...source, canvas: true, canvasLinks: "native" }),
    [source],
  );
  const pageSources = useMemo(
    () => pageSourcesFor(served, entryPath),
    [served, entryPath],
  );
  const order = useMemo(() => [...pageSources.keys()], [pageSources]);
  const view = useMemo<CanvasCommentView>(
    () => ({
      tool: commenting ? "comment" : "select",
      play: true,
      playedBoard: page,
      page: null,
      commenting,
      setCommenting,
      outlinesSelection: false,
      order,
      drawn: { pages: [], boards: order },
      sourceForBoard: (path) => pageSources.get(path) ?? null,
      // A thread on another page opens that page as a link would, so Back
      // returns from it. Its pins and its selection follow once that page has
      // proved itself and become the board.
      revealBoard: (path) => {
        if (!pageSources.has(path)) return false;
        if (path !== page) pagesFrame.current?.openPage(path);
        return true;
      },
      notePages: NOTHING_DRAWN,
      placedOn: () => ({ notes: NOTHING_DRAWN, boards: NOTHING_DRAWN }),
      placedBoards: NOTHING_DRAWN,
      revealCanvasPin: () => false,
      clearNodeSelection: noop,
    }),
    [commenting, setCommenting, order, pageSources, page],
  );
  const boardSource = page === null ? null : (pageSources.get(page) ?? null);
  const servedSha256 =
    page === null || boardSource === null
      ? null
      : boardSource.manifest.files[page].sha256;
  const sourceEquivalent = useCallback(
    (previous: SandboxSource, next: SandboxSource): boolean =>
      pageSourceEquivalent(
        previous,
        next,
        page,
        (before, after) =>
          page !== null && events.sourceAdopted?.(page, before, after) === true,
      ),
    [events, page],
  );
  const [reloads, setReloads] = useState(0);
  const { onReloadable } = events;
  useEffect(
    () =>
      page === null || !commentable
        ? undefined
        : onReloadable?.(page, () => setReloads((count) => count + 1)),
    [onReloadable, page, commentable],
  );
  // An older page is filed nowhere: no view to reveal a thread in or index
  // anchors from, and no board for a selection or its pins.
  useEffect(() => {
    if (!commentable) return;
    events.onCanvasView?.(view);
    return () => events.onCanvasView?.(null);
  }, [events, view, commentable]);
  // Renaming or switching host clients changes events but keeps the
  // registry. Use the latest callbacks without detaching the bridge and
  // losing the live document's adopted revision.
  const tell = useEffectEvent(
    (call: (latest: CanvasFrameEvents) => void): void => call(events),
  );
  useEffect(() => {
    if (page === null || !commentable) return;
    tell((latest) => {
      latest.onSource?.(page, boardSource);
      latest.onServedSource?.(page, servedSha256);
      latest.onBoardPage?.(page, null);
    });
    return () =>
      tell((latest) => {
        latest.onSource?.(page, null);
        latest.onServedSource?.(page, null);
      });
  }, [page, boardSource, servedSha256, commentable]);
  // A reload at the same path needs a fresh registration. Key by proof
  // so the new document cannot inherit an adopted revision.
  useEffect(() => {
    if (board === null || !commentable) return;
    const { path } = board;
    tell((latest) => {
      latest.onFrame?.(path, frameRef.current);
      latest.onBridge(path, bridgeRef.current);
      latest.onStatus(path, "ready");
    });
    return () =>
      tell((latest) => {
        latest.onBridge(path, null);
        latest.onFrame?.(path, null);
      });
  }, [board, commentable]);
  return (
    <>
      {props.caption}
      <ArtifactPagesFrame
        ref={pagesFrame}
        source={served}
        title={props.title}
        preview={props.preview}
        commenting={commenting}
        onCommentPage={setBoard}
        // The caller's own watch (a crash). A page says it is ready before it
        // becomes the board, so the board effect above tells the comment
        // machinery instead.
        onStatus={props.onStatus}
        onBridge={(bridge) => {
          bridgeRef.current = bridge;
        }}
        onTextSelection={(selection) => {
          if (page !== null && commentable)
            events.onTextSelection?.(page, selection);
        }}
        onFrame={(frame) => {
          frameRef.current = frame;
        }}
        overlay={
          commenting && page !== null ? (
            // A fresh overlay per page: its outlines and pins belong to the
            // page they were drawn for.
            <Fragment key={page}>{events.renderOverlay?.(page, true)}</Fragment>
          ) : null
        }
        sourceEquivalent={sourceEquivalent}
        remountKey={String(reloads)}
        toolbarControls={
          <>
            {props.toolbarControls}
            <CommentControl
              raiseToComment={props.raiseToComment}
              commentable={commentable}
              commentsEnabled={commentsEnabled}
              events={events}
              viewTabId={props.viewTabId}
            />
          </>
        }
        menuItems={props.menuItems}
        versionItem={props.versionItem}
        openingNotice={props.openingNotice}
        keepPlaceFor={props.keepPlaceFor}
      />
      {/* Whatever the page on show: a draft begun on the current version
          outlasts a move off it, and still posts on what it is anchored to. */}
      <CommentDraftActivity raiseToComment={props.raiseToComment}>
        {events.renderCommentDraft?.(null)}
      </CommentDraftActivity>
    </>
  );
}
