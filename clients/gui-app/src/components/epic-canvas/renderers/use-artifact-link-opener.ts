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
import {
  buildChatLinkPolicy,
  captureWorkspaceFileAuthority,
  firstEagerlyTrueIndex,
  openIndexedLinkArtifact,
  openResolvedArtifact,
  openResolvedWorkspaceTarget,
  readIndexedLinkDestination,
  withIndexedLinkAuthority,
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
import { indexArtifactLinkFolderChain } from "@/lib/artifacts/index-artifact-paths";
import { useArtifactFolderChain } from "@/lib/epic-selectors";
import { fetchResolveArtifactByPath } from "@/lib/host/resolve-artifact-by-path";
import type { IndexArtifactPathSource } from "@/lib/host/resolve-index-artifact-path";
import { fetchWorkspaceFileExists } from "@/lib/host/probe-workspace-file-exists";
import type { LinkClickEvent } from "@/lib/links/open-link";
import { useOpenLinkWithPending } from "@/lib/links/open-link";
import { getDirname, isAbsolutePath } from "@/lib/path/cross-platform-path";
import { isBrowsable } from "@/lib/worktree/worktree-row-browsable";
import { artifactEpicIdFromLinkPath } from "@/markdown/links/artifact-link-path";
import type { MarkdownFileLink } from "@/markdown/links/markdown-link-context";
import { resolveArtifactRelativeLinkPath } from "@/markdown/links/resolve-artifact-relative-link";
import { useOpenEpicHandle } from "@/providers/use-open-epic-handle";
import { useArtifactIndexSession } from "@/stores/epics/artifact-index/artifact-index-session-context";
import { useArtifactPin } from "@/stores/epics/artifact-index/use-artifact-pin";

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
 * against the folder chain it was written in - a markdown artifact's own
 * folder, or an html page's folder - confirmed via the read-only
 * `epic.resolveArtifactByPath` RPC) against its plain WORKSPACE-FILE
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
  lifecycle: ChatLinkLifecycle,
  link: MarkdownFileLink,
  context: {
    readonly epicId: string;
    readonly selfFolderChain: readonly string[] | null;
    /** `false` races the folder candidate alone, for a link that may name only the artifacts tree. */
    readonly workspaceFiles: boolean;
  },
): Promise<void> {
  const { epicId, selfFolderChain } = context;
  const clickToken = lifecycle.beginClick();
  lifecycle.getPendingProjectedOpenCancel()?.();
  lifecycle.setPendingProjectedOpenCancel(null);
  if (
    deps.hostId === null ||
    deps.workspaceClient === null ||
    deps.client === null
  ) {
    lifecycle.onAsyncFailure();
    return Promise.resolve();
  }
  const { refs: fileCandidates, probes: fileProbes } = context.workspaceFiles
    ? probeRelativeWorkspaceLinks(deps, link.path)
    : { refs: [], probes: [] };
  const folderCandidatePath =
    selfFolderChain === null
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
      onUnavailable: () => lifecycle.onAsyncFailure(),
    });
  });
}

async function resolveAndOpenIndexedRelativeHref(
  deps: ChatLinkPolicyDeps & {
    readonly indexPathSource: IndexArtifactPathSource;
  },
  owner: ChatLinkLifecycle,
  link: MarkdownFileLink,
  folderChain: readonly string[] | null,
): Promise<void> {
  const source = deps.indexPathSource;
  const lifecycle = withIndexedLinkAuthority(owner, source);
  const clickToken = lifecycle.beginClick();
  const path =
    folderChain === null
      ? null
      : resolveArtifactRelativeLinkPath(
          deps.openEpicId,
          folderChain,
          link.path,
        );
  const destination =
    path === null
      ? Promise.resolve(null)
      : readIndexedLinkDestination(deps, lifecycle, {
          path: getDirname(path),
          source,
          clickToken,
        });
  const isWorkspaceCurrent = captureWorkspaceFileAuthority(deps, lifecycle);
  const { refs, probes } = probeRelativeWorkspaceLinks(deps, link.path);
  const artifactProbe = destination.then(
    (result) => result?.kind === "answer" && result.path.result === "artifact",
  );
  const winner = await firstEagerlyTrueIndex([artifactProbe, ...probes]);
  const result = await destination;
  if (lifecycle.isDisposed() || !lifecycle.isCurrent(clickToken)) return;
  if (result?.kind === "superseded") return;
  if (result?.kind === "answer") {
    if (!result.isCurrent()) return;
    if (result.path.result === "artifact") {
      openIndexedLinkArtifact(deps, result.path, result.hostId);
      return;
    }
  }
  if (winner > 0) {
    openResolvedWorkspaceTarget(deps, lifecycle, link, {
      ref: refs[winner - 1],
      clickToken,
      isWorkspaceCurrent,
    });
    return;
  }
  lifecycle.onAsyncFailure();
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
 * A link's source as one render read it. On the index lane a relative href's
 * click stays current only while `isCurrent()`, that is while its artifact
 * still sits where the click read it.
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
 * Opens what `path`, read from `folderChain`, names in the artifacts tree, and
 * nothing outside it: no workspace or disk file, no other Epic.
 */
type ArtifactTreeOnlyOpener = (
  path: string,
  folderChain: readonly string[],
) => void;

/**
 * A markdown artifact's links, which are relative to its own folder.
 * `canNavigate` says whether the tile may open a file link now. A file link
 * it refuses opens nothing; on the index lane, while the artifact's place is
 * unanswered, a relative one still retires the earlier clicks and says
 * folder links are still loading.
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
 * answer that keeps the place keeps the value.
 */
function useLinkSourceFolder(artifactId: string): LinkSourceFolder {
  const indexed = useArtifactIndexSession() !== null;
  const pin = useArtifactPin(indexed ? artifactId : null, "row");
  const projected = useArtifactFolderChain(indexed ? null : artifactId);
  const pinned = useSameChain(
    pin?.state === "live" ? indexArtifactLinkFolderChain(pin.row) : null,
  );
  const pending = pin?.state === "pending";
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
  if (
    held === chain ||
    (held !== null &&
      chain !== null &&
      held.length === chain.length &&
      held.every((name, index) => name === chain[index]))
  )
    return held;
  setHeld(chain);
  return chain;
}

/** What both openers share: the tab's deps and the latest-click-wins lifecycle. */
interface TreeLinkRuntime {
  /**
   * `null` until the tab's host client is ready and, for an opener that races
   * workspace files, the Epic's worktrees have loaded.
   */
  readonly chatDeps: ChatLinkPolicyDeps | null;
  readonly openFile: ChatLinkHandler | null;
  /** Why a click finds `chatDeps` missing. */
  readonly unavailableMessage: string;
  readonly supersedePending: () => number;
  readonly newLifecycle: () => ChatLinkLifecycle;
  readonly isCurrentView: () => boolean;
}

function useTreeLinkRuntime(args: {
  readonly artifactId: string | null;
  readonly epicId: string;
  readonly viewTabId: string;
  /** `false` for an opener that never races workspace files: it neither loads nor waits for the worktrees. */
  readonly workspaceFiles: boolean;
}): TreeLinkRuntime {
  const tabHostId = useTabHostId();
  const tabHostClient = useTabHostClient();
  const taskIndexPathSource = useIndexArtifactPathSource();
  const indexPathSource = args.workspaceFiles ? taskIndexPathSource : null;
  const activeHostId = tabHostId;
  const worktrees = useWorktreeListBindingsForEpicForClient({
    client: tabHostClient,
    epicId: args.epicId,
    enabled: tabHostClient !== null && args.workspaceFiles,
  });
  const workspaceRoots = useMemo<ReadonlyArray<string> | null>(() => {
    if (!args.workspaceFiles) return [];
    if (worktrees.data === undefined) return null;
    const rows = worktrees.data.rows;
    return Array.from(
      new Set(
        rows.flatMap((row) => (isBrowsable(row) ? [row.runningDir] : [])),
      ),
    );
  }, [args.workspaceFiles, worktrees.data]);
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
      source: indexPathSource,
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
    }),
    [supersedePending, isCurrentView, isWorkspaceBindingCurrent],
  );

  const chatDeps = useMemo<ChatLinkPolicyDeps | null>(() => {
    if (
      indexPathSource === null &&
      (workspaceRoots === null || tabHostClient === null)
    )
      return null;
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
      openTile,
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

  const openFile = useMemo(
    () => (chatDeps === null ? null : buildChatLinkPolicy(chatDeps)),
    [chatDeps],
  );

  return {
    chatDeps,
    openFile,
    unavailableMessage:
      worktrees.isError || !args.workspaceFiles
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
    unavailableMessage,
    supersedePending,
    newLifecycle,
    isCurrentView,
  } = useTreeLinkRuntime({
    artifactId: args.artifactId,
    epicId: args.epicId,
    viewTabId: args.viewTabId,
    workspaceFiles: true,
  });
  const { epicId, canNavigate } = args;
  // `isPending` guards the egress the way the anchors do: each call
  // fires a fresh bridge request, so a double click would open two OS tabs.
  const { isPending: urlOpenPending, openLink: openUrl } =
    useOpenLinkWithPending();
  // A newer click while the artifact's place is unanswered: it retires the
  // earlier clicks, which would otherwise open after it said so.
  const reportFolderLoading = useCallback((): void => {
    supersedePending();
    toast("Folder links are still loading");
  }, [supersedePending]);
  // A file link the tile may not open now opens nothing, but a relative one
  // is still the newest click while the artifact's place is unanswered.
  const refuse = useCallback(
    (link: ArtifactFileLink, source: LinkSource): void => {
      if (
        !isRootedLinkPath(link.path) &&
        source.folder.kind === "pending" &&
        source.isCurrent()
      )
        reportFolderLoading();
    },
    [reportFolderLoading],
  );

  return useCallback(
    (
      link: OpenableArtifactLink,
      event: LinkClickEvent,
      source: LinkSource,
    ): void => {
      if (!isCurrentView()) return;
      if (link.kind === "external") {
        if (urlOpenPending) return;
        supersedePending();
        // An artifact document's external link is markdown egress like any
        // other (A1): the `markdown` setting decides in-app vs the OS browser,
        // and the click's modifiers override it (A3).
        void openUrl(link.url, "markdown", event);
        return;
      }
      if (!canNavigate()) {
        refuse(link, source);
        return;
      }
      if (openFile === null || chatDeps === null) {
        // This is still a newer click. Invalidate any earlier async resolve or
        // projection wait before returning, otherwise that earlier click can
        // open after this one has already reported that links are unavailable.
        supersedePending();
        toast(unavailableMessage);
        return;
      }
      const lifecycle = newLifecycle();
      const fileLink = markdownFileLink(link);
      if (isRootedLinkPath(link.path)) {
        // Passed through UNCHANGED. The shared policy resolves artifact paths
        // before plain file handling, so prefixing a rootless
        // `epics/<id>/artifacts/...` path with this artifact's folder chain
        // would target the wrong item.
        if (!openFile(fileLink, lifecycle)) toast("Couldn't open link");
        return;
      }
      const { folder } = source;
      const indexPathSource = chatDeps.indexPathSource ?? null;
      // An opener kept from a folder the artifact has left could never open
      // its own click, so it must not retire a newer one either.
      if (indexPathSource !== null && !source.isCurrent()) return;
      if (folder.kind === "pending") {
        reportFolderLoading();
        return;
      }
      if (indexPathSource !== null) {
        void resolveAndOpenIndexedRelativeHref(
          { ...chatDeps, indexPathSource },
          {
            ...lifecycle,
            isCurrent: (token) =>
              lifecycle.isCurrent(token) && source.isCurrent(),
          },
          fileLink,
          folder.chain,
        );
        return;
      }
      void resolveAndOpenArtifactRelativeHref(chatDeps, lifecycle, fileLink, {
        epicId,
        selfFolderChain: folder.chain,
        workspaceFiles: true,
      });
    },
    [
      canNavigate,
      chatDeps,
      epicId,
      isCurrentView,
      newLifecycle,
      openFile,
      openUrl,
      refuse,
      reportFolderLoading,
      supersedePending,
      unavailableMessage,
      urlOpenPending,
    ],
  );
}

/**
 * The artifacts-tree half of the opener alone, for links a page's own script
 * may have written: the path only ever reaches this Epic's tree resolver,
 * whatever it spells (a drive, backslashes, another `epics/…/artifacts`), and
 * never the absolute-path, workspace-file or URL handling markdown links get.
 */
export function useArtifactTreeOnlyOpener(args: {
  readonly epicId: string;
  readonly viewTabId: string;
}): ArtifactTreeOnlyOpener {
  const { chatDeps, unavailableMessage, supersedePending, newLifecycle } =
    useTreeLinkRuntime({ ...args, artifactId: null, workspaceFiles: false });
  return useCallback(
    (path: string, folderChain: readonly string[]): void => {
      if (chatDeps === null) {
        supersedePending();
        toast(unavailableMessage);
        return;
      }
      void resolveAndOpenArtifactRelativeHref(
        chatDeps,
        newLifecycle(),
        { path, line: null, col: null, isDirectory: false, mustExist: false },
        {
          epicId: args.epicId,
          selfFolderChain: folderChain,
          workspaceFiles: false,
        },
      );
    },
    [args.epicId, chatDeps, newLifecycle, supersedePending, unavailableMessage],
  );
}
