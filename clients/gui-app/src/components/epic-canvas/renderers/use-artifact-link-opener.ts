import { useEpicStore } from "@/hooks/use-epic-store";
import { projectionDisplaysArtifactRecords } from "@/lib/registries/artifact-index-seam";
import { useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { toast } from "sonner";
import { v4 as uuidv4 } from "uuid";
import { EPIC_ARTIFACT_INDEX_FILENAME } from "@traycer/protocol/common/artifact-path";
import {
  beginLinkClick,
  buildChatLinkPolicy,
  captureWorkspaceFileAuthority,
  firstEagerlyTrueIndex,
  linkAwaitingRecords,
  openIndexedLinkArtifact,
  openResolvedArtifact,
  openResolvedWorkspaceTarget,
  readIndexedLinkDestination,
  type ChatLinkHandler,
  type ChatLinkLifecycle,
  type ChatLinkPolicyDeps,
} from "@/components/chat/build-chat-link-policy";
import { candidateWorkspaceFileRefsForRelativeLinkPath } from "@/components/epic-canvas/workspace-file/workspace-file-link-ref";
import type { ResolveArtifactByPathResult } from "@traycer/protocol/host/epic/unary-schemas";
import type { OpenableArtifactLink } from "@/editor-core";
import { useTabHostId } from "@/components/epic-canvas/hooks/use-tab-host-id";
import { useIndexArtifactPathSource } from "@/hooks/epic/use-index-artifact-path-source";
import { useIndexedArtifactLinkView } from "@/hooks/epic/use-indexed-artifact-link-view";
import { useEpicTileNavigation } from "@/hooks/epic/use-epic-tile-navigation";
import { useTabHostClient } from "@/hooks/host/use-tab-host-client";
import { useWorktreeListBindingsForEpicForClient } from "@/hooks/worktree/use-worktree-list-bindings-for-epic-query";
import { artifactTreePath } from "@/lib/artifacts/artifact-object-paths";
import { indexArtifactLinkFolderChain } from "@/lib/artifacts/index-artifact-paths";
import { isEpicArtifactKind } from "@/lib/artifacts/node-display";
import { projectedArtifactForLinkPath } from "@/lib/artifacts/projected-artifact-for-link";
import { tileIntent } from "@/lib/canvas/tile-open/intent";
import { displayTitle } from "@/lib/display-title";
import { useArtifactFolderChain } from "@/lib/epic-selectors";
import { fetchResolveArtifactByPath } from "@/lib/host/resolve-artifact-by-path";
import type { IndexArtifactPathSource } from "@/lib/host/resolve-index-artifact-path";
import { fetchWorkspaceFileExists } from "@/lib/host/probe-workspace-file-exists";
import type { LinkClickEvent } from "@/lib/links/open-link";
import { useOpenLinkWithPending } from "@/lib/links/open-link";
import {
  isPagedLinkTask,
  linkNamesOtherTask,
  linkSessionEnded,
  linkSourceTaskOver,
  pagedLinkTaskHeld,
} from "@/lib/links/paged-link-click";
import { getDirname, isAbsolutePath } from "@/lib/path/cross-platform-path";
import { getEpicSessionController } from "@/lib/registries/epic-session-controller";
import { isBrowsable } from "@/lib/worktree/worktree-row-browsable";
import { artifactEpicIdFromLinkPath } from "@/markdown/links/artifact-link-path";
import type { MarkdownFileLink } from "@/markdown/links/markdown-link-context";
import { resolveArtifactRelativeLinkPath } from "@/markdown/links/resolve-artifact-relative-link";
import { useOpenEpicHandle } from "@/providers/use-open-epic-handle";
import { useArtifactIndexSession } from "@/stores/epics/artifact-index/artifact-index-session-context";
import type { ArtifactIndexSession } from "@/stores/epics/artifact-index/artifact-index-session";
import {
  readArtifactPin,
  useArtifactPin,
} from "@/stores/epics/artifact-index/use-artifact-pin";
import { makeOpenableNodeRef } from "@/stores/epics/canvas/types";
import type {
  ArtifactProjection,
  ArtifactsSlice,
} from "@/stores/epics/open-epic/types";

type ArtifactFileLink = Extract<
  OpenableArtifactLink,
  { readonly kind: "file" }
>;

export interface ArtifactLinkOpener {
  readonly openLink: (
    link: OpenableArtifactLink,
    event: LinkClickEvent,
  ) => void;
}

/**
 * Races the ARTIFACT-FOLDER interpretation of a relative href (resolved
 * against the markdown artifact's own folder chain, confirmed via the
 * read-only `epic.resolveArtifactByPath` RPC) against its plain WORKSPACE-FILE
 * interpretation (resolved against the chat's bound roots, existence-probed
 * the same way a chat link is) - whichever resolves first, BY PRIORITY,
 * wins. The own-directory ARTIFACT candidate takes priority (listed FIRST in
 * the combined probe list): own-directory resolution is the corpus's
 * majority case (923/957 own-dir-only links are folder-shaped), so `[self
 * ](index.md)` or `./01-child/` must resolve to the artifact's OWN
 * sub-artifact when one exists there, not to a same-named file that happens
 * to also exist somewhere in the chat's bound workspace roots - a
 * lower-priority candidate is only even considered once the higher-priority
 * one is known to have missed (`firstEagerlyTrueIndex` only blocks a LATER
 * candidate on an EARLIER one still being pending, never the reverse, so the
 * artifact candidate winning never waits on a slower file probe either).
 *
 * This replaces guessing folder-vs-file from the href's spelling (a real
 * file literally named `README`, `LICENSE`, or `.env`, or a dotted folder
 * like `v1.2`, defeats any such guess - see the corpus report) with an
 * actual existence check on both interpretations. The file candidates still
 * fire concurrently even when the artifact candidate is likely to win; the
 * wasted round-trips are the accepted cost of not re-introducing a
 * spelling-based skip that would regress the `v1.2`-style dotted-folder
 * case.
 *
 * `resolveArtifactRelativeLinkPath` returning `null` (the href walks above
 * the epic's artifacts root) is a deliberate dead end, NOT a bug to route
 * around with a parent-directory or artifacts-root fallback: the corpus
 * backing this design found that walking one level too far almost always
 * lands on SOME real artifact - just the wrong one - so guessing a
 * different base would silently open an unrelated artifact instead of
 * failing visibly. The click still races the plain workspace-file
 * candidates in that case; it just has no folder candidate to race against,
 * so a genuine `../` depth miscount by the authoring agent surfaces as the
 * ordinary "Couldn't open link" toast rather than a silent wrong open.
 */
function resolveAndOpenArtifactRelativeHref(
  deps: ChatLinkPolicyDeps,
  owner: ChatLinkLifecycle,
  link: MarkdownFileLink,
  context: {
    readonly epicId: string;
    readonly selfFolderChain: readonly string[] | null;
  },
): Promise<void> {
  const { epicId, selfFolderChain } = context;
  const lifecycle = beginLinkClick(deps, owner, link.path);
  const clickToken = lifecycle.token;
  if (
    deps.hostId === null ||
    deps.workspaceClient === null ||
    deps.client === null
  ) {
    lifecycle.onAsyncFailure();
    return Promise.resolve();
  }
  const { refs: fileCandidates, probes: fileProbes } =
    probeRelativeWorkspaceLinks(deps, link.path);
  const folderCandidatePath =
    selfFolderChain === null ||
    linkSessionEnded(deps.epicHandle.store.getState())
      ? null
      : resolveArtifactRelativeLinkPath(epicId, selfFolderChain, link.path);
  const resolveHostId = deps.activeHostId;
  // Retains the resolved artifact (or `null` on a miss/transport rejection)
  // so the winner branch below can use it directly - `firstEagerlyTrueIndex`
  // only reports WHICH candidate won, not the value it resolved to, and a
  // second RPC call just to re-derive that value would be a wasted
  // round-trip. A rejection maps to `null`/`false` here explicitly (rather
  // than relying solely on `firstEagerlyTrueIndex`'s own rejection handling)
  // so this retained value stays in sync with what the race actually saw.
  let folderArtifactResult: ResolveArtifactByPathResult | null = null;
  const folderProbe: Promise<boolean> =
    folderCandidatePath === null || resolveHostId === null
      ? Promise.resolve(false)
      : fetchResolveArtifactByPath({
          queryClient: deps.queryClient,
          client: deps.client,
          hostId: resolveHostId,
          epicId,
          filePath: folderCandidatePath,
        })
          .then((artifact) => {
            folderArtifactResult = artifact;
            return artifact !== null;
          })
          .catch(() => false);
  const probes = [folderProbe, ...fileProbes];
  const folderIndex = 0;
  return firstEagerlyTrueIndex(probes).then((winningIndex) => {
    if (lifecycle.isDisposed()) return;
    if (!lifecycle.isCurrent(clickToken)) return;
    if (winningIndex === -1) {
      lifecycle.onAsyncFailure();
      return;
    }
    if (winningIndex !== folderIndex) {
      openResolvedWorkspaceTarget(deps, lifecycle, link, {
        ref: fileCandidates[winningIndex - 1],
        clickToken,
        isWorkspaceCurrent: null,
      });
      return;
    }
    if (folderArtifactResult === null || resolveHostId === null) {
      lifecycle.onAsyncFailure();
      return;
    }
    openResolvedArtifact(deps, lifecycle, {
      artifact: folderArtifactResult,
      target: { artifactEpicId: epicId, resolveHostId, clickToken },
    });
  });
}

/**
 * The folder a paged task's artifact sits in, by its pin's answer under the
 * present confirmation of the index; `null` until that answer has come. An
 * answer from before a hold is still drawn, and may name a folder it has left.
 */
function readPinnedSourceFolder(
  session: ArtifactIndexSession,
  artifactId: string,
): { readonly chain: readonly string[] | null } | null {
  const pin = readArtifactPin(session, artifactId, "row");
  if (pin.state === "pending" || !session.pinAnswerConfirmed(artifactId))
    return null;
  return {
    chain: pin.state === "live" ? indexArtifactLinkFolderChain(pin.row) : null,
  };
}

/**
 * Whether the artifact a link is drawn in is deleted, as answered under the
 * present confirmation of its index. A deletion from before a hold says
 * nothing: the artifact may have been restored since.
 */
function linkSourceDeleted(epicId: string, artifactId: string): boolean {
  const session = getEpicSessionController().readArtifactIndexSession(epicId);
  return (
    session !== null &&
    session.pinAnswerConfirmed(artifactId) &&
    readArtifactPin(session, artifactId, "row").state === "deleted"
  );
}

/**
 * Opens what a relative href names from the folder its artifact sits in, else
 * a workspace file. The click ends as its artifact leaves that folder.
 */
async function resolveAndOpenIndexedRelativeHref(
  deps: ChatLinkPolicyDeps & {
    readonly indexPathSource: IndexArtifactPathSource;
  },
  owner: ChatLinkLifecycle,
  link: MarkdownFileLink,
  artifactId: string,
): Promise<void> {
  const source = deps.indexPathSource;
  const click = beginLinkClick(deps, owner, link.path);
  const clickToken = click.token;
  const folder = readPinnedSourceFolder(source.session, artifactId);
  if (folder === null) {
    click.onAsyncFailure();
    return;
  }
  const { chain } = folder;
  click.requires(() => {
    const now = readPinnedSourceFolder(source.session, artifactId);
    return now !== null && sameChain(now.chain, chain);
  });
  if (!click.isLive()) return;
  const path =
    chain === null
      ? null
      : resolveArtifactRelativeLinkPath(deps.openEpicId, chain, link.path);
  const destination =
    path === null
      ? null
      : readIndexedLinkDestination(deps, click, {
          path: getDirname(path),
          source,
          clickToken,
        });
  const isWorkspaceCurrent = captureWorkspaceFileAuthority(deps, click);
  const { refs, probes } = probeRelativeWorkspaceLinks(deps, link.path);
  const result = await destination;
  if (click.isDisposed() || !click.isCurrent(clickToken)) return;
  if (result?.kind === "superseded") {
    click.onAsyncFailure();
    return;
  }
  if (result?.kind === "answer" && result.path.result === "artifact") {
    openIndexedLinkArtifact(deps, click, result.path, result.hostId);
    return;
  }
  const winner = await firstEagerlyTrueIndex(probes);
  if (click.isDisposed() || !click.isCurrent(clickToken)) return;
  if (winner === -1) {
    click.onAsyncFailure();
    return;
  }
  openResolvedWorkspaceTarget(deps, click, link, {
    ref: refs[winner],
    clickToken,
    isWorkspaceCurrent,
  });
}

function probeRelativeWorkspaceLinks(deps: ChatLinkPolicyDeps, path: string) {
  const { hostId, workspaceClient } = deps;
  if (hostId === null || workspaceClient === null)
    return { refs: [], probes: [] };
  const refs =
    candidateWorkspaceFileRefsForRelativeLinkPath(
      hostId,
      deps.workspaceRoots,
      path,
    ) ?? [];
  const probes = refs.map((ref) =>
    fetchWorkspaceFileExists({
      queryClient: deps.queryClient,
      client: workspaceClient,
      hostId,
      workspacePath: ref.workspacePath,
      filePath: ref.filePath,
    }),
  );
  return { refs, probes };
}

/**
 * Where a link was authored. `pending` while the index lane has not answered
 * where its artifact sits. Otherwise `chain` is the root-to-leaf folder names
 * a relative href resolves against; `null` gives it no folder candidate, as
 * for an artifact whose chain cannot be rebuilt.
 */
type LinkSourceFolder =
  | { readonly kind: "pending" }
  | { readonly kind: "read"; readonly chain: readonly string[] | null };

/**
 * A link's source as one render drew it, and whether it is the one drawn now.
 * On a paged task the click itself reads the folder its href resolves from.
 */
interface LinkSource {
  readonly folder: LinkSourceFolder;
  readonly isCurrent: () => boolean;
}

/** Opens a link authored somewhere in the artifacts tree, in `source.folder`. */
type ArtifactTreeLinkOpener = (
  link: OpenableArtifactLink,
  event: LinkClickEvent,
  source: LinkSource,
) => void;

/**
 * A markdown artifact's links, which are relative to its own folder.
 * `canNavigate` says whether the tile may open a file link now. A file link
 * it refuses opens nothing. On a paged task it retires the earlier clicks and
 * says it did not open, as a relative one does on a whole list while the
 * artifact's place is unanswered. A paged task's link that names another
 * task's artifact asks neither it nor the task's folders.
 */
export function useArtifactLinkOpener(args: {
  readonly epicId: string;
  readonly artifactId: string;
  readonly viewTabId: string;
  readonly canNavigate: () => boolean;
}): ArtifactLinkOpener {
  const folder = useLinkSourceFolder(args.artifactId);
  const committedFolder = useRef(folder);
  useLayoutEffect(() => {
    committedFolder.current = folder;
  }, [folder]);
  const openTreeLink = useArtifactTreeLinkOpener(args);
  const openLink = useCallback(
    (link: OpenableArtifactLink, event: LinkClickEvent): void =>
      openTreeLink(link, event, {
        folder,
        isCurrent: () => committedFolder.current === folder,
      }),
    [openTreeLink, folder],
  );
  return { openLink };
}

/**
 * The folder a Markdown artifact's links were authored in: from its pin on
 * the index lane, else from the projection. Each place the pin answers, and
 * each wait for an answer, is a new value, even one like an earlier one; an
 * answer that keeps the place keeps the value. A task that has ended has no
 * answer to wait for.
 */
function useLinkSourceFolder(artifactId: string): LinkSourceFolder {
  const indexed = useArtifactIndexSession() !== null;
  const pin = useArtifactPin(indexed ? artifactId : null, "row");
  const hasProjectedRows = useEpicStore(projectionDisplaysArtifactRecords);
  const ended = useEpicStore(linkSessionEnded);
  const projected = useArtifactFolderChain(
    hasProjectedRows && !indexed ? artifactId : null,
  );
  const pinned = useSameChain(
    pin?.state === "live" ? indexArtifactLinkFolderChain(pin.row) : null,
  );
  const pending =
    pin?.state === "pending" || (!indexed && !hasProjectedRows && !ended);
  const chain = indexed ? pinned : projected;
  return useMemo(
    () => (pending ? { kind: "pending" } : { kind: "read", chain }),
    [pending, chain],
  );
}

/** `chain`, as the array last returned while its names stay the same. */
function useSameChain(
  chain: readonly string[] | null,
): readonly string[] | null {
  const [held, setHeld] = useState(chain);
  if (sameChain(held, chain)) return held;
  setHeld(chain);
  return chain;
}

function sameChain(
  a: readonly string[] | null,
  b: readonly string[] | null,
): boolean {
  return (
    a === b ||
    (a !== null &&
      b !== null &&
      a.length === b.length &&
      a.every((name, index) => name === b[index]))
  );
}

/** The tab's deps and the latest-click-wins lifecycle. */
interface TreeLinkRuntime {
  readonly chatDeps: ChatLinkPolicyDeps;
  readonly openFile: ChatLinkHandler;
  /**
   * Whether a link that may name a file of the Epic's worktrees can be looked
   * up: the tab's host client is ready and they have loaded, or the index can
   * answer without them.
   */
  readonly foldersReady: boolean;
  /** Why the folders are not ready. */
  readonly unavailableMessage: string;
  readonly supersedePending: () => number;
  readonly newLifecycle: () => ChatLinkLifecycle;
  readonly isCurrentView: () => boolean;
}

function useTreeLinkRuntime(args: {
  readonly artifactId: string | null;
  readonly epicId: string;
  readonly viewTabId: string;
}): TreeLinkRuntime {
  const tabHostId = useTabHostId();
  const tabHostClient = useTabHostClient();
  const indexPathSource = useIndexArtifactPathSource();
  const activeHostId = tabHostId;
  const worktrees = useWorktreeListBindingsForEpicForClient({
    client: tabHostClient,
    epicId: args.epicId,
    enabled: tabHostClient !== null,
  });
  const workspaceRoots = useMemo<ReadonlyArray<string> | null>(() => {
    if (worktrees.data === undefined) return null;
    const rows = worktrees.data.rows;
    return Array.from(
      new Set(
        rows.flatMap((row) => (isBrowsable(row) ? [row.runningDir] : [])),
      ),
    );
  }, [worktrees.data]);
  const { openTile } = useEpicTileNavigation();
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const epicHandle = useOpenEpicHandle();
  const pendingProjectedOpenCancelRef = useRef<(() => void) | null>(null);
  const disposedRef = useRef(false);
  const clickTokenRef = useRef(0);

  useEffect(() => {
    disposedRef.current = false;
    return () => {
      disposedRef.current = true;
      pendingProjectedOpenCancelRef.current?.();
      pendingProjectedOpenCancelRef.current = null;
    };
  }, []);

  const supersedePending = useCallback((): number => {
    clickTokenRef.current += 1;
    pendingProjectedOpenCancelRef.current?.();
    pendingProjectedOpenCancelRef.current = null;
    return clickTokenRef.current;
  }, []);

  const { isCurrentView, isWorkspaceBindingCurrent } =
    useIndexedArtifactLinkView({
      epicId: args.epicId,
      tabId: args.viewTabId,
      artifactId: args.artifactId,
      retirePending: supersedePending,
      workspace: {
        client: tabHostClient,
        hostId: tabHostId,
        roots: workspaceRoots ?? [],
      },
    });

  const newLifecycle = useCallback(
    (): ChatLinkLifecycle => ({
      isDisposed: () => disposedRef.current,
      getPendingProjectedOpenCancel: () =>
        pendingProjectedOpenCancelRef.current,
      setPendingProjectedOpenCancel: (cancel) => {
        pendingProjectedOpenCancelRef.current = cancel;
      },
      beginClick: supersedePending,
      isCurrent: (token) => token === clickTokenRef.current && isCurrentView(),
      isWorkspaceBindingCurrent,
      onAsyncFailure: () => toast("Couldn't open link"),
      onArtifactLoading: () => toast("Loading artifacts…"),
    }),
    [supersedePending, isCurrentView, isWorkspaceBindingCurrent],
  );

  const chatDeps = useMemo<ChatLinkPolicyDeps>(() => {
    return {
      tabId: args.viewTabId,
      hostId: tabHostId,
      workspaceRoots: workspaceRoots ?? [],
      activeHostId,
      openEpicId: args.epicId,
      epicHandle,
      queryClient,
      client: tabHostClient,
      indexPathSource,
      workspaceClient: tabHostClient,
      // An artifact page's links are in no chat, so no chat's computer applies.
      computerOutOfReach: false,
      navigate,
      // An artifact gets a tab of its own. A single click's preview would
      // take the place of the pane's preview tab, which is often the very
      // artifact the link is on.
      openTile: (intent, provenance) => {
        openTile(
          isEpicArtifactKind(intent.node.type)
            ? { ...intent, gesture: "explicit" }
            : intent,
          provenance,
        );
      },
      peek: false,
    };
  }, [
    activeHostId,
    args.epicId,
    args.viewTabId,
    epicHandle,
    indexPathSource,
    navigate,
    openTile,
    queryClient,
    tabHostClient,
    tabHostId,
    workspaceRoots,
  ]);

  const openFile = useMemo(() => buildChatLinkPolicy(chatDeps), [chatDeps]);

  return {
    chatDeps,
    openFile,
    foldersReady:
      indexPathSource !== null ||
      (workspaceRoots !== null && tabHostClient !== null),
    unavailableMessage: worktrees.isError
      ? "Couldn't open link"
      : "Folder links are still loading",
    supersedePending,
    newLifecycle,
    isCurrentView,
  };
}

/**
 * Absolute hrefs and rootless artifact-shaped hrefs, which name their target
 * without the folder they were written in.
 */
function isRootedLinkPath(path: string): boolean {
  return isAbsolutePath(path) || artifactEpicIdFromLinkPath(path) !== null;
}

function markdownFileLink(link: ArtifactFileLink): MarkdownFileLink {
  return {
    path: link.path,
    line: link.line,
    col: link.col,
    isDirectory: false,
    mustExist: false,
  };
}

function useArtifactTreeLinkOpener(args: {
  readonly artifactId: string;
  readonly epicId: string;
  readonly viewTabId: string;
  readonly canNavigate: () => boolean;
}): ArtifactTreeLinkOpener {
  const {
    chatDeps,
    openFile,
    foldersReady,
    unavailableMessage,
    supersedePending,
    newLifecycle,
    isCurrentView,
  } = useTreeLinkRuntime({
    artifactId: args.artifactId,
    epicId: args.epicId,
    viewTabId: args.viewTabId,
  });
  const { artifactId, epicId, canNavigate } = args;
  const epicHandle = useOpenEpicHandle();
  const indexPathSource = chatDeps.indexPathSource ?? null;
  const indexSession = indexPathSource?.session ?? null;
  // `isPending` guards the egress the way the anchors do: each call
  // fires a fresh bridge request, so a double click would open two OS tabs.
  const { isPending: urlOpenPending, openLink: openUrl } =
    useOpenLinkWithPending();
  // A newer click that opens nothing still retires the earlier clicks, which
  // would otherwise open after it said so.
  const report = useCallback(
    (message: string): void => {
      supersedePending();
      toast(message);
    },
    [supersedePending],
  );
  // On a paged task, a link that names another task's artifact depends on
  // nothing the tile waits for: its own body, its index or the task's folders.
  // It goes on from any tile whose own task and artifact are not over.
  const takesOtherTaskLink = useCallback(
    (link: ArtifactFileLink): boolean => {
      if (
        !isPagedLinkTask(epicHandle) ||
        !linkNamesOtherTask(epicId, link.path)
      )
        return false;
      if (
        linkSourceTaskOver(epicHandle) ||
        linkSourceDeleted(epicId, artifactId)
      )
        report("Couldn't open link");
      else
        openRootedArtifactLink(
          openFile,
          markdownFileLink(link),
          newLifecycle(),
        );
      return true;
    },
    [artifactId, epicHandle, epicId, newLifecycle, openFile, report],
  );
  // A file link the tile may not open now opens nothing. On a paged task it
  // says so, and is still the newest click; on a whole list only a relative
  // one is, while the artifact's place is unanswered.
  const refuses = useCallback(
    (link: ArtifactFileLink, source: LinkSource): boolean => {
      if (pagedLinkTaskHeld(epicHandle, indexSession)) {
        report("Couldn't open link");
        return true;
      }
      if (canNavigate()) return false;
      const rooted = isRootedLinkPath(link.path);
      // An opener kept from a folder the artifact has left must not retire a
      // newer click.
      if (!rooted && !source.isCurrent()) return true;
      if (indexSession !== null) report("Couldn't open link");
      else if (!rooted && source.folder.kind === "pending")
        report("Folder links are still loading");
      return true;
    },
    [canNavigate, epicHandle, indexSession, report],
  );

  return useCallback(
    (
      link: OpenableArtifactLink,
      event: LinkClickEvent,
      source: LinkSource,
    ): void => {
      if (!isCurrentView()) return;
      if (link.kind === "external") {
        if (isPagedLinkTask(epicHandle)) supersedePending();
        if (urlOpenPending) return;
        supersedePending();
        // An artifact document's external link is markdown egress like any
        // other (A1): the `markdown` setting decides in-app vs the OS browser,
        // and the click's modifiers override it (A3).
        void openUrl(link.url, "markdown", event);
        return;
      }
      if (
        linkAwaitingRecords(epicHandle, artifactEpicIdFromLinkPath(link.path))
      ) {
        report("Loading artifacts…");
        return;
      }
      if (takesOtherTaskLink(link) || refuses(link, source)) return;
      if (!foldersReady) {
        report(
          source.folder.kind === "pending" && !isRootedLinkPath(link.path)
            ? "Folder links are still loading"
            : unavailableMessage,
        );
        return;
      }
      const lifecycle = newLifecycle();
      const fileLink = markdownFileLink(link);
      if (isRootedLinkPath(link.path)) {
        // Passed through UNCHANGED. The shared policy resolves artifact paths
        // before plain file handling, so prefixing a rootless
        // `epics/<id>/artifacts/...` path with this artifact's folder chain
        // would target the wrong item.
        openRootedArtifactLink(openFile, fileLink, lifecycle);
        return;
      }
      const { folder } = source;
      if (indexPathSource !== null) {
        // An opener kept from a folder the artifact has left must not retire
        // a newer click.
        if (!source.isCurrent()) return;
        void resolveAndOpenIndexedRelativeHref(
          { ...chatDeps, indexPathSource },
          lifecycle,
          fileLink,
          artifactId,
        );
        return;
      }
      if (folder.kind === "pending") {
        report("Folder links are still loading");
        return;
      }
      void resolveAndOpenArtifactRelativeHref(chatDeps, lifecycle, fileLink, {
        epicId,
        selfFolderChain: folder.chain,
      });
    },
    [
      artifactId,
      chatDeps,
      epicHandle,
      epicId,
      foldersReady,
      indexPathSource,
      isCurrentView,
      newLifecycle,
      openFile,
      openUrl,
      refuses,
      report,
      supersedePending,
      takesOtherTaskLink,
      unavailableMessage,
      urlOpenPending,
    ],
  );
}

function openRootedArtifactLink(
  openFile: ChatLinkHandler,
  link: MarkdownFileLink,
  lifecycle: ChatLinkLifecycle,
): void {
  if (!openFile(link, lifecycle)) toast("Couldn't open link");
}

/** A path to an artifact, by its folder or its index, and not to a file in one. */
const NAMES_ARTIFACT = /(?:^|\/)(?:index\.md|[^./]*)$/u;

/** A link on an html artifact's page to a place in the artifacts tree. */
interface ArtifactPageLink {
  readonly path: string;
  /** The folder `path` is read from. */
  readonly folderChain: readonly string[];
  /** The artifact the page belongs to. */
  readonly pageArtifactId: string;
}

/**
 * The artifact a page's link names, or `null` when there is none.
 *
 * A path inside an html or canvas artifact's folder that no other artifact
 * claims finds that enclosing artifact. A link to a file there opens it. A
 * link to an artifact there does not: the one it names is gone.
 */
function artifactForPageLink(
  artifacts: ArtifactsSlice,
  epicId: string,
  link: ArtifactPageLink,
): ArtifactProjection | null {
  const indexPath = resolveArtifactRelativeLinkPath(
    epicId,
    link.folderChain,
    link.path,
  );
  if (indexPath === null) return null;
  const linkPath = indexPath.slice(
    0,
    -`/${EPIC_ARTIFACT_INDEX_FILENAME}`.length,
  );
  const found = projectedArtifactForLinkPath(artifacts, linkPath, epicId);
  if (found === null) return null;
  const foundPath = artifactTreePath(artifacts, found.artifactId);
  const isNamedByLink =
    foundPath !== null &&
    resolveArtifactRelativeLinkPath(epicId, [], foundPath) === indexPath;
  const holdsLinkedFile =
    !NAMES_ARTIFACT.test(link.path) && found.artifactId !== link.pageArtifactId;
  return isNamedByLink || holdsLinkedFile
    ? artifacts.byId[found.artifactId]
    : null;
}

/**
 * Opens what an html artifact's page links to elsewhere in the artifacts tree.
 * The app's own list of the task's artifacts answers, so the click waits for
 * no host. A page's own script may have written the link: whatever it spells
 * (a drive, backslashes, another `epics/…/artifacts`), it only ever names an
 * artifact of this Epic, and never gets the absolute-path, workspace-file or
 * URL handling markdown links get.
 */
export function useArtifactTreeOnlyOpener(args: {
  readonly epicId: string;
  readonly viewTabId: string;
}): (link: ArtifactPageLink, beforeOpenTile: () => boolean) => void {
  const { epicId, viewTabId } = args;
  const tabHostId = useTabHostId();
  const epicHandle = useOpenEpicHandle();
  const { openTile } = useEpicTileNavigation();
  return useCallback(
    (link: ArtifactPageLink, beforeOpenTile: () => boolean): void => {
      const state = epicHandle.store.getState();
      if (linkSessionEnded(state)) {
        toast("Couldn't open link");
        return;
      }
      if (!projectionDisplaysArtifactRecords(state)) {
        toast("Loading artifacts…");
        return;
      }
      const { artifacts } = state;
      const artifact = artifactForPageLink(artifacts, epicId, link);
      if (artifact !== null) {
        const tile = makeOpenableNodeRef({
          id: artifact.id,
          instanceId: uuidv4(),
          type: artifact.kind,
          name: displayTitle(artifact.title, artifact.kind),
          hostId: tabHostId,
        });
        // Lower the originating raised surface before opening the destination
        // tile, or drop the navigation if a different artifact surface is up.
        if (!beforeOpenTile()) return;
        // `explicit` gives it a tab of its own, see `useTreeLinkRuntime`.
        openTile(
          tileIntent(tile, { tabId: viewTabId }, "explicit", "direct_ui"),
          "user",
        );
        return;
      }
      const namesArtifactOrPage =
        NAMES_ARTIFACT.test(link.path) || /\.html?$/iu.test(link.path);
      // Without the page's own artifact the list has not loaded, and says
      // nothing about what is missing from it.
      const listLoaded = Object.hasOwn(artifacts.byId, link.pageArtifactId);
      toast(
        namesArtifactOrPage && listLoaded
          ? "This artifact doesn't exist"
          : "Couldn't open link",
      );
    },
    [epicHandle, epicId, openTile, tabHostId, viewTabId],
  );
}
